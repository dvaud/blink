#![allow(clippy::field_reassign_with_default)] // tests tweak a few fields of the defaults

use blink_core::{
    BreakKind, CALL_SETTLES_MS, CommandError, Event, FULLSCREEN_LINGERS_MS, FULLSCREEN_SETTLES_MS,
    Hold, MAX_HOLD_MS, MAX_UNATTENDED_MS, Millis, Outcome, PhaseKind, RemindPolicy,
    ReminderSettings, ReminderStyle, Scheduler, Settings, Signals, Snapshot, State,
};

const TICK: Millis = 500;
const SEC: Millis = 1000;
const MIN: Millis = 60 * SEC;

/// Small, round settings so the expected times are easy to read.
fn settings() -> Settings {
    let mut s = Settings::default();
    s.blink = ReminderSettings {
        enabled: true,
        interval_secs: 60,
        duration_secs: 3,
    };
    s.short_break = ReminderSettings {
        enabled: true,
        interval_secs: 10 * 60,
        duration_secs: 20,
    };
    s.long_break = ReminderSettings {
        enabled: true,
        interval_secs: 30 * 60,
        duration_secs: 5 * 60,
    };
    s.pre_break_warning_secs = 10;
    s.snooze_secs = 2 * 60;
    s.smart_pause.idle_threshold_secs = 60;
    // Calls hold the reminders, where a test doesn't say otherwise (`minimal_in_calls`).
    s.smart_pause.calls = RemindPolicy::Never;
    s
}

/// Drives a scheduler on a fake clock, recording `(time, event)` pairs.
struct Sim {
    s: Scheduler,
    now: Millis,
    log: Vec<(Millis, Event)>,
}

impl Sim {
    fn new(settings: Settings) -> Self {
        let mut s = Scheduler::new(settings);
        s.tick(0, Signals::default());
        Self {
            s,
            now: 0,
            log: Vec::new(),
        }
    }

    /// Ticks until `until` with the given signals. `idle_ms` grows tick by tick when `idle` is set.
    fn run(&mut self, until: Millis, signals: Signals, idle: bool) {
        let start = self.now;
        while self.now < until {
            self.now += TICK;
            let mut sig = signals;
            if idle {
                sig.idle_ms = self.now - start;
            }
            for e in self.s.tick(self.now, sig).events {
                self.log.push((self.now, e));
            }
        }
    }

    fn work(&mut self, until: Millis) {
        self.run(until, Signals::default(), false);
    }

    /// Ticks until `until` without any input from now on.
    fn rest(&mut self, until: Millis) {
        self.run(until, Signals::default(), true);
    }

    /// Ticks until `until` with input at each of the times in `inputs` (and none in between).
    /// Before the first of them, the last input was at `since`.
    fn touch(&mut self, until: Millis, since: Millis, inputs: &[Millis]) {
        while self.now < until {
            self.now += TICK;
            let last = inputs
                .iter()
                .copied()
                .filter(|&t| t <= self.now)
                .max()
                .unwrap_or(since);
            let sig = Signals {
                idle_ms: self.now - last,
                ..Signals::default()
            };
            for e in self.s.tick(self.now, sig).events {
                self.log.push((self.now, e));
            }
        }
    }

    fn take(&mut self) -> Vec<(Millis, Event)> {
        std::mem::take(&mut self.log)
    }
}

fn ok(result: Result<Vec<Event>, CommandError>) -> Vec<Event> {
    result.expect("command should succeed")
}

fn kinds(log: &[(Millis, Event)]) -> Vec<&'static str> {
    log.iter()
        .map(|(_, e)| match e {
            Event::BlinkNudge { .. } => "blink",
            Event::WarningStarted { .. } => "warning",
            Event::WarningEnded { .. } => "warning-end",
            Event::BreakStarted { .. } => "break",
            Event::BreakEnded { .. } => "break-end",
            Event::Paused { .. } => "paused",
            Event::Resumed => "resumed",
        })
        .collect()
}

fn blinks_only() -> Settings {
    let mut s = settings();
    s.short_break.enabled = false;
    s.long_break.enabled = false;
    s
}

#[test]
fn blink_nudges_fire_every_interval() {
    let mut sim = Sim::new(blinks_only());
    sim.work(3 * MIN + SEC);
    let log = sim.take();
    let times: Vec<Millis> = log.iter().map(|(t, _)| *t).collect();
    assert_eq!(times, vec![MIN, 2 * MIN, 3 * MIN]);
    assert!(
        matches!(log[0].1, Event::BlinkNudge { started_at, duration_ms: 3000, minimal: false } if started_at == MIN)
    );
}

#[test]
fn short_break_has_warning_then_break_then_resets() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.work(10 * MIN + 10 * SEC);
    // The user leaves the keyboard and mouse alone for the break.
    sim.rest(10 * MIN + 31 * SEC);
    let log = sim.take();
    assert_eq!(
        kinds(&log),
        ["warning", "warning-end", "break", "break-end"]
    );
    assert_eq!(log[0].0, 10 * MIN);
    assert!(
        matches!(log[0].1, Event::WarningStarted { kind: BreakKind::Short, ends_at, .. } if ends_at == 10 * MIN + 10 * SEC)
    );
    assert!(matches!(
        log[1].1,
        Event::WarningEnded {
            outcome: Outcome::Started,
            ..
        }
    ));
    assert!(matches!(
        log[2].1,
        Event::BreakStarted {
            kind: BreakKind::Short,
            strict: false,
            ..
        }
    ));
    assert_eq!(log[3].0, 10 * MIN + 30 * SEC);
    assert!(matches!(
        log[3].1,
        Event::BreakEnded {
            outcome: Outcome::Completed,
            ..
        }
    ));

    // The next short break comes a full interval of active time after the break ended.
    sim.work(20 * MIN + 29 * SEC);
    assert!(sim.take().is_empty());
    sim.work(20 * MIN + 31 * SEC);
    assert_eq!(kinds(&sim.take()), ["warning"]);
}

#[test]
fn time_during_warning_and_break_is_not_active_time() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.work(10 * MIN + 31 * SEC);
    sim.take();
    let status = sim.s.status();
    assert_eq!(status.state, State::Working);
    // Only the second of work after the break counts toward the next short break.
    let next = status.next_break.unwrap();
    assert_eq!(next.kind, BreakKind::Short);
    assert_eq!(next.in_ms, 10 * MIN - SEC);
}

#[test]
fn long_break_wins_when_both_are_due_and_resets_the_short_timer() {
    let mut s = settings();
    s.blink.enabled = false;
    s.short_break.interval_secs = 15 * 60;
    s.pre_break_warning_secs = 0;
    let mut sim = Sim::new(s);
    // Short breaks at 15 min; at 30 min both are due.
    sim.work(15 * MIN + 21 * SEC);
    sim.take();
    sim.work(30 * MIN + 21 * SEC);
    let log = sim.take();
    assert_eq!(kinds(&log), ["break"]);
    assert!(matches!(
        log[0].1,
        Event::BreakStarted {
            kind: BreakKind::Long,
            ..
        }
    ));
    // Typing all through the break: it is worked through, and resets the timers all the same.
    sim.work(36 * MIN);
    let log = sim.take();
    assert!(matches!(
        log[0].1,
        Event::BreakEnded {
            kind: BreakKind::Long,
            outcome: Outcome::WorkedThrough
        }
    ));
    assert_eq!(
        sim.s.status().next_break.unwrap().in_ms,
        15 * MIN - (36 * MIN - log[0].0)
    );
}

#[test]
fn short_break_is_upgraded_when_the_long_break_is_close() {
    let mut s = settings();
    s.blink.enabled = false;
    s.short_break.interval_secs = 25 * 60; // due at 25 min, long due at 30 min: within half an interval
    let mut sim = Sim::new(s);
    sim.work(25 * MIN + SEC);
    let log = sim.take();
    assert!(matches!(
        log[0].1,
        Event::WarningStarted {
            kind: BreakKind::Long,
            ..
        }
    ));
}

#[test]
fn short_idle_does_not_pause_or_reset() {
    let mut sim = Sim::new(blinks_only());
    sim.work(30 * SEC);
    // 20 s without input (reading) is below the 60 s idle threshold: timers keep running.
    sim.run(50 * SEC, Signals::default(), true);
    sim.work(MIN + SEC);
    assert_eq!(kinds(&sim.take()), ["blink"]);
}

#[test]
fn idle_pauses_timers_and_long_idle_counts_as_a_break() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.work(9 * MIN);
    // Away for 90 s: over the idle threshold and longer than the 20 s short break.
    sim.run(9 * MIN + 90 * SEC, Signals::default(), true);
    assert_eq!(sim.s.status().state, State::Idle);
    sim.work(10 * MIN + 30 * SEC);
    assert!(
        sim.take().is_empty(),
        "short timer restarted after the natural break"
    );
    let next = sim.s.status().next_break.unwrap();
    assert_eq!(next.kind, BreakKind::Short);
    // The long timer only paused: 9 min before + ~1 min after, of 30 min.
    let long_left = 30 * MIN - (9 * MIN + 60 * SEC);
    assert!(next.in_ms < long_left);
}

#[test]
fn being_busy_holds_breaks_until_free() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    let call = Signals {
        in_call: true,
        ..Signals::default()
    };
    sim.run(12 * MIN, call, false);
    assert!(sim.take().is_empty());
    assert_eq!(sim.s.status().state, State::Busy);
    assert_eq!(sim.s.status().held_by, Some(Hold::Call));
    sim.work(12 * MIN + SEC);
    let log = sim.take();
    assert_eq!(kinds(&log), ["warning"]);
    assert_eq!(log[0].0, 12 * MIN + TICK);
    assert_eq!(sim.s.status().held_by, None);
}

#[test]
fn a_fullscreen_app_holds_nothing_when_reminders_always_play() {
    let mut s = settings();
    s.blink.enabled = false;
    s.smart_pause.fullscreen = RemindPolicy::Always;
    let mut sim = Sim::new(s);
    sim.run(
        10 * MIN + SEC,
        Signals {
            fullscreen: true,
            ..Signals::default()
        },
        false,
    );
    assert_eq!(kinds(&sim.take()), ["warning"]);
}

#[test]
fn snooze_postpones_by_the_snooze_time() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.work(10 * MIN + 5 * SEC);
    sim.take();
    let now = sim.now;
    let events = ok(sim.s.snooze(now));
    assert!(matches!(
        events[0],
        Event::WarningEnded {
            outcome: Outcome::Snoozed,
            ..
        }
    ));
    sim.work(now + 2 * MIN - SEC);
    assert!(sim.take().is_empty());
    sim.work(now + 2 * MIN + SEC);
    assert_eq!(kinds(&sim.take()), ["warning"]);
}

#[test]
fn strict_mode_blocks_leaving_a_break_but_not_a_warning() {
    let mut s = settings();
    s.blink.enabled = false;
    s.strict_mode = true;
    let mut sim = Sim::new(s);
    sim.work(10 * MIN + 5 * SEC);
    let now = sim.now;
    // Snooze is allowed during the warning.
    assert!(sim.s.snooze(now).is_ok());
    let now = sim.now;
    ok(sim.s.take_break(BreakKind::Short, now));
    assert_eq!(sim.s.skip(now), Err(CommandError::Strict));
    assert_eq!(sim.s.snooze(now), Err(CommandError::Strict));
    assert_eq!(sim.s.pause(now, None), Err(CommandError::Strict));
    assert_eq!(sim.s.current().unwrap().phase, PhaseKind::Break);
}

/// The tray offers Skip, Snooze and Pause by `Status::can_end` and `can_pause`: exactly when the
/// scheduler would accept them.
#[test]
fn status_says_when_a_break_can_be_ended_or_paused() {
    let mut s = settings();
    s.blink.enabled = false;
    s.strict_mode = true;
    let mut sim = Sim::new(s);
    let status = sim.s.status();
    assert!(!status.can_end(), "nothing to end while working");
    assert!(status.can_pause());

    // A warning in strict mode can still be skipped, snoozed and paused.
    sim.work(10 * MIN + 5 * SEC);
    assert_eq!(sim.s.current().unwrap().phase, PhaseKind::Warning);
    let status = sim.s.status();
    assert!(status.can_end() && status.can_pause());

    // The strict break itself can't.
    let now = sim.now;
    ok(sim.s.take_break(BreakKind::Short, now));
    let status = sim.s.status();
    assert!(!status.can_end() && !status.can_pause());

    // Without strict mode it can.
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    ok(sim.s.take_break(BreakKind::Short, 0));
    let status = sim.s.status();
    assert!(status.can_end() && status.can_pause());

    // Paused: no second pause.
    ok(sim.s.skip(0));
    ok(sim.s.pause(0, None));
    assert!(!sim.s.status().can_pause());
}

/// The tray offers "Take a break now" by `Status::can_take_break`: exactly when the scheduler
/// would start one.
#[test]
fn status_says_when_a_break_can_be_taken() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s.clone());
    assert!(sim.s.status().can_take_break(), "while working");

    // A warning: the break it announces can start now.
    sim.work(10 * MIN + 5 * SEC);
    assert_eq!(sim.s.current().unwrap().phase, PhaseKind::Warning);
    assert!(sim.s.status().can_take_break());

    // A break that covers the screen: no second one.
    let now = sim.now;
    ok(sim.s.take_break(BreakKind::Short, now));
    assert!(!sim.s.status().can_take_break());
    assert_eq!(
        sim.s.take_break(BreakKind::Short, now),
        Err(CommandError::AlreadyOnBreak)
    );

    // A minimal break starts over as the break asked for.
    s.style = ReminderStyle::Minimal;
    let mut sim = Sim::new(s.clone());
    ok(sim.s.take_break(BreakKind::Short, 0));
    assert!(sim.s.current().unwrap().minimal);
    assert!(sim.s.status().can_take_break());
    assert!(sim.s.take_break(BreakKind::Short, 0).is_ok());

    // Not in strict mode.
    s.strict_mode = true;
    let mut sim = Sim::new(s);
    ok(sim.s.take_break(BreakKind::Short, 0));
    assert!(!sim.s.status().can_take_break());
    assert_eq!(
        sim.s.take_break(BreakKind::Short, 0),
        Err(CommandError::AlreadyOnBreak)
    );
}

#[test]
fn skip_ends_a_break_and_restarts_its_timer() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    let events = ok(sim.s.take_break(BreakKind::Long, 0));
    assert!(matches!(
        events[0],
        Event::BreakStarted {
            kind: BreakKind::Long,
            ..
        }
    ));
    assert_eq!(
        sim.s.take_break(BreakKind::Short, 0),
        Err(CommandError::AlreadyOnBreak)
    );
    let events = ok(sim.s.skip(0));
    assert!(matches!(
        events[0],
        Event::BreakEnded {
            kind: BreakKind::Long,
            outcome: Outcome::Skipped
        }
    ));
    assert_eq!(sim.s.skip(0), Err(CommandError::NothingToEnd));
    assert_eq!(sim.s.status().next_break.unwrap().in_ms, 10 * MIN);
}

#[test]
fn take_break_during_a_warning_replaces_it() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.work(10 * MIN + 2 * SEC);
    sim.take();
    let now = sim.now;
    let events = ok(sim.s.take_break(BreakKind::Short, now));
    assert!(matches!(
        events[0],
        Event::WarningEnded {
            outcome: Outcome::Started,
            ..
        }
    ));
    assert!(matches!(
        events[1],
        Event::BreakStarted {
            kind: BreakKind::Short,
            ..
        }
    ));
}

#[test]
fn timed_pause_stops_timers_and_expires() {
    let mut sim = Sim::new(blinks_only());
    sim.work(30 * SEC);
    let events = ok(sim.s.pause(30 * SEC, Some(5 * MIN)));
    assert_eq!(
        events,
        vec![Event::Paused {
            until: Some(5 * MIN + 30 * SEC)
        }]
    );
    sim.work(5 * MIN);
    assert!(sim.take().is_empty());
    assert_eq!(sim.s.status().state, State::Paused);
    sim.work(5 * MIN + 31 * SEC);
    let log = sim.take();
    assert_eq!(kinds(&log), ["resumed"]);
    // 30 s were counted before the pause, so the blink comes 30 s after resuming.
    sim.work(6 * MIN + SEC);
    let log = sim.take();
    assert_eq!(kinds(&log), ["blink"]);
    assert_eq!(log[0].0, 6 * MIN);
}

