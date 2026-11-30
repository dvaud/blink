#![allow(clippy::field_reassign_with_default)] // tests tweak a few fields of the defaults

use blink_core::{
    BreakKind, CommandError, Event, Millis, Outcome, PhaseKind, ReminderSettings, Scheduler,
    Settings, Signals, State,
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
        matches!(log[0].1, Event::BlinkNudge { started_at, duration_ms: 3000 } if started_at == MIN)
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
    })
    .unwrap();
    assert_eq!(
        json,
        serde_json::json!({"type": "breakStarted", "kind": "short", "startedAt": 1, "endsAt": 2, "strict": false})
    );
}
