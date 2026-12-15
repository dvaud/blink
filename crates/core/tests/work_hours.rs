//! Work hours: the rule for "inside the hours now, and when do they next begin", how settings
//! carry them, and what the scheduler does around them (README, "Work hours").

#![allow(clippy::field_reassign_with_default)] // tests tweak a few fields of the defaults

use blink_core::{
    BreakKind, Event, Hold, HoursStart, LocalMillis, MAX_HOLD_MS, Millis, Outcome, PhaseKind,
    RemindPolicy, ReminderSettings, Scheduler, Settings, Signals, State, Weekday, WorkHours,
};

const TICK: Millis = 500;
const SEC: Millis = 1000;
const MIN: Millis = 60 * SEC;
const HOUR: Millis = 60 * MIN;
const DAY: Millis = 24 * HOUR;
/// Monday 2024-01-01 00:00, as a day number and in milliseconds (local time with offset 0).
const MONDAY: Millis = 19_723 * DAY;

fn at(day: Millis, h: Millis, m: Millis) -> Millis {
    MONDAY + day * DAY + h * HOUR + m * MIN
}

fn local(day: Millis, h: Millis, m: Millis) -> LocalMillis {
    at(day, h, m) as LocalMillis
}

fn hours(days: &[Weekday], start: (u32, u32), end: (u32, u32)) -> WorkHours {
    WorkHours {
        enabled: true,
        days: days.to_vec(),
        start_minute: start.0 * 60 + start.1,
        end_minute: end.0 * 60 + end.1,
    }
}

fn weekdays() -> WorkHours {
    WorkHours {
        enabled: true,
        ..WorkHours::default()
    }
}

use Weekday::*;

// ── the rule ───────────────────────────────────────────────────────────────────────────────

#[test]
fn day_numbers_have_the_right_weekdays() {
    assert_eq!(Weekday::of_day(0), Thu, "1970-01-01");
    assert_eq!(Weekday::of_day(19_723), Mon, "2024-01-01");
    assert_eq!(Weekday::of_day(-1), Wed, "1969-12-31");
    assert_eq!(Weekday::of_day(19_723 + 6), Sun);
}

#[test]
fn the_default_hours_are_nine_to_six_on_weekdays_and_off() {
    let h = WorkHours::default();
    assert!(!h.enabled);
    assert_eq!(h.days, vec![Mon, Tue, Wed, Thu, Fri]);
    assert_eq!((h.start_minute, h.end_minute), (9 * 60, 18 * 60));
    // Off: never quiet, whatever the time.
    assert!(!h.quiet(local(5, 3, 0)));
}

#[test]
fn the_hours_begin_at_the_start_and_end_just_before_the_end() {
    let h = weekdays();
    assert!(!h.contains(local(0, 9, 0) - 1), "08:59:59.999");
    assert!(h.contains(local(0, 9, 0)), "09:00");
    assert!(h.contains(local(0, 18, 0) - 1), "17:59:59.999");
    assert!(!h.contains(local(0, 18, 0)), "18:00");
    assert!(h.contains(local(4, 12, 0)), "Friday noon");
    assert!(!h.contains(local(5, 12, 0)), "Saturday noon");
    assert!(!h.contains(local(6, 12, 0)), "Sunday noon");
    assert!(h.quiet(local(0, 18, 0)));
    assert!(!h.quiet(local(0, 10, 0)));
}

#[test]
fn hours_that_end_before_they_start_run_past_midnight_and_belong_to_their_first_day() {
    // A night shift on Monday and Friday nights.
    let h = hours(&[Mon, Fri], (22, 0), (6, 0));
    assert!(!h.contains(local(0, 21, 59)));
    assert!(h.contains(local(0, 22, 0)), "Monday 22:00");
    assert!(
        h.contains(local(1, 0, 0)),
        "Tuesday midnight, still Monday's night"
    );
    assert!(h.contains(local(1, 5, 59)));
    assert!(!h.contains(local(1, 6, 0)), "Tuesday 06:00");
    assert!(!h.contains(local(1, 23, 0)), "Tuesday night isn't one");
    // Monday 02:00 would belong to Sunday's night, which isn't one either.
    assert!(!h.contains(local(0, 2, 0)));
    // Friday's night runs into Saturday.
    assert!(h.contains(local(5, 3, 0)));
    assert!(!h.contains(local(6, 3, 0)));
}