#[test]
fn indefinite_pause_lasts_until_resume() {
    let mut sim = Sim::new(blinks_only());
    ok(sim.s.pause(0, None));
    sim.work(10 * MIN);
    assert!(sim.take().is_empty());
    assert_eq!(sim.s.status().paused_until, None);
    assert_eq!(sim.s.resume(), vec![Event::Resumed]);
    assert!(sim.s.resume().is_empty());
}

#[test]
fn pausing_cancels_a_running_break() {
    let mut sim = Sim::new(settings());
    ok(sim.s.take_break(BreakKind::Short, 0));
    let events = ok(sim.s.pause(0, None));
    assert!(matches!(
        events[0],
        Event::BreakEnded {
            outcome: Outcome::Cancelled,
            ..
        }
    ));
    assert!(matches!(events[1], Event::Paused { until: None }));
}

#[test]
fn sleep_gap_completes_a_running_break() {
    let mut sim = Sim::new(settings());
    ok(sim.s.take_break(BreakKind::Long, 0));
    let out = sim.s.tick(2 * MIN, Signals::default());
    assert!(matches!(
        out.events[0],
        Event::BreakEnded {
            outcome: Outcome::Completed,
            ..
        }
    ));
}

#[test]
fn sleep_gap_while_working_counts_as_time_away() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.work(9 * MIN);
    // The computer sleeps for 10 minutes: no warning on wake, and the short timer restarts.
    let out = sim.s.tick(19 * MIN, Signals::default());
    assert!(out.events.is_empty());
    assert_eq!(out.active_ms, 0);
    assert_eq!(sim.s.status().next_break.unwrap().in_ms, 10 * MIN);
}

#[test]
fn disabled_reminders_never_fire() {
    let mut s = settings();
    s.blink.enabled = false;
    s.short_break.enabled = false;
    s.long_break.enabled = false;
    let mut sim = Sim::new(s);
    sim.work(2 * 60 * MIN);
    assert!(sim.take().is_empty());
    assert_eq!(sim.s.status().next_break, None);
    assert_eq!(sim.s.status().next_blink_in_ms, None);
}

#[test]
fn blink_is_held_back_right_before_a_break() {
    let mut s = settings();
    s.blink.interval_secs = 9 * 60 + 50; // due 10 s before the short break
    let mut sim = Sim::new(s);
    sim.work(10 * MIN + SEC);
    assert_eq!(kinds(&sim.take()), ["warning"]);
}

#[test]
fn active_time_is_reported_per_tick() {
    let mut s = Scheduler::new(settings());
    assert_eq!(s.tick(0, Signals::default()).active_ms, 0);
    assert_eq!(s.tick(500, Signals::default()).active_ms, 500);
    let idle = Signals {
        idle_ms: 5 * MIN,
        ..Signals::default()
    };
    assert_eq!(s.tick(1000, idle).active_ms, 0);
}

#[test]
fn events_serialize_for_the_frontend() {
    let json = serde_json::to_value(Event::BreakStarted {
        kind: BreakKind::Short,
        started_at: 1,
        ends_at: 2,
        strict: false,
        minimal: false,
    })
    .unwrap();
    assert_eq!(
        json,
        serde_json::json!({"type": "breakStarted", "kind": "short", "startedAt": 1, "endsAt": 2, "strict": false, "minimal": false})
    );
}

#[test]
fn a_call_without_input_is_not_time_away() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.work(5 * MIN);
    // A 10-minute call without touching the keyboard: well past the 60 s idle threshold.
    let call = Signals {
        in_call: true,
        ..Signals::default()
    };
    sim.run(15 * MIN, call, true);
    assert_eq!(sim.s.status().state, State::Busy);
    assert!(sim.take().is_empty(), "reminders are held during the call");
    // The call counted as screen time, so the overdue break comes as soon as it ends.
    sim.work(15 * MIN + SEC);
    assert_eq!(kinds(&sim.take()), ["warning"]);
}

#[test]
fn a_warning_is_withdrawn_when_a_call_starts_and_comes_back_after() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.work(10 * MIN + 3 * SEC);
    assert_eq!(kinds(&sim.take()), ["warning"]);
    let call = Signals {
        in_call: true,
        ..Signals::default()
    };
    sim.run(12 * MIN, call, false);
    let log = sim.take();
    assert_eq!(kinds(&log), ["warning-end"]);
    assert!(matches!(
        log[0].1,
        Event::WarningEnded {
            kind: BreakKind::Short,
            outcome: Outcome::Cancelled
        }
    ));
    assert_eq!(sim.s.status().state, State::Busy);
    sim.work(12 * MIN + SEC);
    assert_eq!(kinds(&sim.take()), ["warning"]);
}

#[test]
fn strict_mode_is_fixed_when_a_break_starts() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s.clone());
    ok(sim.s.take_break(BreakKind::Short, 0));
    // Turning strict mode on mid-break doesn't lock the break the screen already shows.
    let mut strict = s.clone();
    strict.strict_mode = true;
    sim.s.set_settings(strict.clone());
    assert!(!sim.s.current().unwrap().strict);
    assert!(sim.s.skip(0).is_ok());
    // And turning it off mid-break doesn't unlock a strict one.
    ok(sim.s.take_break(BreakKind::Short, 0));
    assert!(sim.s.current().unwrap().strict);
    sim.s.set_settings(s);
    assert_eq!(sim.s.skip(0), Err(CommandError::Strict));
    assert_eq!(sim.s.snooze(0), Err(CommandError::Strict));
    assert_eq!(sim.s.pause(0, None), Err(CommandError::Strict));
}

#[test]
fn switching_a_reminder_on_starts_a_fresh_interval() {
    let mut s = blinks_only();
    s.blink.enabled = false;
    let mut sim = Sim::new(s.clone());
    sim.work(5 * MIN);
    s.blink.enabled = true;
    sim.s.set_settings(s);
    assert_eq!(sim.s.status().next_blink_in_ms, Some(MIN));
    sim.work(5 * MIN + MIN - SEC);
    assert!(sim.take().is_empty());
    sim.work(6 * MIN + SEC);
    assert_eq!(kinds(&sim.take()), ["blink"]);
}

#[test]
fn changing_an_interval_keeps_the_time_already_counted() {
    let mut s = blinks_only();
    let mut sim = Sim::new(s.clone());
    sim.work(40 * SEC);
    s.blink.interval_secs = 50;
    sim.s.set_settings(s);
    assert_eq!(sim.s.status().next_blink_in_ms, Some(10 * SEC));
}

/// Works until a warning for `kind` is showing and returns the time it started.
fn work_until_warning(sim: &mut Sim, kind: BreakKind, limit: Millis) -> Millis {
    while sim.now < limit {
        sim.work(sim.now + TICK);
        let current = sim.s.current();
        if current.is_some_and(|c| c.phase == PhaseKind::Warning && c.kind == kind) {
            sim.take();
            return sim.now;
        }
    }
    panic!("no {kind:?} warning before {limit}");
}

#[test]
fn snoozing_a_long_break_also_holds_the_eye_break_that_is_due() {
    let mut s = settings();
    s.blink.enabled = false;
    s.short_break.interval_secs = 15 * 60;
    let mut sim = Sim::new(s);
    // After the eye break at 15 min, both breaks come due together and the long one is warned.
    let now = work_until_warning(&mut sim, BreakKind::Long, 40 * MIN);
    ok(sim.s.snooze(now));
    sim.work(now + 2 * MIN - SEC);
    assert!(
        sim.take().is_empty(),
        "nothing may fire during the snooze, not even the eye break"
    );
    sim.work(now + 2 * MIN + SEC);
    let log = sim.take();
    assert!(matches!(
        log[0].1,
        Event::WarningStarted {
            kind: BreakKind::Long,
            ..
        }
    ));
}

#[test]
fn snoozing_an_upgraded_break_postpones_it() {
    let mut s = settings();
    s.blink.enabled = false;
    s.short_break.interval_secs = 25 * 60; // the eye break at 25 min is upgraded to the long one
    let mut sim = Sim::new(s);
    let now = work_until_warning(&mut sim, BreakKind::Long, 26 * MIN);
    ok(sim.s.snooze(now));
    sim.work(now + 2 * MIN - SEC);
    assert!(sim.take().is_empty());
    sim.work(now + 2 * MIN + SEC);
    assert_eq!(kinds(&sim.take()), ["warning"]);
}

#[test]
fn snoozing_an_eye_break_leaves_the_long_break_alone() {
    let mut s = settings();
    s.blink.enabled = false;
    s.short_break.interval_secs = 2 * 60; // merge window: 1 min
    s.long_break.interval_secs = 3 * 60 + 30;
    s.long_break.duration_secs = 60;
    s.snooze_secs = 5 * 60;
    let mut sim = Sim::new(s);
    let now = work_until_warning(&mut sim, BreakKind::Short, 3 * MIN);
    ok(sim.s.snooze(now));
    // The long break was 90 s away and still is.
    assert_eq!(sim.s.status().next_break.unwrap().kind, BreakKind::Long);
    assert_eq!(sim.s.status().next_break.unwrap().in_ms, 90 * SEC);
}

/// Works until a break starts, and says whether it had a warning and its form.
fn work_until_break(sim: &mut Sim, limit: Millis) -> (bool, bool) {
    let mut warned = false;
    while sim.now < limit {
        sim.work(sim.now + TICK);
        for (_, event) in sim.take() {
            match event {
                Event::WarningStarted { .. } => warned = true,
                Event::BreakStarted { minimal, .. } => return (warned, minimal),
                _ => {}
            }
        }
    }
    panic!("no break before {limit}");
}

fn snoozes(sim: &Sim) -> u32 {
    sim.s.snapshot(sim.now).snoozes
}

#[test]
fn a_break_snoozed_twice_comes_back_minimised() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    let now = work_until_warning(&mut sim, BreakKind::Short, 11 * MIN);
    ok(sim.s.snooze(now));
    assert!(!sim.s.status().minimised_by_snooze);
    // The first return keeps the promise: a warning, then the screen closes.
    assert_eq!(work_until_break(&mut sim, now + 3 * MIN), (true, false));
    // Snoozed again, from the break screen this time.
    let now = sim.now;
    ok(sim.s.snooze(now));
    assert!(sim.s.status().minimised_by_snooze);
    sim.work(now + 2 * MIN - SEC);
    assert!(sim.take().is_empty());
    // The second return: no warning, only the line on the screen edges.
    assert_eq!(
        work_until_break(&mut sim, now + 2 * MIN + SEC),
        (false, true)
    );
    assert!(sim.s.status().minimised_by_snooze);
    // And so it stays while it is snoozed on.
    let now = sim.now;
    ok(sim.s.snooze(now));
    assert_eq!(
        work_until_break(&mut sim, now + 2 * MIN + SEC),
        (false, true)
    );
    // Once it has played, the next break is an ordinary one.
    sim.work(sim.now + 21 * SEC);
    assert_eq!(kinds(&sim.take()), ["break-end"]);
    assert_eq!(snoozes(&sim), 0);
    assert!(!sim.s.status().minimised_by_snooze);
    let from = sim.now;
    assert_eq!(work_until_break(&mut sim, from + 11 * MIN), (true, false));
}

#[test]
fn two_snoozed_warnings_count_like_snoozed_breaks() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    let now = work_until_warning(&mut sim, BreakKind::Short, 11 * MIN);
    ok(sim.s.snooze(now));
    let now = work_until_warning(&mut sim, BreakKind::Short, now + 3 * MIN);
    ok(sim.s.snooze(now));
    assert_eq!(work_until_break(&mut sim, now + 3 * MIN), (false, true));
}

#[test]
fn with_the_setting_off_a_snoozed_break_always_comes_back_in_full() {
    let mut s = settings();
    s.blink.enabled = false;
    s.minimise_on_second_snooze = false;
    let mut sim = Sim::new(s);
    let mut now = work_until_warning(&mut sim, BreakKind::Short, 11 * MIN);
    for _ in 0..4 {
        ok(sim.s.snooze(now));
        assert!(!sim.s.status().minimised_by_snooze);
        now = work_until_warning(&mut sim, BreakKind::Short, now + 3 * MIN);
    }
    assert_eq!(work_until_break(&mut sim, now + MIN), (false, false));
}

#[test]
fn in_strict_mode_a_snoozed_break_always_comes_back_in_full() {
    let mut s = settings();
    s.blink.enabled = false;
    s.strict_mode = true;
    let mut sim = Sim::new(s);
    // Only the warning can be snoozed there.
    let mut now = work_until_warning(&mut sim, BreakKind::Short, 11 * MIN);
    for _ in 0..3 {
        ok(sim.s.snooze(now));
        assert!(!sim.s.status().minimised_by_snooze);
        now = work_until_warning(&mut sim, BreakKind::Short, now + 3 * MIN);
    }
    assert_eq!(work_until_break(&mut sim, now + MIN), (false, false));
    assert_eq!(sim.s.snooze(sim.now), Err(CommandError::Strict));
}

#[test]
fn a_break_taken_or_skipped_ends_the_run_of_snoozes() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    // Snoozed once, then taken: the next break's first snooze is a first snooze again.
    let now = work_until_warning(&mut sim, BreakKind::Short, 11 * MIN);
    ok(sim.s.snooze(now));
    assert_eq!(work_until_break(&mut sim, now + 3 * MIN), (true, false));
    sim.rest(sim.now + 21 * SEC);
    assert_eq!(kinds(&sim.take()), ["break-end"]);
    assert_eq!(snoozes(&sim), 0);
    let from = sim.now;
    let now = work_until_warning(&mut sim, BreakKind::Short, from + 11 * MIN);
    ok(sim.s.snooze(now));
    assert_eq!(work_until_break(&mut sim, now + 3 * MIN), (true, false));
    // Snoozed a second time, then skipped as it comes back minimised.
    ok(sim.s.snooze(sim.now));
    let from = sim.now;
    assert_eq!(work_until_break(&mut sim, from + 3 * MIN), (false, true));
    ok(sim.s.skip(sim.now));
    assert_eq!(snoozes(&sim), 0);
    let from = sim.now;
    assert_eq!(work_until_break(&mut sim, from + 11 * MIN), (true, false));
}

#[test]
fn time_away_ends_the_run_of_snoozes() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    let now = work_until_warning(&mut sim, BreakKind::Short, 11 * MIN);
    ok(sim.s.snooze(now));
    let now = work_until_warning(&mut sim, BreakKind::Short, now + 3 * MIN);
    ok(sim.s.snooze(now));
    assert_eq!(snoozes(&sim), 2);
    // Away for longer than an eye break: it is no longer due, and the one after it must not
    // come minimised for snoozes it never had.
    sim.rest(now + 90 * SEC);
    assert_eq!(snoozes(&sim), 0);
    assert!(!sim.s.status().minimised_by_snooze);
    let from = sim.now;
    assert_eq!(work_until_break(&mut sim, from + 11 * MIN), (true, false));
}

#[test]
fn a_break_asked_for_by_hand_is_not_minimised_by_snoozes() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    let now = work_until_warning(&mut sim, BreakKind::Short, 11 * MIN);
    ok(sim.s.snooze(now));
    let now = work_until_warning(&mut sim, BreakKind::Short, now + 3 * MIN);
    ok(sim.s.snooze(now));
    // During the wait, "Take a break now": it closes the screen.
    let events = ok(sim.s.take_break(BreakKind::Short, sim.now));
    assert!(matches!(
        events[0],
        Event::BreakStarted { minimal: false, .. }
    ));
    assert!(!sim.s.status().minimised_by_snooze);
    // The same while the minimised one is playing: it starts over in full.
    ok(sim.s.snooze(sim.now));
    let from = sim.now;
    assert_eq!(work_until_break(&mut sim, from + 3 * MIN), (false, true));
    let events = ok(sim.s.take_break(BreakKind::Short, sim.now));
    assert!(matches!(
        events[..],
        [
            Event::BreakEnded {
                outcome: Outcome::Cancelled,
                ..
            },
            Event::BreakStarted { minimal: false, .. }
        ]
    ));
}

