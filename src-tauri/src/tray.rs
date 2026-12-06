//! The tray (Windows) / menu bar (macOS) icon and menu. On macOS the time to the next break is
//! also shown as text next to the icon (unless `Settings::menu_bar_timer` is off), and the icon
//! closes its eye while Blink is paused.
//!
//! While a warning or a break is on, the menu offers to skip or snooze it: a minimal break has
//! no buttons of its own, and the menu bar is where a Mac user looks first.

use crate::{engine, surfaces, updater};
use blink_core::{BreakKind, Hold, Millis, State, Status, UpdateStatus};
use std::sync::Mutex;
use tauri::{
    AppHandle, Manager, Wry,
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
};

const TRAY_ID: &str = "blink";

pub struct Tray {
    menu: Menu<Wry>,
    status: MenuItem<Wry>,
    /// "Skip this break" and "Snooze this break", in the menu only while there is one to end.
    end: [MenuItem<Wry>; 2],
    pause: Vec<MenuItem<Wry>>,
    resume: MenuItem<Wry>,
    /// "Check for updates" / "Restart to update"; only in builds that update themselves.
    update: Option<MenuItem<Wry>>,
    last: Mutex<Option<Shown>>,
}

/// What the menu shows, to skip redundant updates.
#[derive(PartialEq)]
struct Shown {
    text: String,
    title: String,
    paused: bool,
    /// Pausing is refused: paused already, or a strict-mode break is on.
    can_pause: bool,
    /// Whether the skip and snooze items are in the menu.
    can_end: bool,
    update: Option<(String, bool)>,
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let item = |id: &str, text: &str, enabled: bool| {
        MenuItem::with_id(app, id, text, enabled, None::<&str>)
    };
    let separator = || PredefinedMenuItem::separator(app);

    // ⌘, and ⌘Q are shown next to these on macOS, as in every Mac app's menu.
    let keyed = |id: &str, text: &str, mac_keys: &str| {
        let keys = cfg!(target_os = "macos").then_some(mac_keys);
        MenuItem::with_id(app, id, text, true, keys)
    };

    let status = item("status", "Starting…", false)?;
    let end = [
        item("skip", "Skip this break", true)?,
        item("snooze", "Snooze this break", true)?,
    ];
    let pause = vec![
        item("pause-30", "Pause for 30 minutes", true)?,
        item("pause-60", "Pause for 1 hour", true)?,
        item("pause-tomorrow", "Pause until tomorrow", true)?,
    ];
    let resume = item("resume", "Resume", false)?;
    let update = if updater::supported() {
        Some(item("update", "Check for updates", true)?)
    } else {
        None
    };
    let menu = Menu::with_items(
        app,
        &[
            &status,
            &separator()?,
            &item("break-short", "Take an eye break", true)?,
            &item("break-long", "Take a long break", true)?,
            &item("blink", "Show a blink nudge", true)?,
            &separator()?,
            &pause[0],
            &pause[1],
            &pause[2],
            &resume,
            &separator()?,
            &keyed("settings", "Settings…", "CmdOrCtrl+,")?,
        ],
    )?;
    if let Some(update) = &update {
        menu.append(update)?;
    }
    menu.append(&keyed("quit", "Quit Blink", "CmdOrCtrl+Q")?)?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Blink")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| on_menu(app, event.id().as_ref()));
    // A monochrome template icon on macOS (the menu bar tints it); the full-colour icon elsewhere.
    #[cfg(target_os = "macos")]
    {
        builder = builder.icon_templated(Image::from_bytes(include_bytes!(
            "../icons/tray-template.png"
        ))?);
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.icon(Image::from_bytes(include_bytes!("../icons/tray.png"))?);
    }
    builder.build(app)?;

    app.manage(Tray {
        menu,
        status,
        end,
        pause,
        resume,
        update,
        last: Mutex::new(None),
    });
    refresh(app);
    Ok(())
}