#[test]
fn hours_that_end_at_midnight_take_the_whole_evening() {
    let h = hours(&[Mon], (9, 0), (0, 0));
    assert!(h.contains(local(0, 23, 59)));
    assert!(!h.contains(local(1, 0, 0)));
}

#[test]
fn the_next_start_is_today_tomorrow_or_after_the_weekend() {
    let h = weekdays();
    let next = |l| h.next_start_at(l).unwrap();
    assert_eq!(
        next(local(0, 8, 0)),
        HoursStart {
            day: Mon,
            minute: 540,
            in_days: 0
        }
    );
    assert_eq!(h.next_start(local(0, 8, 0)), Some(local(0, 9, 0)));
    // In the hours, the next start is the next day's.
    assert_eq!(next(local(0, 9, 0)).day, Tue);
    assert_eq!(next(local(0, 18, 30)).in_days, 1);
    assert_eq!(
        next(local(4, 18, 30)),
        HoursStart {
            day: Mon,
            minute: 540,
            in_days: 3
        }
    );
    assert_eq!(h.next_start(local(4, 18, 30)), Some(local(7, 9, 0)));
    assert_eq!(next(local(6, 23, 59)).in_days, 1, "Sunday night");
    // One day a week: a week later.
    let monday = hours(&[Mon], (9, 0), (18, 0));
    assert_eq!(next_in(&monday, local(0, 10, 0)), (Mon, 7));
    // Without a day (refused by validation) there is none.
    let none = hours(&[], (9, 0), (18, 0));
    assert_eq!(none.next_start(local(0, 8, 0)), None);
    assert!(none.quiet(local(0, 10, 0)));
}

fn next_in(h: &WorkHours, l: LocalMillis) -> (Weekday, u32) {
    let next = h.next_start_at(l).unwrap();
    (next.day, next.in_days)
}

#[test]
fn the_status_text_says_when_reminders_are_back() {
    let today = HoursStart {
        day: Mon,
        minute: 9 * 60,
        in_days: 0,
    };
    assert_eq!(today.back(), "back at 09:00");
    let monday = HoursStart {
        in_days: 3,
        ..today
    };
    assert_eq!(monday.back(), "back Mon 09:00");
    let night = HoursStart {
        day: Fri,
        minute: 22 * 60 + 30,
        in_days: 1,
    };
    assert_eq!(night.back(), "back tomorrow at 22:30");
    let later = HoursStart {
        in_days: 2,
        ..night
    };
    assert_eq!(later.back(), "back Fri 22:30");
    assert_eq!(weekdays().describe(), "Mon Tue Wed Thu Fri 09:00-18:00");
    assert_eq!(WorkHours::default().describe(), "off");
    // The log says the day also for later today.
    assert_eq!(today.day_and_time(), "Mon 09:00");
}

#[test]
fn a_pause_until_tomorrow_ends_when_the_next_days_hours_begin() {
    let h = weekdays();
    assert_eq!(h.tomorrow(local(1, 14, 0)), Some(local(2, 9, 0)), "Tuesday");
    assert_eq!(h.tomorrow(local(1, 8, 0)), Some(local(2, 9, 0)), "before");
    assert_eq!(h.tomorrow(local(1, 20, 0)), Some(local(2, 9, 0)), "after");
    assert_eq!(h.tomorrow(local(4, 14, 0)), Some(local(7, 9, 0)), "Friday");
    // A night shift paused after midnight is paused until the next night, not until the next
    // midnight in the middle of this one.
    let nights = hours(&[Mon, Tue, Wed, Thu, Fri], (22, 0), (6, 0));
    assert_eq!(nights.tomorrow(local(1, 2, 0)), Some(local(1, 22, 0)));
    assert_eq!(nights.tomorrow(local(1, 23, 0)), Some(local(2, 22, 0)));
}