#[test]
fn the_run_of_snoozes_survives_a_quick_restart() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    let now = work_until_warning(&mut sim, BreakKind::Short, 11 * MIN);
    ok(sim.s.snooze(now));
    let now = work_until_warning(&mut sim, BreakKind::Short, now + 3 * MIN);
    ok(sim.s.snooze(now));
    restart(&mut sim, 5 * SEC);
    assert!(sim.s.status().minimised_by_snooze);
    let from = sim.now;
    assert_eq!(work_until_break(&mut sim, from + 3 * MIN), (false, true));
    // A night off is time away: nothing is left of it.
    ok(sim.s.snooze(sim.now));
    restart(&mut sim, 8 * 60 * MIN);
    assert_eq!(snoozes(&sim), 0);
}

#[test]
fn a_nudge_is_not_minimised_by_snoozes() {
    let mut s = settings();
    s.snooze_secs = 5 * 60;
    let mut sim = Sim::new(s);
    let now = work_until_warning(&mut sim, BreakKind::Short, 11 * MIN);
    ok(sim.s.snooze(now));
    let now = work_until_warning(&mut sim, BreakKind::Short, now + 6 * MIN);
    ok(sim.s.snooze(now));
    sim.work(now + 4 * MIN);
    let log = sim.take();
    assert!(!log.is_empty());
    for (_, event) in log {
        assert!(
            matches!(event, Event::BlinkNudge { minimal: false, .. }),
            "{event:?}"
        );
    }
}

#[test]
fn time_away_during_a_pause_counts_as_a_break() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.work(9 * MIN);
    ok(sim.s.pause(sim.now, Some(10 * MIN)));
    // Away for 5 of the paused minutes: longer than an eye break.
    sim.run(14 * MIN, Signals::default(), true);
    assert_eq!(sim.s.status().state, State::Paused);
    sim.work(19 * MIN + SEC);
    assert_eq!(kinds(&sim.take()), ["resumed"]);
    let next = sim.s.status().next_break.unwrap();
    assert_eq!(next.kind, BreakKind::Short);
    assert!(
        next.in_ms > 9 * MIN,
        "the eye break timer restarted while away"
    );
}

#[test]
fn working_through_a_pause_keeps_the_timers() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.work(9 * MIN);
    ok(sim.s.pause(sim.now, Some(5 * MIN)));
    sim.work(14 * MIN + SEC);
    assert_eq!(kinds(&sim.take()), ["resumed"]);
    assert_eq!(sim.s.status().next_break.unwrap().in_ms, MIN - SEC);
}

/// Stops the app at `sim.now` and starts it again `downtime` later.
fn restart(sim: &mut Sim, downtime: Millis) {
    let snapshot = sim.s.snapshot(sim.now);
    // The snapshot goes through a file.
    let json = serde_json::to_string(&snapshot).unwrap();
    let snapshot: Snapshot = serde_json::from_str(&json).unwrap();
    sim.now += downtime;
    sim.s = Scheduler::restore(sim.s.settings().clone(), snapshot, sim.now);
    sim.s.tick(sim.now, Signals::default());
}

#[test]
fn a_quick_restart_keeps_the_timers() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.work(9 * MIN);
    restart(&mut sim, 5 * SEC);
    assert_eq!(sim.s.status().next_break.unwrap().in_ms, MIN);
    sim.work(sim.now + MIN + SEC);
    assert_eq!(kinds(&sim.take()), ["warning"]);
}

#[test]
fn time_switched_off_counts_as_time_away() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.work(25 * MIN);
    // Off for 2 minutes: longer than an eye break, shorter than a long one.
    restart(&mut sim, 2 * MIN);
    let next = sim.s.status().next_break.unwrap();
    assert_eq!(
        (next.kind, next.in_ms),
        (BreakKind::Long, 6 * MIN),
        "the long timer kept its 24 min (two eye breaks with their warnings took 30 s each)"
    );
    // Off overnight: everything starts fresh.
    restart(&mut sim, 10 * 60 * MIN);
    let next = sim.s.status().next_break.unwrap();
    assert_eq!((next.kind, next.in_ms), (BreakKind::Short, 10 * MIN));
}

#[test]
fn a_pause_survives_a_restart() {
    let mut sim = Sim::new(blinks_only());
    sim.work(30 * SEC);
    ok(sim.s.pause(sim.now, Some(10 * MIN)));
    restart(&mut sim, 5 * SEC);
    let status = sim.s.status();
    assert_eq!(status.state, State::Paused);
    assert_eq!(status.paused_until, Some(10 * MIN + 30 * SEC));
    sim.work(10 * MIN + 31 * SEC);
    assert_eq!(kinds(&sim.take()), ["resumed"]);

    // A pause until resumed also survives, however long the app was closed.
    ok(sim.s.pause(sim.now, None));
    restart(&mut sim, 3 * 60 * MIN);
    assert_eq!(sim.s.status().state, State::Paused);
    assert_eq!(sim.s.status().paused_until, None);
}

#[test]
fn a_pause_that_ran_out_while_closed_ends_on_the_first_tick() {
    let mut sim = Sim::new(blinks_only());
    ok(sim.s.pause(0, Some(10 * MIN)));
    let snapshot = sim.s.snapshot(0);
    let mut s = Scheduler::restore(blinks_only(), snapshot, 20 * MIN);
    assert_eq!(
        s.tick(20 * MIN, Signals::default()).events,
        vec![Event::Resumed]
    );
    assert_eq!(s.status().state, State::Working);
}

#[test]
fn a_snapshot_from_another_version_still_loads() {
    let snapshot: Snapshot =
        serde_json::from_str(r#"{"savedAt": 5, "shortMs": 7, "future": true}"#).unwrap();
    assert_eq!(
        snapshot,
        Snapshot {
            saved_at: 5,
            short_ms: 7,
            ..Snapshot::default()
        }
    );
    // A clock set back between runs is not time away.
    let s = Scheduler::restore(settings(), snapshot, 0);
    assert_eq!(s.snapshot(0).short_ms, 7);
}

/// Ticks from `sim.now` to `until` with no input since `last_input` (the OS idle time keeps
/// growing across calls, unlike `Sim::run`).
fn no_input_since(sim: &mut Sim, last_input: Millis, until: Millis, base: Signals) {
    while sim.now < until {
        sim.now += TICK;
        let signals = Signals {
            idle_ms: sim.now - last_input,
            ..base
        };
        for e in sim.s.tick(sim.now, signals).events {
            sim.log.push((sim.now, e));
        }
    }
}

#[test]
fn a_call_that_ends_without_input_is_not_time_away() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.work(5 * MIN);
    // A 10-minute webinar without touching the keyboard, which the host then ends: the idle
    // time the OS reports covers the whole call, but the user was watching the screen.
    let call = Signals {
        in_call: true,
        ..Signals::default()
    };
    no_input_since(&mut sim, 5 * MIN, 15 * MIN, call);
    assert!(sim.take().is_empty());
    no_input_since(&mut sim, 5 * MIN, 15 * MIN + SEC, Signals::default());
    assert_eq!(
        kinds(&sim.take()),
        ["warning"],
        "the break that came due during the call follows it"
    );
}

#[test]
fn time_away_after_a_call_counts_from_its_end() {
    let mut s = settings();
    s.blink.enabled = false;
    s.pre_break_warning_secs = 0;
    let mut sim = Sim::new(s);
    let call = Signals {
        in_call: true,
        ..Signals::default()
    };
    no_input_since(&mut sim, 0, 9 * MIN, call);
    // The call ends and the user leaves: away only once the idle threshold has passed since then.
    no_input_since(&mut sim, 0, 9 * MIN + 50 * SEC, Signals::default());
    assert_eq!(sim.s.status().state, State::Working);
    no_input_since(&mut sim, 0, 10 * MIN, Signals::default());
    assert_eq!(sim.s.status().state, State::Idle);
}

#[test]
fn the_wait_before_counting_as_away_is_not_screen_time() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    let mut screen = 0;
    // Ticks once; the last input was at `last_input`.
    let mut tick = |sim: &mut Sim, last_input: Millis| {
        sim.now += TICK;
        let out = sim.s.tick(
            sim.now,
            Signals {
                idle_ms: sim.now - last_input,
                ..Signals::default()
            },
        );
        screen += out.active_ms;
        screen -= out.retracted_ms;
    };
    while sim.now < 5 * MIN {
        let now = sim.now + TICK;
        tick(&mut sim, now);
    }
    // Gone for 3 min: the first minute (the idle threshold) looked like screen time until then.
    while sim.now < 8 * MIN {
        tick(&mut sim, 5 * MIN);
    }
    assert_eq!(sim.s.status().state, State::Idle);
    assert_eq!(screen, 5 * MIN);
    // The long timer only counted the 5 minutes of use: 25 of 30 min left.
    sim.s.set_settings({
        let mut s = sim.s.settings().clone();
        s.short_break.enabled = false;
        s
    });
    assert_eq!(sim.s.status().next_break.unwrap().in_ms, 25 * MIN);
}

/// Ticks every half second from `sim.now` to `until`, the last input at `last_input` (or on
/// every tick when `None`), and returns the screen time counted minus the time taken back.
fn screen_time(sim: &mut Sim, until: Millis, last_input: Option<Millis>) -> i64 {
    let mut screen = 0;
    while sim.now < until {
        sim.now += TICK;
        let idle_ms = last_input.map_or(0, |at| sim.now - at);
        let out = sim.s.tick(
            sim.now,
            Signals {
                idle_ms,
                ..Signals::default()
            },
        );
        screen += out.active_ms as i64 - out.retracted_ms as i64;
    }
    screen
}

#[test]
fn time_before_a_key_press_stays_screen_time_when_the_lid_closes() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    let mut screen = screen_time(&mut sim, 5 * MIN, None);
    // Reading for 40 s without input, a key press, and the lid closes before the next tick.
    screen += screen_time(&mut sim, 5 * MIN + 40 * SEC, Some(5 * MIN));
    let key = sim.now + 200;
    sim.now += 10 * MIN;
    let out = sim.s.tick(
        sim.now,
        Signals {
            idle_ms: sim.now - key,
            ..Signals::default()
        },
    );
    // Away when it wakes, but the 40 s of reading were screen time: the key press says so.
    assert_eq!(sim.s.status().state, State::Idle);
    assert_eq!(out.retracted_ms, 0);
    assert_eq!(screen, (5 * MIN + 40 * SEC) as i64);
}

#[test]
fn time_before_starting_a_break_stays_screen_time_when_the_user_then_leaves() {
    let mut s = settings();
    s.blink.enabled = false;
    s.long_break.enabled = false;
    let mut sim = Sim::new(s);
    let mut screen = screen_time(&mut sim, 9 * MIN + 30 * SEC, None);
    // Reading without input; the warning comes at 10 min and the user clicks "Start now".
    screen += screen_time(&mut sim, 10 * MIN + 5 * SEC, Some(9 * MIN + 30 * SEC));
    assert_eq!(sim.s.status().state, State::Warning);
    let click = sim.now;
    ok(sim.s.take_break(BreakKind::Short, click));
    // The user rests for the break and then leaves.
    screen += screen_time(&mut sim, 12 * MIN, Some(click));
    assert_eq!(sim.s.status().state, State::Idle);
    // Only the wait after the break was taken back; the 30 s of reading before the click stay.
    assert_eq!(screen, (10 * MIN) as i64);
}

const IN_CALL: Signals = Signals {
    idle_ms: 0,
    fullscreen: false,
    fullscreen_open: false,
    in_call: true,
    excluded_app: false,
    tour: false,
};

const FULLSCREEN: Signals = Signals {
    idle_ms: 0,
    fullscreen: true,
    fullscreen_open: true,
    in_call: false,
    excluded_app: false,
    tour: false,
};

/// A fullscreen app is open, and the user is in another window: the Start menu over it, a chat on
/// top of it, or the other display.
const FULLSCREEN_BEHIND: Signals = Signals {
    idle_ms: 0,
    fullscreen: false,
    fullscreen_open: true,
    in_call: false,
    excluded_app: false,
    tour: false,
};

/// The welcome tour is showing in the settings window.
const TOUR: Signals = Signals {
    idle_ms: 0,
    fullscreen: false,
    fullscreen_open: false,
    in_call: false,
    excluded_app: false,
    tour: true,
};

/// Fullscreen apps get minimal reminders (the default).
fn minimal_in_fullscreen() -> Settings {
    let mut s = settings();
    s.smart_pause.fullscreen = RemindPolicy::Minimal;
    s
}

/// Reminders never play over a fullscreen app: they wait.
fn never_in_fullscreen() -> Settings {
    let mut s = settings();
    s.smart_pause.fullscreen = RemindPolicy::Never;
    s
}

#[test]
fn the_minimal_style_marks_every_reminder_and_drops_the_warning() {
    let mut s = settings();
    s.style = ReminderStyle::Minimal;
    let mut sim = Sim::new(s);
    sim.work(10 * MIN);
    sim.rest(10 * MIN + 21 * SEC);
    let log = sim.take();
    // Nine nudges, then the eye break straight away (no warning), then its end.
    assert_eq!(kinds(&log[..9]), ["blink"; 9]);
    assert!(
        log[..9]
            .iter()
            .all(|(_, e)| matches!(e, Event::BlinkNudge { minimal: true, .. }))
    );
    assert_eq!(kinds(&log[9..]), ["break", "break-end"]);
    assert_eq!(log[9].0, 10 * MIN);
    assert!(matches!(
        log[9].1,
        Event::BreakStarted {
            kind: BreakKind::Short,
            minimal: true,
            ..
        }
    ));
    assert!(matches!(
        log[10].1,
        Event::BreakEnded {
            outcome: Outcome::Completed,
            ..
        }
    ));
    assert_eq!(log[10].0, 10 * MIN + 20 * SEC);
}

#[test]
fn the_full_style_is_not_minimal() {
    let mut sim = Sim::new(settings());
    sim.work(10 * MIN + 11 * SEC);
    let log = sim.take();
    assert!(log.iter().all(|(_, e)| !matches!(
        e,
        Event::BlinkNudge { minimal: true, .. } | Event::BreakStarted { minimal: true, .. }
    )));
    assert_eq!(sim.s.current().map(|c| c.minimal), Some(false));
}

#[test]
fn a_fullscreen_app_gets_minimal_reminders_by_default() {
    assert_eq!(minimal_in_fullscreen(), settings());
    let mut sim = Sim::new(settings());
    sim.run(10 * MIN + SEC, FULLSCREEN, false);
    let log = sim.take();
    assert_eq!(kinds(&log[..9]), ["blink"; 9]);
    assert!(matches!(log[0].1, Event::BlinkNudge { minimal: true, .. }));
    assert_eq!(kinds(&log[9..]), ["break"]);
    assert!(matches!(
        log[9].1,
        Event::BreakStarted { minimal: true, .. }
    ));
    let current = sim.s.current().expect("a break is running");
    assert_eq!(current.phase, PhaseKind::Break);
    assert!(current.minimal);
    // Reminders are not held, so the state isn't "holding reminders".
    assert_eq!(sim.s.status().state, State::OnBreak);
}

#[test]
fn without_a_fullscreen_app_the_same_settings_give_full_reminders() {
    let mut sim = Sim::new(minimal_in_fullscreen());
    sim.work(10 * MIN + SEC);
    let log = sim.take();
    assert!(matches!(log[0].1, Event::BlinkNudge { minimal: false, .. }));
    assert_eq!(kinds(&log[9..]), ["warning"]);
}

