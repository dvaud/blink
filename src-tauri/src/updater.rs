//! Self-update. A background thread checks the release feed soon after start and every few
//! hours, downloads a newer version and verifies its signature. It installs when the user
//! chooses "Restart to update" (tray or settings), never in the middle of their work.
//!
//! The feed URL and the public key that release packages are checked against are in
//! `tauri.conf.json` (`plugins.updater`); `BLINK_UPDATE_URL` at build time points a build at
//! another feed. Only builds made by the release workflow update themselves (it sets
//! `BLINK_SELF_UPDATE` at build time): a test build from CI or a local build is not a published
//! version, and must neither look for updates nor be replaced by one.

use crate::{engine, tray};
use blink_core::{AppError, UpdateStatus};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Update, Updater, UpdaterExt};

/// The first check waits until startup is over.
const FIRST_CHECK: Duration = Duration::from_secs(60);
const CHECK_EVERY: Duration = Duration::from_secs(6 * 3600);
/// After a failed check (offline at login, say), try again sooner.
const RETRY_AFTER: Duration = Duration::from_secs(30 * 60);

pub struct Updates {
    status: Mutex<UpdateStatus>,
    /// A downloaded, verified update waiting for a restart.
    ready: Mutex<Option<(Update, Vec<u8>)>>,
    /// Wakes the background checker.
    wake: Mutex<Option<Sender<()>>>,
    checking: AtomicBool,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn updates(app: &AppHandle) -> &Updates {
    app.state::<Updates>().inner()
}

/// Whether this build updates itself: a released build for Windows or macOS.
pub fn supported() -> bool {
    cfg!(any(windows, target_os = "macos"))
        && !cfg!(debug_assertions)
        && option_env!("BLINK_SELF_UPDATE").is_some_and(|v| !v.trim().is_empty())
}

pub fn status(app: &AppHandle) -> UpdateStatus {
    app.try_state::<Updates>()
        .map_or(UpdateStatus::Unavailable, |u| lock(&u.status).clone())
}

fn set_status(app: &AppHandle, status: UpdateStatus) {
    *lock(&updates(app).status) = status;
    tray::refresh(app);
}

/// Puts the update state in the app and, where updates are supported, starts the checker.
pub fn start(app: &AppHandle) {
    app.manage(Updates {
        status: Mutex::new(if supported() {
            UpdateStatus::Idle
        } else {
            UpdateStatus::Unavailable
        }),
        ready: Mutex::new(None),
        wake: Mutex::new(None),
        checking: AtomicBool::new(false),
    });
    if !supported() {
        log::info!("self-update is off in this build");
        return;
    }
    let (wake, woken) = mpsc::channel();
    *lock(&updates(app).wake) = Some(wake);
    let app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("blink-update".into())
        .spawn(move || {
            let mut wait = FIRST_CHECK;
            loop {
                match woken.recv_timeout(wait) {
                    Ok(()) | Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => return,
                }
                wait = CHECK_EVERY;
                let auto = engine::lock(&app).scheduler.settings().auto_update;
                if !auto || lock(&updates(&app).ready).is_some() {
                    continue;
                }
                if tauri::async_runtime::block_on(check(&app)).is_err() {
                    wait = RETRY_AFTER;
                }
            }
        });
    if let Err(err) = spawned {
        log::error!("could not start the update checker: {err}");
    }
}

/// Checks now (automatic updates were just switched on).
pub fn wake(app: &AppHandle) {
    if let Some(wake) = lock(&updates(app).wake).as_ref() {
        let _ = wake.send(());
    }
}

/// Resets `Updates::checking` even if the check panics or its future is dropped/cancelled.
struct CheckingGuard<'a>(&'a AtomicBool);

impl Drop for CheckingGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// Checks the feed and downloads a newer version if there is one. Returns the resulting status.
/// A check already running, or an update already downloaded, is left alone.
pub async fn check(app: &AppHandle) -> Result<UpdateStatus, AppError> {
    if !supported() {
        return Err(AppError::update(
            "This build of Blink doesn't update itself.",
        ));
    }
    let state = updates(app);
    if lock(&state.ready).is_some() || state.checking.swap(true, Ordering::SeqCst) {
        return Ok(status(app));
    }
    let _checking = CheckingGuard(&state.checking);
    let result = check_and_download(app).await;
    drop(_checking);
    match result {
        Ok(()) => Ok(status(app)),
        Err(message) => {
            log::warn!("update check failed: {message}");
            set_status(
                app,
                UpdateStatus::Failed {
                    message: message.clone(),
                    checked_at: engine::now_ms(),
                },
            );
            Err(AppError::update(format!(
                "Couldn't check for updates: {message}"
            )))
        }
    }
}

fn updater(app: &AppHandle) -> Result<Updater, String> {
    let mut builder = app.updater_builder();
    if let Some(url) = option_env!("BLINK_UPDATE_URL").filter(|u| !u.trim().is_empty()) {
        let url = url
            .parse()
            .map_err(|err| format!("BLINK_UPDATE_URL: {err}"))?;
        builder = builder.endpoints(vec![url]).map_err(|e| e.to_string())?;
    }
    // On Windows the installer takes over and the app exits from inside `install`.
    let saver = app.clone();
    builder
        .on_before_exit(move || engine::save(&saver))
        .build()
        .map_err(|e| e.to_string())
}

async fn check_and_download(app: &AppHandle) -> Result<(), String> {
    set_status(app, UpdateStatus::Checking);
    let found = updater(app)?.check().await.map_err(|e| e.to_string())?;
    let Some(update) = found else {
        log::info!("Blink is up to date");
        set_status(
            app,
            UpdateStatus::UpToDate {
                checked_at: engine::now_ms(),
            },
        );
        return Ok(());
    };
    let version = update.version.clone();
    log::info!("update {version} available; downloading");
    set_status(
        app,
        UpdateStatus::Downloading {
            version: version.clone(),
            percent: None,
        },
    );
    let (mut received, mut shown) = (0u64, None);
    let bytes = update
        .download(
            |chunk, total| {
                received += chunk as u64;
                let Some(total) = total.filter(|t| *t > 0) else {
                    return;
                };
                let percent = (received.saturating_mul(100) / total).min(100) as u8;
                if shown != Some(percent) {
                    shown = Some(percent);
                    set_status(
                        app,
                        UpdateStatus::Downloading {
                            version: version.clone(),
                            percent: Some(percent),
                        },
                    );
                }
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())?;
    log::info!("update {version} downloaded and verified");
    let notes = update.body.clone().filter(|n| !n.trim().is_empty());
    *lock(&updates(app).ready) = Some((update, bytes));
    set_status(app, UpdateStatus::Ready { version, notes });
    Ok(())
}

/// Installs the downloaded update and restarts Blink with it. Returns only on failure.
pub fn install_and_restart(app: &AppHandle) -> Result<(), AppError> {
    let Some((update, bytes)) = lock(&updates(app).ready).take() else {
        return Err(AppError::update("No update has been downloaded yet."));
    };
    log::info!("installing update {}", update.version);
    engine::save(app);
    if let Err(err) = update.install(&bytes) {
        log::error!("could not install update {}: {err}", update.version);
        set_status(
            app,
            UpdateStatus::Failed {
                message: format!("installing {}: {err}", update.version),
                checked_at: engine::now_ms(),
            },
        );
        return Err(AppError::update(format!(
            "The update couldn't be installed: {err}"
        )));
    }
    // macOS: the new app is in place; start it. (Windows exits inside `install`.)
    app.request_restart();
    Ok(())
}