// ── settings ───────────────────────────────────────────────────────────────────────────────

#[test]
fn hours_are_saved_in_camel_case_with_named_days() {
    let mut s = Settings::default();
    s.work_hours = hours(&[Mon, Sat], (22, 0), (6, 0));
    let json: serde_json::Value = serde_json::from_str(&s.to_json()).unwrap();
    assert_eq!(
        json["workHours"],
        serde_json::json!({
            "enabled": true,
            "days": ["mon", "sat"],
            "startMinute": 1320,
            "endMinute": 360,
        })
    );
    assert_eq!(Settings::from_json(&s.to_json()).unwrap(), s);
}

#[test]
fn a_settings_file_without_hours_loads_with_them_off() {
    let json = r#"{ "version": 2, "blink": { "enabled": false, "intervalSecs": 600, "durationSecs": 3 } }"#;
    let s = Settings::from_json(json).unwrap();
    assert_eq!(s.work_hours, WorkHours::default());
    assert!(!s.blink.enabled, "the rest is kept");
}

#[test]
fn bad_hours_in_a_file_keep_what_is_good() {
    let json = r#"{ "workHours": { "enabled": true, "days": ["mon", "someday"], "startMinute": 5000, "endMinute": 600 } }"#;
    let h = Settings::from_json(json).unwrap().work_hours;
    assert!(h.enabled);
    assert_eq!(h.days, WorkHours::default().days, "unreadable days");
    assert_eq!((h.start_minute, h.end_minute), (1439, 600), "clamped");
    // Days out of order or twice; no time between start and end.
    let json = r#"{ "workHours": { "days": ["fri", "mon", "fri"], "startMinute": 600, "endMinute": 600 } }"#;
    let h = Settings::from_json(json).unwrap().work_hours;
    assert_eq!(h.days, vec![Mon, Fri]);
    assert_eq!((h.start_minute, h.end_minute), (540, 1080));
    let json = r#"{ "workHours": { "enabled": true, "days": [] } }"#;
    assert_eq!(
        Settings::from_json(json).unwrap().work_hours,
        weekdays(),
        "no day"
    );
}

#[test]
fn hours_the_app_cant_use_are_refused() {
    let mut s = Settings::default();
    s.work_hours = hours(&[], (9, 0), (9, 0));
    s.work_hours.end_minute = 9 * 60;
    let fields: Vec<_> = s.validate().unwrap_err().iter().map(|e| e.field).collect();
    assert_eq!(fields, vec!["workHours", "workHours.days"]);
    s.work_hours = hours(&[Mon], (24, 0), (9, 0));
    let errors = s.validate().unwrap_err();
    assert_eq!(errors.len(), 1);
    assert_eq!(errors[0].field, "workHours.startMinute");
    assert_eq!(errors[0].message, "must be between 00:00 and 23:59");
    // Refused also while off: the switch would turn them on as they are.
    s.work_hours = hours(&[], (9, 0), (17, 0));
    s.work_hours.enabled = false;
    assert!(s.validate().is_err());
    // Across midnight is fine.
    s.work_hours = hours(&[Sun], (22, 0), (6, 0));
    assert_eq!(s.validate(), Ok(()));
}

// ── the scheduler ──────────────────────────────────────────────────────────────────────────

fn settings(hours: WorkHours) -> Settings {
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
    s.work_hours = hours;
    s
}

/// Drives a scheduler on a fake clock at a fixed offset from local time.
struct Sim {
    s: Scheduler,
    now: Millis,
    offset: i64,
    /// When the user last touched the keyboard or mouse.
    input: Millis,
    signals: Signals,
    log: Vec<(Millis, Event)>,
    /// The ticks on which the core said the hours began.
    began: Vec<Millis>,
    active: Millis,
    retracted: Millis,
}

impl Sim {
    fn new(settings: Settings, now: Millis) -> Self {
        let mut sim = Self {
            s: Scheduler::new(settings),
            now,
            offset: 0,
            input: now,
            signals: Signals::default(),
            log: Vec::new(),
            began: Vec::new(),
            active: 0,
            retracted: 0,
        };
        sim.tick();
        sim
    }