#[test]
fn a_fullscreen_app_holds_reminders_when_they_never_play_over_one() {
    let mut s = never_in_fullscreen();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.run(12 * MIN, FULLSCREEN, false);
    assert!(sim.take().is_empty());
    assert_eq!(sim.s.status().state, State::Busy);
    assert_eq!(sim.s.status().held_by, Some(Hold::Fullscreen));
    // Out of fullscreen for good, the overdue break is warned about two minutes later.
    sim.work(12 * MIN + FULLSCREEN_LINGERS_MS - TICK);
    assert!(sim.take().is_empty());
    assert_eq!(sim.s.status().held_by, Some(Hold::Fullscreen));
    sim.work(12 * MIN + FULLSCREEN_LINGERS_MS + SEC);
    assert_eq!(kinds(&sim.take()), ["warning"]);
    assert_eq!(sim.s.status().held_by, None);
}

#[test]
fn a_fullscreen_app_that_is_open_holds_reminders_whatever_window_is_in_front() {
    // Seen on Windows with 1.5.0 ("Never"): the Windows key over a fullscreen game, and the break
    // that was waiting covered the game. Here the Start menu stays open for minutes.
    let mut sim = Sim::new(never_in_fullscreen());
    sim.run(12 * MIN, FULLSCREEN, false);
    sim.run(17 * MIN, FULLSCREEN_BEHIND, false);
    sim.run(20 * MIN, FULLSCREEN, false);
    assert!(sim.take().is_empty());
    assert_eq!(sim.s.status().held_by, Some(Hold::Fullscreen));
    // One the user was never in while Blink ran (a film on the other display) does too.
    let mut sim = Sim::new(never_in_fullscreen());
    sim.run(12 * MIN, FULLSCREEN_BEHIND, false);
    assert!(sim.take().is_empty());
    assert_eq!(sim.s.status().held_by, Some(Hold::Fullscreen));
    // Not for ever, like every hold.
    sim.run(MAX_HOLD_MS + SEC, FULLSCREEN_BEHIND, false);
    assert_eq!(sim.s.status().outlasted, Some(Hold::Fullscreen));
}

#[test]
fn leaving_a_fullscreen_app_for_a_moment_starts_no_reminder() {
    // A game that minimises itself at the Windows key: nothing fullscreen is open meanwhile.
    let mut sim = Sim::new(never_in_fullscreen());
    sim.run(12 * MIN, FULLSCREEN, false);
    for i in 0..5 {
        let at = 12 * MIN + i * 3 * MIN;
        sim.work(at + FULLSCREEN_LINGERS_MS - SEC);
        assert_eq!(sim.s.status().held_by, Some(Hold::Fullscreen));
        sim.run(at + 3 * MIN, FULLSCREEN, false);
    }
    assert!(sim.take().is_empty());
    // It is one hold: looking away now and then doesn't start its two hours over.
    sim.run(MAX_HOLD_MS + SEC, FULLSCREEN, false);
    assert_eq!(sim.s.status().outlasted, Some(Hold::Fullscreen));
}

#[test]
fn an_overdue_long_break_after_fullscreen_becomes_an_eye_break_and_resets_the_cycle() {
    // A 70-minute film: both eye break (10 min) and long break (30 min) are overdue.
    let mut s = never_in_fullscreen();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.run(70 * MIN, FULLSCREEN, true);
    assert!(sim.take().is_empty());
    assert_eq!(sim.s.status().held_by, Some(Hold::Fullscreen));
    // Two minutes after quitting, the overdue break comes as an eye break, not a long break.
    sim.work(70 * MIN + FULLSCREEN_LINGERS_MS - TICK);
    assert!(sim.take().is_empty());
    sim.work(70 * MIN + FULLSCREEN_LINGERS_MS + SEC);
    let log = sim.take();
    assert_eq!(kinds(&log), ["warning"]);
    assert!(matches!(
        log[0].1,
        Event::WarningStarted {
            kind: BreakKind::Short,
            ..
        }
    ));
    // And the long-break cycle started fresh from zero.
    assert!(sim.s.snapshot(sim.now).long_ms <= SEC);
}

#[test]
fn with_eye_breaks_off_an_overdue_long_break_still_comes_after_fullscreen() {
    let mut s = never_in_fullscreen();
    s.blink.enabled = false;
    s.short_break.enabled = false;
    let mut sim = Sim::new(s);
    sim.run(40 * MIN, FULLSCREEN, true);
    assert!(sim.take().is_empty());
    sim.work(40 * MIN + FULLSCREEN_LINGERS_MS + SEC);
    let log = sim.take();
    assert_eq!(kinds(&log), ["warning"]);
    assert!(matches!(
        log[0].1,
        Event::WarningStarted {
            kind: BreakKind::Long,
            ..
        }
    ));
}

#[test]
fn an_open_fullscreen_app_only_matters_where_reminders_never_play_over_one() {
    // The user works in another window: full reminders, which step back on the display with the
    // app (`layout::Plan`).
    for choice in [RemindPolicy::Minimal, RemindPolicy::Always] {
        let mut s = settings();
        s.smart_pause.fullscreen = choice;
        s.blink.enabled = false;
        let mut sim = Sim::new(s);
        sim.run(10 * MIN + 11 * SEC, FULLSCREEN_BEHIND, false);
        let log = sim.take();
        assert_eq!(
            kinds(&log),
            ["warning", "warning-end", "break"],
            "{choice:?}"
        );
        assert!(matches!(
            log[2].1,
            Event::BreakStarted { minimal: false, .. }
        ));
    }
    // And it never stands in for the user: without input they are away, film or no film.
    for choice in [RemindPolicy::Never, RemindPolicy::Minimal] {
        let mut s = settings();
        s.smart_pause.fullscreen = choice;
        let mut sim = Sim::new(s);
        sim.run(5 * MIN, FULLSCREEN_BEHIND, true);
        assert_eq!(sim.s.status().state, State::Idle, "{choice:?}");
    }
}

#[test]
fn a_warning_never_runs_out_into_a_break_over_a_fullscreen_app() {
    // The user goes back to the game in the warning's last seconds, too late for the app to have
    // stayed (`FULLSCREEN_SETTLES_MS`): the break waits, and doesn't cover it.
    let mut s = never_in_fullscreen();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.work(10 * MIN + 8 * SEC);
    assert_eq!(kinds(&sim.take()), ["warning"]);
    sim.run(11 * MIN, FULLSCREEN, false);
    let log = sim.take();
    assert_eq!(kinds(&log), ["warning-end"]);
    assert_eq!(log[0].0, 10 * MIN + 10 * SEC);
    assert!(matches!(
        log[0].1,
        Event::WarningEnded {
            outcome: Outcome::Cancelled,
            ..
        }
    ));
    // It is still due.
    sim.work(11 * MIN + FULLSCREEN_LINGERS_MS + SEC);
    assert_eq!(kinds(&sim.take()), ["warning"]);
}

#[test]
fn no_hold_lasts_for_ever_reminders_come_minimised_after_two_hours() {
    // Something keeps the microphone open all day (a headset, a dictation tool) while the user
    // works: it is not a call, and must not silence every reminder for good.
    let mut s = settings();
    s.blink.enabled = false;
    s.long_break.enabled = false;
    let mut sim = Sim::new(s);
    sim.run(MAX_HOLD_MS, IN_CALL, false);
    assert!(sim.take().is_empty());
    assert_eq!(sim.s.status().held_by, Some(Hold::Call));
    assert_eq!(sim.s.status().outlasted, None);
    // Two hours on, the break that was held comes: in its minimal form, without a warning,
    // because this may be a call after all.
    sim.run(MAX_HOLD_MS + SEC, IN_CALL, false);
    let log = sim.take();
    assert_eq!(kinds(&log), ["break"]);
    assert!(matches!(
        log[0].1,
        Event::BreakStarted { minimal: true, .. }
    ));
    assert_eq!(sim.s.status().outlasted, Some(Hold::Call));
    // And so do the ones after it, on time, for as long as the microphone stays open.
    sim.run(MAX_HOLD_MS + 10 * MIN + 30 * SEC, IN_CALL, false);
    let log = sim.take();
    assert_eq!(kinds(&log), ["break-end", "break"]);
    assert!(matches!(
        log[1].1,
        Event::BreakStarted { minimal: true, .. }
    ));
    assert_eq!(sim.s.status().state, State::OnBreak);
    // The microphone closes: reminders are full again, and a new call is held like the first.
    sim.work(MAX_HOLD_MS + 21 * MIN);
    let log = sim.take();
    assert_eq!(
        kinds(&log),
        ["break-end", "warning", "warning-end", "break"]
    );
    assert!(matches!(
        log[3].1,
        Event::BreakStarted { minimal: false, .. }
    ));
    assert_eq!(sim.s.status().outlasted, None);
    sim.work(MAX_HOLD_MS + 23 * MIN);
    sim.take();
    sim.run(MAX_HOLD_MS + 40 * MIN, IN_CALL, false);
    assert!(sim.take().is_empty());
    assert_eq!(sim.s.status().held_by, Some(Hold::Call));
}

#[test]
fn a_call_that_ends_in_front_of_a_fullscreen_app_starts_that_apps_own_hold() {
    let mut s = never_in_fullscreen();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    let both = Signals {
        in_call: true,
        ..FULLSCREEN
    };
    // A call shared from a fullscreen app, almost as long as a hold may last.
    sim.run(MAX_HOLD_MS - MIN, both, false);
    assert_eq!(sim.s.status().held_by, Some(Hold::Call));
    // The call ends, the app stays: reminders wait for it as asked, from now.
    sim.run(MAX_HOLD_MS + 30 * MIN, FULLSCREEN, false);
    assert!(sim.take().is_empty());
    let status = sim.s.status();
    assert_eq!(
        (status.held_by, status.outlasted),
        (Some(Hold::Fullscreen), None)
    );
}

#[test]
fn a_fullscreen_app_holds_reminders_for_two_hours_at_most_too() {
    let mut s = never_in_fullscreen();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.run(MAX_HOLD_MS, FULLSCREEN, true);
    assert!(sim.take().is_empty());
    assert_eq!(sim.s.status().held_by, Some(Hold::Fullscreen));
    sim.run(MAX_HOLD_MS + SEC, FULLSCREEN, true);
    let log = sim.take();
    assert_eq!(kinds(&log), ["break"]);
    assert!(matches!(
        log[0].1,
        Event::BreakStarted { minimal: true, .. }
    ));
    assert_eq!(sim.s.status().outlasted, Some(Hold::Fullscreen));
}

#[test]
fn time_asleep_is_no_part_of_a_hold() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.run(90 * MIN, IN_CALL, false);
    // The lid closes for an hour with the call's app still open, and the call goes on after.
    sim.now += 60 * MIN;
    sim.run(sim.now + 60 * MIN, IN_CALL, false);
    assert!(sim.take().is_empty());
    assert_eq!(sim.s.status().held_by, Some(Hold::Call));
}

#[test]
fn a_fullscreen_app_gets_full_reminders_when_they_always_play() {
    let mut s = settings();
    s.blink.enabled = false;
    s.smart_pause.fullscreen = RemindPolicy::Always;
    let mut sim = Sim::new(s);
    // A film without touching anything is still screen time, so the break is due on time.
    sim.run(10 * MIN + 11 * SEC, FULLSCREEN, true);
    let log = sim.take();
    assert_eq!(kinds(&log), ["warning", "warning-end", "break"]);
    assert_eq!(log[0].0, 10 * MIN);
    assert!(matches!(
        log[2].1,
        Event::BreakStarted { minimal: false, .. }
    ));
}

#[test]
fn watching_fullscreen_without_input_is_never_time_away_while_reminders_wait() {
    let mut s = never_in_fullscreen();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.run(12 * MIN, FULLSCREEN, true);
    assert_eq!(sim.s.status().state, State::Busy);
    // The film ends: the break that became due during it comes soon after.
    sim.work(12 * MIN + FULLSCREEN_LINGERS_MS + SEC);
    assert_eq!(kinds(&sim.take()), ["warning"]);
}

/// Ticks from `sim.now` to `until` with `signals` and no input since `since`; returns the
/// screen time counted, less what was taken back.
fn unattended(sim: &mut Sim, since: Millis, until: Millis, signals: Signals) -> Millis {
    let mut screen: Millis = 0;
    while sim.now < until {
        sim.now += TICK;
        let out = sim.s.tick(
            sim.now,
            Signals {
                idle_ms: sim.now - since,
                ..signals
            },
        );
        screen = screen + out.active_ms - out.retracted_ms;
        sim.log.extend(out.events.into_iter().map(|e| (sim.now, e)));
    }
    screen
}

#[test]
fn an_app_left_fullscreen_stands_in_for_the_user_only_for_some_hours() {
    for choice in [
        RemindPolicy::Never,
        RemindPolicy::Minimal,
        RemindPolicy::Always,
    ] {
        let mut s = settings();
        s.blink.enabled = false;
        s.smart_pause.fullscreen = choice;
        let mut sim = Sim::new(s);
        // Left in front all night, nothing touched.
        let screen = unattended(&mut sim, 0, 12 * 60 * MIN, FULLSCREEN);
        assert_eq!(sim.s.status().state, State::Idle, "{choice:?}");
        assert_eq!(sim.s.status().held_by, None, "{choice:?}");
        // Screen time stops with the reminders: a break (during which nothing is counted) may
        // push the end out a little, never past the limit by more than a break.
        assert!(
            screen <= MAX_UNATTENDED_MS && screen > MAX_UNATTENDED_MS - 60 * MIN,
            "{choice:?}: {screen}"
        );
        // Nothing plays to an empty room after it: no held break, no nudge.
        let last = sim.take().last().map_or(0, |(at, _)| *at);
        assert!(last < MAX_UNATTENDED_MS, "{choice:?}: {last}");
        // Back at the keyboard, the app still fullscreen: it counts again, with fresh timers.
        sim.run(sim.now + SEC, FULLSCREEN, false);
        let status = sim.s.status();
        if choice == RemindPolicy::Never {
            assert_eq!(status.held_by, Some(Hold::Fullscreen));
        } else {
            assert_eq!(status.state, State::Working, "{choice:?}");
            assert_eq!(status.next_break.unwrap().in_ms, 10 * MIN - SEC);
        }
    }
}

#[test]
fn with_pause_while_away_off_a_fullscreen_app_stands_in_for_as_long_as_it_is_there() {
    // Who is never counted as away keeps minimal reminders over a stream however long it runs:
    // without the fullscreen app they would become breaks that cover it.
    let mut s = settings();
    s.blink.enabled = false;
    s.smart_pause.idle_enabled = false;
    let mut sim = Sim::new(s);
    unattended(&mut sim, 0, MAX_UNATTENDED_MS + 30 * MIN, FULLSCREEN);
    let log = sim.take();
    assert!(log.iter().any(|(at, _)| *at > MAX_UNATTENDED_MS));
    assert!(log.iter().all(|(_, e)| matches!(
        e,
        Event::BreakStarted { minimal: true, .. } | Event::BreakEnded { .. }
    )));
}

#[test]
fn a_clock_set_back_after_a_call_does_not_switch_off_being_away() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.run(5 * MIN, IN_CALL, true);
    // The call is over and the clock goes back three minutes (a correction), with nobody at
    // the keyboard. The end of the call must not stay in the future, where no time away would
    // be counted until the clock caught up: the user is away after the usual minute.
    sim.now -= 3 * MIN;
    let until = sim.now + 2 * MIN;
    unattended(&mut sim, 0, until, Signals::default());
    assert_eq!(sim.s.status().state, State::Idle);
}

