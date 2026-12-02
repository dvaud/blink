#![allow(clippy::field_reassign_with_default)] // tests tweak a few fields of the defaults

use blink_core::{
    BreakKind, CommandError, Event, Millis, Outcome, PhaseKind, ReminderSettings, ReminderStyle,
    Scheduler, Settings, Signals, Snapshot, State,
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
    sim.work(10 * MIN + 31 * SEC);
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
    sim.work(36 * MIN);
    let log = sim.take();
    assert!(matches!(
        log[0].1,
        Event::BreakEnded {
            kind: BreakKind::Long,
            outcome: Outcome::Completed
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
    sim.work(12 * MIN + SEC);
    let log = sim.take();
    assert_eq!(kinds(&log), ["warning"]);
    assert_eq!(log[0].0, 12 * MIN + TICK);
}

#[test]
fn busy_is_ignored_when_smart_pause_is_off() {
    let mut s = settings();
    s.blink.enabled = false;
    s.smart_pause.fullscreen_enabled = false;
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

const FULLSCREEN: Signals = Signals {
    idle_ms: 0,
    fullscreen: true,
    in_call: false,
};

/// Fullscreen apps get minimal reminders instead of none.
fn minimal_in_fullscreen() -> Settings {
    let mut s = settings();
    s.smart_pause.fullscreen_minimal = true;
    s
}

#[test]
fn the_minimal_style_marks_every_reminder_and_drops_the_warning() {
    let mut s = settings();
    s.style = ReminderStyle::Minimal;
    let mut sim = Sim::new(s);
    sim.work(10 * MIN + 21 * SEC);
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
fn a_fullscreen_app_gets_minimal_reminders_when_asked() {
    let mut sim = Sim::new(minimal_in_fullscreen());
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
fn a_fullscreen_app_still_holds_reminders_by_default() {
    let mut s = settings();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    sim.run(12 * MIN, FULLSCREEN, false);
    assert!(sim.take().is_empty());
    assert_eq!(sim.s.status().state, State::Busy);
}

#[test]
fn a_call_holds_reminders_even_in_a_fullscreen_app_with_minimal_reminders() {
    let mut s = minimal_in_fullscreen();
    s.blink.enabled = false;
    let mut sim = Sim::new(s);
    let call = Signals {
        in_call: true,
        ..FULLSCREEN
    };
    sim.run(12 * MIN, call, false);
    assert!(sim.take().is_empty());
    assert_eq!(sim.s.status().state, State::Busy);
    // The call ends, the fullscreen app stays: the overdue break comes in its minimal form.
    sim.run(12 * MIN + SEC, FULLSCREEN, false);
    let log = sim.take();
    assert_eq!(kinds(&log), ["break"]);
    assert!(matches!(
        log[0].1,
        Event::BreakStarted { minimal: true, .. }
    ));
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
    sim.run(10 * MIN + 4 * SEC, FULLSCREEN, false);
    let log = sim.take();
    assert_eq!(kinds(&log), ["warning-end", "break"]);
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