    fn tick(&mut self) {
        let signals = Signals {
            idle_ms: self.now - self.input,
            ..self.signals
        };
        let out = self.s.tick_local(self.now, self.offset, signals);
        self.active += out.active_ms;
        self.retracted += out.retracted_ms;
        if out.hours_began {
            self.began.push(self.now);
        }
        for e in out.events {
            self.log.push((self.now, e));
        }
    }

    /// Ticks until `until`, typing all the while.
    fn work(&mut self, until: Millis) {
        while self.now < until {
            self.now += TICK;
            self.input = self.now;
            self.tick();
        }
    }

    /// Ticks until `until` without input.
    fn rest(&mut self, until: Millis) {
        while self.now < until {
            self.now += TICK;
            self.tick();
        }
    }

    /// The computer sleeps until `until` and wakes with a key press.
    fn sleep(&mut self, until: Millis) {
        self.now = until;
        self.input = until;
        self.tick();
    }

    fn take(&mut self) -> Vec<(Millis, Event)> {
        std::mem::take(&mut self.log)
    }

    fn state(&self) -> State {
        self.s.status().state
    }
}

fn starts(log: &[(Millis, Event)]) -> Vec<(Millis, Event)> {
    log.iter()
        .filter(|(_, e)| {
            matches!(
                e,
                Event::BlinkNudge { .. }
                    | Event::WarningStarted { .. }
                    | Event::BreakStarted { .. }
            )
        })
        .cloned()
        .collect()
}

#[test]
fn outside_the_hours_nothing_starts_and_the_status_says_why() {
    // Friday evening, all evening at the screen.
    let mut sim = Sim::new(settings(weekdays()), at(4, 18, 0));
    sim.work(at(4, 23, 0));
    assert_eq!(starts(&sim.take()), vec![]);
    let status = sim.s.status();
    assert_eq!(status.state, State::OffHours);
    assert_eq!(status.held_by, Some(Hold::OffHours));
    assert_eq!(
        status.outlasted, None,
        "no hold limit for the user's own hours"
    );
    assert_eq!(
        status.hours_begin,
        Some(HoursStart {
            day: Mon,
            minute: 540,
            in_days: 3
        })
    );
    assert_eq!(status.hours_begin.unwrap().back(), "back Mon 09:00");
    assert_eq!((status.next_break, status.next_blink_in_ms), (None, None));
    // The evening still counts as screen time.
    assert_eq!(sim.active, 5 * HOUR);
    let snap = sim.s.snapshot(sim.now);
    assert_eq!((snap.blink_ms, snap.short_ms, snap.long_ms), (0, 0, 0));
}

#[test]
fn when_the_hours_begin_every_interval_starts_fresh() {
    let mut sim = Sim::new(settings(weekdays()), at(0, 8, 30));
    sim.work(at(0, 9, 0) - TICK);
    assert_eq!(sim.state(), State::OffHours);
    assert_eq!(sim.take(), vec![]);
    sim.work(at(0, 9, 0));
    assert_eq!(sim.state(), State::Working);
    assert_eq!(sim.s.status().held_by, None);
    assert_eq!(sim.began, vec![at(0, 9, 0)], "for the log");
    // A full interval of each from 09:00: the blink nudge at 09:01, the eye break's warning at
    // 09:10.
    sim.work(at(0, 9, 10) + MIN);
    let log = sim.take();
    let first_nudge = log
        .iter()
        .find(|(_, e)| matches!(e, Event::BlinkNudge { .. }))
        .unwrap()
        .0;
    assert_eq!(first_nudge, at(0, 9, 1));
    let warning = log
        .iter()
        .find(|(_, e)| matches!(e, Event::WarningStarted { .. }))
        .unwrap()
        .0;
    assert_eq!(warning, at(0, 9, 10));
}