#[test]
fn a_microphone_left_open_stands_in_for_the_user_only_for_some_hours() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    // Listening without touching anything is screen time, and reminders wait...
    let screen = unattended(&mut sim, 0, MAX_HOLD_MS - MIN, IN_CALL);
    assert_eq!(sim.s.status().held_by, Some(Hold::Call));
    assert_eq!(screen, MAX_HOLD_MS - MIN);
    assert!(sim.take().is_empty());
    // ...for two hours; then they play minimised, as long as somebody may be there.
    unattended(&mut sim, 0, MAX_UNATTENDED_MS - MIN, IN_CALL);
    assert_eq!(sim.s.status().outlasted, Some(Hold::Call));
    let log = sim.take();
    assert!(!log.is_empty());
    assert!(log.iter().all(|(_, e)| matches!(
        e,
        Event::BreakStarted { minimal: true, .. } | Event::BreakEnded { .. }
    )));
    // After four hours without any input nobody is: away, and nothing plays to the empty room.
    unattended(&mut sim, 0, MAX_UNATTENDED_MS + MIN, IN_CALL);
    sim.take();
    unattended(&mut sim, 0, 12 * 60 * MIN, IN_CALL);
    let status = sim.s.status();
    assert_eq!(status.state, State::Idle);
    assert_eq!((status.held_by, status.outlasted), (None, None));
    assert!(sim.take().is_empty());
}

/// A call in a fullscreen window.
const FULLSCREEN_CALL: Signals = Signals {
    in_call: true,
    ..FULLSCREEN
};

/// Calls get minimal reminders (the default).
fn minimal_in_calls() -> Settings {
    let mut s = minimal_in_fullscreen();
    s.smart_pause.calls = RemindPolicy::Minimal;
    s
}

#[test]
fn a_call_gets_minimal_reminders_by_default() {
    assert_eq!(Settings::default().smart_pause.calls, RemindPolicy::Minimal);
    // In a window or fullscreen, whether or not Blink can tell which.
    for signals in [IN_CALL, FULLSCREEN_CALL] {
        let mut sim = Sim::new(minimal_in_calls());
        sim.run(10 * MIN + SEC, signals, true);
        let log = sim.take();
        assert!(kinds(&log).contains(&"blink"));
        // The break comes on time and without a warning.
        assert_eq!(kinds(&log).last(), Some(&"break"));
        assert!(log.iter().all(|(_, e)| matches!(
            e,
            Event::BlinkNudge { minimal: true, .. } | Event::BreakStarted { minimal: true, .. }
        )));
        let status = sim.s.status();
        assert_eq!((status.held_by, status.outlasted), (None, None));
        // Listening without touching anything is still no time away.
        sim.run(19 * MIN, signals, true);
        assert_eq!(sim.s.status().state, State::Working);
    }
}

#[test]
fn a_break_that_falls_due_while_dictating_waits_and_comes_in_full() {
    let mut s = minimal_in_calls();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.work(10 * MIN - 5 * SEC);
    sim.run(10 * MIN + 30 * SEC, IN_CALL, false);
    assert!(sim.take().is_empty());
    assert_eq!(sim.s.status().held_by, Some(Hold::Call));
    sim.work(10 * MIN + 50 * SEC);
    let log = sim.take();
    assert_eq!(kinds(&log), ["warning", "warning-end", "break"]);
    assert!(matches!(
        log[2].1,
        Event::BreakStarted { minimal: false, .. }
    ));
}

#[test]
fn a_call_that_starts_during_a_warning_turns_the_break_into_its_line_once_it_is_a_call() {
    let mut s = minimal_in_calls();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.work(10 * MIN + 3 * SEC);
    assert_eq!(kinds(&sim.take()), ["warning"]);
    let call = sim.now;
    sim.run(call + CALL_SETTLES_MS, IN_CALL, false);
    assert_eq!(kinds(&sim.take()), ["warning-end"]);
    sim.run(call + CALL_SETTLES_MS + SEC, IN_CALL, false);
    let log = sim.take();
    assert_eq!(kinds(&log), ["break"]);
    assert!(matches!(
        log[0].1,
        Event::BreakStarted { minimal: true, .. }
    ));
}

#[test]
fn in_a_fullscreen_call_the_choice_that_asks_for_less_decides() {
    use RemindPolicy::{Always, Minimal, Never};
    let full = ["warning", "warning-end", "break"].as_slice();
    for (fullscreen, calls, expected, held_by) in [
        (Never, Never, [].as_slice(), Some(Hold::Call)),
        (Never, Minimal, &[], Some(Hold::Fullscreen)),
        (Never, Always, &[], Some(Hold::Fullscreen)),
        (Minimal, Never, &[], Some(Hold::Call)),
        (Always, Never, &[], Some(Hold::Call)),
        (Minimal, Minimal, &["break"], None),
        (Minimal, Always, &["break"], None),
        (Always, Minimal, &["break"], None),
        (Always, Always, full, None),
    ] {
        let mut s = settings();
        s.blink.enabled = false;
        s.smart_pause.fullscreen = fullscreen;
        s.smart_pause.calls = calls;
        let mut sim = Sim::new(s);
        sim.run(10 * MIN + 12 * SEC, FULLSCREEN_CALL, false);
        let log = sim.take();
        assert_eq!(kinds(&log), expected, "{fullscreen:?}, {calls:?}");
        assert_eq!(sim.s.status().held_by, held_by);
        if let Some((_, Event::BreakStarted { minimal, .. })) = log.last() {
            assert_eq!(*minimal, expected != full, "{fullscreen:?}, {calls:?}");
        }
    }
}

#[test]
fn watching_fullscreen_without_input_is_not_time_away_with_minimal_reminders() {
    let mut s = minimal_in_fullscreen();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    // Ten minutes of a film without touching anything: far past the 60 s idle threshold.
    sim.run(10 * MIN + SEC, FULLSCREEN, true);
    assert_eq!(kinds(&sim.take()), ["break"]);
}

#[test]
fn a_warning_becomes_a_minimal_break_when_a_fullscreen_app_comes_to_the_front() {
    let mut s = minimal_in_fullscreen();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.work(10 * MIN + 3 * SEC);
    assert_eq!(kinds(&sim.take()), ["warning"]);
    // Once the app has stayed in front for a few seconds.
    sim.run(
        10 * MIN + 3 * SEC + FULLSCREEN_SETTLES_MS,
        FULLSCREEN,
        false,
    );
    assert!(sim.take().is_empty());
    sim.run(
        10 * MIN + 4 * SEC + FULLSCREEN_SETTLES_MS,
        FULLSCREEN,
        false,
    );
    let log = sim.take();
    assert_eq!(kinds(&log), ["warning-end", "break"]);
    assert_eq!(log[0].0, 10 * MIN + 3 * SEC + TICK + FULLSCREEN_SETTLES_MS);
    assert!(matches!(
        log[0].1,
        Event::WarningEnded {
            outcome: Outcome::Cancelled,
            ..
        }
    ));
    assert!(matches!(
        log[1].1,
        Event::BreakStarted { minimal: true, .. }
    ));
}

#[test]
fn a_moment_of_fullscreen_leaves_a_warning_and_its_break_as_they_are() {
    // Windows' shell counts any window over a whole display as a fullscreen app, and its word
    // can come and go within a reading or two (the adapters read it every two seconds).
    for choice in [RemindPolicy::Minimal, RemindPolicy::Never] {
        let mut s = settings();
        s.smart_pause.fullscreen = choice;
        s.blink.enabled = false;
        let mut sim = Sim::new(s);
        sim.work(10 * MIN + SEC);
        assert_eq!(kinds(&sim.take()), ["warning"]);
        // Two readings of "fullscreen", then none.
        sim.run(10 * MIN + 5 * SEC, FULLSCREEN, false);
        sim.work(10 * MIN + 11 * SEC);
        let log = sim.take();
        assert_eq!(kinds(&log), ["warning-end", "break"], "{choice:?}");
        assert!(matches!(
            log[0].1,
            Event::WarningEnded {
                outcome: Outcome::Started,
                ..
            }
        ));
        assert!(matches!(
            log[1].1,
            Event::BreakStarted { minimal: false, .. }
        ));
        // Gaps between the moments don't add up: each starts the count over.
        let mut s = settings();
        s.smart_pause.fullscreen = choice;
        s.blink.enabled = false;
        let mut sim = Sim::new(s);
        sim.work(10 * MIN + SEC);
        sim.take();
        for at in [3, 6, 9] {
            sim.run(10 * MIN + at * SEC, FULLSCREEN, false);
            sim.work(10 * MIN + at * SEC + TICK);
        }
        sim.work(10 * MIN + 11 * SEC);
        let log = sim.take();
        assert!(matches!(
            log[1].1,
            Event::BreakStarted { minimal: false, .. }
        ));
    }
}

#[test]
fn a_fullscreen_app_that_stays_withdraws_a_warning_when_reminders_never_play_over_one() {
    let mut s = never_in_fullscreen();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.work(10 * MIN + SEC);
    assert_eq!(kinds(&sim.take()), ["warning"]);
    sim.run(
        10 * MIN + SEC + FULLSCREEN_SETTLES_MS + TICK,
        FULLSCREEN,
        false,
    );
    let log = sim.take();
    assert_eq!(kinds(&log), ["warning-end"]);
    assert!(matches!(
        log[0].1,
        Event::WarningEnded {
            outcome: Outcome::Cancelled,
            ..
        }
    ));
    assert_eq!(sim.s.status().held_by, Some(Hold::Fullscreen));
}

/// A long break that has just begun, as its screen is still the user's.
fn long_break_begun(mut s: Settings) -> Sim {
    s.blink.enabled = false;
    s.short_break.enabled = false;
    s.long_break.enabled = true;
    let mut sim = Sim::new(s);
    let limit = secs_of(sim.s.settings().long_break.interval_secs) + MIN;
    let (_, minimal) = work_until_break(&mut sim, limit);
    assert!(!minimal);
    sim.take();
    sim
}

fn secs_of(secs: u32) -> Millis {
    Millis::from(secs) * SEC
}

#[test]
fn a_long_break_gives_way_to_a_fullscreen_app_and_goes_on_as_its_line() {
    let mut sim = long_break_begun(minimal_in_fullscreen());
    let events = sim.s.give_way(sim.now);
    assert!(matches!(
        events[..],
        [
            Event::BreakEnded {
                kind: BreakKind::Long,
                outcome: Outcome::Cancelled
            },
            Event::BreakStarted {
                kind: BreakKind::Long,
                minimal: true,
                ..
            }
        ]
    ));
    // Its other screens ask too: there is nothing left to give way.
    assert!(sim.s.give_way(sim.now).is_empty());
}

#[test]
fn a_long_break_is_withdrawn_for_a_fullscreen_app_that_gets_no_reminders_and_comes_back() {
    let mut sim = long_break_begun(never_in_fullscreen());
    let events = sim.s.give_way(sim.now);
    assert!(matches!(
        events[..],
        [Event::BreakEnded {
            outcome: Outcome::Cancelled,
            ..
        }]
    ));
    // Nothing while the app is there; the break is warned about again some time after.
    sim.run(sim.now + 30 * MIN, FULLSCREEN, false);
    assert!(sim.take().is_empty());
    sim.run(sim.now + 5 * MIN, Signals::default(), false);
    assert_eq!(kinds(&sim.take())[..2], ["warning", "warning-end"]);
}

#[test]
fn a_long_break_keeps_the_screen_when_reminders_always_play_in_full() {
    let mut s = minimal_in_fullscreen();
    s.smart_pause.fullscreen = RemindPolicy::Always;
    let mut sim = long_break_begun(s);
    assert!(sim.s.give_way(sim.now).is_empty());
    assert!(sim.s.current().is_some_and(|c| !c.minimal));
}

#[test]
fn a_fullscreen_app_in_front_when_a_break_is_due_still_gets_no_warning() {
    // Only a warning already showing waits for the app to stay: one in front when the break is
    // due gets its minimal break at once, as before.
    let mut s = minimal_in_fullscreen();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.work(10 * MIN - SEC);
    sim.run(10 * MIN + SEC, FULLSCREEN, false);
    let log = sim.take();
    assert_eq!(kinds(&log), ["break"]);
    assert!(matches!(
        log[0].1,
        Event::BreakStarted { minimal: true, .. }
    ));
}

#[test]
fn a_break_keeps_its_form_when_the_fullscreen_app_leaves() {
    let mut s = minimal_in_fullscreen();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.run(10 * MIN + SEC, FULLSCREEN, false);
    sim.take();
    sim.work(10 * MIN + 5 * SEC);
    assert!(sim.s.current().is_some_and(|c| c.minimal));
    // And one taken by hand while the fullscreen app is in front is minimal too.
    let mut sim = Sim::new(minimal_in_fullscreen());
    sim.run(MIN / 2, FULLSCREEN, false);
    let events = ok(sim.s.take_break(BreakKind::Long, sim.now));
    assert!(matches!(
        events[0],
        Event::BreakStarted {
            kind: BreakKind::Long,
            minimal: true,
            ..
        }
    ));
}

#[test]
fn a_minimal_break_can_be_skipped_and_snoozed_unless_strict() {
    let mut s = settings();
    s.style = ReminderStyle::Minimal;
    s.blink.enabled = false;
    let mut sim = Sim::new(s.clone());
    sim.work(10 * MIN + SEC);
    assert_eq!(kinds(&sim.take()), ["break"]);
    let events = ok(sim.s.snooze(sim.now));
    assert!(matches!(
        events[0],
        Event::BreakEnded {
            outcome: Outcome::Snoozed,
            ..
        }
    ));
    // It comes back after the snooze time, again without a warning.
    sim.work(12 * MIN + 2 * SEC);
    assert_eq!(kinds(&sim.take()), ["break"]);
    ok(sim.s.skip(sim.now));

    s.strict_mode = true;
    let mut sim = Sim::new(s);
    sim.work(10 * MIN + SEC);
    assert_eq!(sim.s.skip(sim.now), Err(CommandError::Strict));
}

#[test]
fn sleeping_through_a_break_also_rests_the_timers_it_does_not_cover() {
    let mut s = settings();
    s.blink.enabled = false;
    s.pre_break_warning_secs = 0;
    let mut sim = Sim::new(s);
    sim.work(10 * MIN + SEC);
    assert_eq!(kinds(&sim.take()), ["break"]);
    // The lid is closed during the eye break and opened the next morning.
    sim.now += 8 * 60 * MIN;
    let events = sim.s.tick(sim.now, Signals::default()).events;
    assert_eq!(
        events,
        [Event::BreakEnded {
            kind: BreakKind::Short,
            outcome: Outcome::Completed
        }]
    );
    // The long break's timer starts over too: it is a full interval away again.
    sim.s.set_settings({
        let mut s = sim.s.settings().clone();
        s.short_break.enabled = false;
        s
    });
    assert_eq!(sim.s.status().next_break.unwrap().in_ms, 30 * MIN);
}

#[test]
fn a_clock_set_back_ends_the_running_break_instead_of_stretching_it() {
    let mut s = settings();
    s.blink.enabled = false;
    s.pre_break_warning_secs = 0;
    let mut sim = Sim::new(s);
    let start = 100 * 60 * MIN;
    sim.now = start;
    sim.s = Scheduler::new(sim.s.settings().clone());
    sim.s.tick(start, Signals::default());
    sim.work(start + 10 * MIN + SEC);
    assert_eq!(kinds(&sim.take()), ["break"]);
    // An hour back: the break would otherwise stay up for an hour and twenty seconds.
    sim.now -= 60 * MIN;
    let events = sim.s.tick(sim.now, Signals::default()).events;
    assert_eq!(
        events,
        [Event::BreakEnded {
            kind: BreakKind::Short,
            outcome: Outcome::Completed
        }]
    );
    assert_eq!(sim.s.status().state, State::Working);
    // Time goes on from the new clock.
    sim.work(sim.now + 10 * MIN);
    assert_eq!(kinds(&sim.take()), ["break"]);
}

