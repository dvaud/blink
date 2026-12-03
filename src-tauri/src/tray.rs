//! The tray (Windows) / menu bar (macOS) icon and menu. On macOS the time to the next break is
//! also shown as text next to the icon.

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
    status: MenuItem<Wry>,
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
    paused: bool,
    update: Option<(String, bool)>,
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let item = |id: &str, text: &str, enabled: bool| {
        MenuItem::with_id(app, id, text, enabled, None::<&str>)
    };
    let separator = || PredefinedMenuItem::separator(app);

    let status = item("status", "Starting…", false)?;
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
            &item("settings", "Settings…", true)?,
        ],
    )?;
    if let Some(update) = &update {
        menu.append(update)?;
    }
    menu.append(&item("quit", "Quit Blink", true)?)?;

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
        status,
        pause,
        resume,
        update,
        last: Mutex::new(None),
    });
    refresh(app);
    Ok(())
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
            "pause-tomorrow" => pause(Some(until_tomorrow_ms())),
            "resume" => engine::command(&app, |s, _| Ok(s.resume())),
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
            _ => Ok(()),
        };
        if let Err(err) = result {
            log::warn!("tray {id}: {err}");
        }
    });
}

fn until_tomorrow_ms() -> Millis {
    let now = chrono::Local::now();
    now.date_naive()
        .succ_opt()
        .and_then(|day| day.and_hms_opt(0, 0, 0))
        .and_then(|midnight| midnight.and_local_timezone(chrono::Local).earliest())
        .map_or(8 * 3_600_000, |midnight| {
            (midnight - now).num_milliseconds().max(0) as Millis
        })
}

/// "12 min" above a minute, "45 s" below.
fn short_duration(ms: Millis) -> String {
    let secs = ms.div_ceil(1000);
    if secs >= 60 {
        format!("{} min", secs.div_ceil(60))
    } else {
        format!("{secs} s")
    }
}

fn break_name(kind: BreakKind) -> &'static str {
    match kind {
        BreakKind::Short => "Eye break",
        BreakKind::Long => "Long break",
    }
}

/// The menu status line and the compact macOS menu bar title.
fn describe(status: &Status, now: Millis) -> (String, String) {
    match status.state {
        State::Working => match status.next_break {
            Some(next) => {
                let left = short_duration(next.in_ms);
                (format!("{} in {left}", break_name(next.kind)), left)
            }
            None => ("Breaks are off".into(), String::new()),
        },
        State::Idle => ("Paused while you're away".into(), String::new()),
        // Say what holds them: reminders that silently never come look like a broken app.
        State::Busy => (
            match status.held_by {
                Some(Hold::Fullscreen) => "Holding reminders: a fullscreen app is in front",
                Some(Hold::Call) => "Holding reminders: the microphone is in use",
                None => "Holding reminders",
            }
            .into(),
            "On hold".into(),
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

/// Updates the menu and icon text. Cheap when nothing changed, so it runs on every tick.
pub fn refresh(app: &AppHandle) {
    let Some(tray) = app.try_state::<Tray>() else {
        return;
    };
    let status = engine::lock(app).scheduler.status();
    let (text, title) = describe(&status, engine::now_ms());
    let paused = status.state == State::Paused;
    let update = tray
        .update
        .as_ref()
        .map(|_| describe_update(&updater::status(app)));
    let shown = Shown {
        text: text.clone(),
        paused,
        update: update.clone(),
    };

    let mut last = tray.last.lock().unwrap_or_else(|e| e.into_inner());
    if last.as_ref() == Some(&shown) {
        return;
    }
    *last = Some(shown);
    drop(last);

    let _ = tray.status.set_text(&text);
    for item in &tray.pause {
        let _ = item.set_enabled(!paused);
    }
    let _ = tray.resume.set_enabled(paused);
    if let (Some(item), Some((label, enabled))) = (&tray.update, update) {
        let _ = item.set_text(label);
        let _ = item.set_enabled(enabled);
    }
    if let Some(icon) = app.tray_by_id(TRAY_ID) {
        let _ = icon.set_tooltip(Some(format!("Blink: {text}")));
        #[cfg(target_os = "macos")]
        let _ = icon.set_title(Some(title));
    }
    #[cfg(not(target_os = "macos"))]
    let _ = title;
}
