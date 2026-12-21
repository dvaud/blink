//! The tray (Windows) / menu bar (macOS) icon and menu. On macOS the time to the next break is
//! also shown as text next to the icon (unless `Settings::menu_bar_timer` is off). The icon's eye
//! is open while reminders run and closed while Blink is paused (by hand, or by an excluded app
//! that is open). The icon can be put away (`Settings::menu_bar_icon`):
//! opening Blink again then shows the settings window, which is the way back.
//!
//! The menu holds only what is needed while working: what Blink is doing, a break now, a pause,
//! the settings and quitting. Everything else is in the settings window. While a warning or a
//! break is on, the menu also offers to skip or snooze it: a minimal break has no buttons of its
//! own, and the menu bar is where a Mac user looks first.

use crate::{engine, surfaces, updater};
use blink_core::{BreakKind, Hold, Millis, ShortcutAction, State, Status, UpdateStatus};
use std::sync::{Mutex, TryLockError};
use tauri::{
    AppHandle, Manager, Wry,
    image::Image,
    menu::{IsMenuItem, Menu, MenuId, MenuItem, PredefinedMenuItem, Submenu},
    tray::TrayIconBuilder,
};

const TRAY_ID: &str = "blink";

pub struct Tray {
    menu: Menu<Wry>,
    status: MenuItem<Wry>,
    /// "Skip this break" and "Snooze this break", in the menu only while there is one to end.
    end: [MenuItem<Wry>; 2],
    lines: [PredefinedMenuItem<Wry>; 2],
    take_break: MenuItem<Wry>,
    /// "Pause" and its lengths. While paused, "Resume" is in its place.
    pause: Submenu<Wry>,
    resume: MenuItem<Wry>,
    settings: MenuItem<Wry>,
    /// "Restart to update to …", in the menu only while an update is ready to install.
    update: MenuItem<Wry>,
    quit: MenuItem<Wry>,
    /// What was last shown. Held for the whole of a refresh, so they never overlap.
    last: Mutex<Option<Shown>>,
}

/// What the icon and the menu show, to skip redundant updates.
#[derive(PartialEq)]
struct Shown {
    /// Whether the icon is there at all (`Settings::menu_bar_icon`).
    icon: bool,
    text: String,
    title: String,
    /// Paused by hand: "Resume" takes the place of "Pause" in the menu.
    paused: bool,
    /// The eye is closed: paused by hand, or by an excluded app that is open.
    eye_closed: bool,
    /// The size the icon is drawn at, in pixels (`icon_px`).
    icon_px: u32,
    /// Pausing is refused during a strict-mode break.
    can_pause: bool,
    /// Whether the skip and snooze items are in the menu.
    can_end: bool,
    /// A break asked for now would start.
    can_break: bool,
    /// The version that is ready to install.
    update: Option<String>,
}

impl Shown {
    /// What decides which items are in the menu (`Tray::items`).
    fn layout(&self) -> (bool, bool, bool) {
        (self.can_end, self.paused, self.update.is_some())
    }
}

impl Tray {
    /// The menu from top to bottom.
    fn items(&self, shown: &Shown) -> Vec<&dyn IsMenuItem<Wry>> {
        // Skip and snooze sit right under the status line, which says which break they end.
        let mut items: Vec<&dyn IsMenuItem<Wry>> = vec![&self.status];
        if shown.can_end {
            items.push(&self.end[0]);
            items.push(&self.end[1]);
        }
        items.push(&self.lines[0]);
        items.push(&self.take_break);
        items.push(if shown.paused {
            &self.resume
        } else {
            &self.pause
        });
        items.push(&self.lines[1]);
        items.push(&self.settings);
        if shown.update.is_some() {
            items.push(&self.update);
        }
        items.push(&self.quit);
        items
    }

    /// Makes the menu hold `items(shown)`: takes out what no longer belongs and puts in what is
    /// missing, leaving the rest where it is (the menu may be open).
    fn arrange(&self, shown: &Shown) -> tauri::Result<()> {
        let want = self.items(shown);
        // The items that stay, which are in the order of `want`.
        let mut have: Vec<MenuId> = Vec::new();
        for item in self.menu.items()? {
            if want.iter().any(|w| w.id() == item.id()) {
                have.push(item.id().clone());
            } else {
                self.menu.remove(&item)?;
            }
        }
        for (at, item) in want.iter().enumerate() {
            if have.get(at) != Some(item.id()) {
                self.menu.insert(*item, at)?;
                have.insert(at, item.id().clone());
            }
        }
        Ok(())
    }
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let item = |id: &str, text: &str, enabled: bool| {
        MenuItem::with_id(app, id, text, enabled, None::<&str>)
    };
    // ⌘, and ⌘Q are shown next to these on macOS, as in every Mac app's menu.
    let keyed = |id: &str, text: &str, mac_keys: &str| {
        let keys = cfg!(target_os = "macos").then_some(mac_keys);
        MenuItem::with_id(app, id, text, true, keys)
    };