#[test]
fn a_clock_set_back_restarts_the_warning_with_fresh_times() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s.clone());
    let start = 100 * 60 * MIN;
    sim.now = start;
    sim.s = Scheduler::new(s);
    sim.s.tick(start, Signals::default());
    sim.work(start + 10 * MIN + 2 * SEC);
    assert_eq!(kinds(&sim.take()), ["warning"]);
    sim.now -= 60 * MIN;
    let back = sim.now;
    sim.work(back + SEC);
    let log = sim.take();
    assert_eq!(kinds(&log), ["warning-end", "warning"]);
    assert!(matches!(
        log[0].1,
        Event::WarningEnded {
            outcome: Outcome::Cancelled,
            ..
        }
    ));
    assert!(
        matches!(log[1].1, Event::WarningStarted { started_at, ends_at, .. } if started_at == back + 2 * TICK && ends_at == started_at + 10 * SEC)
    );
}

#[test]
fn a_break_taken_by_hand_starts_a_running_minimal_break_over() {
    let mut s = settings();
    s.style = ReminderStyle::Minimal;
    s.blink.enabled = false;
    let mut sim = Sim::new(s.clone());
    sim.work(10 * MIN + 5 * SEC);
    assert_eq!(kinds(&sim.take()), ["break"]);
    let events = ok(sim.s.take_break(BreakKind::Long, sim.now));
    assert_eq!(
        events[0],
        Event::BreakEnded {
            kind: BreakKind::Short,
            outcome: Outcome::Cancelled
        }
    );
    assert!(
        matches!(events[1], Event::BreakStarted { kind: BreakKind::Long, started_at, minimal: true, .. } if started_at == sim.now)
    );
    assert_eq!(events.len(), 2);
    // An eye break asked for during a minimal long break ends the long break for good: it must
    // not start again the moment the eye break is over.
    ok(sim.s.take_break(BreakKind::Short, sim.now));
    sim.take();
    let until = sim.now + 5 * MIN;
    sim.work(until);
    assert_eq!(kinds(&sim.take()), ["break-end"]);
    assert_eq!(sim.s.status().state, State::Working);
    // A break that covers the screen, or a strict one, is left alone.
    let mut sim = Sim::new(settings());
    ok(sim.s.take_break(BreakKind::Short, sim.now));
    assert_eq!(
        sim.s.take_break(BreakKind::Short, sim.now),
        Err(CommandError::AlreadyOnBreak)
    );
    s.strict_mode = true;
    let mut sim = Sim::new(s);
    ok(sim.s.take_break(BreakKind::Short, sim.now));
    assert_eq!(
        sim.s.take_break(BreakKind::Long, sim.now),
        Err(CommandError::AlreadyOnBreak)
    );
}

// ── Rested or worked through ───────────────────────────────────────────────────────────────────

/// Settings with only one kind of break, without a warning, in the given style.
fn one_break(kind: BreakKind, style: ReminderStyle) -> Settings {
    let mut s = settings();
    s.blink.enabled = false;
    s.pre_break_warning_secs = 0;
    s.style = style;
    match kind {
        BreakKind::Short => s.long_break.enabled = false,
        BreakKind::Long => s.short_break.enabled = false,
    }
    s
}

/// Works until the break starts, then plays it with input at `inputs` (times from the break's
/// start). Returns how it ended, and the time to the next break right after.
fn break_with_inputs(
    kind: BreakKind,
    style: ReminderStyle,
    inputs: &[Millis],
) -> (Outcome, Millis) {
    let mut sim = Sim::new(one_break(kind, style));
    let interval = match kind {
        BreakKind::Short => 10 * MIN,
        BreakKind::Long => 30 * MIN,
    };
    sim.work(interval);
    let log = sim.take();
    assert!(
        matches!(log[..], [(_, Event::BreakStarted { minimal, .. })] if minimal == (style == ReminderStyle::Minimal)),
        "{log:?}"
    );
    let start = sim.now;
    let length = match kind {
        BreakKind::Short => 20 * SEC,
        BreakKind::Long => 5 * MIN,
    };
    let inputs: Vec<Millis> = inputs.iter().map(|t| start + t).collect();
    sim.touch(start + length, start, &inputs);
    let log = sim.take();
    let [(at, Event::BreakEnded { outcome, .. })] = log[..] else {
        panic!("expected the break to end: {log:?}");
    };
    assert_eq!(at, start + length, "the break runs its full length");
    (outcome, sim.s.status().next_break.unwrap().in_ms)
}

const KINDS: [BreakKind; 2] = [BreakKind::Short, BreakKind::Long];
const STYLES: [ReminderStyle; 2] = [ReminderStyle::Full, ReminderStyle::Minimal];

/// Input every half second from `from` to `to`, as when typing.
fn typing(from: Millis, to: Millis) -> Vec<Millis> {
    (from / TICK..=to / TICK).map(|i| i * TICK).collect()
}

#[test]
fn a_break_without_input_is_rested() {
    for kind in KINDS {
        for style in STYLES {
            let (outcome, _) = break_with_inputs(kind, style, &[]);
            assert_eq!(outcome, Outcome::Completed, "{kind:?} {style:?}");
        }
    }
}

#[test]
fn one_touch_of_the_mouse_doesnt_make_a_break_worked_through() {
    for kind in KINDS {
        for style in STYLES {
            let (outcome, _) = break_with_inputs(kind, style, &[7 * SEC]);
            assert_eq!(outcome, Outcome::Completed, "{kind:?} {style:?}");
            // Nor does carrying on typing for a moment when it starts, then one touch later.
            let mut inputs = typing(0, SEC);
            inputs.push(12 * SEC);
            let (outcome, _) = break_with_inputs(kind, style, &inputs);
            assert_eq!(outcome, Outcome::Completed, "{kind:?} {style:?}");
        }
    }
}

#[test]
fn typing_through_most_of_a_break_works_through_it() {
    for kind in KINDS {
        for style in STYLES {
            let length = match kind {
                BreakKind::Short => 20 * SEC,
                BreakKind::Long => 5 * MIN,
            };
            let (outcome, _) = break_with_inputs(kind, style, &typing(0, length));
            assert_eq!(outcome, Outcome::WorkedThrough, "{kind:?} {style:?}");
            // Typing with pauses shorter than the in-use window counts all the same.
            let bursts: Vec<Millis> = (0..length * 2 / 3).step_by(2_000).collect();
            let (outcome, _) = break_with_inputs(kind, style, &bursts);
            assert_eq!(outcome, Outcome::WorkedThrough, "{kind:?} {style:?}");
        }
    }
}

#[test]
fn half_of_a_break_at_the_keyboard_is_the_line() {
    // In use for a little under half of the eye break (input from 0.5 s to 7.5 s, so in use
    // until 9.5 s: 9 s of 20): rested.
    let (outcome, _) =
        break_with_inputs(BreakKind::Short, ReminderStyle::Minimal, &typing(0, 7500));
    assert_eq!(outcome, Outcome::Completed);
    // Input until 9 s, so in use from 0.5 s to 11 s: 10.5 s of 20, worked through.
    let (outcome, _) = break_with_inputs(
        BreakKind::Short,
        ReminderStyle::Minimal,
        &typing(0, 9 * SEC),
    );
    assert_eq!(outcome, Outcome::WorkedThrough);
}

#[test]
fn a_worked_through_break_resets_the_timers_like_a_rested_one() {
    for kind in KINDS {
        for style in STYLES {
            let (rested, next_rested) = break_with_inputs(kind, style, &[]);
            let (worked, next_worked) = break_with_inputs(kind, style, &typing(0, 5 * MIN));
            assert_eq!(
                (rested, worked),
                (Outcome::Completed, Outcome::WorkedThrough)
            );
            assert_eq!(next_rested, next_worked, "{kind:?} {style:?}");
        }
    }
}

#[test]
fn input_from_before_the_break_doesnt_count() {
    // The user typed until the very moment the break began, then stopped: their last input is
    // older than the break, so none of it is time at the keyboard.
    let mut sim = Sim::new(one_break(BreakKind::Short, ReminderStyle::Minimal));
    sim.work(10 * MIN);
    sim.take();
    let start = sim.now;
    sim.touch(start + 20 * SEC, start - TICK, &[]);
    assert!(matches!(
        sim.take()[..],
        [(
            _,
            Event::BreakEnded {
                outcome: Outcome::Completed,
                ..
            }
        )]
    ));
}

#[test]
fn a_break_slept_through_is_rested() {
    let mut sim = Sim::new(one_break(BreakKind::Long, ReminderStyle::Full));
    sim.work(30 * MIN);
    sim.take();
    // A few seconds of typing, then the laptop is closed for an hour.
    sim.work(30 * MIN + 5 * SEC);
    sim.now += 60 * MIN;
    let out = sim.s.tick(sim.now, Signals::default());
    assert_eq!(
        out.events,
        [Event::BreakEnded {
            kind: BreakKind::Long,
            outcome: Outcome::Completed
        }]
    );
}

#[test]
fn skipping_or_snoozing_a_worked_through_break_keeps_those_outcomes() {
    let mut sim = Sim::new(one_break(BreakKind::Short, ReminderStyle::Minimal));
    sim.work(10 * MIN + 15 * SEC);
    assert!(matches!(
        ok(sim.s.skip(sim.now))[..],
        [Event::BreakEnded {
            outcome: Outcome::Skipped,
            ..
        }]
    ));
    let mut sim = Sim::new(one_break(BreakKind::Short, ReminderStyle::Minimal));
    sim.work(10 * MIN + 15 * SEC);
    assert!(matches!(
        ok(sim.s.snooze(sim.now))[..],
        [Event::BreakEnded {
            outcome: Outcome::Snoozed,
            ..
        }]
    ));
}

#[test]
fn a_worked_through_break_serializes_for_the_frontend() {
    let event = Event::BreakEnded {
        kind: BreakKind::Short,
        outcome: Outcome::WorkedThrough,
    };
    assert_eq!(
        serde_json::to_value(&event).unwrap(),
        serde_json::json!({"type": "breakEnded", "kind": "short", "outcome": "workedThrough"})
    );
}

#[test]
fn one_touch_doesnt_tip_even_the_shortest_break() {
    let mut s = one_break(BreakKind::Short, ReminderStyle::Minimal);
    s.short_break.duration_secs = 5;
    let mut sim = Sim::new(s);
    sim.work(10 * MIN);
    sim.take();
    let start = sim.now;
    // Right after the break begins (the click that started it, say), and nothing after.
    sim.touch(start + 5 * SEC, start, &[start + TICK]);
    assert!(matches!(
        sim.take()[..],
        [(
            _,
            Event::BreakEnded {
                outcome: Outcome::Completed,
                ..
            }
        )]
    ));
    // Typing through the next one is worked through.
    sim.work(20 * MIN + 11 * SEC);
    let log = sim.take();
    assert!(
        matches!(
            log.last(),
            Some((
                _,
                Event::BreakEnded {
                    outcome: Outcome::WorkedThrough,
                    ..
                }
            ))
        ),
        "{log:?}"
    );
}

#[test]
fn a_late_tick_counts_one_touch_as_one_touch() {
    let mut sim = Sim::new(one_break(BreakKind::Short, ReminderStyle::Minimal));
    sim.work(10 * MIN);
    sim.take();
    let start = sim.now;
    // The app stalls for 14 s (not long enough to count as asleep); the mouse was touched once,
    // just before the tick that ends the stall.
    sim.now = start + 14 * SEC;
    let out = sim.s.tick(
        sim.now,
        Signals {
            idle_ms: 100,
            ..Signals::default()
        },
    );
    assert!(out.events.is_empty());
    sim.touch(start + 20 * SEC, start + 14 * SEC - 100, &[]);
    assert!(matches!(
        sim.take()[..],
        [(
            _,
            Event::BreakEnded {
                outcome: Outcome::Completed,
                ..
            }
        )]
    ));
}

#[test]
fn a_break_ended_by_sleep_is_rested_however_it_began() {
    let mut sim = Sim::new(one_break(BreakKind::Short, ReminderStyle::Minimal));
    sim.work(10 * MIN);
    sim.take();
    // Typing through most of the break, then the laptop is closed just before it ends.
    sim.work(10 * MIN + 19 * SEC);
    sim.now += 30 * MIN;
    let out = sim.s.tick(sim.now, Signals::default());
    assert_eq!(
        out.events,
        [Event::BreakEnded {
            kind: BreakKind::Short,
            outcome: Outcome::Completed
        }]
    );
}

// ── the welcome tour ─────────────────────────────────────────────────────────────────────────

#[test]
fn the_welcome_tour_holds_every_reminder_and_says_why() {
    let mut sim = Sim::new(settings());
    // Long past the blink interval, the eye break's and the long break's.
    sim.run(40 * MIN, TOUR, false);
    assert!(sim.take().is_empty());
    let status = sim.s.status();
    assert_eq!(status.state, State::Busy);
    assert_eq!(status.held_by, Some(Hold::Tour));
    assert_eq!(status.outlasted, None);
    // The timers stand at zero: what the tour's last page reads is a full interval.
    assert_eq!(status.next_blink_in_ms, Some(MIN));
    let next = status.next_break.unwrap();
    assert_eq!((next.kind, next.in_ms), (BreakKind::Short, 10 * MIN));
}

#[test]
fn the_welcome_tour_holds_reminders_over_a_call_or_a_fullscreen_app_too() {
    let mut sim = Sim::new(never_in_fullscreen());
    let all = Signals {
        in_call: true,
        fullscreen: true,
        ..TOUR
    };
    sim.run(20 * MIN, all, false);
    assert!(sim.take().is_empty());
    assert_eq!(sim.s.status().held_by, Some(Hold::Tour));
}

#[test]
fn after_the_welcome_tour_every_interval_starts_afresh() {
    let mut sim = Sim::new(settings());
    // Some work before the tour: the timers had run, then the tour lasts past every interval.
    sim.work(50 * SEC);
    sim.run(15 * MIN, TOUR, false);
    assert!(sim.take().is_empty());
    // No backlog when it ends: the first nudge comes one full blink interval later, and the
    // eye break's warning one full eye-break interval later.
    let end = sim.now;
    sim.work(end + 10 * MIN + SEC);
    let log = sim.take();
    assert_eq!(kinds(&log[..1]), ["blink"]);
    assert_eq!(log[0].0, end + MIN);
    let warning = log
        .iter()
        .find(|(_, e)| matches!(e, Event::WarningStarted { .. }))
        .expect("the eye break is warned about");
    assert_eq!(warning.0, end + 10 * MIN);
    assert!(matches!(
        warning.1,
        Event::WarningStarted {
            kind: BreakKind::Short,
            ..
        }
    ));
    assert_eq!(sim.s.status().held_by, None);
}

#[test]
fn the_welcome_tour_withdraws_a_warning_showing_when_it_opens() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.work(10 * MIN + SEC);
    assert_eq!(kinds(&sim.take()), ["warning"]);
    sim.run(12 * MIN, TOUR, false);
    let log = sim.take();
    assert_eq!(kinds(&log), ["warning-end"]);
    assert!(matches!(
        log[0].1,
        Event::WarningEnded {
            outcome: Outcome::Cancelled,
            ..
        }
    ));
    // Not warned about again as soon as the tour ends: the break waits a full interval.
    let end = sim.now;
    sim.work(end + 10 * MIN - SEC);
    assert!(sim.take().is_empty());
    sim.work(end + 10 * MIN);
    assert_eq!(kinds(&sim.take()), ["warning"]);
}

#[test]
fn the_welcome_tour_holds_reminders_for_two_hours_at_most() {
    // A tour left open in a forgotten window must not silence Blink for good.
    let mut sim = Sim::new(blinks_only());
    sim.run(MAX_HOLD_MS, TOUR, false);
    assert!(sim.take().is_empty());
    assert_eq!(sim.s.status().held_by, Some(Hold::Tour));
    sim.run(MAX_HOLD_MS + SEC, TOUR, false);
    let status = sim.s.status();
    assert_eq!((status.held_by, status.outlasted), (None, Some(Hold::Tour)));
    assert_eq!(status.state, State::Working);
    // From then on the timers count, and the reminders play minimised.
    sim.run(MAX_HOLD_MS + 90 * SEC, TOUR, false);
    let log = sim.take();
    assert_eq!(kinds(&log), ["blink"]);
    assert!(matches!(log[0].1, Event::BlinkNudge { minimal: true, .. }));
    // The tour closes: full reminders again, and a tour opened anew holds like the first.
    sim.work(MAX_HOLD_MS + 4 * MIN);
    let log = sim.take();
    assert!(!log.is_empty());
    assert!(
        log.iter()
            .all(|(_, e)| matches!(e, Event::BlinkNudge { minimal: false, .. }))
    );
    assert_eq!(sim.s.status().outlasted, None);
    sim.run(MAX_HOLD_MS + 20 * MIN, TOUR, false);
    assert!(sim.take().is_empty());
    assert_eq!(sim.s.status().held_by, Some(Hold::Tour));
}

