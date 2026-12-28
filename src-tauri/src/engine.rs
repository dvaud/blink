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
    AppError, BreakKind, CommandError, Event, Form, Fullscreen, Hold, Millis, Outcome, PhaseKind,
    Rect, RemindPolicy, ReminderStyle, Scheduler, Signals, State, Stats, Status, TickOutput,
    layout,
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
/// How long a nudge overlay may take to answer a ping. Its page only has to call back, so one
/// that takes this long is dead or stuck.
const OVERLAY_ANSWER: Duration = Duration::from_secs(4);
/// How long freshly created nudge overlays may take to load.
const OVERLAY_LOAD: Duration = Duration::from_secs(15);
/// Maximum age of a delayed blink nudge before it is dropped instead of replayed late.
const NUDGE_REPLAY_MAX_AGE: Duration = Duration::from_secs(10);
/// Window before a warning expires during which fullscreen is re-probed on every tick.
const WARNING_REFRESH_WINDOW_MS: Millis = 1500;
/// How long the break screens stay after an eye break, so its fade-out can finish.
const SHORT_BREAK_OUTRO: Duration = Duration::from_millis(1700);
/// How long the break screens stay after a long break (`LONG_OUT_MS = 1950 ms` + IPC margin).
const LONG_BREAK_OUTRO: Duration = Duration::from_millis(2100);
/// Extra time a hidden break screen stays alive after a completed break so the chime's tail
/// finishes ringing before the webview is destroyed.
const BREAK_CHIME_TAIL: Duration = Duration::from_millis(2500);
const TOAST_OUTRO: Duration = Duration::from_millis(400);

