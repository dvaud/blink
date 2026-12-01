//! Settings, stats and the scheduler's timers as JSON files in the OS's app config and data
//! folders.

use blink_core::{Settings, Snapshot, Stats};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|d| d.join("settings.json"))
        .map_err(|e| e.to_string())
}

fn stats_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|d| d.join("stats.json"))
        .map_err(|e| e.to_string())
}

fn state_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|d| d.join("state.json"))
        .map_err(|e| e.to_string())
}

/// Returns the saved settings and whether this is the first run (no settings file yet).
pub fn load_settings(app: &AppHandle) -> (Settings, bool) {
    let Some(json) = settings_path(app)
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
    else {
        return (Settings::default(), true);
    };
    let settings = Settings::from_json(&json).unwrap_or_else(|err| {
        log::warn!("settings file is not valid JSON ({err}); using defaults");
        Settings::default()
    });
    (settings, false)
}

pub fn save_settings(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    write_atomic(&settings_path(app)?, &settings.to_json())
}

pub fn load_stats(app: &AppHandle) -> Stats {
    let Some(json) = stats_path(app)
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
    else {
        return Stats::default();
    };
    serde_json::from_str(&json).unwrap_or_else(|err| {
        log::warn!("stats file unreadable ({err}); starting fresh");
        Stats::default()
    })
}

pub fn save_stats(app: &AppHandle, stats: &Stats) -> Result<(), String> {
    let json = serde_json::to_string(stats).map_err(|e| e.to_string())?;
    write_atomic(&stats_path(app)?, &json)
}

/// The timers and pause as they were when the app last ran, if it left any.
pub fn load_state(app: &AppHandle) -> Option<Snapshot> {
    let json = std::fs::read_to_string(state_path(app).ok()?).ok()?;
    serde_json::from_str(&json)
        .inspect_err(|err| log::warn!("state file unreadable ({err}); starting fresh timers"))
        .ok()
}

pub fn save_state(app: &AppHandle, state: &Snapshot) -> Result<(), String> {
    let json = serde_json::to_string(state).map_err(|e| e.to_string())?;
    write_atomic(&state_path(app)?, &json)
}

/// Writes to a temporary file and renames it, so a crash never leaves a half-written file.
fn write_atomic(path: &Path, contents: &str) -> Result<(), String> {
    // One write at a time: the ticker and the dispatcher may save the same file.
    static WRITING: Mutex<()> = Mutex::new(());
    let _guard = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, contents).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}