#[test]
fn hours_that_end_withdraw_a_warning_and_let_a_break_finish() {
    // An eye break is due at 17:59:30, after a minute's warning: it is showing at 18:00.
    let mut s = settings(weekdays());
    s.pre_break_warning_secs = 60;
    let mut sim = Sim::new(s, at(0, 17, 49) + 30 * SEC);
    sim.work(at(0, 18, 0) - TICK);
    let log = sim.take();
    assert!(
        log.iter().any(|&(t, ref e)| t == at(0, 17, 59) + 30 * SEC
            && matches!(e, Event::WarningStarted { .. })),
        "{log:?}"
    );
    assert_eq!(sim.state(), State::Warning);
    sim.work(at(0, 18, 0));
    assert_eq!(
        sim.take(),
        vec![(
            at(0, 18, 0),
            Event::WarningEnded {
                kind: BreakKind::Short,
                outcome: Outcome::Cancelled
            }
        )]
    );
    assert_eq!(sim.state(), State::OffHours);

    // A break that is running when the hours end runs its length.
    let mut sim = Sim::new(settings(weekdays()), at(0, 17, 59));
    sim.s.take_break(BreakKind::Long, sim.now).unwrap();
    sim.rest(at(0, 18, 4) - TICK);
    assert_eq!(sim.state(), State::OnBreak);
    sim.rest(at(0, 18, 5));
    assert_eq!(
        sim.take(),
        vec![(
            at(0, 18, 4),
            Event::BreakEnded {
                kind: BreakKind::Long,
                outcome: Outcome::Completed
            }
        )]
    );
    assert_eq!(sim.state(), State::OffHours);
}

#[test]
fn commands_work_outside_the_hours() {
    let mut sim = Sim::new(settings(weekdays()), at(5, 11, 0));
    sim.work(at(5, 11, 1));
    let now = sim.now;
    assert!(matches!(
        sim.s.trigger_blink(now)[..],
        [Event::BlinkNudge { .. }]
    ));
    let events = sim.s.take_break(BreakKind::Short, now).unwrap();
    assert!(matches!(events[..], [Event::BreakStarted { .. }]));
    assert_eq!(sim.state(), State::OnBreak);
    assert!(matches!(
        sim.s.snooze(now).unwrap()[..],
        [Event::BreakEnded {
            outcome: Outcome::Snoozed,
            ..
        }]
    ));
    sim.s.take_break(BreakKind::Long, now).unwrap();
    assert!(sim.s.skip(now).is_ok());
    // A pause wins in what the status says.
    sim.s.pause(now, Some(30 * MIN)).unwrap();
    assert_eq!(sim.state(), State::Paused);
    assert_eq!(sim.s.status().held_by, None);
    sim.work(now + 31 * MIN);
    assert_eq!(sim.state(), State::OffHours);
    sim.s.pause(sim.now, None).unwrap();
    assert_eq!(sim.state(), State::Paused);
    sim.s.resume();
    assert_eq!(sim.state(), State::OffHours);
}

#[test]
fn a_snooze_that_would_land_outside_the_hours_is_dropped() {
    let mut sim = Sim::new(settings(weekdays()), at(0, 17, 0));
    sim.work(at(0, 17, 59));
    sim.take();
    let now = sim.now;
    sim.s.take_break(BreakKind::Short, now).unwrap();
    sim.s.snooze(now).unwrap(); // due again at 18:01
    sim.work(at(0, 23, 0));
    let late: Vec<_> = starts(&sim.take())
        .into_iter()
        .filter(|&(t, _)| t >= at(0, 18, 0))
        .collect();
    assert_eq!(late, vec![]);
    // The next morning starts fresh: no break at 09:00.
    sim.sleep(at(1, 8, 59));
    sim.work(at(1, 9, 5));
    let log = sim.take();
    assert!(
        !log.iter()
            .any(|(_, e)| matches!(e, Event::WarningStarted { .. } | Event::BreakStarted { .. })),
        "{log:?}"
    );
}