pub struct Engine {
    pub scheduler: Scheduler,
    pub stats: Stats,
    /// The latest signals, shown in the settings window to help test detection.
    pub signals: Signals,
    /// Where the fullscreen apps are, as last sampled: how the next reminder is laid out over
    /// the displays (`surfaces::plan_reminder`). `signals.fullscreen` is its `in_front`.
    pub fullscreen: Fullscreen,
    /// A fullscreen app shows on a display the user is not working on: reminders step back
    /// there. Shown in the settings window.
    pub fullscreen_elsewhere: bool,
    /// The name of the excluded app that is open, which is why Blink is paused
    /// (`State::Excluded`); `None` while none is.
    pub excluded_app: Option<String>,
    /// A fullscreen reading newer than the ticker's own, for its next tick (`give_way`).
    fullscreen_seen: Option<Fullscreen>,
    stats_dirty: bool,
    stats_revision: u64,
    outbox: Sender<(Event, Fullscreen)>,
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
            ..
        } = out;
        if events.is_empty() && active_ms == 0 && retracted_ms == 0 {
            return;
        }
        let day = today();
        self.stats.add_active(&day, active_ms);
        self.stats.retract_active(&day, retracted_ms);
        self.stats_dirty = true;
        self.stats_revision = self.stats_revision.wrapping_add(1);
        for event in events {
            self.stats.record(&day, &event);
            // The receiver lives as long as the app; a send can only fail while it exits.
            let _ = self.outbox.send((event, self.fullscreen.clone()));
        }
    }

    /// Stats to write, if they changed since the last successful save, alongside their revision.
    fn dirty_stats(&mut self) -> Option<(Stats, u64)> {
        if !self.stats_dirty {
            return None;
        }
        self.stats.prune(STATS_DAYS_KEPT);
        Some((self.stats.clone(), self.stats_revision))
    }

    /// Marks stats clean after a successful write, unless newer changes arrived in the meantime.
    fn mark_stats_clean(&mut self, revision: u64) {
        if self.stats_revision == revision {
            self.stats_dirty = false;
        }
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

/// `days` local dates, oldest first, ending `before` days before today (0: ending today).
pub fn recent_days(days: u64, before: u64) -> Vec<String> {
    let today = chrono::Local::now().date_naive();
    (before..before.saturating_add(days))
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
        fullscreen: Fullscreen::default(),
        fullscreen_elsewhere: false,
        excluded_app: None,
        fullscreen_seen: None,
        stats_dirty: false,
        stats_revision: 0,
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

/// The offset of local time from `now` (Unix milliseconds), as the OS has it at that moment:
/// asked on every tick, so the work hours follow daylight saving and a new time zone.
/// `None` if the OS can't say.
pub fn utc_offset_ms(now: Millis) -> Option<i64> {
    use chrono::TimeZone;
    chrono::Local
        .timestamp_millis_opt(now as i64)
        .single()
        .map(|t| i64::from(t.offset().local_minus_utc()) * 1000)
}

/// What the log last said about the scheduler: its state, what holds the reminders back, what
/// held them for too long, and when the work hours begin again.
type Logged = Option<(State, Option<Hold>, Option<Hold>, Option<String>)>;

/// Writes the scheduler's state to the log when it changes. Why no reminder came is the first
/// thing to find out from a tester's Blink.log, and "reminders were held because a fullscreen
/// app was open" is the usual answer.
fn log_state(logged: &mut Logged, status: &Status) {
    let (state, held_by, outlasted) = (status.state, status.held_by, status.outlasted);
    // "Mon 09:00": changes with the settings, not with the days going by.
    let begin = status.hours_begin.map(|b| b.day_and_time());
    if logged.as_ref() == Some(&(state, held_by, outlasted, begin.clone())) {
        return;
    }
    let before = logged.replace((state, held_by, outlasted, begin.clone()));
    if outlasted.is_some()
        && before
            .as_ref()
            .is_none_or(|(_, _, already, _)| *already != outlasted)
    {
        log::warn!(
            "reminders were held for two hours ({}); they play minimised until that ends",
            match outlasted {
                Some(Hold::Call) => "the microphone is in use",
                Some(Hold::Tour) => "the welcome tour is open",
                // The hours and the excluded apps are never outlasted.
                _ => "a fullscreen app is open",
            }
        );
    }
    if before
        .as_ref()
        .is_some_and(|(s, h, _, b)| (*s, *h, b) == (state, held_by, &begin))
    {
        return;
    }
    match (state, held_by) {
        (State::OffHours, _) => log::info!(
            "state: outside your hours, reminders back {}",
            begin.as_deref().unwrap_or("when the hours begin")
        ),
        (State::Busy, Some(Hold::Fullscreen)) => {
            log::info!("state: holding reminders, a fullscreen app is open");
        }
        (State::Busy, Some(Hold::Call)) => {
            log::info!("state: holding reminders, the microphone is in use");
        }
        (State::Busy, Some(Hold::Tour)) => {
            log::info!("state: holding reminders, the welcome tour is open");
        }
        // Which app: `log_excluded`.
        (State::Excluded, _) => log::info!("state: paused, an app you excluded is open"),
        (State::Idle, _) => log::info!("state: away, timers stopped"),
        (State::Working, _) => log::info!("state: active"),
        (state, _) => log::info!("state: {state:?}"),
    }
}

/// Says in the log which excluded app pauses Blink, when that changes: "paused" is no help to a
/// tester without the app's name.
fn log_excluded(logged: &mut Option<String>, open: &Option<String>) {
    if logged == open {
        return;
    }
    match open {
        Some(name) => log::info!("excluded app: {name} is open; Blink is paused until it closes"),
        None => log::info!("excluded app: none is open any more"),
    }
    logged.clone_from(open);
}

/// Says in the log that the break was snoozed twice and so comes back minimised, when that
/// begins: a tester who expected the break screen finds the reason there.
fn log_snoozed(logged: &mut bool, status: &Status) {
    if status.minimised_by_snooze && !*logged {
        log::info!("the break was snoozed twice in a row; it comes back minimised");
    }
    *logged = status.minimised_by_snooze;
}

/// Whether a fullscreen app shows on a display the user is not working on, where reminders step
/// back (`layout::aside`), and a line in the log when that changes: a tester who got a break
/// screen on one display only finds the reason there. The displays are asked for only while there
/// is such an app, and compared alongside the fullscreen reading so hotplugging updates it.
fn elsewhere(
    app: &AppHandle,
    seen: &mut Option<(Fullscreen, Vec<Rect>, bool)>,
    now: &Fullscreen,
) -> bool {
    let displays = if now.in_front || now.displays.is_empty() {
        Vec::new()
    } else {
        surfaces::displays(app)
    };
    let rects: Vec<Rect> = displays.iter().map(|d| d.rect).collect();
    if let Some((before_fs, before_rects, elsewhere)) = seen
        && before_fs == now
        && *before_rects == rects
    {
        return *elsewhere;
    }
    let elsewhere =
        !now.in_front && !now.displays.is_empty() && !layout::aside(&displays, now).is_empty();
    if seen
        .as_ref()
        .is_some_and(|(_, _, before)| *before != elsewhere)
        || (seen.is_none() && elsewhere)
    {
        if elsewhere {
            log::info!(
                "fullscreen: an app is fullscreen on a display the user is not working on; \
                 reminders step back there"
            );
        } else {
            log::info!("fullscreen: no fullscreen app on another display any more");
        }
    }
    *seen = Some((now.clone(), rects, elsewhere));
    elsewhere
}

/// Runs one step of a loop that must outlive anything going wrong in it. A panic (it is logged,
/// see `lib::log_panics`) ends this step only: without this, one bad tick would end the thread,
/// and Blink would sit in the tray for good without ever reminding again.
fn survive(what: &str, step: impl FnOnce()) {
    if std::panic::catch_unwind(std::panic::AssertUnwindSafe(step)).is_err() {
        log::error!("{what} step panicked; continuing");
    }
}

fn run_ticker(app: &AppHandle) {
    let mut sampler = platform::Sampler::default();
    let mut last_save = Instant::now();
    let mut logged: Logged = None;
    let mut logged_excluded: Option<String> = None;
    let mut logged_snoozed = false;
    let mut seen_fullscreen: Option<(Fullscreen, Vec<Rect>, bool)> = None;
    let mut was_asleep = false;
    // The last offset the OS gave, kept if it can't give one: a wrong one would shift the hours.
    let mut offset: Option<i64> = None;
    loop {
        std::thread::sleep(TICK);
        survive("ticker", || {
            if platform::screen_asleep() {
                if !was_asleep {
                    was_asleep = true;
                    log::info!("display is asleep or locked; pausing reminders");
                }
                // Withdraw an active warning so the pill doesn't sit on a lock screen.
                let mut engine = lock(app);
                if engine
                    .scheduler
                    .current()
                    .is_some_and(|c| c.phase == PhaseKind::Warning)
                {
                    let now = now_ms();
                    if let Some(o) = utc_offset_ms(now) {
                        offset = Some(o);
                    }
                    let withdraw = Signals {
                        idle_ms: engine.signals.idle_ms,
                        excluded_app: true,
                        ..Signals::default()
                    };
                    let out = engine
                        .scheduler
                        .tick_local(now, offset.unwrap_or(0), withdraw);
                    engine.absorb(out);
                }
                return;
            }
            if was_asleep {
                was_asleep = false;
                log::info!("display is awake");
            }
            // The apps that pause Blink while open, and whether a warning is about to turn into
            // a break. Probes run outside the engine lock.
            let (excluded, warning_expiring) = {
                let engine = lock(app);
                let now = now_ms();
                let expiring = engine.scheduler.current().is_some_and(|c| {
                    c.phase == PhaseKind::Warning
                        && c.ends_at.saturating_sub(now) <= WARNING_REFRESH_WINDOW_MS
                });
                (engine.scheduler.settings().excluded_apps.clone(), expiring)
            };
            let platform::Sample {
                mut signals,
                excluded_app,
                mut fullscreen,
            } = sampler.sample(&excluded);
            if warning_expiring {
                fullscreen = sampler.refresh_fullscreen();
                signals.fullscreen = fullscreen.in_front;
                signals.fullscreen_open = fullscreen.open;
            }
            // Asked outside the engine lock as well: it may ask for the displays.
            let fullscreen_elsewhere = elsewhere(app, &mut seen_fullscreen, &fullscreen);
            let mut signals = Signals {
                // Asked outside the engine lock: it asks the settings window whether it is shown.
                tour: surfaces::tour_showing(app),
                ..signals
            };
            log_excluded(&mut logged_excluded, &excluded_app);
            let (status, light_due) = {
                let mut engine = lock(app);
                if let Some(seen) = engine.fullscreen_seen.take() {
                    sampler.saw_fullscreen(&seen);
                    signals.fullscreen = seen.in_front;
                    signals.fullscreen_open = seen.open;
                    fullscreen = seen;
                }
                let now = now_ms();
                match utc_offset_ms(now) {
                    Some(o) => offset = Some(o),
                    None if offset.is_none() => {
                        log::warn!("the local time zone can't be read; using UTC for work hours");
                        offset = Some(0);
                    }
                    None => {}
                }
                let out = engine
                    .scheduler
                    .tick_local(now, offset.unwrap_or(0), signals);
                if out.hours_began {
                    log::info!("your work hours have begun");
                }
                engine.signals = signals;
                engine.fullscreen = fullscreen;
                engine.fullscreen_elsewhere = fullscreen_elsewhere;
                engine.excluded_app = excluded_app;
                engine.absorb(out);
                (
                    engine.scheduler.status(),
                    engine.scheduler.light_due_within(surfaces::LIGHT_AHEAD_MS),
                )
            };
            log_state(&mut logged, &status);
            log_snoozed(&mut logged_snoozed, &status);
            // Outside the engine lock: it may build or close windows.
            let full_break = status
                .current
                .is_some_and(|c| c.phase == PhaseKind::Break && !c.minimal);
            surfaces::keep_light(app, light_due, full_break);
            // Countdowns in the tray change without events.
            tray::refresh(app);
            if last_save.elapsed() >= SAVE_EVERY {
                // Before the save: one that keeps failing is tried again in a minute, not now.
                last_save = Instant::now();
                save(app);
            }
        });
    }
}

fn run_dispatcher(app: &AppHandle, inbox: Receiver<(Event, Fullscreen)>) {
    while let Ok((event, fullscreen)) = inbox.recv() {
        survive("dispatch", || dispatch(app, event, &fullscreen));
        while let Ok((event, fullscreen)) = inbox.try_recv() {
            survive("dispatch", || dispatch(app, event, &fullscreen));
        }
        survive("tray", || tray::refresh(app));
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

/// A break that was about to take the screen gives way to a fullscreen app (`Scheduler::give_way`).
/// `seen` is the reading that found the app. The ticker gets it too: it probes only every other
/// tick, and with its older reading it would start the warning again at once, over the app.
pub fn give_way(app: &AppHandle, seen: Fullscreen) {
    let mut engine = lock(app);
    engine.fullscreen.clone_from(&seen);
    engine.fullscreen_seen = Some(seen);
    let events = engine.scheduler.give_way(now_ms());
    engine.absorb(TickOutput {
        events,
        ..TickOutput::default()
    });
}

/// Opens and closes windows for one event and forwards it to the pages. What starts a reminder
/// first decides how it is laid out over the displays (`surfaces::plan_reminder`): on a display
/// with a fullscreen app the user is not in, it is only its line of light, or nothing.
fn dispatch(app: &AppHandle, event: Event, fullscreen: &Fullscreen) {
    log::info!("event: {event:?}");
    // The overlays count as built from here, so one that loads at once is not missed.
    let asked = Instant::now();
    match &event {
        Event::BlinkNudge { duration_ms, .. } => {
            // Don't overwrite the active break's display plan if `test_blink` is triggered during
            // a warning or break.
            if lock(app).scheduler.current().is_none() {
                surfaces::plan_reminder(app, fullscreen);
            }
            surfaces::hold_light_for(
                app,
                Duration::from_millis(*duration_ms).saturating_add(Duration::from_secs(5)),
            );
            let loading = surfaces::ensure_nudges(app);
            watch_overlays(app, asked, loading, Some(event.clone()));
            if loading {
                // The overlays are still loading: the nudge plays once they can hear it.
                return;
            }
        }
        Event::WarningStarted { .. } => {
            surfaces::plan_reminder(app, fullscreen);
            // The nudge overlays draw the warning's light. Ones created here ask for the
            // running warning as soon as they have loaded.
            let loading = surfaces::ensure_nudges(app);
            watch_overlays(app, asked, loading, None);
            surfaces::open_toast(app);
            // Build the break screens now, hidden behind the warning, so the break starts
            // without a loading flash.
            surfaces::ensure_breaks(app);
        }
        Event::WarningEnded { outcome, .. } => {
            surfaces::close_toast_later(app, TOAST_OUTRO);
            if *outcome != Outcome::Started {
                surfaces::close_breaks_later(app, Duration::ZERO, Duration::ZERO);
            }
        }
        Event::BreakStarted { minimal: true, .. } => {
            // A minimal break is drawn by the nudge overlays, which stay click-through: no
            // break screens. Break screens built for a warning that was withdrawn go now.
            // Overlays created here ask for the running break as soon as they have loaded.
            surfaces::plan_reminder(app, fullscreen);
            surfaces::close_breaks(app);
            let loading = surfaces::ensure_nudges(app);
            watch_overlays(app, asked, loading, None);
        }
        Event::BreakStarted { .. } => {
            let plan = surfaces::plan_reminder(app, fullscreen);
            surfaces::ensure_breaks(app);
            if plan.aside_form() == Some(Form::Minimal) {
                // On a display with a fullscreen app the break is its line, which the nudge
                // overlays draw. They are there from the warning; a break asked for by hand
                // has none.
                let loading = surfaces::ensure_nudges(app);
                watch_overlays(app, asked, loading, None);
            }
        }
        Event::BreakEnded { kind, outcome } => {
            let outro = match kind {
                BreakKind::Short => SHORT_BREAK_OUTRO,
                BreakKind::Long => LONG_BREAK_OUTRO,
            };
            let chime_tail = if matches!(outcome, Outcome::Completed | Outcome::WorkedThrough) {
                BREAK_CHIME_TAIL
            } else {
                Duration::ZERO
            };
            surfaces::close_breaks_later(app, outro, chime_tail);
        }
        // A pause must not be lost to a crash or a forced shutdown.
        Event::Paused { .. } | Event::Resumed => save_state(app),
    }
    emit(app, &event);
}

/// Makes sure the nudge overlays take up the reminder they were just sent, on a thread of its
/// own. `loading`: their pages may not be listening yet (they were created for this reminder,
/// since `asked`, or a moment before it), so they are given time to load. Otherwise they are
/// pinged. Overlays that stay silent either way are built again: a page whose web process died,
/// or that hangs, would otherwise show nothing until Blink restarts, and the minimal reminders
/// are drawn by nothing else. Pages that load ask for a running warning or break themselves;
/// `nudge`, which they could not hear, is played to them then.
fn watch_overlays(app: &AppHandle, asked: Instant, loading: bool, nudge: Option<Event>) {
    let app = app.clone();
    let watch = move || {
        survive("overlays", || {
            surfaces::checking(&app, || {
                let listening = if loading {
                    // An overlay that finished loading just before `asked` won't announce itself
                    // again on its own; ping it so multi-monitor loads don't stall for 15 s.
                    surfaces::ping_nudges(&app);
                    surfaces::nudges_alive(&app, asked, OVERLAY_LOAD)
                } else {
                    let pinged = Instant::now();
                    surfaces::ping_nudges(&app);
                    surfaces::nudges_alive(&app, pinged, OVERLAY_ANSWER)
                };
                if listening && !loading {
                    return; // they heard the reminder when it was sent
                }
                if !listening {
                    log::error!("a light overlay is not responding; building new ones");
                    let rebuilt = Instant::now();
                    surfaces::rebuild_nudges(&app);
                    if !surfaces::nudges_alive(&app, rebuilt, OVERLAY_LOAD) {
                        log::error!(
                            "the new light overlays did not load; this reminder is not shown"
                        );
                        return;
                    }
                }
                if let Some(Event::BlinkNudge { duration_ms, .. }) = nudge {
                    if asked.elapsed() >= NUDGE_REPLAY_MAX_AGE {
                        log::info!(
                            "dropping stale blink nudge replay ({} ms old)",
                            asked.elapsed().as_millis()
                        );
                        return;
                    }
                    if surfaces::tour_showing(&app) {
                        log::info!("dropping delayed blink nudge replay: welcome tour is showing");
                        return;
                    }
                    let replay = {
                        let engine = lock(&app);
                        let status = engine.scheduler.status();
                        let settings = engine.scheduler.settings();
                        let blocked_fullscreen = settings.smart_pause.fullscreen
                            == RemindPolicy::Never
                            && (engine.signals.fullscreen || engine.signals.fullscreen_open);
                        if status.current.is_some()
                            || status.state != State::Working
                            || blocked_fullscreen
                        {
                            None
                        } else {
                            let minimal = settings.style == ReminderStyle::Minimal
                                || status.outlasted.is_some()
                                || (settings.smart_pause.fullscreen == RemindPolicy::Minimal
                                    && engine.signals.fullscreen)
                                || (settings.smart_pause.calls == RemindPolicy::Minimal
                                    && engine.signals.in_call);
                            Some(Event::BlinkNudge {
                                started_at: now_ms(),
                                duration_ms,
                                minimal,
                            })
                        }
                    };
                    if let Some(event) = replay {
                        emit(&app, &event);
                    } else {
                        log::info!("dropping delayed blink nudge replay: state changed");
                        return;
                    }
                }
                // What they were sent plays from now: they stay for it.
                surfaces::light_used(&app);
            });
        });
    };
    if let Err(err) = std::thread::Builder::new()
        .name("blink-overlays".into())
        .spawn(watch)
    {
        log::error!("could not start the overlay check: {err}");
    }
}

/// Sends an event to the pages, window by window: each gets it as its display shows the
/// reminder (`Event::on`), and a window on a display that shows nothing is not told that it
/// starts. The pages listen as their own window (`onBlinkEvent`); one listening for everything
/// would hear what is meant for the others.
fn emit(app: &AppHandle, event: &Event) {
    for label in app.webview_windows().into_keys() {
        let Some(event) = event.on(surfaces::form(app, &label)) else {
            continue;
        };
        if let Err(err) = app.emit_to(label.as_str(), EVENT, &event) {
            log::error!("could not emit {event:?} to {label}: {err}");
        }
    }
}

/// Writes the stats (if they changed) and the timers to disk.
pub fn save(app: &AppHandle) {
    let stats = lock(app).dirty_stats();
    if let Some((stats, revision)) = stats {
        match persist::save_stats(app, &stats) {
            Ok(()) => lock(app).mark_stats_clean(revision),
            Err(err) => log::error!("could not save stats: {err}"),
        }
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
