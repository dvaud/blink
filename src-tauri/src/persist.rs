//! Settings, stats and the scheduler's timers as JSON files in the OS's app config and data
//! folders.

use blink_core::{Settings, Snapshot, Stats};
use std::io::ErrorKind::{InvalidData, NotFound};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;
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

/// Files that are there but could not be read (locked by a backup or a virus scan, no permission)
/// or, when damaged, not copied. What they hold is not known, so the first save moves them aside
/// (`write_atomic`) and never writes over them.
static UNREAD: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

fn unread() -> MutexGuard<'static, Vec<PathBuf>> {
    UNREAD.lock().unwrap_or_else(PoisonError::into_inner)
}

fn backup_of(path: &Path) -> PathBuf {
    path.with_extension("json.bak")
}

/// Reads a file, trying again for a moment when it is there but can't be read: just after login
/// another program may have it open.
fn read(path: &Path) -> std::io::Result<String> {
    let mut tries = 5;
    loop {
        let result = std::fs::read_to_string(path);
        tries -= 1;
        match &result {
            Err(err) if tries > 0 && !matches!(err.kind(), NotFound | InvalidData) => {
                std::thread::sleep(Duration::from_millis(100));
            }
            _ => return result,
        }
    }
}

/// Keeps a copy of a damaged file next to it (`settings.json.bak`), because the next save writes
/// over the original.
fn back_up_damaged(path: &Path, reason: &dyn std::fmt::Display) {
    let backup = backup_of(path);
    match std::fs::copy(path, &backup) {
        Ok(_) => log::warn!(
            "{} is damaged ({reason}); kept a copy as {}",
            path.display(),
            backup.display()
        ),
        Err(err) => {
            log::warn!(
                "{} is damaged ({reason}) and could not be backed up ({err})",
                path.display()
            );
            unread().push(path.to_owned());
        }
    }
}

/// Returns the saved settings and whether this is the first run (no settings file yet).
/// Any other read error returns `first_run = false`, so it never overwrites an existing
/// `settings.json` with defaults; a damaged file is backed up before anything can.
pub fn load_settings(app: &AppHandle) -> (Settings, bool) {
    let path = match settings_path(app) {
        Ok(path) => path,
        Err(err) => {
            log::error!("could not locate settings file ({err}); using defaults");
            return (Settings::default(), false);
        }
    };
    let json = match read(&path) {
        Ok(json) => json,
        Err(err) if err.kind() == NotFound => return (Settings::default(), true),
        // Not text at all (`read_to_string` found bytes that aren't UTF-8).
        Err(err) if err.kind() == InvalidData => {
            back_up_damaged(&path, &err);
            return (Settings::default(), false);
        }
        Err(err) => {
            log::error!("could not read settings file ({err}); using defaults");
            unread().push(path);
            return (Settings::default(), false);
        }
    };
    let settings = Settings::from_json(&json).unwrap_or_else(|err| {
        back_up_damaged(&path, &err);
        Settings::default()
    });
    (settings, false)
}

pub fn save_settings(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    write_atomic(&settings_path(app)?, &settings.to_json())
}

pub fn load_stats(app: &AppHandle) -> Stats {
    let Ok(path) = stats_path(app) else {
        return Stats::default();
    };
    let json = match read(&path) {
        Ok(json) => json,
        Err(err) => {
            if err.kind() == InvalidData {
                back_up_damaged(&path, &err);
            } else if err.kind() != NotFound {
                log::error!("could not read stats file ({err}); starting fresh");
                unread().push(path);
            }
            return Stats::default();
        }
    };
    serde_json::from_str(&json).unwrap_or_else(|err| {
        back_up_damaged(&path, &err);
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

/// Writes to a temporary file, flushes it to disk, and renames it, so a crash never leaves a
/// half-written file.
fn write_atomic(path: &Path, contents: &str) -> Result<(), String> {
    use std::io::Write;
    // One write at a time: the ticker and the dispatcher may save the same file.
    static WRITING: Mutex<()> = Mutex::new(());
    let _guard = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    {
        let mut file = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
        file.write_all(contents.as_bytes())
            .map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
    }
    let mut unread = unread();
    if let Some(at) = unread.iter().position(|p| p == path) {
        // If it still can't be touched, neither is it written over: the next save tries again.
        let backup = backup_of(path);
        match std::fs::rename(path, &backup) {
            Ok(()) => log::warn!(
                "kept the file that could not be read as {}",
                backup.display()
            ),
            Err(err) if err.kind() == NotFound => {} // gone meanwhile
            Err(err) => return Err(format!("the old file could not be moved aside ({err})")),
        }
        unread.swap_remove(at);
    }
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}
