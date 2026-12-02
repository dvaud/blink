//! Glue between the core scheduler and the app: the tick loop, commands, and turning core events
//! into windows, tray updates, stats and page events.
//!
//! Two threads do the work. The ticker samples the OS and advances the scheduler twice a second.
//! The dispatcher opens and closes windows and forwards events to the pages. Events are queued
//! while the engine lock is held, so the dispatcher sees them in exactly the order the scheduler
//! produced them, whether they came from a tick, the tray or a page, and no caller ever waits for
//! a window to open.

use crate::{persist, platform, surfaces, tray};
use blink_core::{
    AppError, CommandError, Event, Millis, Outcome, Scheduler, Signals, Stats, TickOutput,
};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

/// The event name the pages listen on.
pub const EVENT: &str = "blink://event";
const TICK: Duration = Duration::from_millis(500);
/// How often stats and timers are written to disk. A crash loses at most this much.
const SAVE_EVERY: Duration = Duration::from_secs(60);
const STATS_DAYS_KEPT: usize = 400;
/// Time for freshly created nudge overlays to load before they are told to play.
const NUDGE_LOAD_DELAY: Duration = Duration::from_millis(1500);
/// How long the break screens stay after a break, so their fade-out can finish.
const BREAK_OUTRO: Duration = Duration::from_millis(1500);
const TOAST_OUTRO: Duration = Duration::from_millis(400);

pub struct Engine {
    pub scheduler: Scheduler,
    pub stats: Stats,
    /// The latest signals, shown in the settings window to help test detection.
    pub signals: Signals,
    stats_dirty: bool,
    outbox: Sender<Event>,
}

pub struct Shared(Mutex<Engine>);

pub fn lock(app: &AppHandle) -> MutexGuard<'_, Engine> {
    app.state::<Shared>()
        .inner()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

