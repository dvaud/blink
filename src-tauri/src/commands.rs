//! Commands the pages call with `invoke`. Commands that can open windows are `async` so they run
//! off the main thread (creating a window from a synchronous command can deadlock on Windows).

use crate::{engine, persist, platform, surfaces, tray};
use blink_core::{BreakKind, CurrentPhase, DayStats, Settings, Status};
use serde::Serialize;
use tauri::{AppHandle, WebviewWindow};

type CmdResult<T = ()> = Result<T, String>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignalsView {
    idle_ms: u64,
    fullscreen: bool,
    in_call: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    status: Status,
    signals: SignalsView,
    today: DayStats,
    platform: &'static str,
}

#[tauri::command]
pub fn get_settings(app: AppHandle) -> Settings {
    engine::lock(&app).scheduler.settings().clone()
}

#[tauri::command]
pub async fn save_settings(app: AppHandle, settings: Settings) -> CmdResult<Settings> {
    settings.validate().map_err(|errors| {
        errors
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>()
            .join("; ")
    })?;
    let settings = settings.sanitized();
    persist::save_settings(&app, &settings)?;
    engine::lock(&app).scheduler.set_settings(settings.clone());
    tray::refresh(&app);
    apply_launch_at_login(&app, settings.launch_at_login)
        .map_err(|err| format!("Saved, but launch at login could not be changed: {err}"))?;
    Ok(settings)
}

fn apply_launch_at_login(app: &AppHandle, enabled: bool) -> Result<(), String> {
    use tauri_plugin_autostart::ManagerExt;
    let autolaunch = app.autolaunch();
    if autolaunch.is_enabled().ok() == Some(enabled) {
        return Ok(());
    }
    let result = if enabled {
        autolaunch.enable()
    } else {
        autolaunch.disable()
    };
    result.map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_overview(app: AppHandle) -> Overview {
    let engine = engine::lock(&app);
    let signals = engine.signals;
    Overview {
        status: engine.scheduler.status(),
        signals: SignalsView {
            idle_ms: signals.idle_ms,
            fullscreen: signals.fullscreen,
            in_call: signals.in_call,
        },
        today: engine.stats.day(&engine::today()),
        platform: std::env::consts::OS,
    }
}

#[tauri::command]
pub fn current_phase(app: AppHandle) -> Option<CurrentPhase> {
    engine::lock(&app).scheduler.current()
}

#[tauri::command]
pub async fn take_break(app: AppHandle, kind: BreakKind) -> CmdResult {
    engine::command(&app, |s, now| s.take_break(kind, now))
}

#[tauri::command]
pub async fn skip_break(app: AppHandle) -> CmdResult {
    engine::command(&app, |s, now| s.skip(now))
}

#[tauri::command]
pub async fn snooze_break(app: AppHandle) -> CmdResult {
    engine::command(&app, |s, now| s.snooze(now))
}

/// Pauses for `minutes`, or until resumed when `minutes` is null.
#[tauri::command]
pub async fn pause(app: AppHandle, minutes: Option<u32>) -> CmdResult {
    engine::command(&app, |s, now| {
        s.pause(now, minutes.map(|m| u64::from(m) * 60_000))
    })
}

#[tauri::command]
pub async fn resume(app: AppHandle) -> CmdResult {
    engine::command(&app, |s, _| Ok(s.resume()))
}

#[tauri::command]
pub async fn test_blink(app: AppHandle) -> CmdResult {
    engine::command(&app, |s, now| Ok(s.trigger_blink(now)))
}

/// Where the calling overlay window sits on the desktop.
#[tauri::command]
pub fn surface_info(app: AppHandle, window: WebviewWindow) -> Option<surfaces::SurfaceInfo> {
    surfaces::info(&app, window.label())
}

/// Called by an overlay page once its first frame is drawn, so it never appears blank.
#[tauri::command]
pub fn surface_show(window: WebviewWindow, focus: bool) {
    if focus {
        let _ = window.show();
        let _ = window.set_focus();
    } else {
        platform::show_without_focus(&window);
    }
}

#[tauri::command]
pub fn surface_hide(window: WebviewWindow) {
    let _ = window.hide();
}