#[test]
fn what_the_user_asks_for_still_works_during_the_welcome_tour() {
    let mut sim = Sim::new(settings());
    sim.run(5 * MIN, TOUR, false);
    sim.take();
    // "Try a nudge on this screen": the full nudge, at once.
    let now = sim.now;
    assert_eq!(
        sim.s.trigger_blink(now),
        [Event::BlinkNudge {
            started_at: now,
            duration_ms: 3 * SEC,
            minimal: false,
        }]
    );
    // "Take a break now" (the tray, a shortcut): the break starts, full, and runs its course
    // while the tour stays open.
    let events = ok(sim.s.take_break(BreakKind::Short, now));
    assert!(matches!(
        events[..],
        [Event::BreakStarted {
            kind: BreakKind::Short,
            minimal: false,
            ..
        }]
    ));
    sim.run(now + 19 * SEC, TOUR, false);
    assert!(sim.take().is_empty());
    assert_eq!(sim.s.status().state, State::OnBreak);
    sim.run(now + 21 * SEC, TOUR, false);
    assert_eq!(kinds(&sim.take()), ["break-end"]);
    // And then the tour holds again.
    sim.run(now + 20 * MIN, TOUR, false);
    assert!(sim.take().is_empty());
    assert_eq!(sim.s.status().held_by, Some(Hold::Tour));
}

#[test]
fn a_restart_during_the_welcome_tour_leaves_nothing_held() {
    let mut sim = Sim::new(settings());
    sim.work(5 * MIN);
    sim.run(10 * MIN, TOUR, false);
    // The timers saved during the tour stand at zero; a restarted app has no tour open.
    let snapshot = sim.s.snapshot(sim.now);
    assert_eq!(
        (snapshot.blink_ms, snapshot.short_ms, snapshot.long_ms),
        (0, 0, 0)
    );
    let mut restored = Scheduler::restore(settings(), snapshot, sim.now + 5 * SEC);
    restored.tick(sim.now + 5 * SEC, Signals::default());
    let status = restored.status();
    assert_eq!((status.state, status.held_by), (State::Working, None));
    assert_eq!(status.next_blink_in_ms, Some(MIN));
}

// ── excluded apps ────────────────────────────────────────────────────────────────────────────

/// An app the user excluded is open.
const EXCLUDED: Signals = Signals {
    idle_ms: 0,
    fullscreen: false,
    fullscreen_open: false,
    in_call: false,
    excluded_app: true,
    tour: false,
};

#[test]
fn an_excluded_app_pauses_blink_and_the_status_says_why() {
    let mut sim = Sim::new(settings());
    // Long past the blink interval, the eye break's and the long break's.
    sim.run(40 * MIN, EXCLUDED, false);
    assert!(sim.take().is_empty());
    let status = sim.s.status();
    assert_eq!(status.state, State::Excluded);
    assert_eq!(status.held_by, Some(Hold::ExcludedApp));
    // Paused: no countdown to show.
    assert_eq!(status.next_break, None);
    assert_eq!(status.next_blink_in_ms, None);
}

#[test]
fn an_excluded_app_holds_for_as_long_as_it_is_open() {
    let mut sim = Sim::new(settings());
    // The user's own choice, not a signal that may be mistaken: `MAX_HOLD_MS` is not for it.
    sim.run(MAX_HOLD_MS + 4 * 60 * MIN, EXCLUDED, false);
    assert!(sim.take().is_empty());
    let status = sim.s.status();
    assert_eq!(status.state, State::Excluded);
    assert_eq!(status.outlasted, None);
}

#[test]
fn the_timers_stand_still_while_an_excluded_app_is_open_and_go_on_after() {
    let mut sim = Sim::new(blinks_only());
    sim.work(40 * SEC);
    let before = sim.s.snapshot(sim.now);
    sim.run(30 * MIN, EXCLUDED, false);
    let after = sim.s.snapshot(sim.now);
    assert_eq!(
        (after.blink_ms, after.short_ms, after.long_ms),
        (before.blink_ms, before.short_ms, before.long_ms)
    );
    // The app is closed: the nudge comes after the 20 s that were left, not at once.
    let closed = sim.now;
    sim.work(closed + MIN);
    let log = sim.take();
    assert_eq!(kinds(&log), ["blink"]);
    assert_eq!(log[0].0, closed + 20 * SEC);
    assert_eq!(sim.s.status().state, State::Working);
}

#[test]
fn no_screen_time_counts_while_an_excluded_app_is_open() {
    let mut s = Scheduler::new(blinks_only());
    s.tick(0, Signals::default());
    let mut active = 0;
    let mut now = 0;
    while now < 10 * MIN {
        now += TICK;
        active += s.tick(now, EXCLUDED).active_ms;
    }
    assert_eq!(active, 0);
    // Closed again: time counts from then on.
    active += s.tick(now + TICK, Signals::default()).active_ms;
    assert_eq!(active, TICK);
}

#[test]
fn an_excluded_app_withdraws_a_warning_and_the_break_comes_once_it_is_closed() {
    let mut sim = Sim::new(settings());
    sim.work(10 * MIN + 2 * SEC);
    assert_eq!(sim.s.status().state, State::Warning);
    sim.take();
    sim.run(20 * MIN, EXCLUDED, false);
    assert_eq!(
        sim.take(),
        [(
            10 * MIN + 2 * SEC + TICK,
            Event::WarningEnded {
                kind: BreakKind::Short,
                outcome: Outcome::Cancelled
            }
        )]
    );
    assert_eq!(sim.s.status().state, State::Excluded);
    // The break is still due: it is warned about again as soon as the app is closed.
    sim.work(20 * MIN + TICK);
    assert_eq!(kinds(&sim.take()), ["warning"]);
}

#[test]
fn a_break_running_when_an_excluded_app_opens_finishes() {
    let mut sim = Sim::new(settings());
    sim.work(10 * MIN + 12 * SEC);
    assert_eq!(sim.s.status().state, State::OnBreak);
    sim.take();
    sim.run(12 * MIN, EXCLUDED, true);
    assert_eq!(
        sim.take(),
        [(
            10 * MIN + 30 * SEC,
            Event::BreakEnded {
                kind: BreakKind::Short,
                outcome: Outcome::Completed
            }
        )]
    );
    assert_eq!(sim.s.status().state, State::Excluded);
}

#[test]
fn what_the_user_asks_for_still_works_while_an_excluded_app_is_open() {
    let mut sim = Sim::new(settings());
    sim.run(5 * MIN, EXCLUDED, false);
    let now = sim.now;
    assert!(matches!(
        sim.s.trigger_blink(now)[..],
        [Event::BlinkNudge { .. }]
    ));
    assert!(matches!(
        ok(sim.s.take_break(BreakKind::Short, now))[..],
        [Event::BreakStarted {
            kind: BreakKind::Short,
            minimal: false,
            ..
        }]
    ));
    // The break runs its length; then Blink is paused again.
    sim.run(now + MIN, EXCLUDED, true);
    assert_eq!(kinds(&sim.take()), ["break-end"]);
    assert_eq!(sim.s.status().state, State::Excluded);
}

#[test]
fn a_pause_by_hand_shows_over_an_excluded_app_and_ends_into_it() {
    let mut sim = Sim::new(settings());
    sim.run(MIN, EXCLUDED, false);
    let status = sim.s.status();
    assert!(status.can_pause());
    ok(sim.s.pause(sim.now, Some(5 * MIN)));
    assert_eq!(sim.s.status().state, State::Paused);
    assert_eq!(sim.s.status().held_by, None);
    sim.run(10 * MIN, EXCLUDED, false);
    assert_eq!(kinds(&sim.take()), ["resumed"]);
    assert_eq!(sim.s.status().state, State::Excluded);
}

#[test]
fn time_away_while_an_excluded_app_is_open_rests_the_timers() {
    let mut sim = Sim::new(settings());
    sim.work(9 * MIN);
    // The app is opened, and the user leaves it open over lunch.
    sim.run(40 * MIN, EXCLUDED, true);
    sim.take();
    // Back, and the app closed: no break at once, the intervals start afresh.
    let back = sim.now;
    sim.work(back + 9 * MIN);
    assert!(
        kinds(&sim.take()).iter().all(|k| *k == "blink"),
        "a break right after lunch"
    );
    let next = sim.s.status().next_break.unwrap();
    assert_eq!((next.kind, next.in_ms), (BreakKind::Short, MIN));
}

#[test]
fn an_excluded_app_is_no_part_of_another_hold() {
    let mut sim = Sim::new(settings());
    // A call for most of the two hours a hold lasts, with an excluded app open for a while in
    // the middle: the call's two hours start again when it is closed.
    sim.run(MAX_HOLD_MS - MIN, IN_CALL, false);
    let both = Signals {
        excluded_app: true,
        ..IN_CALL
    };
    sim.run(MAX_HOLD_MS + MIN, both, false);
    assert_eq!(sim.s.status().state, State::Excluded);
    assert_eq!(sim.s.status().outlasted, None);
    sim.run(MAX_HOLD_MS + 30 * MIN, IN_CALL, false);
    let status = sim.s.status();
    assert_eq!(status.held_by, Some(Hold::Call));
    assert_eq!(status.outlasted, None);
    assert!(sim.take().is_empty());
}

#[test]
fn an_excluded_app_wins_over_the_hours_in_the_status() {
    let mut s = settings();
    s.work_hours.enabled = true;
    s.work_hours.days.clear();
    let mut sim = Sim::new(s);
    sim.work(MIN);
    assert_eq!(sim.s.status().state, State::OffHours);
    sim.run(2 * MIN, EXCLUDED, false);
    let status = sim.s.status();
    assert_eq!(status.state, State::Excluded);
    assert_eq!(status.held_by, Some(Hold::ExcludedApp));
    assert_eq!(status.hours_begin, None);
}

#[test]
fn the_excluded_state_serializes_for_the_frontend() {
    assert_eq!(
        serde_json::to_string(&State::Excluded).unwrap(),
        "\"excluded\""
    );
    assert_eq!(
        serde_json::to_string(&Hold::ExcludedApp).unwrap(),
        "\"excludedApp\""
    );
    let signals = serde_json::to_value(EXCLUDED).unwrap();
    assert_eq!(signals["excludedApp"], true);
}

/// How far ahead the shell asks whether the light is due.
const LIGHT_AHEAD: Millis = 15 * SEC;

#[test]
fn the_light_is_due_only_shortly_before_a_nudge() {
    let mut sim = Sim::new(blinks_only());
    assert!(!sim.s.light_due_within(LIGHT_AHEAD));
    sim.work(44 * SEC);
    assert!(!sim.s.light_due_within(LIGHT_AHEAD));
    sim.work(46 * SEC);
    assert!(sim.s.light_due_within(LIGHT_AHEAD));
    sim.work(MIN + SEC);
    assert_eq!(kinds(&sim.take()), ["blink"]);
    // A nudge is no phase: once it has fired, the next one is a minute off.
    assert!(!sim.s.light_due_within(LIGHT_AHEAD));
}

#[test]
fn the_light_is_due_for_a_warning_but_not_for_a_break_that_closes_the_screen() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.work(9 * MIN + 44 * SEC);
    assert!(!sim.s.light_due_within(LIGHT_AHEAD));
    sim.work(9 * MIN + 46 * SEC);
    assert!(sim.s.light_due_within(LIGHT_AHEAD));
    sim.work(10 * MIN + 5 * SEC);
    assert_eq!(kinds(&sim.take()), ["warning"]);
    assert!(sim.s.light_due_within(LIGHT_AHEAD));
    sim.rest(10 * MIN + 15 * SEC);
    assert_eq!(kinds(&sim.take()), ["warning-end", "break"]);
    assert!(!sim.s.light_due_within(LIGHT_AHEAD));
    sim.rest(10 * MIN + 31 * SEC);
    assert_eq!(kinds(&sim.take()), ["break-end"]);
    assert!(!sim.s.light_due_within(LIGHT_AHEAD));
}

#[test]
fn the_light_is_due_for_the_whole_of_a_minimal_break() {
    let mut s = settings();
    s.blink.enabled = false;
    s.style = ReminderStyle::Minimal;
    let mut sim = Sim::new(s);
    sim.work(10 * MIN + 5 * SEC);
    assert_eq!(kinds(&sim.take()), ["break"]);
    assert!(sim.s.light_due_within(LIGHT_AHEAD));
    sim.work(10 * MIN + 19 * SEC);
    assert!(sim.s.light_due_within(LIGHT_AHEAD));
    sim.work(10 * MIN + 21 * SEC);
    assert_eq!(kinds(&sim.take()), ["break-end"]);
    assert!(!sim.s.light_due_within(LIGHT_AHEAD));
}

#[test]
fn held_reminders_need_no_light_until_they_play() {
    let mut sim = Sim::new(blinks_only());
    // The nudge falls due during a call, and waits for its end.
    sim.run(2 * MIN, IN_CALL, false);
    assert!(sim.take().is_empty());
    assert!(!sim.s.light_due_within(LIGHT_AHEAD));
    // Held so long that reminders play minimised: they are due again, like any other.
    sim.run(MAX_HOLD_MS + SEC, IN_CALL, false);
    assert_eq!(sim.s.status().outlasted, Some(Hold::Call));
    assert!(kinds(&sim.take()).contains(&"blink"));
    while sim.s.status().next_blink_in_ms > Some(LIGHT_AHEAD + SEC) {
        sim.run(sim.now + TICK, IN_CALL, false);
        assert!(!sim.s.light_due_within(LIGHT_AHEAD));
    }
    sim.run(sim.now + 2 * SEC, IN_CALL, false);
    assert!(sim.s.light_due_within(LIGHT_AHEAD));
}

#[test]
fn no_light_is_due_while_paused() {
    let mut sim = Sim::new(blinks_only());
    sim.work(50 * SEC);
    assert!(sim.s.light_due_within(LIGHT_AHEAD));
    ok(sim.s.pause(sim.now, None));
    assert!(!sim.s.light_due_within(LIGHT_AHEAD));
}

#[test]
fn no_light_is_due_while_idle_or_when_blink_is_suppressed_before_a_break() {
    // While idle, overlay light windows should not be kept allocated even when a break is near.
    let mut s = settings();
    s.blink.enabled = false;
    s.smart_pause.idle_threshold_secs = 15;
    s.short_break.duration_secs = 60;
    let mut sim = Sim::new(s);
    sim.work(9 * MIN + 40 * SEC);
    assert!(sim.s.light_due_within(25 * SEC));
    sim.rest(9 * MIN + 40 * SEC + 20 * SEC);
    assert_eq!(sim.s.status().state, State::Idle);
    assert_eq!(sim.s.status().next_break.unwrap().in_ms, 20 * SEC);
    assert!(!sim.s.light_due_within(25 * SEC));

    // When a blink nudge is within `within` but suppressed by the upcoming break's margin
    // (`pre_break_warning_secs + 30s = 40s`), `light_due_within` must not report it as due.
    let mut s = settings();
    s.blink.interval_secs = 9 * 60 + 25; // due 35 s before the 10-min short break (< 40 s margin)
    let mut sim = Sim::new(s);
    sim.work(9 * MIN + 20 * SEC); // blink in 5 s, break in 40 s (in 5 s break is 35 s away)
    assert!(!sim.s.light_due_within(LIGHT_AHEAD));
    // Once the break itself is within 15 s, light becomes due for the break.
    sim.work(9 * MIN + 50 * SEC);
    assert!(sim.s.light_due_within(LIGHT_AHEAD));
}