#[test]
fn a_computer_that_sleeps_across_the_start_wakes_to_fresh_intervals() {
    let mut sim = Sim::new(settings(weekdays()), at(0, 7, 0));
    sim.work(at(0, 8, 0));
    sim.sleep(at(0, 9, 30));
    assert_eq!(sim.state(), State::Working);
    let snap = sim.s.snapshot(sim.now);
    assert_eq!((snap.blink_ms, snap.short_ms, snap.long_ms), (0, 0, 0));
    // A short nap across the start too, shorter than any natural break.
    let mut sim = Sim::new(settings(weekdays()), at(0, 8, 0));
    sim.work(at(0, 8, 59) + 50 * SEC);
    sim.sleep(at(0, 9, 0) + 20 * SEC);
    sim.work(at(0, 9, 1) - TICK);
    assert_eq!(starts(&sim.take()), vec![], "no reminder at once");
    sim.work(at(0, 9, 2));
    assert!(matches!(
        starts(&sim.take())[..],
        [(_, Event::BlinkNudge { .. })]
    ));
}

#[test]
fn the_clock_decides_also_when_it_is_set_back_or_forward() {
    let mut sim = Sim::new(settings(weekdays()), at(0, 10, 0));
    sim.work(at(0, 10, 5));
    // Set back to before the start: quiet until the hours begin again.
    sim.now = at(0, 8, 0);
    sim.input = sim.now;
    sim.tick();
    assert_eq!(sim.state(), State::OffHours);
    let snap = sim.s.snapshot(sim.now);
    assert_eq!((snap.blink_ms, snap.short_ms, snap.long_ms), (0, 0, 0));
    // Set forward into the hours: they have begun.
    sim.now = at(0, 11, 0);
    sim.input = sim.now;
    sim.tick();
    assert_eq!(sim.state(), State::Working);
}

#[test]
fn local_time_follows_the_offset_given_on_each_tick() {
    // 09:00 in a time zone two hours ahead is 07:00 on the caller's clock.
    let mut sim = Sim::new(settings(weekdays()), at(0, 6, 59));
    sim.offset = 2 * HOUR as i64;
    sim.work(at(0, 7, 0) - TICK);
    assert_eq!(sim.state(), State::OffHours);
    sim.work(at(0, 7, 0));
    assert_eq!(sim.state(), State::Working);
    // Flying west across five zones: it is 05:00 local, before the hours.
    sim.offset = -3 * HOUR as i64;
    sim.work(at(0, 8, 0));
    assert_eq!(sim.state(), State::OffHours);
    assert_eq!(sim.s.status().hours_begin.unwrap().in_days, 0);
    // Daylight saving begins at 02:00 (the offset grows by an hour): the hours still begin at
    // 09:00 local, which is 08:00 on the caller's clock now.
    let mut sim = Sim::new(settings(weekdays()), at(0, 1, 0));
    sim.work(at(0, 2, 0));
    sim.offset = HOUR as i64;
    sim.work(at(0, 8, 0) - TICK);
    assert_eq!(sim.state(), State::OffHours);
    sim.work(at(0, 8, 0));
    assert_eq!(sim.state(), State::Working);
}

#[test]
fn a_restart_restores_into_or_out_of_the_hours() {
    let s = settings(weekdays());
    // Saved in the hours, opened in the evening: quiet.
    let mut sim = Sim::new(s.clone(), at(0, 17, 0));
    sim.work(at(0, 17, 58));
    let snap = sim.s.snapshot(sim.now);
    let mut sim2 = Sim {
        s: Scheduler::restore(s.clone(), snap, at(0, 18, 0)),
        ..Sim::new(s.clone(), at(0, 18, 0))
    };
    sim2.tick();
    assert_eq!(sim2.state(), State::OffHours);
    // Saved before the start, opened a minute after it: fresh intervals.
    let mut sim = Sim::new(s.clone(), at(0, 8, 0));
    sim.work(at(0, 8, 59));
    let snap = sim.s.snapshot(sim.now);
    assert_eq!((snap.blink_ms, snap.short_ms, snap.long_ms), (0, 0, 0));
    let mut restored = Scheduler::restore(s.clone(), snap, at(0, 9, 0));
    restored.tick_local(at(0, 9, 0), 0, Signals::default());
    assert_eq!(restored.status().state, State::Working);
    assert_eq!(restored.status().next_blink_in_ms, Some(MIN));
    // A pause saved in the evening is still on, and still wins.
    let mut sim = Sim::new(s.clone(), at(0, 19, 0));
    sim.s.pause(sim.now, None).unwrap();
    let snap = sim.s.snapshot(sim.now);
    let mut restored = Scheduler::restore(s, snap, at(0, 19, 1));
    restored.tick_local(at(0, 19, 1), 0, Signals::default());
    assert_eq!(restored.status().state, State::Paused);
}