/// macOS: the app's main menu, in the menu bar while the settings window is open (Blink is then
/// an ordinary app, in the Dock: `surfaces::in_dock`); otherwise only its keys work, while a
/// break screen has the keyboard. About, Settings (⌘,), Quit (⌘Q), the Edit keys for the
/// settings window's fields, zoom (⌘+, ⌘−, ⌘0), Minimise (⌘M) and ⌘W, which closes the settings
/// window only. It replaces Tauri's default menu, whose Hide (⌘H) and Close Window (⌘W) would
/// put a break screen away. Its items share their ids with the tray menu's, so `on_menu` handles
/// both.
#[cfg(target_os = "macos")]
pub fn app_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    use tauri::menu::Submenu;
    let blink = Submenu::with_items(
        app,
        "Blink",
        true,
        &[
            &PredefinedMenuItem::about(app, Some("About Blink"), None)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "settings", "Settings…", true, Some("CmdOrCtrl+,"))?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "quit", "Quit Blink", true, Some("CmdOrCtrl+Q"))?,
        ],
    )?;
    // Copy and paste in the settings window's fields come from these.
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let view = Submenu::with_items(
        app,
        "View",
        true,
        &[
            &MenuItem::with_id(app, "zoom-reset", "Actual Size", true, Some("CmdOrCtrl+0"))?,
            &MenuItem::with_id(app, "zoom-in", "Zoom In", true, Some("CmdOrCtrl+="))?,
            &MenuItem::with_id(app, "zoom-out", "Zoom Out", true, Some("CmdOrCtrl+-"))?,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &MenuItem::with_id(
                app,
                "close-window",
                "Close Settings",
                true,
                Some("CmdOrCtrl+W"),
            )?,
        ],
    )?;
    Menu::with_items(app, &[&blink, &edit, &view, &window])
}

fn on_menu(app: &AppHandle, id: &str) {
    let (app, id) = (app.clone(), id.to_owned());
    // Off the event-loop thread: these may create windows.
    std::thread::spawn(move || {
        let pause = |ms: Option<Millis>| engine::command(&app, move |s, now| s.pause(now, ms));
        let result = match id.as_str() {
            "break-short" => engine::command(&app, |s, now| s.take_break(BreakKind::Short, now)),
            "break-long" => engine::command(&app, |s, now| s.take_break(BreakKind::Long, now)),
            "blink" => engine::command(&app, |s, now| Ok(s.trigger_blink(now))),
            "pause-30" => pause(Some(30 * 60_000)),
            "pause-60" => pause(Some(60 * 60_000)),
            "pause-tomorrow" => pause(Some(until_tomorrow_ms(&app))),
            "resume" => engine::command(&app, |s, _| Ok(s.resume())),
            "skip" => engine::command(&app, |s, now| s.skip(now)),
            "snooze" => engine::command(&app, |s, now| s.snooze(now)),
            "settings" => {
                surfaces::open_settings(&app);
                Ok(())
            }
            "update" => {
                if matches!(updater::status(&app), UpdateStatus::Ready { .. }) {
                    updater::install_and_restart(&app)
                } else {
                    tauri::async_runtime::block_on(updater::check(&app)).map(|_| ())
                }
            }
            "quit" => {
                engine::save(&app);
                app.exit(0);
                Ok(())
            }
            // The app menu's ⌘W closes only the settings window: a break screen is closed by
            // the break ending, not by a key.
            "close-window" => {
                surfaces::close_settings(&app);
                Ok(())
            }
            // View menu: the settings page zooms itself and its window (`ui/src/settings/zoom.ts`).
            "zoom-in" | "zoom-out" | "zoom-reset" => {
                use tauri::Emitter;
                let step = id.trim_start_matches("zoom-").to_string();
                if let Err(err) = app.emit_to(surfaces::SETTINGS, "zoom", step) {
                    log::warn!("could not zoom settings: {err}");
                }
                Ok(())
            }
            _ => Ok(()),
        };
        if let Err(err) = result {
            log::warn!("tray {id}: {err}");
        }
    });
}