#[test]
fn warning_expiry_during_unsettled_fullscreen_minimal_starts_minimal_break() {
    // Fullscreen entered < FULLSCREEN_SETTLES_MS before warning expiry under RemindPolicy::Minimal
    // must NEVER cover the fullscreen app with a full break.
    let mut s = minimal_in_fullscreen();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.work(10 * MIN + 8 * SEC);
    assert_eq!(kinds(&sim.take()), ["warning"]);
    // Enter fullscreen 2 s before the 10 s warning expires (< 4 s FULLSCREEN_SETTLES_MS).
    sim.run(10 * MIN + 11 * SEC, FULLSCREEN, false);
    let log = sim.take();
    assert_eq!(kinds(&log), ["warning-end", "break"]);
    assert!(matches!(
        log[0].1,
        Event::WarningEnded {
            kind: BreakKind::Short,
            outcome: Outcome::Cancelled
        }
    ));
    assert!(matches!(
        log[1].1,
        Event::BreakStarted {
            kind: BreakKind::Short,
            minimal: true,
            ..
        }
    ));
}

#[test]
fn snooze_resets_the_blink_timer_so_no_nudge_fires_immediately_after() {
    let mut s = settings();
    s.blink.interval_secs = 60;
    let mut sim = Sim::new(s);
    // Work until the short break warning (at 10 min; the 9:00 blink fired, so blink elapsed
    // reached 60 s and was suppressed by the break margin).
    let now = work_until_warning(&mut sim, BreakKind::Short, 11 * MIN);
    assert!(sim.s.snapshot(now).blink_ms >= 50 * SEC);
    ok(sim.s.snooze(now));
    assert_eq!(sim.s.snapshot(now).blink_ms, 0);
    // No blink fires in the seconds right after snoozing; the next blink comes a full minute later.
    sim.work(now + 55 * SEC);
    assert!(sim.take().is_empty());
    sim.work(now + 61 * SEC);
    assert_eq!(kinds(&sim.take()), ["blink"]);
}

#[test]
fn snoozes_do_not_bleed_across_break_kinds_or_disabled_breaks() {
    let mut s = settings();
    s.blink.enabled = false;
    s.short_break.interval_secs = 2 * 60;
    s.long_break.interval_secs = 4 * 60 + 30;
    s.long_break.duration_secs = 60;
    s.snooze_secs = 60;
    let mut sim = Sim::new(s.clone());
    let now = work_until_warning(&mut sim, BreakKind::Short, 3 * MIN);
    ok(sim.s.snooze(now));
    let now = work_until_warning(&mut sim, BreakKind::Short, now + 2 * MIN);
    // Push snooze_secs to 5 min so Long comes due next while Short was snoozed twice.
    let mut s2 = s.clone();
    s2.snooze_secs = 5 * 60;
    sim.s.set_settings(s2);
    ok(sim.s.snooze(now));
    assert_eq!(snoozes(&sim), 2);
    // Long is next (due in 90 s) and was never snoozed, so minimised_by_snooze is false and
    // Long starts with a full warning.
    assert_eq!(sim.s.status().next_break.unwrap().kind, BreakKind::Long);
    assert!(!sim.s.status().minimised_by_snooze);
    let from = sim.now;
    assert_eq!(work_until_break(&mut sim, from + 3 * MIN), (true, false));

    // Disabling the snoozed break kind clears its snoozes.
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s.clone());
    let now = work_until_warning(&mut sim, BreakKind::Short, 11 * MIN);
    ok(sim.s.snooze(now));
    let now = work_until_warning(&mut sim, BreakKind::Short, now + 3 * MIN);
    ok(sim.s.snooze(now));
    assert!(sim.s.status().minimised_by_snooze);
    s.short_break.enabled = false;
    sim.s.set_settings(s);
    assert_eq!(snoozes(&sim), 0);
    assert!(!sim.s.status().minimised_by_snooze);

    // Snoozing a manually started disabled break does not create phantom snoozes.
    ok(sim.s.take_break(BreakKind::Short, sim.now));
    ok(sim.s.snooze(sim.now));
    assert_eq!(snoozes(&sim), 0);
    assert!(!sim.s.status().minimised_by_snooze);

    // Short natural break while short breaks are disabled (or while Long is the snoozed kind)
    // must not clear Long's snoozes.
    let mut s = settings();
    s.blink.enabled = false;
    s.short_break.enabled = false;
    s.short_break.duration_secs = 20;
    s.long_break.duration_secs = 5 * 60;
    let mut sim = Sim::new(s);
    let now = work_until_warning(&mut sim, BreakKind::Long, 31 * MIN);
    ok(sim.s.snooze(now));
    let now = work_until_warning(&mut sim, BreakKind::Long, now + 3 * MIN);
    ok(sim.s.snooze(now));
    assert_eq!(snoozes(&sim), 2);
    sim.rest(now + 90 * SEC);
    assert_eq!(snoozes(&sim), 2);
    assert!(sim.s.status().minimised_by_snooze);
}

#[test]
fn ending_a_break_after_a_hold_clears_never_leaves_busy_without_held_by() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    // Enter Busy via a call, start a break manually, end the call during the break, and let the
    // break finish: state must become Working, never Busy with held_by: None.
    sim.run(2 * MIN, IN_CALL, false);
    assert_eq!(sim.s.status().state, State::Busy);
    assert_eq!(sim.s.status().held_by, Some(Hold::Call));
    let now = sim.now;
    ok(sim.s.take_break(BreakKind::Short, now));
    // Call ends while the break is running.
    sim.rest(now + 21 * SEC);
    let status = sim.s.status();
    assert_eq!(status.state, State::Working);
    assert_eq!(status.held_by, None);

    // Same when skipping a break after the call ended mid-break.
    sim.run(sim.now + 2 * MIN, IN_CALL, false);
    assert_eq!(sim.s.status().state, State::Busy);
    ok(sim.s.take_break(BreakKind::Short, sim.now));
    sim.work(sim.now + 5 * SEC);
    ok(sim.s.skip(sim.now));
    let status = sim.s.status();
    assert_eq!(status.state, State::Working);
    assert_eq!(status.held_by, None);
}

#[test]
fn overdue_long_break_downgrade_fires_eye_break_and_survives_brief_dictation() {
    // Eye break interval 25 min, long break 30 min: take the eye break at 25 min (short = 0,
    // long = 25 min), then watch a 10-min fullscreen film so long is overdue while short is only
    // 10 min (< 25 min). Downgrading must make the eye break fire instead of dropping both.
    let mut s = never_in_fullscreen();
    s.blink.enabled = false;
    s.short_break.interval_secs = 25 * 60;
    s.long_break.interval_secs = 30 * 60;
    s.pre_break_warning_secs = 0;
    let mut sim = Sim::new(s);
    // Take a manual short break at 20 min so short = 0, long = 20 min.
    sim.work(20 * MIN);
    ok(sim.s.take_break(BreakKind::Short, sim.now));
    sim.rest(sim.now + 21 * SEC);
    sim.take();
    // 12 min fullscreen film: long reaches 30 min (overdue), short is only 12 min (< 25 min).
    sim.run(sim.now + 12 * MIN, FULLSCREEN, true);
    assert!(sim.take().is_empty());
    assert_eq!(sim.s.status().held_by, Some(Hold::Fullscreen));
    // During the final seconds of FULLSCREEN_LINGERS_MS, brief dictation (< CALL_SETTLES_MS)
    // preempts Hold::Fullscreen and ends just after lingers expires.
    let film_end = sim.now;
    sim.work(film_end + FULLSCREEN_LINGERS_MS - 10 * SEC);
    sim.run(film_end + FULLSCREEN_LINGERS_MS + 10 * SEC, IN_CALL, false);
    assert!(sim.take().is_empty());
    // Dictation ends: the overdue long break still downgrades to an eye break and fires now!
    sim.work(film_end + FULLSCREEN_LINGERS_MS + 11 * SEC);
    let log = sim.take();
    assert!(
        matches!(
            log[..],
            [(
                _,
                Event::BreakStarted {
                    kind: BreakKind::Short,
                    ..
                }
            )]
        ),
        "{log:?}"
    );
    assert!(sim.s.snapshot(sim.now).long_ms <= SEC);
}

#[test]
fn brief_preempting_hold_cannot_reset_or_unoutlast_a_fullscreen_hold() {
    let mut s = never_in_fullscreen();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    // Fullscreen has been holding for almost the full MAX_HOLD_MS.
    sim.run(MAX_HOLD_MS - 30 * SEC, FULLSCREEN, false);
    assert_eq!(sim.s.status().held_by, Some(Hold::Fullscreen));
    // A 5-second dictation preempts Hold::Fullscreen while fullscreen stays active.
    sim.run(MAX_HOLD_MS - 25 * SEC, FULLSCREEN_CALL, false);
    assert_eq!(sim.s.status().held_by, Some(Hold::Call));
    // Dictation ends; fullscreen's hold timer did NOT reset, so it outlasts on schedule.
    sim.run(MAX_HOLD_MS + SEC, FULLSCREEN, false);
    assert_eq!(sim.s.status().outlasted, Some(Hold::Fullscreen));
    // Skip any minimal break that fired on outlast so we're back in Working, then verify
    // a brief tour toggle cannot un-outlast the already-outlasted fullscreen hold.
    if sim.s.current().is_some() {
        ok(sim.s.skip(sim.now));
    }
    let both = Signals {
        tour: true,
        ..FULLSCREEN
    };
    sim.run(MAX_HOLD_MS + 5 * SEC, both, false);
    assert_eq!(sim.s.status().held_by, Some(Hold::Tour));
    sim.run(MAX_HOLD_MS + 7 * SEC, FULLSCREEN, false);
    assert_eq!(sim.s.status().outlasted, Some(Hold::Fullscreen));
}

#[test]
fn idle_resets_hold_timers_and_unattended_or_policy_change_clears_fullscreen_linger() {
    // A forgotten welcome tour while the user is away must not pre-outlast.
    let mut sim = Sim::new(blinks_only());
    sim.run(MAX_HOLD_MS + 30 * MIN, TOUR, true);
    assert_eq!(sim.s.status().state, State::Idle);
    assert_eq!(sim.s.status().outlasted, None);
    // User returns with the tour still open: it gets a fresh hold, not immediately outlasted.
    sim.run(sim.now + 5 * SEC, TOUR, false);
    assert_eq!(sim.s.status().held_by, Some(Hold::Tour));
    assert_eq!(sim.s.status().outlasted, None);

    // Switching fullscreen policy from Minimal to Never must not trigger a phantom 2-min linger.
    let mut s = minimal_in_fullscreen();
    s.blink.enabled = false;
    let mut sim = Sim::new(s.clone());
    sim.run(10 * SEC, FULLSCREEN, false);
    sim.work(15 * SEC);
    s.smart_pause.fullscreen = RemindPolicy::Never;
    sim.s.set_settings(s);
    sim.work(16 * SEC);
    assert_eq!(sim.s.status().held_by, None);
    assert_eq!(sim.s.status().state, State::Working);

    // Switching fullscreen policy from Never to Minimal clears Hold::Fullscreen immediately.
    let mut s = never_in_fullscreen();
    s.blink.enabled = false;
    let mut sim = Sim::new(s.clone());
    sim.run(10 * SEC, FULLSCREEN, false);
    assert_eq!(sim.s.status().held_by, Some(Hold::Fullscreen));
    s.smart_pause.fullscreen = RemindPolicy::Minimal;
    sim.s.set_settings(s);
    assert_eq!(sim.s.status().held_by, None);
    assert_eq!(sim.s.status().state, State::Working);

    // After MAX_UNATTENDED_MS in fullscreen under Never, fullscreen_at is cleared (no 2-min linger).
    let mut s = never_in_fullscreen();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    unattended(&mut sim, 0, MAX_UNATTENDED_MS + SEC, FULLSCREEN);
    assert_eq!(sim.s.status().state, State::Idle);
    assert_eq!(sim.s.status().held_by, None);
    // User returns to desktop (not fullscreen): no phantom linger hold.
    sim.work(sim.now + SEC);
    assert_eq!(sim.s.status().held_by, None);
    assert_eq!(sim.s.status().state, State::Working);
}

#[test]
fn next_break_announces_long_break_within_merge_window() {
    let mut s = settings();
    s.blink.enabled = false;
    s.short_break.interval_secs = 20 * 60; // merge window = 10 min
    s.long_break.interval_secs = 28 * 60; // 8 min after short (< 10 min merge window)
    let mut sim = Sim::new(s);
    sim.work(5 * MIN);
    // Short is in 15 min, Long is in 23 min (diff = 8 min <= 10 min merge window).
    // `due_break()` will launch Long at 20 min, so `next_break` announces Long in 15 min.
    let next = sim.s.status().next_break.unwrap();
    assert_eq!(next.kind, BreakKind::Long);
    assert_eq!(next.in_ms, 15 * MIN);
}

#[test]
fn small_backward_clock_step_preserves_unconfirmed_and_clamps_linger_and_in_use() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    let start = 10 * MIN;
    sim.now = start;
    sim.s = Scheduler::new(sim.s.settings().clone());
    sim.s.tick(start, Signals::default());
    // 40 s without input: unconfirmed = 40 s.
    let last_input = start;
    let mut screen: i64 = 0;
    for _ in 0..80 {
        sim.now += TICK;
        let out = sim.s.tick(
            sim.now,
            Signals {
                idle_ms: sim.now - last_input,
                ..Signals::default()
            },
        );
        screen += out.active_ms as i64 - out.retracted_ms as i64;
    }
    assert_eq!(screen, (40 * SEC) as i64);
    // Small 2 s NTP step back while still idle (monotonic idle_ms keeps growing).
    sim.now -= 2 * SEC;
    let out = sim.s.tick(
        sim.now,
        Signals {
            idle_ms: 41 * SEC,
            ..Signals::default()
        },
    );
    assert_eq!(out.retracted_ms, 0);
    // Cross the 60 s idle threshold: the full 40 s of pre-step unconfirmed time is retracted.
    sim.now += TICK;
    let out = sim.s.tick(
        sim.now,
        Signals {
            idle_ms: 60 * SEC,
            ..Signals::default()
        },
    );
    assert_eq!(out.retracted_ms, 40 * SEC);

    // Small backward NTP step during a break clamps `in_use_until` so subsequent typing counts.
    let mut s = one_break(BreakKind::Short, ReminderStyle::Minimal);
    s.short_break.duration_secs = 10;
    let mut sim = Sim::new(s);
    sim.now = 10 * MIN;
    sim.s = Scheduler::new(sim.s.settings().clone());
    sim.s.tick(sim.now, Signals::default());
    ok(sim.s.take_break(BreakKind::Short, sim.now));
    // Active at t+3s, then NTP steps back 2s to t+1s, then continuous typing until break ends.
    let start = sim.now;
    sim.s.tick(start + 3 * SEC, Signals::default());
    sim.now = start + SEC;
    sim.s.tick(sim.now, Signals::default());
    sim.work(start + 10 * SEC);
    assert!(matches!(
        sim.take()[..],
        [(
            _,
            Event::BreakEnded {
                outcome: Outcome::WorkedThrough,
                ..
            }
        )]
    ));

    // Snapshot with huge elapsed values doesn't overflow on tick, and huge pause saturates.
    let snap = Snapshot {
        saved_at: 1000,
        blink_ms: u64::MAX,
        short_ms: u64::MAX,
        long_ms: u64::MAX,
        ..Snapshot::default()
    };
    let mut s = Scheduler::restore(settings(), snap, 1000);
    s.tick(1000, Signals::default());
    s.tick(1500, Signals::default());
    assert!(s.pause(u64::MAX - 10, Some(100)).is_ok());
}
