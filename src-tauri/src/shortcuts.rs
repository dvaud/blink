//! Global keyboard shortcuts: registered with the OS from the settings, so they work in any app.
//! What each shortcut does is decided in `blink_core::shortcuts`.

use crate::engine;
use blink_core::{SettingsError, ShortcutAction, Shortcuts};
use std::collections::HashMap;
use std::str::FromStr;
use std::sync::{Mutex, MutexGuard};
use tauri::{AppHandle, Manager, Wry, plugin::TauriPlugin};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutEvent, ShortcutState};

#[derive(Default)]
pub struct Registered {
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    /// Registered shortcut ids and what they do.
    actions: HashMap<u32, ShortcutAction>,
    /// Shortcuts that are set but couldn't be registered.
    problems: Vec<SettingsError>,
    /// The settings window is recording a shortcut, so none are registered.
    recording: bool,
}

fn state(app: &AppHandle) -> MutexGuard<'_, Inner> {
    app.state::<Registered>()
        .inner()
        .inner
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

pub fn plugin() -> TauriPlugin<Wry> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(on_shortcut)
        .build()
}

fn on_shortcut(app: &AppHandle, shortcut: &Shortcut, event: ShortcutEvent) {
    if event.state != ShortcutState::Pressed {
        return;
    }
    let Some(action) = state(app).actions.get(&shortcut.id()).copied() else {
        return;
    };
    let app = app.clone();
    // Off the event-loop thread: the action may open windows.
    std::thread::spawn(move || {
        log::info!("shortcut: {}", action.label());
        if let Err(err) = engine::command(&app, |s, now| action.run(s, now)) {
            log::info!("shortcut for {} did nothing: {err}", action.label());
        }
    });
}

/// One at a time: a save and the end of a recording may both re-register.
static APPLYING: Mutex<()> = Mutex::new(());

/// Registers `shortcuts` in place of the ones registered before, and returns those that couldn't
/// be registered (usually because another app holds them). Must not run on the main thread.
pub fn apply(app: &AppHandle, shortcuts: &Shortcuts) -> Vec<SettingsError> {
    let _guard = APPLYING.lock().unwrap_or_else(|e| e.into_inner());
    apply_locked(app, shortcuts)
}

fn apply_locked(app: &AppHandle, shortcuts: &Shortcuts) -> Vec<SettingsError> {
    let manager = app.global_shortcut();
    if let Err(err) = manager.unregister_all() {
        log::warn!("could not unregister the shortcuts: {err}");
    }
    {
        let mut inner = state(app);
        if inner.recording {
            // Registered again when the recording ends.
            inner.actions.clear();
            return Vec::new();
        }
    }
    let mut actions = HashMap::new();
    let mut problems = Vec::new();
    for (action, accelerator) in shortcuts.bindings() {
        let text = accelerator.to_string();
        let registered = Shortcut::from_str(&text)
            .map_err(|err| err.to_string())
            .and_then(|shortcut| {
                manager
                    .register(shortcut)
                    .map(|()| shortcut)
                    .map_err(|err| err.to_string())
            });
        match registered {
            Ok(shortcut) => {
                actions.insert(shortcut.id(), action);
            }
            Err(err) => {
                log::warn!("shortcut {text} for {}: {err}", action.label());
                problems.push(SettingsError {
                    field: action.field(),
                    message: "can't be used: another app or the system may have it".into(),
                });
            }
        }
    }
    log::info!(
        "{} global shortcuts registered, {} unavailable",
        actions.len(),
        problems.len()
    );
    let mut inner = state(app);
    inner.actions = actions;
    inner.problems = problems.clone();
    problems
}

/// Shortcuts that are set but not registered, for the settings window.
pub fn problems(app: &AppHandle) -> Vec<SettingsError> {
    state(app).problems.clone()
}

/// While the settings window records a shortcut, every shortcut is unregistered, so pressing one
/// reaches the window instead of starting a break.
pub fn set_recording(app: &AppHandle, recording: bool) {
    // Acquire `APPLYING` before reading the scheduler's shortcuts so a pending
    // `record_shortcut(false)` cannot overwrite newly saved shortcuts with stale ones.
    let _guard = APPLYING.lock().unwrap_or_else(|e| e.into_inner());
    {
        let mut inner = state(app);
        if inner.recording == recording {
            return;
        }
        inner.recording = recording;
    }
    let shortcuts = engine::lock(app).scheduler.settings().shortcuts.clone();
    apply_locked(app, &shortcuts);
}