    let pause = Submenu::with_id_and_items(
        app,
        "pause",
        "Pause",
        true,
        &[
            &item("pause-30", "For 30 minutes", true)?,
            &item("pause-60", "For 1 hour", true)?,
            &item("pause-tomorrow", "Until tomorrow", true)?,
        ],
    )?;
    // Empty until the first refresh, which puts in the items the moment calls for.
    let menu = Menu::new(app)?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Blink")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| on_menu(app, event.id().as_ref()));
    // A monochrome template icon on macOS (the menu bar tints it); the app's tile elsewhere.
    #[cfg(target_os = "macos")]
    {
        builder = builder.icon_templated(icon_image(false, icon_px())?);
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.icon(icon_image(false, icon_px())?);
    }
    builder.build(app)?;

    app.manage(Tray {
        menu,
        status: item("status", "Starting…", false)?,
        end: [
            item("skip", "Skip this break", true)?,
            item("snooze", "Snooze this break", true)?,
        ],
        lines: [
            PredefinedMenuItem::separator(app)?,
            PredefinedMenuItem::separator(app)?,
        ],
        take_break: item("break", "Take a break now", true)?,
        pause,
        resume: item("resume", "Resume", true)?,
        settings: keyed("settings", "Settings…", "CmdOrCtrl+,")?,
        update: item("update", "Restart to update", true)?,
        quit: keyed("quit", "Quit Blink", "CmdOrCtrl+Q")?,
        last: Mutex::new(None),
    });
    // Also puts the icon away again, before it is ever drawn, when it is turned off.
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
            // As the shortcut does: an eye break, or the break a warning announces.
            "break" => engine::command(&app, |s, now| ShortcutAction::TakeBreak.run(s, now)),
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
            // In the menu only while an update is ready.
            "update" => match updater::status(&app) {
                UpdateStatus::Ready { .. } => updater::install_and_restart(&app),
                _ => Ok(()),
            },
            "quit" => {
                crate::commands::quit_app(&app);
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
pub fn until_tomorrow_ms(app: &AppHandle) -> Millis {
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
/// `excluded_app`: the name of the excluded app that is open, while the state is `Excluded`.
fn describe(status: &Status, excluded_app: Option<&str>, now: Millis) -> (String, String) {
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
                Some(Hold::Fullscreen) => "Holding reminders: a fullscreen app is open",
                Some(Hold::Call) => "Holding reminders: the microphone is in use",
                Some(Hold::Tour) => "Holding reminders: the welcome tour is open",
                Some(Hold::OffHours | Hold::ExcludedApp) | None => "Holding reminders",
            }
            .into(),
            "On hold".into(),
        ),
        // The user's own list: say which app, so they know what to close.
        State::Excluded => (
            match excluded_app {
                Some(name) => format!("Paused while {name} is open"),
                None => "Paused while an excluded app is open".into(),
            },
            "Paused".into(),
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

/// The icon: an open eye, closed while paused. On macOS a template of 22 points at 2x
/// (design/menu-bar-icon.html), which the menu bar tints and draws pixel for pixel.
#[cfg(target_os = "macos")]
fn icon_image(paused: bool, _px: u32) -> tauri::Result<Image<'static>> {
    Image::from_bytes(if paused {
        include_bytes!("../icons/tray-template-paused.png")
    } else {
        include_bytes!("../icons/tray-template.png")
    })
}

/// The tray icons, drawn for each size (design/icon.html, `glyph`): open and closed.
#[cfg(not(target_os = "macos"))]
const TRAY_ICONS: [(u32, &[u8], &[u8]); 6] = {
    macro_rules! size {
        ($px:literal) => {
            (
                $px,
                include_bytes!(concat!("../icons/tray/open-", $px, ".png")),
                include_bytes!(concat!("../icons/tray/closed-", $px, ".png")),
            )
        };
    }
    [
        size!(16),
        size!(20),
        size!(24),
        size!(32),
        size!(40),
        size!(48),
    ]
};

/// The icon: the app's tile with an open eye, closed while paused, drawn for `px` (the smallest
/// drawing as large, or the largest). Windows draws an icon of another size resampled, roughly.
#[cfg(not(target_os = "macos"))]
fn icon_image(paused: bool, px: u32) -> tauri::Result<Image<'static>> {
    let (_, open, closed) = TRAY_ICONS
        .iter()
        .find(|(size, ..)| *size >= px)
        .unwrap_or(&TRAY_ICONS[TRAY_ICONS.len() - 1]);
    Image::from_bytes(if paused { closed } else { open })
}

/// The size the icon is drawn at, in pixels. Windows: the small icon size at the system's scale
/// (16 at 100 %, 24 at 150 %, 32 at 200 %), read again on every refresh. Linux's panels scale
/// what they are given, so they get a drawing large enough for a doubled panel. macOS: unused.
fn icon_px() -> u32 {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSMICON};
        match unsafe { GetSystemMetrics(SM_CXSMICON) } {
            px if px > 0 => px as u32,
            _ => 16,
        }
    }
    #[cfg(target_os = "linux")]
    {
        32
    }
    #[cfg(target_os = "macos")]
    {
        0
    }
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

