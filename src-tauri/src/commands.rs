//! Commands the pages call with `invoke`. Failures reject with a [`blink_core::AppError`], so
//! pages can tell errors apart by `code`.
//!
//! Commands that touch files or the OS are `async`, which runs them off the main thread.

use crate::{engine, persist, platform, shortcuts, surfaces, tray, updater};
use blink_core::{
    AppError, BreakKind, CurrentPhase, DesktopApp, HistoryDay, Overview, Settings, SurfaceInfo,
    TourCue, TourEffect, UpdateStatus,
};
use tauri::{AppHandle, Manager, WebviewWindow};

type CmdResult<T = ()> = Result<T, AppError>;

#[tauri::command]
pub fn get_settings(app: AppHandle) -> Settings {
    engine::lock(&app).scheduler.settings().clone()
}

/// Validates, applies and saves the settings, and returns them as saved. The OS-level changes
/// come first: if a shortcut can't be registered or launch at login can't be changed, nothing
/// is saved and the previous shortcuts stay.
#[tauri::command]
pub async fn save_settings(app: AppHandle, settings: Settings) -> CmdResult<Settings> {
    settings.validate().map_err(AppError::invalid_settings)?;
    let settings = settings.sanitized();
    // Serialize concurrent saves so OS-level changes, disk writes and scheduler updates stay in
    // lockstep. (There are no `.await` points while `_guard` is held.)
    static SAVING: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = SAVING.lock().unwrap_or_else(|e| e.into_inner());
    let previous = engine::lock(&app).scheduler.settings().clone();

    let shortcuts_changed = settings.shortcuts != previous.shortcuts;
    if shortcuts_changed {
        // A new shortcut ends its recording. While recording none are registered, so trying the
        // new ones then would accept a shortcut another app holds.
        shortcuts::set_recording(&app, false);
        let problems = shortcuts::apply(&app, &settings.shortcuts);
        if !problems.is_empty() {
            shortcuts::apply(&app, &previous.shortcuts);
            return Err(AppError::invalid_settings(problems));
        }
    } else if !shortcuts::problems(&app).is_empty() {
        // Try again the ones another app held earlier; they stay listed if it still does.
        shortcuts::apply(&app, &settings.shortcuts);
    }
    let undo_shortcuts = || {
        if shortcuts_changed {
            shortcuts::apply(&app, &previous.shortcuts);
        }
    };
    let launch_changed = settings.launch_at_login != previous.launch_at_login;
    if let Err(err) = apply_launch_at_login(&app, settings.launch_at_login) {
        log::error!("launch at login: {err}");
        undo_shortcuts();
        return Err(AppError::system(format!(
            "Launch at login could not be changed ({err}), so nothing was saved."
        )));
    }
    if let Err(err) = persist::save_settings(&app, &settings) {
        log::error!("could not save settings: {err}");
        undo_shortcuts();
        if launch_changed
            && let Err(rollback_err) = apply_launch_at_login(&app, previous.launch_at_login)
        {
            log::warn!("could not roll back launch at login: {rollback_err}");
        }
        return Err(AppError::storage(format!(
            "Settings could not be saved: {err}"
        )));
    }
    engine::lock(&app).scheduler.set_settings(settings.clone());
    tray::refresh(&app);
    if settings.auto_update && !previous.auto_update {
        updater::wake(&app);
    }
    log::info!("settings saved");
    if settings.work_hours != previous.work_hours {
        log::info!("work hours: {}", settings.work_hours.describe());
    }
    if settings.excluded_apps != previous.excluded_apps {
        log::info!("excluded apps: {}", describe_excluded(&settings));
    }
    Ok(settings)
}

