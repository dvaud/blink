//! Glue between the core scheduler and the app: the tick loop, commands, and turning core
//! events into windows, tray updates, stats and frontend events.

use crate::{persist, platform, surfaces, tray};
use blink_core::{CommandError, Event, Millis, Outcome, Scheduler, Signals, Stats};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

/// The event name the pages listen on.
pub const EVENT: &str = "blink://event";
const TICK: Duration = Duration::from_millis(500);
const SAVE_STATS_EVERY: Duration = Duration::from_secs(60);
const STATS_DAYS_KEPT: usize = 120;
/// Time for freshly created nudge overlays to load before they are told to play.
const NUDGE_LOAD_DELAY: Duration = Duration::from_millis(1500);

pub struct Engine {
    pub scheduler: Scheduler,
    pub stats: Stats,
    /// The latest signals, shown in the settings window to help test detection.
    pub signals: Signals,
    stats_dirty: bool,
}

pub struct Shared(Mutex<Engine>);

impl Shared {
    pub fn new(scheduler: Scheduler, stats: Stats) -> Self {
        Self(Mutex::new(Engine {
            scheduler,
            stats,
            signals: Signals::default(),
            stats_dirty: false,
        }))
    }
}

pub fn lock(app: &AppHandle) -> MutexGuard<'_, Engine> {
    app.state::<Shared>()
        .inner()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

impl Engine {
    fn absorb(&mut self, events: &[Event], active_ms: Millis) {
        let day = today();
        for event in events {
            self.stats.record(&day, event);
        }
        self.stats.add_active(&day, active_ms);
        self.stats_dirty |= !events.is_empty() || active_ms > 0;
    }

    /// Stats to write, if they changed since the last save.
    fn take_dirty_stats(&mut self) -> Option<Stats> {
        if !self.stats_dirty {
            return None;
        }
        self.stats_dirty = false;
        self.stats.prune(STATS_DAYS_KEPT);
        Some(self.stats.clone())
    }
}

/// Wall-clock milliseconds. Wall time (not a monotonic clock) is used so that a sleeping
/// computer shows up as a gap, and so every window animates from the same timestamps.
pub fn now_ms() -> Millis {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as Millis)
}

pub fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

/// Starts the scheduler loop on its own thread.
pub fn start(app: AppHandle) {
    std::thread::Builder::new()
        .name("blink-scheduler".into())
        .spawn(move || {
            let mut sampler = platform::Sampler::default();
            let mut last_save = Instant::now();
            loop {
                std::thread::sleep(TICK);
                let signals = sampler.sample();
                let events = {
                    let mut engine = lock(&app);
                    let out = engine.scheduler.tick(now_ms(), signals);
                    engine.signals = signals;
                    engine.absorb(&out.events, out.active_ms);
                    out.events
                };
                dispatch(&app, events);
                if last_save.elapsed() >= SAVE_STATS_EVERY {
                    save_stats(&app);
                    last_save = Instant::now();
                }
            }
        })
        .expect("failed to start the scheduler thread");
}

/// Runs a scheduler command (from the tray or a page) and dispatches what it produces.
pub fn command(
    app: &AppHandle,
    run: impl FnOnce(&mut Scheduler, Millis) -> Result<Vec<Event>, CommandError>,
) -> Result<(), String> {
    let events = {
        let mut engine = lock(app);
        let events = run(&mut engine.scheduler, now_ms()).map_err(|e| e.to_string())?;
        engine.absorb(&events, 0);
        events
    };
    dispatch(app, events);
    Ok(())
}

/// Opens and closes windows for each event, forwards it to the pages, and refreshes the tray.
pub fn dispatch(app: &AppHandle, events: Vec<Event>) {
    for event in events {
        match &event {
            Event::BlinkNudge { duration_ms, .. } => {
                if surfaces::ensure_nudges(app) {
                    // New overlays are still loading: replay the nudge once they can hear it.
                    let (app, duration_ms) = (app.clone(), *duration_ms);
                    std::thread::spawn(move || {
                        std::thread::sleep(NUDGE_LOAD_DELAY);
                        let _ = app.emit(
                            EVENT,
                            Event::BlinkNudge {
                                started_at: now_ms(),
                                duration_ms,
                            },
                        );
                    });
                    continue;
                }
            }
            Event::WarningStarted { .. } => {
                surfaces::open_toast(app);
                // Build the break screens now, hidden behind the warning, so the break starts
                // without a loading flash.
                surfaces::ensure_breaks(app);
            }
            Event::WarningEnded { outcome, .. } => {
                surfaces::close_toast_later(app, Duration::from_millis(400));
                if *outcome != Outcome::Started {
                    surfaces::close_breaks_later(app, Duration::ZERO);
                }
            }
            Event::BreakStarted { .. } => surfaces::ensure_breaks(app),
            Event::BreakEnded { .. } => {
                surfaces::close_breaks_later(app, Duration::from_millis(1500))
            }
            Event::Paused { .. } | Event::Resumed => {}
        }
        if let Err(err) = app.emit(EVENT, &event) {
            eprintln!("blink: could not emit event: {err}");
        }
    }
    tray::refresh(app);
}

pub fn save_stats(app: &AppHandle) {
    let stats = lock(app).take_dirty_stats();
    if let Some(stats) = stats
        && let Err(err) = persist::save_stats(app, &stats)
    {
        eprintln!("blink: could not save stats: {err}");
    }
}