/// Updates the icon and the menu. Cheap when nothing changed, so it runs on every tick.
pub fn refresh(app: &AppHandle) {
    let Some(tray) = app.try_state::<Tray>() else {
        return;
    };
    // One refresh at a time, each showing the state it reads once it has its turn, so an older
    // state is never put over a newer one. Never waited for: the changes below run on the main
    // thread, which may itself be asking for a refresh. The next tick shows what a refresh that
    // found another one at work would have.
    let mut last = match tray.last.try_lock() {
        Ok(last) => last,
        Err(TryLockError::Poisoned(err)) => err.into_inner(),
        Err(TryLockError::WouldBlock) => return,
    };
    let (status, excluded_app, icon, timer) = {
        let engine = engine::lock(app);
        let settings = engine.scheduler.settings();
        (
            engine.scheduler.status(),
            engine.excluded_app.clone(),
            settings.menu_bar_icon,
            settings.menu_bar_timer,
        )
    };
    let (text, mut title) = describe(&status, excluded_app.as_deref(), engine::now_ms());
    if !timer {
        title.clear();
    }
    let shown = Shown {
        icon,
        text,
        title,
        paused: status.state == State::Paused,
        eye_closed: matches!(status.state, State::Paused | State::Excluded),
        icon_px: icon_px(),
        // Only what the scheduler would accept: a strict-mode break can't be skipped, snoozed
        // or paused (its warning can), and a break that covers the screen is not started again.
        can_pause: status.can_pause(),
        can_end: status.can_end(),
        can_break: status.can_take_break(),
        update: match updater::status(app) {
            UpdateStatus::Ready { version, .. } => Some(version),
            _ => None,
        },
    };
    if last.as_ref() == Some(&shown) {
        return;
    }
    let before = last.take();
    let changed = |part: fn(&Shown) -> bool| before.as_ref().map(part) != Some(part(&shown));

    let _ = tray.status.set_text(&shown.text);
    let _ = tray.take_break.set_enabled(shown.can_break);
    let _ = tray.pause.set_enabled(shown.can_pause);
    if let Some(version) = &shown.update {
        let _ = tray
            .update
            .set_text(format!("Restart to update to {version}"));
    }
    let mut ok = true;
    if before.as_ref().map(Shown::layout) != Some(shown.layout())
        && let Err(err) = tray.arrange(&shown)
    {
        log::warn!("could not arrange the menu: {err}");
        ok = false;
    }
    if let Some(tray_icon) = app.tray_by_id(TRAY_ID) {
        if changed(|s| s.icon) {
            match tray_icon.set_visible(shown.icon) {
                // In the log, where a tester who can't find the icon will look.
                Ok(()) if shown.icon => log::info!("tray icon: shown"),
                Ok(()) => log::info!("tray icon: hidden; opening Blink again shows its settings"),
                Err(err) => {
                    log::warn!("could not show or hide the tray icon: {err}");
                    ok = false;
                }
            }
        }
        let _ = tray_icon.set_tooltip(Some(format!("Blink: {}", shown.text)));
        #[cfg(target_os = "macos")]
        {
            let _ = tray_icon.set_title(Some(&shown.title));
            // After the icon is shown: one that comes back is a new menu bar item, without the
            // label of the last.
            set_accessibility_label(&tray_icon, format!("Blink, {}", shown.text));
        }
        if before.as_ref().map(|s| (s.eye_closed, s.icon_px))
            != Some((shown.eye_closed, shown.icon_px))
        {
            match icon_image(shown.eye_closed, shown.icon_px) {
                #[cfg(target_os = "macos")]
                Ok(image) => {
                    let _ = tray_icon.set_icon_templated(Some(image));
                }
                #[cfg(not(target_os = "macos"))]
                Ok(image) => {
                    let _ = tray_icon.set_icon(Some(image));
                }
                Err(err) => log::warn!("tray icon: {err}"),
            }
        }
    }
    if ok {
        *last = Some(shown);
    } else {
        *last = before;
    }
}