/// The excluded apps for the log, with the ids they are recognised by: "Keynote
/// (com.apple.iWork.Keynote), VLC (vlc.exe)", or "none".
pub fn describe_excluded(settings: &Settings) -> String {
    if settings.excluded_apps.is_empty() {
        return "none".into();
    }
    let apps: Vec<String> = settings
        .excluded_apps
        .iter()
        .map(|app| format!("{} ({})", app.name, app.id))
        .collect();
    apps.join(", ")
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

/// Days in the settings window's history chart.
const HISTORY_DAYS: u64 = 7;

#[tauri::command]
pub fn get_overview(app: AppHandle) -> Overview {
    let engine = engine::lock(&app);
    Overview {
        status: engine.scheduler.status(),
        signals: engine.signals,
        fullscreen_elsewhere: engine.fullscreen_elsewhere,
        excluded_app: engine.excluded_app.clone(),
        history: engine.stats.history(engine::recent_days(HISTORY_DAYS, 0)),
        first_day: engine.stats.first_day().map(String::from),
        platform: std::env::consts::OS,
        version: app.package_info().version.to_string(),
        shortcut_problems: shortcuts::problems(&app),
        update: updater::status(&app),
        welcome: app.state::<surfaces::Welcome>().get(),
    }
}

/// An earlier week of the history chart: the seven days `weeks_back` weeks before the last
/// seven, oldest first. The overview has the last seven themselves.
#[tauri::command]
pub fn get_history(app: AppHandle, weeks_back: u32) -> Vec<HistoryDay> {
    let before = u64::from(weeks_back) * HISTORY_DAYS;
    engine::lock(&app)
        .stats
        .history(engine::recent_days(HISTORY_DAYS, before))
}

/// The apps open now, for "Pause while these apps are open" in the settings window to choose from.
#[tauri::command]
pub async fn open_apps() -> Vec<DesktopApp> {
    platform::open_apps()
}

/// The warning or break in progress, as the calling window's display shows it: a window that
/// loads late gets the answer the event would have given it (`engine::emit`).
#[tauri::command]
pub fn current_phase(app: AppHandle, window: WebviewWindow) -> Option<CurrentPhase> {
    let current = engine::lock(&app).scheduler.current()?;
    current.on(surfaces::form(&app, window.label()))
}

#[tauri::command]
pub async fn take_break(app: AppHandle, kind: BreakKind) -> CmdResult {
    engine::command(&app, |s, now| s.take_break(kind, now))
}

#[tauri::command]
pub async fn skip_break(app: AppHandle, window: WebviewWindow) -> CmdResult {
    surfaces::clicked(&window);
    engine::command(&app, |s, now| s.skip(now))
}

#[tauri::command]
pub async fn snooze_break(app: AppHandle, window: WebviewWindow) -> CmdResult {
    surfaces::clicked(&window);
    engine::command(&app, |s, now| s.snooze(now))
}

/// Pauses for `minutes`, or until resumed when `minutes` is null.
#[tauri::command]
pub async fn pause(app: AppHandle, minutes: Option<u32>) -> CmdResult {
    engine::command(&app, |s, now| {
        s.pause(now, minutes.map(|m| u64::from(m) * 60_000))
    })
}

/// Pauses until tomorrow, as the tray's "Until tomorrow" does.
#[tauri::command]
pub async fn pause_until_tomorrow(app: AppHandle) -> CmdResult {
    // Before the command takes the engine's lock, which this needs too.
    let ms = tray::until_tomorrow_ms(&app);
    engine::command(&app, move |s, now| s.pause(now, Some(ms)))
}

#[tauri::command]
pub async fn resume(app: AppHandle) -> CmdResult {
    engine::command(&app, |s, _| Ok(s.resume()))
}

#[tauri::command]
pub async fn test_blink(app: AppHandle) -> CmdResult {
    engine::command(&app, |s, now| Ok(s.trigger_blink(now)))
}

/// Plays a fullscreen onboarding tour effect (`intro` or `outro`) on the light overlays.
#[tauri::command]
pub async fn play_tour_effect(app: AppHandle, effect: TourEffect) {
    surfaces::emit_tour_effect(&app, effect);
}

/// The primary light overlay says how the `intro` effect is getting on; the settings window
/// shows the tour's first page while the lids are closed.
#[tauri::command]
pub fn tour_cue(app: AppHandle, cue: TourCue) {
    surfaces::send_tour_cue(&app, cue);
}

/// The settings window shows the welcome tour (`true`) or no longer does (`false`). Reminders
/// that would start by themselves wait meanwhile, and their intervals start afresh after it;
/// `test_blink`, `take_break` and `play_tour_effect` still work.
#[tauri::command]
pub fn set_tour_open(app: AppHandle, open: bool) {
    surfaces::set_tour_open(&app, open);
}

/// The settings window shows the welcome tour as one surface (`true`) or has its ordinary title
/// bar back (`false`). macOS only; nothing changes elsewhere.
#[tauri::command]
pub fn set_tour_chrome(window: WebviewWindow, seamless: bool) {
    platform::set_seamless_title_bar(&window, seamless);
}

/// Where the calling overlay window sits on the desktop, and whether its display leads the
/// reminder that started last.
#[tauri::command]
pub fn surface_info(app: AppHandle, window: WebviewWindow) -> Option<SurfaceInfo> {
    surfaces::info(&app, window.label())
}

/// Called by an overlay page once its first frame is drawn, so it never appears blank.
#[tauri::command]
pub fn surface_show(window: WebviewWindow, focus: bool) {
    surfaces::show(&window, focus);
}

/// Called by a long break's page with its first frame: the break's light is on the screen, but
/// the screen is still the user's for a few seconds, so nothing is taken from the app in front.
#[tauri::command]
pub fn surface_show_open(window: WebviewWindow) {
    surfaces::show_open(&window);
}

/// Called by that page when its count comes in: the break takes the screen.
#[tauri::command]
pub fn surface_take(window: WebviewWindow, focus: bool) {
    surfaces::take(&window, focus);
}

#[tauri::command]
pub fn surface_hide(window: WebviewWindow) {
    platform::hide(&window);
}

/// Called by a light overlay's page when it has loaded and is listening, and in answer to a
/// ping: the engine builds new overlays when one stays silent.
#[tauri::command]
pub fn surface_alive(app: AppHandle, window: WebviewWindow) {
    surfaces::mark_alive(&app, window.label());
}

/// The settings window is recording a shortcut (`true`) or done (`false`). Shortcuts are off in
/// between, so the keys reach the window.
#[tauri::command]
pub async fn record_shortcut(app: AppHandle, active: bool) {
    shortcuts::set_recording(&app, active);
}

/// Checks for an update now and downloads it if there is one.
#[tauri::command]
pub async fn check_for_updates(app: AppHandle) -> CmdResult<UpdateStatus> {
    updater::check(&app).await
}

/// Installs the downloaded update and restarts Blink.
#[tauri::command]
pub async fn install_update(app: AppHandle) -> CmdResult {
    updater::install_and_restart(&app)
}

/// Quits Blink, as "Quit Blink" in the tray menu does. The settings window offers it while the
/// tray icon is turned off: on Windows nothing else could.
#[tauri::command]
pub async fn quit(app: AppHandle) {
    quit_app(&app);
}

pub fn quit_app(app: &AppHandle) {
    log::info!("quitting");
    engine::save(app);
    app.exit(0);
}