#[test]
fn a_pause_across_the_end_of_the_hours_ends_in_quiet_and_the_next_hours_start_fresh() {
    let mut sim = Sim::new(settings(weekdays()), at(0, 17, 0));
    sim.work(at(0, 17, 30));
    // An hour's pause at 17:30 ends at 18:30, outside the hours, with the user at the screen.
    sim.s.pause(sim.now, Some(HOUR)).unwrap();
    sim.work(at(0, 18, 30) - TICK);
    assert_eq!(sim.state(), State::Paused);
    let snap = sim.s.snapshot(sim.now);
    assert_eq!((snap.blink_ms, snap.short_ms, snap.long_ms), (0, 0, 0));
    sim.work(at(0, 18, 31));
    assert_eq!(sim.state(), State::OffHours);
    // A pause across the whole night, typing all through it (no sleep that would count as a
    // break): it ends at 09:30 in the hours, with the timers counting from then, not from 17:30.
    let mut sim = Sim::new(settings(weekdays()), at(0, 17, 0));
    sim.work(at(0, 17, 30));
    sim.s.pause(sim.now, Some(16 * HOUR)).unwrap();
    sim.take();
    sim.work(at(1, 9, 30));
    assert_eq!(sim.state(), State::Working);
    let snap = sim.s.snapshot(sim.now);
    assert_eq!((snap.short_ms, snap.long_ms), (0, 0), "paused until 09:30");
    assert_eq!(starts(&sim.take()), vec![]);
}

#[test]
fn timers_are_zero_on_the_tick_that_ends_a_warning_or_a_break_outside_the_hours() {
    // The warning withdrawn at 18:00 leaves no due timer behind: with the hours switched off
    // before the next tick, nothing is due at once.
    let mut s = settings(weekdays());
    s.pre_break_warning_secs = 60;
    let mut sim = Sim::new(s, at(0, 17, 49) + 30 * SEC);
    sim.work(at(0, 18, 0));
    assert_eq!(sim.state(), State::OffHours);
    let snap = sim.s.snapshot(sim.now);
    assert_eq!((snap.blink_ms, snap.short_ms, snap.long_ms), (0, 0, 0));
    let mut off = sim.s.settings().clone();
    off.work_hours.enabled = false;
    sim.s.set_settings(off);
    sim.take();
    sim.work(at(0, 18, 1) - TICK);
    assert_eq!(starts(&sim.take()), vec![], "nothing due at once");
    // An eye break that ends outside the hours leaves the long break's timer at zero too.
    let mut sim = Sim::new(settings(weekdays()), at(0, 17, 30));
    sim.work(at(0, 17, 59) + 50 * SEC);
    sim.s.take_break(BreakKind::Short, sim.now).unwrap();
    sim.rest(at(0, 18, 0) + 10 * SEC);
    assert_eq!(sim.state(), State::OffHours);
    let snap = sim.s.snapshot(sim.now);
    assert_eq!((snap.blink_ms, snap.short_ms, snap.long_ms), (0, 0, 0));
}

#[test]
fn a_call_outside_the_hours_neither_shows_nor_counts_towards_the_hold_limit() {
    let mut s = settings(weekdays());
    s.smart_pause.calls = RemindPolicy::Never;
    let mut sim = Sim::new(s, at(0, 6, 0));
    sim.signals.in_call = true;
    sim.rest(at(0, 9, 0) - TICK);
    // The call kept the user at the screen all morning.
    assert_eq!(sim.active, 3 * HOUR - TICK);
    let status = sim.s.status();
    assert_eq!(
        (status.state, status.held_by, status.outlasted),
        (State::OffHours, Some(Hold::OffHours), None)
    );
    // The call holds the reminders from 09:00, for two hours at most from then.
    sim.rest(at(0, 9, 0));
    assert_eq!(sim.s.status().held_by, Some(Hold::Call));
    // Talking, and now and then a key press: the user is at the screen.
    sim.work(at(0, 9, 0) + MAX_HOLD_MS - MIN);
    assert_eq!(sim.s.status().outlasted, None);
    sim.work(at(0, 9, 0) + MAX_HOLD_MS + MIN);
    assert_eq!(sim.s.status().outlasted, Some(Hold::Call));
}