/// "Pause until tomorrow": until midnight, or with work hours on, until the next day's hours
/// begin (`WorkHours::tomorrow`, which keeps a night shift paused past midnight).
fn until_tomorrow_ms(app: &AppHandle) -> Millis {
    use chrono::{DateTime, Local, NaiveDateTime, TimeDelta};
    let hours = engine::lock(app).scheduler.settings().work_hours.clone();
    let now = Local::now();
    let target: Option<NaiveDateTime> = if hours.enabled {
        let local = now.naive_local().and_utc().timestamp_millis();
        hours
            .tomorrow(local)
            .and_then(DateTime::from_timestamp_millis)
            .map(|t| t.naive_utc())
    } else {
        now.date_naive()
            .succ_opt()
            .and_then(|day| day.and_hms_opt(0, 0, 0))
    };
    // A time the clocks skip (daylight saving begins) is taken an hour later.
    let at = |t: NaiveDateTime| t.and_local_timezone(Local).earliest();
    target
        .and_then(|t| at(t).or_else(|| at(t + TimeDelta::hours(1))))
        .map_or(8 * 3_600_000, |end| {
            (end - now).num_milliseconds().max(0) as Millis
        })
}

/// "45 s" below a minute, then whole minutes rounded up: "12 min", "1 h", "1 h 5 min".
fn short_duration(ms: Millis) -> String {
    let secs = ms.div_ceil(1000);
    if secs < 60 {
        return format!("{secs} s");
    }
    minutes(secs.div_ceil(60))
}

/// "12 min", "1 h", "1 h 5 min".
fn minutes(mins: u64) -> String {
    match (mins / 60, mins % 60) {
        (0, m) => format!("{m} min"),
        (h, 0) => format!("{h} h"),
        (h, m) => format!("{h} h {m} min"),
    }
}

fn break_name(kind: BreakKind) -> &'static str {
    match kind {
        BreakKind::Short => "Eye break",
        BreakKind::Long => "Long break",
    }
}

/// The menu status line and the compact macOS menu bar title. The title counts whole minutes,
/// rounded up ("1 min" in the last minute): seconds ticking in the menu bar would make it jitter.
fn describe(status: &Status, now: Millis) -> (String, String) {
    match status.state {
        State::Working => match status.next_break {
            Some(next) => (
                format!(
                    "{} in {}",
                    break_name(next.kind),
                    short_duration(next.in_ms)
                ),
                minutes(next.in_ms.div_ceil(60_000).max(1)),
            ),
            None => ("Breaks are off".into(), String::new()),
        },
        State::Idle => ("Paused while you're away".into(), String::new()),
        // Say what holds them: reminders that silently never come look like a broken app.
        State::Busy => (
            match status.held_by {
                Some(Hold::Fullscreen) => "Holding reminders: a fullscreen app is in front",
                Some(Hold::Call) => "Holding reminders: the microphone is in use",
                Some(Hold::OffHours) | None => "Holding reminders",
            }
            .into(),
            "On hold".into(),
        ),
        // The user's own hours: say when the reminders are back.
        State::OffHours => (
            match status.hours_begin {
                Some(begin) => format!("Outside your hours · {}", begin.back()),
                None => "Outside your hours".into(),
            },
            "Off hours".into(),
        ),
        State::Paused => match status.paused_until {
            Some(until) => (
                format!("Paused for {}", short_duration(until.saturating_sub(now))),
                "Paused".into(),
            ),
            None => ("Paused".into(), "Paused".into()),
        },
        State::Warning => ("Break starting…".into(), String::new()),
        State::OnBreak => {
            let left = status.current.map_or(0, |c| c.ends_at.saturating_sub(now));
            (
                format!("On a break, {} left", short_duration(left)),
                String::new(),
            )
        }
    }
}

/// The update menu item's text, and whether it can be clicked.
fn describe_update(status: &UpdateStatus) -> (String, bool) {
    match status {
        UpdateStatus::Unavailable | UpdateStatus::Idle => ("Check for updates".into(), true),
        UpdateStatus::Checking => ("Checking for updates…".into(), false),
        UpdateStatus::UpToDate { .. } => ("Blink is up to date".into(), true),
        UpdateStatus::Downloading { version, .. } => {
            (format!("Downloading Blink {version}…"), false)
        }
        UpdateStatus::Ready { version, .. } => (format!("Restart to update to {version}"), true),
        UpdateStatus::Failed { .. } => ("Update check failed; try again".into(), true),
    }
}

