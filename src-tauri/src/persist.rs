//! Settings and stats as JSON files in the OS's app config and data folders.

use blink_core::{Settings, Stats};
use std::path::{Path, PathBuf};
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

/// Returns the saved settings and whether this is the first run (no settings file yet).
pub fn load_settings(app: &AppHandle) -> (Settings, bool) {
    let Some(json) = settings_path(app)
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
    else {
        return (Settings::default(), true);
    };
    let settings = Settings::from_json(&json).unwrap_or_else(|err| {
        eprintln!("blink: settings file unreadable ({err}); using defaults");
        Settings::default()
    });
    (settings, false)
}

pub fn save_settings(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    write_atomic(&settings_path(app)?, &settings.to_json())
}

pub fn load_stats(app: &AppHandle) -> Stats {
    stats_path(app)
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|json| serde_json::from_str(&json).ok())
        .unwrap_or_default()
}

pub fn save_stats(app: &AppHandle, stats: &Stats) -> Result<(), String> {
    let json = serde_json::to_string(stats).map_err(|e| e.to_string())?;
    write_atomic(&stats_path(app)?, &json)
}

/// Writes to a temporary file and renames it, so a crash never leaves a half-written file.
fn write_atomic(path: &Path, contents: &str) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, contents).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}