#[test]
fn a_call_that_began_before_the_hours_is_a_call_as_soon_as_they_begin() {
    let mut sim = Sim::new(settings(weekdays()), at(0, 8, 50));
    sim.signals.in_call = true;
    sim.work(at(0, 9, 0) - TICK);
    assert_eq!(sim.s.status().held_by, Some(Hold::OffHours));
    // Its first minute, in which reminders wait, has long passed.
    sim.work(at(0, 9, 0) + SEC);
    assert_eq!(sim.s.status().held_by, None);
}

#[test]
fn being_away_outside_the_hours_is_detected_as_always() {
    let mut sim = Sim::new(settings(weekdays()), at(5, 10, 0));
    sim.work(at(5, 10, 30));
    sim.rest(at(5, 10, 32));
    // The minute's wait before counting as away was screen time only until then.
    assert!(
        (MIN - SEC..=MIN).contains(&sim.retracted),
        "{}",
        sim.retracted
    );
    assert_eq!(sim.active - sim.retracted, 30 * MIN);
    assert_eq!(
        sim.state(),
        State::OffHours,
        "the hours explain more than being away"
    );
}

#[test]
fn switching_the_hours_on_or_off_shows_at_once_and_applies_from_the_next_tick() {
    let mut sim = Sim::new(settings(WorkHours::default()), at(5, 10, 0));
    sim.work(at(5, 10, 5));
    assert_eq!(sim.state(), State::Working);
    let mut s = sim.s.settings().clone();
    s.work_hours.enabled = true;
    sim.s.set_settings(s.clone());
    assert_eq!(sim.state(), State::OffHours);
    assert_eq!(sim.s.status().hours_begin.unwrap().day, Mon);
    sim.work(at(5, 10, 6));
    let snap = sim.s.snapshot(sim.now);
    assert_eq!((snap.blink_ms, snap.short_ms, snap.long_ms), (0, 0, 0));
    s.work_hours.enabled = false;
    sim.s.set_settings(s);
    assert_eq!(sim.state(), State::Working);
    // Switched off, the hours did not begin: nothing for the log to say.
    sim.work(at(5, 10, 7));
    assert_eq!(sim.began, Vec::<Millis>::new());
}

#[test]
fn with_the_hours_off_nothing_changes() {
    // The same session with the hours off, at any offset and with any days and times, and
    // without hours at all.
    let run = |hours: WorkHours, offset: i64| {
        let mut sim = Sim::new(settings(hours), at(5, 22, 0));
        sim.offset = offset;
        sim.work(at(6, 1, 0));
        sim.rest(at(6, 1, 10));
        sim.work(at(6, 2, 0));
        (sim.take(), sim.s.status(), sim.active, sim.retracted)
    };
    let baseline = run(WorkHours::default(), 0);
    assert!(!starts(&baseline.0).is_empty());
    let mut night = hours(&[Tue], (3, 0), (4, 0));
    night.enabled = false;
    assert_eq!(run(night.clone(), 0), baseline);
    assert_eq!(run(night, -7 * HOUR as i64), baseline);
}

#[test]
fn a_warning_in_progress_when_the_hours_begin_cannot_exist() {
    // Nothing starts outside the hours, so the first tick inside them finds no warning or
    // break of its own making; one taken by hand keeps going across the start.
    let mut sim = Sim::new(settings(weekdays()), at(0, 8, 58));
    sim.s.take_break(BreakKind::Long, sim.now).unwrap();
    sim.rest(at(0, 9, 2));
    let c = sim.s.status().current.unwrap();
    assert_eq!(c.phase, PhaseKind::Break);
    sim.rest(at(0, 9, 4));
    assert_eq!(sim.s.status().current, None);
}