impl Engine {
    /// Counts events and active time in today's stats and queues the events for the dispatcher.
    fn absorb(&mut self, out: TickOutput) {
        let TickOutput {
            events,
            active_ms,
            retracted_ms,
        } = out;
        if events.is_empty() && active_ms == 0 && retracted_ms == 0 {
            return;
        }
        let day = today();
        self.stats.add_active(&day, active_ms);
        self.stats.retract_active(&day, retracted_ms);
        self.stats_dirty = true;
        for event in events {
            self.stats.record(&day, &event);
            // The receiver lives as long as the app; a send can only fail while it exits.
            let _ = self.outbox.send(event);
        }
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

const DATE: &str = "%Y-%m-%d";

pub fn today() -> String {
    chrono::Local::now().format(DATE).to_string()
}

/// The last `days` local dates, oldest first, ending today.
pub fn recent_days(days: u64) -> Vec<String> {
    let today = chrono::Local::now().date_naive();
    (0..days)
        .rev()
        .filter_map(|ago| today.checked_sub_days(chrono::Days::new(ago)))
        .map(|day| day.format(DATE).to_string())
        .collect()
}

/// Puts the engine in the app state and starts the ticker and dispatcher threads.
pub fn start(app: &AppHandle, scheduler: Scheduler, stats: Stats) {
    let (outbox, inbox) = mpsc::channel();
    app.manage(Shared(Mutex::new(Engine {
        scheduler,
        stats,
        signals: Signals::default(),
        stats_dirty: false,
        outbox,
    })));
    spawn("blink-dispatch", {
        let app = app.clone();
        move || run_dispatcher(&app, inbox)
    });
    spawn("blink-tick", {
        let app = app.clone();
        move || run_ticker(&app)
    });
}

fn spawn(name: &str, f: impl FnOnce() + Send + 'static) {
    std::thread::Builder::new()
        .name(name.into())
        .spawn(f)
        .unwrap_or_else(|err| panic!("failed to start the {name} thread: {err}"));
}

fn run_ticker(app: &AppHandle) {
    let mut sampler = platform::Sampler::default();
    let mut last_save = Instant::now();
    loop {
        std::thread::sleep(TICK);
        let signals = sampler.sample();
        {
            let mut engine = lock(app);
            let out = engine.scheduler.tick(now_ms(), signals);
            engine.signals = signals;
            engine.absorb(out);
        }
        // Countdowns in the tray change without events.
        tray::refresh(app);
        if last_save.elapsed() >= SAVE_EVERY {
            save(app);
            last_save = Instant::now();
        }
    }
}

fn run_dispatcher(app: &AppHandle, inbox: Receiver<Event>) {
    while let Ok(event) = inbox.recv() {
        dispatch(app, event);
        while let Ok(event) = inbox.try_recv() {
            dispatch(app, event);
        }
        tray::refresh(app);
    }
}

/// Runs a scheduler command (from the tray or a page). Its events are dispatched in order with
/// the ticker's, on the dispatcher thread.
pub fn command(
    app: &AppHandle,
    run: impl FnOnce(&mut Scheduler, Millis) -> Result<Vec<Event>, CommandError>,
) -> Result<(), AppError> {
    let mut engine = lock(app);
    let events = run(&mut engine.scheduler, now_ms())?;
    engine.absorb(TickOutput {
        events,
        ..TickOutput::default()
    });
    Ok(())
}

/// Opens and closes windows for one event and forwards it to the pages.
fn dispatch(app: &AppHandle, event: Event) {
    log::debug!("event: {event:?}");
    match &event {
        Event::BlinkNudge {
            duration_ms,
            minimal,
            ..
        } => {
            if surfaces::ensure_nudges(app) {
                // New overlays are still loading: replay the nudge once they can hear it.
                let (app, duration_ms, minimal) = (app.clone(), *duration_ms, *minimal);
                std::thread::spawn(move || {
                    std::thread::sleep(NUDGE_LOAD_DELAY);
                    emit(
                        &app,
                        &Event::BlinkNudge {
                            started_at: now_ms(),
                            duration_ms,
                            minimal,
                        },
                    );
                });
                return;
            }
        }
        Event::WarningStarted { .. } => {
            // The nudge overlays draw the warning's light. Ones created here ask for the
            // running warning as soon as they have loaded.
            surfaces::ensure_nudges(app);
            surfaces::open_toast(app);
            // Build the break screens now, hidden behind the warning, so the break starts
            // without a loading flash.
            surfaces::ensure_breaks(app);
        }
        Event::WarningEnded { outcome, .. } => {
            surfaces::close_toast_later(app, TOAST_OUTRO);
            if *outcome != Outcome::Started {
                surfaces::close_breaks_later(app, Duration::ZERO);
            }
        }
        Event::BreakStarted { minimal: true, .. } => {
            // A minimal break is drawn by the nudge overlays, which stay click-through: no
            // break screens. Break screens built for a warning that was withdrawn go now.
            // Overlays created here ask for the running break as soon as they have loaded.
            surfaces::close_breaks(app);
            surfaces::ensure_nudges(app);
        }
        Event::BreakStarted { .. } => surfaces::ensure_breaks(app),
        Event::BreakEnded { .. } => surfaces::close_breaks_later(app, BREAK_OUTRO),
        // A pause must not be lost to a crash or a forced shutdown.
        Event::Paused { .. } | Event::Resumed => save_state(app),
    }
    emit(app, &event);
}

fn emit(app: &AppHandle, event: &Event) {
    if let Err(err) = app.emit(EVENT, event) {
        log::error!("could not emit {event:?}: {err}");
    }
}

/// Writes the stats (if they changed) and the timers to disk.
pub fn save(app: &AppHandle) {
    let stats = lock(app).take_dirty_stats();
    if let Some(stats) = stats
        && let Err(err) = persist::save_stats(app, &stats)
    {
        log::error!("could not save stats: {err}");
    }
    save_state(app);
}

/// Writes the timers and a pause to disk, so a restart continues where this run stopped.
fn save_state(app: &AppHandle) {
    let state = lock(app).scheduler.snapshot(now_ms());
    if let Err(err) = persist::save_state(app, &state) {
        log::error!("could not save the timers: {err}");
    }
}