/// The menu bar icon: an open eye, closed while paused.
#[cfg(target_os = "macos")]
fn icon(paused: bool) -> tauri::Result<Image<'static>> {
    Image::from_bytes(if paused {
        include_bytes!("../icons/tray-template-paused.png")
    } else {
        include_bytes!("../icons/tray-template.png")
    })
}

/// What VoiceOver says for the menu bar item. The tray library sets only a tooltip, which
/// VoiceOver doesn't read, and with the timer off there is no title either.
#[cfg(target_os = "macos")]
fn set_accessibility_label(icon: &tauri::tray::TrayIcon, label: String) {
    use objc2_app_kit::NSAccessibility;
    let result = icon.with_inner_tray_icon(move |inner| {
        let (Some(item), Some(mtm)) = (inner.ns_status_item(), objc2::MainThreadMarker::new())
        else {
            return;
        };
        if let Some(button) = item.button(mtm) {
            button.setAccessibilityLabel(Some(&objc2_foundation::NSString::from_str(&label)));
        }
    });
    if let Err(err) = result {
        log::warn!("menu bar accessibility label: {err}");
    }
}

/// Updates the menu and icon text. Cheap when nothing changed, so it runs on every tick.
pub fn refresh(app: &AppHandle) {
    let Some(tray) = app.try_state::<Tray>() else {
        return;
    };
    let (status, timer) = {
        let engine = engine::lock(app);
        (
            engine.scheduler.status(),
            engine.scheduler.settings().menu_bar_timer,
        )
    };
    let (text, mut title) = describe(&status, engine::now_ms());
    if !timer {
        title.clear();
    }
    let paused = status.state == State::Paused;
    // Only what the scheduler would accept: a strict-mode break can't be skipped, snoozed or
    // paused (its warning can).
    let can_end = status.can_end();
    let can_pause = status.can_pause();
    let update = tray
        .update
        .as_ref()
        .map(|_| describe_update(&updater::status(app)));
    let shown = Shown {
        text: text.clone(),
        title: title.clone(),
        paused,
        can_pause,
        can_end,
        update: update.clone(),
    };

    let mut last = tray.last.lock().unwrap_or_else(|e| e.into_inner());
    if last.as_ref() == Some(&shown) {
        return;
    }
    let before = last.replace(shown);
    drop(last);

    let _ = tray.status.set_text(&text);
    if before.as_ref().map(|b| b.can_end) != Some(can_end) {
        // Right under the status line, which says which break they end.
        for (offset, item) in tray.end.iter().enumerate() {
            let result = if can_end {
                tray.menu.insert(item, 1 + offset)
            } else {
                tray.menu.remove(item)
            };
            // Removing an item that isn't there (the first refresh) is not a problem.
            if let Err(err) = result
                && can_end
            {
                log::warn!("could not add {:?} to the menu: {err}", item.id());
            }
        }
    }
    for item in &tray.pause {
        let _ = item.set_enabled(can_pause);
    }
    let _ = tray.resume.set_enabled(paused);
    if let (Some(item), Some((label, enabled))) = (&tray.update, update) {
        let _ = item.set_text(label);
        let _ = item.set_enabled(enabled);
    }
    if let Some(tray_icon) = app.tray_by_id(TRAY_ID) {
        let _ = tray_icon.set_tooltip(Some(format!("Blink: {text}")));
        #[cfg(target_os = "macos")]
        {
            let _ = tray_icon.set_title(Some(title));
            set_accessibility_label(&tray_icon, format!("Blink, {text}"));
            if before.as_ref().map(|b| b.paused) != Some(paused) {
                match icon(paused) {
                    Ok(image) => {
                        let _ = tray_icon.set_icon_templated(Some(image));
                    }
                    Err(err) => log::warn!("menu bar icon: {err}"),
                }
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = title;
}
