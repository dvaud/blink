//! Property-based tests for the scheduler: random valid settings and random sequences of ticks,
//! signals and commands, checked against what the module documentation, AGENTS.md and the README
//! promise. `tests/scheduler.rs` has the worked examples; this file looks for the sequences
//! nobody thought of.
//!
//! The harness keeps its own account of what the documentation says should be happening (who is
//! away, what holds the reminders and since when, what the events so far add up to) and checks
//! the scheduler against it after every step. `PROPTEST_CASES=20000 cargo test -p blink-core
//! --test scheduler_props` runs a deeper search.
//!
//! Sessions run at a random offset from UTC that can change on the way (travel, daylight
//! saving), with random work hours, often placed so the session crosses their start or end. The
//! harness decides "inside the hours" with its own arithmetic (minutes into the week), not with
//! `WorkHours`.

#![allow(clippy::field_reassign_with_default)] // the strategies tweak a few fields of the defaults

use blink_core::scheduler::MAX_TICK_GAP_MS;
use blink_core::{
    BreakKind, CALL_SETTLES_MS, CommandError, Event, FULLSCREEN_LINGERS_MS, FULLSCREEN_SETTLES_MS,
    Hold, HoursStart, LocalMillis, MAX_HOLD_MS, MAX_UNATTENDED_MS, Millis, Outcome, PhaseKind,
    RemindPolicy, ReminderSettings, ReminderStyle, Scheduler, Settings, Signals, Snapshot, State,
    Status, Weekday, WorkHours,
};
use proptest::prelude::*;

const SEC: Millis = 1000;
const MIN: Millis = 60 * SEC;
const HOUR: Millis = 60 * MIN;
const DAY: LocalMillis = 24 * HOUR as LocalMillis;
/// Wall-clock start, so a clock set back never goes below zero.
const EPOCH: Millis = 1_700_000_000_000;
/// The blink nudge's margin before a break (`BLINK_BREAK_MARGIN_MS`, private to the module).
const BLINK_BREAK_MARGIN_MS: Millis = 30_000;

fn secs(s: u32) -> Millis {
    Millis::from(s) * SEC
}

// ── strategies ──────────────────────────────────────────────────────────────────────────────

/// A reminder within the settings window's limits, its duration shorter than its interval.
/// Mostly short intervals, so a few simulated hours meet many reminders.
fn arb_reminder(
    durations: (u32, u32),
    max_interval: u32,
) -> impl Strategy<Value = ReminderSettings> {
    let interval = prop_oneof![8 => 30..=max_interval.min(1800), 1 => 30..=max_interval];
    (any::<bool>(), interval).prop_flat_map(move |(off, interval)| {
        let top = durations.1.min(interval - 1);
        let duration = prop_oneof![3 => durations.0..=top.min(60), 1 => durations.0..=top];
        duration.prop_map(move |duration_secs| ReminderSettings {
            // Mostly on: a reminder that is off takes part in nothing.
            enabled: !off || interval % 4 != 0,
            interval_secs: interval,
            duration_secs,
        })
    })
}

/// Work hours on some days (as a bit set, Monday first), at any time and of any length; on or
/// off.
fn arb_work_hours() -> impl Strategy<Value = WorkHours> {
    (
        any::<bool>(),
        1u8..128,
        0u32..24 * 60,
        prop_oneof![3 => 1u32..12 * 60, 1 => 1u32..24 * 60],
    )
        .prop_map(|(enabled, days, start, length)| WorkHours {
            enabled,
            days: Weekday::ALL
                .into_iter()
                .enumerate()
                .filter(|(i, _)| days & (1 << i) != 0)
                .map(|(_, d)| d)
                .collect(),
            start_minute: start,
            end_minute: (start + length) % (24 * 60),
        })
}

fn arb_settings_with(max_interval: u32, max_break: u32) -> impl Strategy<Value = Settings> {
    (
        (
            arb_reminder((1, 30), max_interval),
            arb_reminder((5, max_break), max_interval),
            arb_reminder((5, max_break), max_interval),
        ),
        prop_oneof![4 => Just(ReminderStyle::Full), 1 => Just(ReminderStyle::Minimal)],
        prop_oneof![1 => Just(0u32), 4 => 0u32..=120],
        (
            prop_oneof![3 => 30u32..=600, 1 => 30u32..=7200],
            prop_oneof![3 => Just(true), 1 => Just(false)],
        ),
        prop_oneof![4 => Just(false), 1 => Just(true)],
        (
            prop_oneof![5 => Just(true), 1 => Just(false)],
            prop_oneof![3 => 15u32..=300, 1 => 15u32..=3600],
            arb_policy(),
            arb_policy(),
        ),
        arb_work_hours(),
    )
        .prop_map(
            |((blink, short, long), style, warning, (snooze, minimise), strict, smart, hours)| {
                let mut s = Settings::default();
                s.work_hours = hours;
                s.blink = blink;
                s.short_break = short;
                s.long_break = long;
                s.style = style;
                s.pre_break_warning_secs = warning;
                s.snooze_secs = snooze;
                s.minimise_on_second_snooze = minimise;
                s.strict_mode = strict;
                (
                    s.smart_pause.idle_enabled,
                    s.smart_pause.idle_threshold_secs,
                    s.smart_pause.fullscreen,
                    s.smart_pause.calls,
                ) = smart;
                assert_eq!(s.validate(), Ok(()), "the strategy makes valid settings");
                s
            },
        )
}

fn arb_policy() -> impl Strategy<Value = RemindPolicy> {
    prop_oneof![
        Just(RemindPolicy::Never),
        Just(RemindPolicy::Minimal),
        Just(RemindPolicy::Always)
    ]
}

fn next_policy(policy: RemindPolicy) -> RemindPolicy {
    match policy {
        RemindPolicy::Never => RemindPolicy::Minimal,
        RemindPolicy::Minimal => RemindPolicy::Always,
        RemindPolicy::Always => RemindPolicy::Never,
    }
}

fn arb_settings() -> impl Strategy<Value = Settings> {
    arb_settings_with(24 * 60 * 60, 60 * 60)
}

/// An offset of local time from UTC, as the time zones have them (quarter hours, −12 h to +14 h).
fn arb_offset() -> impl Strategy<Value = i64> {
    (-48i64..=56).prop_map(|quarters| quarters * 15 * MIN as i64)
}

/// The local minute of the day at the harness's start.
fn start_minute(offset: i64) -> i64 {
    (EPOCH as i64 + offset).rem_euclid(DAY) / MIN as i64
}

/// Settings and an offset for a session that often meets the start or the end of the hours:
/// they begin anywhere from four hours before the session to four hours into it (or anywhere),
/// and the session's own day is one of theirs more often than not.
fn arb_session() -> impl Strategy<Value = (Settings, i64)> {
    (
        arb_settings(),
        arb_offset(),
        prop_oneof![3 => -240i64..240, 1 => 0i64..24 * 60],
        any::<bool>(),
    )
        .prop_map(|(mut s, offset, lead, today)| {
            let hours = &mut s.work_hours;
            let length = (hours.end_minute + 24 * 60 - hours.start_minute) % (24 * 60);
            let start = (start_minute(offset) + lead).rem_euclid(24 * 60) as u32;
            hours.start_minute = start;
            hours.end_minute = (start + length) % (24 * 60);
            // The day of the start the session meets.
            let day = weekday_at(EPOCH as i64 + offset + lead * MIN as i64);
            if today && !hours.days.contains(&day) {
                hours.days.push(day);
                hours.days.sort();
            }
            assert_eq!(s.validate(), Ok(()));
            (s, offset)
        })
}

#[derive(Debug, Clone, Copy)]
enum Gap {
    /// The app's half-second tick.
    Steady,
    /// Anything up to `MAX_TICK_GAP_MS`: a busy machine, or just a cheaper way to cover hours.
    Uneven,
}

#[derive(Debug, Clone, Copy)]
enum Toggle {
    Hours,
    Strict,
    Style,
    /// "Minimise on second snooze".
    SnoozeForm,
    Blink,
    Short,
    Long,
    Fullscreen,
    Calls,
    Idle,
}

#[derive(Debug, Clone)]
enum Step {
    /// `ticks` ticks; `typing` keeps the idle time under two seconds, otherwise it grows.
    Run {
        ticks: u16,
        gap: Gap,
        typing: bool,
        seed: u64,
    },
    /// The computer sleeps for `ms` (more than `MAX_TICK_GAP_MS`); `woken` by a key press.
    Sleep {
        ms: Millis,
        woken: bool,
    },
    /// The wall clock is set back by `ms` (the idle time, a monotonic count, is not).
    SetBack {
        ms: Millis,
    },
    Fullscreen(bool),
    /// A fullscreen app is opened or closed that the user is not in.
    FullscreenBehind(bool),
    Call(bool),
    /// An app the user excluded is opened, or the last of them closed.
    Excluded(bool),
    Input,
    TakeBreak(BreakKind),
    Skip,
    Snooze,
    /// A break about to take the screen finds a fullscreen app in front.
    GiveWay,
    Pause(Option<Millis>),
    Resume,
    TriggerBlink,
    Toggle(Toggle),
    SetSettings(Box<Settings>),
    /// The app quits and starts again `offset` later (earlier with `back`, a clock set back).
    Restart {
        offset: Millis,
        back: bool,
    },
    /// Local time moves to another offset from UTC: travel, or daylight saving.
    Travel(i64),
}

fn arb_kind() -> impl Strategy<Value = BreakKind> {
    prop_oneof![Just(BreakKind::Short), Just(BreakKind::Long)]
}

fn arb_step() -> impl Strategy<Value = Step> {
    prop_oneof![
        30 => (
            prop_oneof![3 => 1u16..=20, 2 => 20u16..=400],
            prop_oneof![Just(Gap::Steady), Just(Gap::Uneven)],
            prop_oneof![3 => Just(true), 1 => Just(false)],
            any::<u64>()
        )
            .prop_map(|(ticks, gap, typing, seed)| Step::Run { ticks, gap, typing, seed }),
        3 => (
            prop_oneof![3 => MAX_TICK_GAP_MS + 1..=10 * MIN, 1 => MAX_TICK_GAP_MS + 1..=16 * HOUR],
            any::<bool>()
        )
            .prop_map(|(ms, woken)| Step::Sleep { ms, woken }),
        2 => prop_oneof![1..=MAX_TICK_GAP_MS, MAX_TICK_GAP_MS + 1..=2 * HOUR]
            .prop_map(|ms| Step::SetBack { ms }),
        4 => any::<bool>().prop_map(Step::Fullscreen),
        3 => any::<bool>().prop_map(Step::FullscreenBehind),
        4 => any::<bool>().prop_map(Step::Call),
        // Closed more often than opened: while one is open, Blink is paused.
        3 => prop_oneof![1 => Just(true), 2 => Just(false)].prop_map(Step::Excluded),
        3 => Just(Step::Input),
        3 => arb_kind().prop_map(Step::TakeBreak),
        3 => Just(Step::Skip),
        3 => Just(Step::Snooze),
        2 => Just(Step::GiveWay),
        3 => prop_oneof![
            Just(None),
            (1..=10 * MIN).prop_map(Some),
            (1u64..=24 * 60).prop_map(|m| Some(m * MIN))
        ]
        .prop_map(Step::Pause),
        2 => Just(Step::Resume),
        1 => Just(Step::TriggerBlink),
        3 => prop_oneof![
            Just(Toggle::Hours),
            Just(Toggle::Strict),
            Just(Toggle::Style),
            Just(Toggle::SnoozeForm),
            Just(Toggle::Blink),
            Just(Toggle::Short),
            Just(Toggle::Long),
            Just(Toggle::Fullscreen),
            Just(Toggle::Calls),
            Just(Toggle::Idle)
        ]
        .prop_map(Step::Toggle),
        1 => arb_settings().prop_map(|s| Step::SetSettings(Box::new(s))),
        2 => (
            prop_oneof![Just(0), 0..=MIN, 0..=24 * HOUR],
            prop_oneof![5 => Just(false), 1 => Just(true)]
        )
            .prop_map(|(offset, back)| Step::Restart { offset, back }),
        2 => arb_offset().prop_map(Step::Travel),
    ]
}

// ── the hours, by other arithmetic ─────────────────────────────────────────────────────────

const WEEK_MINUTES: i64 = 7 * 24 * 60;

/// Minutes since Monday 00:00 local time (1970-01-01 was a Thursday, 3 days after a Monday).
fn minute_of_week(local: LocalMillis) -> i64 {
    (local.div_euclid(MIN as i64) + 3 * 24 * 60).rem_euclid(WEEK_MINUTES)
}

fn weekday_at(local: LocalMillis) -> Weekday {
    Weekday::ALL[(minute_of_week(local) / (24 * 60)) as usize]
}

/// Minutes from each start of the hours in the week to `local`'s minute, forwards: the hours
/// hold `local` when one of these is shorter than their length.
fn since_starts(h: &WorkHours, local: LocalMillis) -> impl Iterator<Item = i64> + '_ {
    let now = minute_of_week(local);
    Weekday::ALL
        .into_iter()
        .enumerate()
        .filter(|(_, d)| h.days.contains(d))
        .map(move |(i, _)| {
            (now - (i as i64 * 24 * 60 + i64::from(h.start_minute))).rem_euclid(WEEK_MINUTES)
        })
}

/// Reminders keep quiet at `local`: the hours are on, and `local` is outside them.
fn model_quiet(h: &WorkHours, local: LocalMillis) -> bool {
    h.enabled && !model_in_hours(h, local)
}

/// Whether `local` falls in the hours, on or off.
fn model_in_hours(h: &WorkHours, local: LocalMillis) -> bool {
    let length = (i64::from(h.end_minute) - i64::from(h.start_minute)).rem_euclid(24 * 60);
    since_starts(h, local).any(|since| since < length)
}

/// When the hours begin next after `local`, as the status says it.
fn model_next(h: &WorkHours, local: LocalMillis) -> HoursStart {
    // Minutes to each start from the start of this minute; one in this very minute is past
    // (`local` would be in the hours if it were the start itself), so it comes a week later.
    let wait = since_starts(h, local)
        .map(|since| WEEK_MINUTES - since)
        .min()
        .expect("a day");
    let minute = local.div_euclid(MIN as i64);
    let start = minute + wait;
    HoursStart {
        day: weekday_at(start * MIN as i64),
        minute: h.start_minute,
        in_days: (start.div_euclid(24 * 60) - minute.div_euclid(24 * 60)) as u32,
    }
}

// ── the harness ─────────────────────────────────────────────────────────────────────────────

/// A warning or break the events have started and not yet ended.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Open {
    phase: PhaseKind,
    kind: BreakKind,
    started_at: Millis,
    ends_at: Millis,
    strict: bool,
    minimal: bool,
}

/// How long an active user has gone without a break of one kind, in active time.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Due {
    /// Not watched: the user was away, held, paused, or something reset the timers.
    Off,
    Counting(Millis),
    /// Its warning or break (or a long break, which covers an eye break) has started.
    Started,
}

fn idx(kind: BreakKind) -> usize {
    match kind {
        BreakKind::Short => 0,
        BreakKind::Long => 1,
    }
}

fn is_start(event: &Event) -> bool {
    matches!(
        event,
        Event::BlinkNudge { .. } | Event::WarningStarted { .. } | Event::BreakStarted { .. }
    )
}

fn hold_idx(hold: Hold) -> Option<usize> {
    match hold {
        Hold::Tour => Some(0),
        Hold::Call => Some(1),
        Hold::Fullscreen => Some(2),
        Hold::OffHours | Hold::ExcludedApp => None,
    }
}

struct Harness {
    s: Scheduler,
    /// The clock the scheduler is given.
    wall: Millis,
    /// A clock that never goes back, for the idle time.
    mono: Millis,
    /// Local time minus `wall`.
    offset: i64,
    last_input: Millis,
    fullscreen: bool,
    /// A fullscreen app is open that the user is not in.
    fullscreen_behind: bool,
    in_call: bool,
    /// An app the user excluded is open.
    excluded: bool,

    // What the events so far add up to.
    open: Option<Open>,
    paused: Option<Option<Millis>>,

    // The documented rules, followed independently.
    last_tick: Option<Millis>,
    /// The last tick on which a call or fullscreen app stood in for the user.
    last_engaged: Option<Millis>,
    /// Since when each signal-based hold (`[Tour, Call, Fullscreen]`) has been running (`MAX_HOLD_MS`).
    hold_started: [Option<Millis>; 3],
    /// Whether reminders were held (not outlasted) by `Hold::Fullscreen`, preserved across a
    /// transient `< CALL_SETTLES_MS` dictation during `FULLSCREEN_LINGERS_MS`.
    fullscreen_was_held: bool,
    /// A fullscreen app counted as in front on the last tick (minimal reminders from commands).
    fullscreen_attended: bool,
    /// Since when a fullscreen app has counted (in front, or only open where reminders never play
    /// over one) without a break in it: a warning that is showing gives way to it only after
    /// `FULLSCREEN_SETTLES_MS`, or when it runs out.
    fullscreen_since: Option<Millis>,
    /// The last tick on which one had counted for that long: where reminders never play over
    /// one, they wait for `FULLSCREEN_LINGERS_MS` more.
    fullscreen_at: Option<Millis>,
    /// Since when the microphone has been in use, where calls count, and whether that is long
    /// enough to be a call.
    call_since: Option<Millis>,
    on_call: bool,
    due: [Due; 2],
    /// Active time since the blink, eye-break and long-break timers were surely last reset:
    /// a timer never runs ahead of it.
    since: [Millis; 3],
    /// When the user was last seen (input, or a call or fullscreen app), on the monotonic clock.
    seen: Millis,
    /// The ticks that counted active time since then: `(end, start, active)`, monotonic.
    unseen: Vec<(Millis, Millis, Millis)>,
    last_tick_mono: Millis,
    /// When the clock was last set back, on the monotonic clock.
    set_back_at: Option<Millis>,
    prev_wall: Option<Millis>,
    /// The last tick was outside the work hours.
    was_off: bool,

    // Totals.
    active: Millis,
    retracted: Millis,
    forward: Millis,
    /// Every event, with the clock reading it came at.
    log: Vec<(Millis, Event)>,
    /// Ticks on which reminders played because a hold had lasted too long.
    outlasted_ticks: u32,
}

impl Harness {
    fn new(settings: Settings) -> Self {
        Self::at(settings, 0)
    }

    fn at(settings: Settings, offset: i64) -> Self {
        Self {
            s: Scheduler::new(settings),
            wall: EPOCH,
            mono: EPOCH,
            offset,
            last_input: EPOCH,
            fullscreen: false,
            fullscreen_behind: false,
            in_call: false,
            excluded: false,
            open: None,
            paused: None,
            last_tick: None,
            last_engaged: None,
            hold_started: [None; 3],
            fullscreen_was_held: false,
            fullscreen_attended: false,
            fullscreen_since: None,
            fullscreen_at: None,
            call_since: None,
            on_call: false,
            due: [Due::Off; 2],
            since: [0; 3],
            seen: EPOCH,
            unseen: Vec::new(),
            last_tick_mono: 0,
            set_back_at: None,
            prev_wall: None,
            was_off: false,
            active: 0,
            retracted: 0,
            forward: 0,
            log: Vec::new(),
            outlasted_ticks: 0,
        }
    }

    fn settings(&self) -> Settings {
        self.s.settings().clone()
    }

    fn step(&mut self, step: &Step) {
        match *step {
            Step::Run {
                ticks,
                gap,
                typing,
                seed,
            } => {
                let mut rng = seed | 1;
                for _ in 0..ticks {
                    rng ^= rng << 13;
                    rng ^= rng >> 7;
                    rng ^= rng << 17;
                    let gap = match gap {
                        Gap::Steady => 500,
                        Gap::Uneven => 100 + rng % (MAX_TICK_GAP_MS - 99),
                    };
                    self.advance(gap);
                    if typing {
                        self.last_input = self.mono - (rng >> 20) % gap.min(2 * SEC);
                    }
                    self.tick();
                }
            }
            Step::Sleep { ms, woken } => {
                self.advance(ms);
                if woken {
                    self.last_input = self.mono;
                }
                self.tick();
            }
            Step::SetBack { ms } => {
                self.wall -= ms;
                self.mono += 500;
                self.tick();
            }
            Step::Fullscreen(on) => self.fullscreen = on,
            Step::FullscreenBehind(on) => self.fullscreen_behind = on,
            Step::Call(on) => self.in_call = on,
            Step::Excluded(on) => self.excluded = on,
            Step::Input => self.last_input = self.mono,
            Step::TakeBreak(kind) => self.take_break(kind),
            Step::Skip => self.skip_or_snooze(false),
            Step::Snooze => self.skip_or_snooze(true),
            Step::GiveWay => self.give_way(),
            Step::Pause(duration) => self.pause(duration),
            Step::Resume => self.resume(),
            Step::TriggerBlink => self.trigger_blink(),
            Step::Toggle(toggle) => {
                let mut s = self.settings();
                match toggle {
                    Toggle::Hours => s.work_hours.enabled ^= true,
                    Toggle::Strict => s.strict_mode ^= true,
                    Toggle::SnoozeForm => s.minimise_on_second_snooze ^= true,
                    Toggle::Style => {
                        s.style = match s.style {
                            ReminderStyle::Full => ReminderStyle::Minimal,
                            ReminderStyle::Minimal => ReminderStyle::Full,
                        }
                    }
                    Toggle::Blink => s.blink.enabled ^= true,
                    Toggle::Short => s.short_break.enabled ^= true,
                    Toggle::Long => s.long_break.enabled ^= true,
                    Toggle::Fullscreen => {
                        s.smart_pause.fullscreen = next_policy(s.smart_pause.fullscreen);
                    }
                    Toggle::Calls => s.smart_pause.calls = next_policy(s.smart_pause.calls),
                    Toggle::Idle => s.smart_pause.idle_enabled ^= true,
                }
                self.set_settings(s);
            }
            Step::SetSettings(ref s) => self.set_settings((**s).clone()),
            Step::Restart { offset, back } => self.restart(offset, back),
            Step::Travel(offset) => self.offset = offset,
        }
        self.check_status();
    }

    fn advance(&mut self, ms: Millis) {
        self.wall += ms;
        self.mono += ms;
    }

    fn signals(&self) -> Signals {
        Signals {
            idle_ms: self.mono - self.last_input,
            fullscreen: self.fullscreen,
            fullscreen_open: self.fullscreen || self.fullscreen_behind,
            in_call: self.in_call,
            excluded_app: self.excluded,
            tour: false,
        }
    }

    /// Whether reminders starting now take their minimal form: the user's style, a fullscreen
    /// app in front that gets minimal reminders, or a hold that lasted too long.
    fn minimal_expected(&self, outlasted: bool, fullscreen: bool) -> bool {
        let s = self.s.settings();
        s.style == ReminderStyle::Minimal
            || outlasted
            || (s.smart_pause.fullscreen == RemindPolicy::Minimal && fullscreen)
            || (s.smart_pause.calls == RemindPolicy::Minimal && self.on_call)
    }

    /// Whether a break of `kind` snoozed `snoozes` times in a row comes back in its minimal
    /// form: from the second snooze on, if the user wants that, and never in strict mode or for
    /// a different or disabled break kind.
    fn snoozed_twice_for(&self, snap: Snapshot, kind: BreakKind) -> bool {
        let s = self.s.settings();
        let enabled = match kind {
            BreakKind::Short => s.short_break.enabled,
            BreakKind::Long => s.long_break.enabled,
        };
        s.minimise_on_second_snooze
            && !s.strict_mode
            && snap.snoozes >= 2
            && enabled
            && match snap.snoozed_kind {
                None => true,
                Some(k) if k == kind => true,
                Some(BreakKind::Short) if kind == BreakKind::Long && s.short_break.enabled => {
                    let short_rem = secs(s.short_break.interval_secs).saturating_sub(snap.short_ms);
                    let long_rem = secs(s.long_break.interval_secs).saturating_sub(snap.long_ms);
                    short_rem <= long_rem
                }
                _ => false,
            }
    }

    fn next_break_kind(&self, snap: Snapshot) -> Option<BreakKind> {
        let s = self.s.settings();
        let long = s
            .long_break
            .enabled
            .then(|| secs(s.long_break.interval_secs).saturating_sub(snap.long_ms));
        let short = s
            .short_break
            .enabled
            .then(|| secs(s.short_break.interval_secs).saturating_sub(snap.short_ms));
        match (long, short) {
            (Some(l), Some(sh)) if sh < l => {
                let merge = secs(s.short_break.interval_secs) / 2;
                Some(if l - sh <= merge {
                    BreakKind::Long
                } else {
                    BreakKind::Short
                })
            }
            (Some(_), _) => Some(BreakKind::Long),
            (None, Some(_)) => Some(BreakKind::Short),
            (None, None) => None,
        }
    }

    fn tick(&mut self) {
        let now = self.wall;
        let sig = self.signals();
        let settings = self.settings();
        let smart = settings.smart_pause;
        let before = self.s.status();
        let before_snap = self.s.snapshot(now);
        let gap = self.last_tick.map_or(0, |last| now.saturating_sub(last));
        let clock_back = self.last_tick.is_some_and(|last| now < last);
        let slept = gap > MAX_TICK_GAP_MS;
        let set_back = self
            .last_tick
            .is_some_and(|last| last.saturating_sub(now) > MAX_TICK_GAP_MS);
        let out = self.s.tick_local(now, self.offset, sig);
        self.last_tick = Some(now);
        // Outside the hours, by the settings the tick ran with; the first tick back in hours that
        // are on (switching them off is not their start).
        let local = now as LocalMillis + self.offset;
        let off = model_quiet(&settings.work_hours, local);
        let was_off = std::mem::replace(&mut self.was_off, off);
        let begun =
            was_off && settings.work_hours.enabled && model_in_hours(&settings.work_hours, local);
        self.forward += gap;
        let after = self.s.status();
        let after_snap = self.s.snapshot(now);

        // Who is there, by the README: a call or a fullscreen app stands in for input, for
        // `MAX_UNATTENDED_MS` at most (unless "pause while away" is off), and time away counts
        // from the last input or the end of the call, whichever is later.
        let attended = !smart.idle_enabled || sig.idle_ms < MAX_UNATTENDED_MS;
        let in_call = smart.calls != RemindPolicy::Always && sig.in_call && attended;
        // Only a microphone that has been in use for a while is a call; until then it may be
        // dictation, and reminders wait.
        self.call_since = match self.call_since {
            Some(since) if in_call && !slept && !set_back => Some(since),
            _ => in_call.then_some(now),
        };
        self.on_call = self
            .call_since
            .is_some_and(|since| now.saturating_sub(since) >= CALL_SETTLES_MS);
        let fullscreen = sig.fullscreen && attended;
        let engaged = in_call || fullscreen;
        if engaged {
            self.last_engaged = Some(now);
        } else if let Some(at) = &mut self.last_engaged {
            *at = (*at).min(now);
        }
        let away_for = match self.last_engaged {
            Some(at) if attended => sig.idle_ms.min(now.saturating_sub(at)),
            _ => sig.idle_ms,
        };
        let threshold = secs(smart.idle_threshold_secs);
        let away = !engaged && smart.idle_enabled && away_for >= threshold;
        let gap_mono = if self.last_tick_mono == 0 {
            0
        } else {
            self.mono - self.last_tick_mono
        };
        self.last_tick_mono = self.mono;
        // Any step back, even a small one, leaves the scheduler a gap of 0.
        if self.prev_wall.is_some_and(|last| now < last) {
            self.set_back_at = Some(self.mono);
        }
        self.prev_wall = Some(now);
        self.seen = self.seen.max(self.mono - sig.idle_ms);
        if engaged {
            self.seen = self.mono;
        }
        for since in &mut self.since {
            *since += out.active_ms;
        }

        // A timed pause ends on the first tick at or after its end, and only then.
        let expires = before_snap.paused_until.is_some_and(|until| now >= until);
        assert_eq!(
            out.events.first() == Some(&Event::Resumed),
            expires,
            "a timed pause ends on its first tick: {before_snap:?} at {now}: {:?}",
            out.events
        );
        assert!(
            !out.events.iter().skip(1).any(|e| *e == Event::Resumed),
            "{:?}",
            out.events
        );
        let paused_after = if expires { false } else { before_snap.paused };

        // Where reminders never play over a fullscreen app, one that is open counts, whatever is in
        // front, and so does one that had stayed and was there a moment ago.
        let never = smart.fullscreen == RemindPolicy::Never;
        let counts = fullscreen || (never && sig.fullscreen_open && attended);
        self.fullscreen_since = match self.fullscreen_since {
            Some(since) if counts && !slept && !set_back => Some(since),
            _ => counts.then_some(now),
        };
        let settled = self
            .fullscreen_since
            .is_some_and(|since| now.saturating_sub(since) >= FULLSCREEN_SETTLES_MS);
        if !never || !attended || slept || set_back {
            self.fullscreen_at = None;
        } else if settled {
            self.fullscreen_at = Some(now);
        } else if clock_back {
            self.fullscreen_at = self.fullscreen_at.map(|at| at.min(now));
        }
        let lingers = self
            .fullscreen_at
            .is_some_and(|at| now.saturating_sub(at) < FULLSCREEN_LINGERS_MS);

        // What holds the reminders, by the README: the microphone, or a fullscreen app whose
        // reminders wait. Not for ever: `MAX_HOLD_MS` at a stretch, which time asleep, a clock
        // set back, a pause, off-hours, an excluded app, or being away break.
        let call_hold_active = in_call && (smart.calls == RemindPolicy::Never || !self.on_call);
        let fullscreen_hold_active = never && (counts || lingers);
        let reason = if call_hold_active {
            Some(Hold::Call)
        } else if fullscreen_hold_active {
            Some(Hold::Fullscreen)
        } else {
            None
        };
        let excluded = sig.excluded_app;
        let reset_holds = slept || set_back || paused_after || excluded || off || away;
        for (slot, active) in
            self.hold_started
                .iter_mut()
                .zip([false, call_hold_active, fullscreen_hold_active])
        {
            if !active || reset_holds {
                *slot = None;
            }
        }
        if let Some(i) = reason.and_then(hold_idx) {
            self.hold_started[i].get_or_insert(now);
        }
        let held_since = reason.and_then(hold_idx).and_then(|i| self.hold_started[i]);
        let outlasted = held_since.is_some_and(|since| now.saturating_sub(since) >= MAX_HOLD_MS);
        let held = reason.is_some() && !outlasted;
        let working = before.current.is_none();
        let was_fullscreen_held = self.fullscreen_was_held;
        if !never
            || outlasted
            || paused_after
            || excluded
            || off
            || away
            || slept
            || set_back
            || !working
            || self.on_call
        {
            self.fullscreen_was_held = false;
        } else if held && reason == Some(Hold::Fullscreen) {
            self.fullscreen_was_held = true;
        } else if !held {
            self.fullscreen_was_held = false;
        }
        // After a fullscreen hold ends (not outlasted), an overdue long break is downgraded to an
        // eye break when eye breaks are enabled, and the long-break cycle starts fresh.
        let downgraded = was_fullscreen_held
            && !held
            && !outlasted
            && working
            && never
            && !paused_after
            && !excluded
            && !off
            && !away
            && !self.on_call
            && !slept
            && !set_back
            && settings.short_break.enabled
            && settings.long_break.enabled
            && before_snap.long_ms >= secs(settings.long_break.interval_secs);
        if downgraded {
            self.since[2] = out.active_ms;
            self.since[1] =
                self.since[1].max(secs(settings.short_break.interval_secs) + out.active_ms);
        }

        let starts: Vec<Event> = out.events.iter().filter(|e| is_start(e)).cloned().collect();
        self.apply(&out.events, now, true);
        let paused = self.paused.is_some();
        assert_eq!(paused, paused_after);
        if let Some(Some(until)) = self.paused {
            assert!(now < until, "a pause past its end is still on");
        }

        assert_eq!(
            after.outlasted,
            reason.filter(|_| outlasted),
            "the holds {:?}, at {now}",
            self.hold_started
        );
        if outlasted {
            self.outlasted_ticks += 1;
        }
        self.fullscreen_attended = fullscreen;
        // A warning that is showing gives way to a fullscreen app once the app has stayed, or
        // when the warning runs out while the app is still in front (never covering it).
        let warning = before.current.filter(|c| c.phase == PhaseKind::Warning);
        let runs_out = warning.is_some_and(|c| now >= c.ends_at);
        let fullscreen_counts = warning.is_none() || settled || runs_out;
        let held_now = held && (reason != Some(Hold::Fullscreen) || fullscreen_counts || lingers);
        // While an excluded app is open the status says so; a pause by hand wins.
        if excluded && !paused && working {
            assert_eq!(after.state, State::Excluded);
            assert_eq!(after.held_by, Some(Hold::ExcludedApp));
        }
        // Outside the hours the status says so, and when they begin; a pause wins, and so does
        // an excluded app.
        if off && !paused && !excluded && working {
            assert_eq!(after.state, State::OffHours, "at {local} local");
            assert_eq!(after.held_by, Some(Hold::OffHours));
            assert_eq!(
                after.hours_begin,
                Some(model_next(&settings.work_hours, local))
            );
        }
        // A fullscreen app the user is not in doesn't stand in for them: they can be away.
        if held && !paused && !excluded && working && !off && !away {
            assert_eq!(after.state, State::Busy, "held by {reason:?}");
            assert_eq!(after.held_by, reason);
        }
        if away && working && !paused && !excluded && !off {
            assert_eq!(after.state, State::Idle, "away for {away_for} ms");
        }

        // No reminder starts by itself while held, paused, away, outside the hours or while an
        // excluded app is open. A warning already showing when the user leaves still turns into
        // its break (see `a_warning_runs_out_while_away`); one showing when the hours end or an
        // excluded app opens is withdrawn.
        if held_now || paused || off || excluded || (away && working) {
            assert!(
                starts.is_empty(),
                "a reminder started while held {held}, paused {paused}, outside the hours {off}, \
                 with an excluded app open {excluded} or away {away}: {starts:?}"
            );
        }
        // The count of snoozes only goes up by a snooze; a tick keeps it or starts it over.
        assert!(
            after_snap.snoozes == before_snap.snoozes || after_snap.snoozes == 0,
            "{} snoozes became {} on a tick",
            before_snap.snoozes,
            after_snap.snoozes
        );
        let minimal = self.minimal_expected(outlasted, fullscreen && fullscreen_counts);
        // A break that comes by itself is also minimal once it was snoozed twice in a row; a
        // nudge never is for that. Nothing snoozes during a tick, so the count after it is the
        // count the break started with.
        for event in &starts {
            let expected_minimal = match *event {
                Event::BlinkNudge { .. } => minimal,
                Event::WarningStarted { kind, .. } | Event::BreakStarted { kind, .. } => {
                    minimal || self.snoozed_twice_for(after_snap, kind)
                }
                _ => unreachable!(),
            };
            self.check_start(event, now, expected_minimal);
            // A nudge doesn't come just before a break, where the two would collide.
            if let Event::BlinkNudge { .. } = event
                && let Some(next) = after.next_break
            {
                assert!(
                    next.in_ms > secs(settings.pre_break_warning_secs) + BLINK_BREAK_MARGIN_MS,
                    "a nudge {next:?}"
                );
            }
        }

        // A break runs its full length unless the computer slept or the clock was set back,
        // and ends on the first tick after it: rested or worked through, and always rested
        // when it ended because the computer slept or the clock was set back.
        if let Some(c) = before.current.filter(|c| c.phase == PhaseKind::Break) {
            let ended = |outcome| {
                out.events.contains(&Event::BreakEnded {
                    kind: c.kind,
                    outcome,
                })
            };
            let (rested, worked) = (ended(Outcome::Completed), ended(Outcome::WorkedThrough));
            assert_eq!(
                rested || worked,
                now >= c.ends_at || slept || set_back,
                "{c:?} at {now}"
            );
            assert!(
                !worked || !(slept || set_back),
                "{c:?} was slept through, and counts as worked through"
            );
        }
        // A warning that runs out starts its break, unless something took it away.
        if let Some(c) = before.current.filter(|c| c.phase == PhaseKind::Warning)
            && now >= c.ends_at
            && !held_now
            && !off
            && !excluded
            && !slept
            && !set_back
        {
            assert!(
                out.events
                    .iter()
                    .any(|e| matches!(e, Event::BreakStarted { kind, .. } if *kind == c.kind)),
                "{c:?} ran out at {now} without its break: {:?}",
                out.events
            );
        }

        if let Some(c) = before.current.filter(|c| c.phase == PhaseKind::Warning)
            && !slept
            && !set_back
        {
            let warn_minimal = minimal || self.snoozed_twice_for(after_snap, c.kind);
            if held_now || off || excluded {
                // A call or fullscreen app that holds reminders withdraws the warning (the app
                // once it has stayed), and so do the end of the hours and an excluded app being
                // opened.
                assert_eq!(
                    out.events,
                    vec![Event::WarningEnded {
                        kind: c.kind,
                        outcome: Outcome::Cancelled
                    }]
                );
            } else if warn_minimal {
                // Reminders turned minimal (a fullscreen app came to the front and stayed, or
                // was still in front as the warning ran out): the warning turns into the minimal
                // break.
                assert!(
                    matches!(
                        out.events[..],
                        [
                            Event::WarningEnded { .. },
                            Event::BreakStarted { minimal: true, .. }
                        ]
                    ),
                    "{:?}",
                    out.events
                );
            }
        }

        // Screen time: only time that passed, only while working, never while away, paused (by
        // hand or by an excluded app) or in a warning or break, and all of it while engaged or
        // not yet away.
        let counts = working && !before_snap.paused && !paused && !excluded && !slept && !away;
        assert_eq!(
            out.active_ms,
            if counts { gap } else { 0 },
            "active time; away {away}, paused {paused}, excluded {excluded}, slept {slept}"
        );
        // While an excluded app is open the timers stand still (or go back: time away rests).
        if excluded {
            for (b, a) in [
                (before_snap.blink_ms, after_snap.blink_ms),
                (before_snap.short_ms, after_snap.short_ms),
                (before_snap.long_ms, after_snap.long_ms),
            ] {
                assert!(a <= b, "a timer ran while an excluded app was open");
            }
        }
        self.active += out.active_ms;
        if out.retracted_ms > 0 {
            assert!(away && working, "time taken back while not away");
            assert!(
                out.retracted_ms <= away_for,
                "took back {} of {away_for} ms away",
                out.retracted_ms
            );
        }
        // What is taken back is the time counted since the user was last seen: at most the
        // ticks that ended after it, at least those wholly after it.
        let seen = self.seen;
        self.unseen.retain(|&(end, _, _)| end > seen);
        // A clock set back hides input from the scheduler (its gap is 0), so neither bound is
        // exact across one.
        if away && working && self.set_back_at.is_none_or(|at| at < seen) {
            let most: Millis = self.unseen.iter().map(|u| u.2).sum();
            assert!(
                out.retracted_ms <= most,
                "took back {} ms of {most} ms counted since the user was seen",
                out.retracted_ms
            );
            let least: Millis = self
                .unseen
                .iter()
                .filter(|u| u.1 >= seen)
                .map(|u| u.2)
                .sum();
            assert!(
                out.retracted_ms >= least,
                "took back {} ms of the {least} ms counted wholly after the user was seen",
                out.retracted_ms
            );
        }
        if away && working {
            self.unseen.clear();
        }
        if out.active_ms > 0 {
            self.unseen
                .push((self.mono, self.mono - gap_mono, out.active_ms));
        }
        self.retracted += out.retracted_ms;
        // Outside the hours the timers stand at zero, so every interval starts fresh when the
        // hours begin (and `on_time` holds every reminder after it to a full interval).
        // On every tick, also one that ends a warning or a break.
        if off {
            assert_eq!(
                (after_snap.blink_ms, after_snap.short_ms, after_snap.long_ms),
                (0, 0, 0),
                "timers outside the hours"
            );
            assert_eq!(after_snap.snoozes, 0, "a snoozed break outside the hours");
            self.since = [0; 3];
        }
        assert_eq!(out.hours_began, begun, "the hours began at {local} local");
        // The timers lose what is taken back, and held reminders don't pile up: a timer stops
        // at its interval while held, so each reminder fires once when the user is free.
        let interval = [
            secs(settings.blink.interval_secs),
            secs(settings.short_break.interval_secs),
            secs(settings.long_break.interval_secs),
        ];
        for (since, interval) in self.since.iter_mut().zip(interval) {
            *since = since.saturating_sub(out.retracted_ms);
            if working && held && !paused && !excluded && !away {
                *since = (*since).min(interval);
            }
        }
        assert!(self.retracted <= self.active, "took back more than counted");
        assert!(self.active <= self.forward, "counted more than passed");
        // Timers grow by the active time at most (except when an overdue long break downgrades
        // to an eye break after a fullscreen hold, making the eye break immediately due).
        let short_base = if downgraded {
            before_snap
                .short_ms
                .max(secs(settings.short_break.interval_secs))
        } else {
            before_snap.short_ms
        };
        for (b, a) in [
            (before_snap.blink_ms, after_snap.blink_ms),
            (short_base, after_snap.short_ms),
            (before_snap.long_ms, after_snap.long_ms),
        ] {
            assert!(a <= b + out.active_ms, "a timer grew by {} ms", a - b);
            // The time before the hours began is no part of their first interval.
            assert!(
                !begun || a <= b,
                "a timer grew by {} ms as the hours began",
                a - b
            );
        }
        // Time away long enough counts as the breaks it covers (README, "Smart pause").
        let rested = if slept { gap } else { 0 }.max(if away && working { away_for } else { 0 });
        if rested >= threshold {
            assert_eq!(after_snap.blink_ms, 0, "away for {rested} ms");
            self.since[0] = 0;
            if rested >= secs(settings.short_break.duration_secs) {
                assert_eq!(after_snap.short_ms, 0, "away for {rested} ms");
                if settings.short_break.enabled && before_snap.snoozed_kind != Some(BreakKind::Long)
                {
                    // A break timer that starts over was not snoozed.
                    assert_eq!(after_snap.snoozes, 0, "away for {rested} ms");
                }
                self.since[1] = 0;
            }
            if rested >= secs(settings.long_break.duration_secs) {
                assert_eq!(after_snap.long_ms, 0, "away for {rested} ms");
                if settings.long_break.enabled && before_snap.snoozed_kind != Some(BreakKind::Short)
                {
                    assert_eq!(after_snap.snoozes, 0, "away for {rested} ms");
                }
                self.since[2] = 0;
            }
        }

        // Due reminders play once the user is free: nothing is left due on a tick that
        // could have started it.
        if working && after.state == State::Working {
            if let Some(next) = after.next_break {
                assert!(next.in_ms > 0, "{next:?} is due and nothing started");
            }
            if after.next_blink_in_ms == Some(0) {
                let next = after.next_break.expect("a nudge waits only for a break");
                assert!(
                    next.in_ms <= secs(settings.pre_break_warning_secs) + BLINK_BREAK_MARGIN_MS,
                    "a blink nudge is due and nothing started"
                );
            }
        }

        // An active user gets each enabled break within its interval of active time. (The tick
        // on which the hours begin counts as screen time but not on the timers.)
        let clean = !slept
            && !set_back
            && !away
            && !held
            && !off
            && !begun
            && !before_snap.paused
            && !paused
            && !excluded;
        if clean {
            for due in &mut self.due {
                if *due == Due::Off {
                    *due = Due::Counting(0);
                }
                if let Due::Counting(acc) = due {
                    *acc += out.active_ms;
                }
            }
            for event in &out.events {
                match *event {
                    Event::WarningStarted { kind, .. } | Event::BreakStarted { kind, .. } => {
                        self.due[idx(kind)] = Due::Started;
                        if kind == BreakKind::Long {
                            self.due[0] = Due::Started;
                        }
                    }
                    Event::BreakEnded { kind, .. } => {
                        self.due[idx(kind)] = Due::Counting(0);
                        if kind == BreakKind::Long {
                            self.due[0] = Due::Counting(0);
                        }
                    }
                    _ => {}
                }
            }
            for kind in [BreakKind::Short, BreakKind::Long] {
                let r = match kind {
                    BreakKind::Short => settings.short_break,
                    BreakKind::Long => settings.long_break,
                };
                if let Due::Counting(acc) = self.due[idx(kind)] {
                    assert!(
                        !r.enabled || acc < secs(r.interval_secs),
                        "{kind:?} break overdue: {acc} ms of active time without it"
                    );
                }
            }
        } else {
            self.due = [Due::Off; 2];
        }
    }

    /// Checks a warning, break or nudge that starts at `now`.
    fn check_start(&self, event: &Event, now: Millis, minimal_expected: bool) {
        let s = self.s.settings();
        match *event {
            Event::BlinkNudge {
                started_at,
                duration_ms,
                minimal,
            } => {
                assert_eq!(started_at, now);
                assert_eq!(duration_ms, secs(s.blink.duration_secs));
                assert_eq!(minimal, minimal_expected, "{event:?}");
            }
            Event::WarningStarted {
                started_at,
                ends_at,
                ..
            } => {
                assert_eq!(started_at, now);
                assert!(s.pre_break_warning_secs > 0, "a warning of 0 s");
                assert_eq!(ends_at, now + secs(s.pre_break_warning_secs));
                assert!(
                    !minimal_expected,
                    "a minimal break starts without a warning"
                );
            }
            Event::BreakStarted {
                kind,
                started_at,
                ends_at,
                strict,
                minimal,
            } => {
                let r = match kind {
                    BreakKind::Short => s.short_break,
                    BreakKind::Long => s.long_break,
                };
                assert_eq!(started_at, now);
                assert_eq!(ends_at, now + secs(r.duration_secs));
                assert_eq!(strict, s.strict_mode);
                assert_eq!(minimal, minimal_expected, "{event:?}");
            }
            _ => unreachable!(),
        }
    }

    /// Follows the events: a warning or break ends before another starts, a pause is only
    /// resumed while on, nothing starts while paused. `tick` says the scheduler started them
    /// by itself (a test nudge from a command may come during a break).
    fn apply(&mut self, events: &[Event], now: Millis, tick: bool) {
        let s = self.s.settings();
        let interval = [
            secs(s.blink.interval_secs),
            secs(s.short_break.interval_secs),
            secs(s.long_break.interval_secs),
        ];
        // No reminder comes early: each needs its interval of active time, except a long break
        // that comes with an eye break when it is due within half the eye break's interval.
        let on_time = |since: &[Millis; 3], kind: BreakKind| match kind {
            BreakKind::Short => since[1] >= interval[1],
            BreakKind::Long => {
                since[2] >= interval[2]
                    || (since[1] >= interval[1] && since[2] + interval[1] / 2 >= interval[2])
            }
        };
        for (i, event) in events.iter().enumerate() {
            self.log.push((now, event.clone()));
            let from_warning = i > 0 && matches!(events[i - 1], Event::WarningEnded { .. });
            match *event {
                Event::BlinkNudge { .. } if tick => {
                    assert!(
                        self.since[0] >= interval[0],
                        "an early nudge: {:?}",
                        self.since
                    )
                }
                Event::WarningStarted { kind, .. } if tick => {
                    assert!(
                        on_time(&self.since, kind),
                        "an early {event:?}: {:?}",
                        self.since
                    )
                }
                Event::BreakStarted { kind, .. } if tick && !from_warning => {
                    assert!(
                        on_time(&self.since, kind),
                        "an early {event:?}: {:?}",
                        self.since
                    )
                }
                _ => {}
            }
            match *event {
                Event::BlinkNudge { .. } => self.since[0] = 0,
                Event::BreakEnded { kind, outcome } if outcome != Outcome::Snoozed => {
                    self.since[0] = 0;
                    self.since[1 + idx(kind)] = 0;
                    if kind == BreakKind::Long {
                        self.since[1] = 0;
                    }
                }
                Event::WarningEnded {
                    kind,
                    outcome: Outcome::Skipped,
                } => {
                    self.since[0] = 0;
                    self.since[1 + idx(kind)] = 0;
                    if kind == BreakKind::Long {
                        self.since[1] = 0;
                    }
                }
                _ => {}
            }
            match *event {
                Event::BlinkNudge { .. } => {
                    if tick {
                        assert!(self.open.is_none(), "a nudge during {:?}", self.open);
                        assert!(self.paused.is_none(), "a nudge while paused");
                    }
                }
                Event::WarningStarted {
                    kind,
                    started_at,
                    ends_at,
                } => {
                    assert!(self.open.is_none(), "{event:?} during {:?}", self.open);
                    assert!(self.paused.is_none(), "a warning while paused");
                    self.open = Some(Open {
                        phase: PhaseKind::Warning,
                        kind,
                        started_at,
                        ends_at,
                        strict: false,
                        minimal: false,
                    });
                }
                Event::WarningEnded { kind, outcome } => {
                    assert!(
                        matches!(
                            self.open,
                            Some(Open { phase: PhaseKind::Warning, kind: k, .. }) if k == kind
                        ),
                        "{event:?} during {:?}",
                        self.open
                    );
                    assert!(
                        !matches!(outcome, Outcome::Completed | Outcome::WorkedThrough),
                        "a warning doesn't complete: {outcome:?}"
                    );
                    self.open = None;
                }
                Event::BreakStarted {
                    kind,
                    started_at,
                    ends_at,
                    strict,
                    minimal,
                } => {
                    assert!(self.open.is_none(), "{event:?} during {:?}", self.open);
                    assert!(self.paused.is_none(), "a break while paused");
                    self.open = Some(Open {
                        phase: PhaseKind::Break,
                        kind,
                        started_at,
                        ends_at,
                        strict,
                        minimal,
                    });
                }
                Event::BreakEnded { kind, outcome } => {
                    let Some(open) = self.open.filter(|o| o.phase == PhaseKind::Break) else {
                        panic!("{event:?} without a break");
                    };
                    assert_eq!(open.kind, kind);
                    assert_ne!(outcome, Outcome::Started, "a break doesn't start");
                    if open.strict {
                        assert!(
                            matches!(outcome, Outcome::Completed | Outcome::WorkedThrough),
                            "a strict break was left: {outcome:?}"
                        );
                    }
                    self.open = None;
                }
                Event::Paused { until } => {
                    // Pausing again while paused only moves the end.
                    assert!(self.open.is_none(), "paused during {:?}", self.open);
                    self.paused = Some(until);
                }
                Event::Resumed => {
                    assert!(self.paused.is_some(), "resumed without a pause");
                    self.paused = None;
                }
            }
        }
    }

    /// The scheduler's status agrees with the events seen so far.
    fn check_status(&self) {
        let status = self.s.status();
        let current = status.current.map(|c| Open {
            phase: c.phase,
            kind: c.kind,
            started_at: c.started_at,
            ends_at: c.ends_at,
            strict: if c.phase == PhaseKind::Warning {
                assert_eq!(c.strict, self.s.settings().strict_mode);
                false
            } else {
                c.strict
            },
            minimal: c.minimal,
        });
        assert_eq!(current, self.open, "status.current against the events");
        assert_eq!(status.paused_until, self.paused.flatten());
        let snap = self.s.snapshot(self.wall);
        assert_eq!(snap.paused, self.paused.is_some());
        // Said while the break is to come or playing minimised, not during one asked for by
        // hand meanwhile, and never for a different or disabled break kind.
        let expected_min_by_snooze = match status.current {
            Some(c) if c.phase == PhaseKind::Break && !c.minimal => false,
            Some(c) => self.snoozed_twice_for(snap, c.kind),
            None => self
                .next_break_kind(snap)
                .is_some_and(|k| self.snoozed_twice_for(snap, k)),
        };
        assert_eq!(status.minimised_by_snooze, expected_min_by_snooze);
        match (status.current, self.paused) {
            (Some(c), _) => assert_eq!(
                status.state,
                match c.phase {
                    PhaseKind::Warning => State::Warning,
                    PhaseKind::Break => State::OnBreak,
                }
            ),
            (None, Some(_)) => assert_eq!(status.state, State::Paused),
            (None, None) => assert!(matches!(
                status.state,
                State::Working | State::Idle | State::Busy | State::OffHours | State::Excluded
            )),
        }
        match status.held_by {
            Some(Hold::OffHours) => assert_eq!(status.state, State::OffHours),
            Some(Hold::ExcludedApp) => assert_eq!(status.state, State::Excluded),
            Some(_) => {
                assert_eq!(status.state, State::Busy);
                assert_eq!(status.outlasted, None);
            }
            None => assert!(!matches!(
                status.state,
                State::Busy | State::OffHours | State::Excluded
            )),
        }
        assert!(
            !matches!(status.outlasted, Some(Hold::OffHours | Hold::ExcludedApp)),
            "the hours and the excluded apps are the user's choice, no signal"
        );
        assert_eq!(
            status.hours_begin.is_some(),
            status.state == State::OffHours
        );
        let s = self.s.settings();
        if let Some(next) = status.next_break {
            let r = match next.kind {
                BreakKind::Short => s.short_break,
                BreakKind::Long => s.long_break,
            };
            assert!(r.enabled && next.in_ms <= secs(r.interval_secs), "{next:?}");
        }
        if let Some(blink) = status.next_blink_in_ms {
            assert!(s.blink.enabled && blink <= secs(s.blink.interval_secs));
        }
    }

    /// A rejected command changes nothing.
    fn rejected(
        &mut self,
        result: Result<Vec<Event>, CommandError>,
        expected: Option<CommandError>,
        before: (Status, Snapshot),
    ) -> Option<Vec<Event>> {
        match (result, expected) {
            (Ok(events), None) => Some(events),
            (Err(e), Some(x)) => {
                assert_eq!(e, x);
                assert_eq!((self.s.status(), self.s.snapshot(self.wall)), before);
                None
            }
            (result, expected) => panic!("got {result:?}, expected {expected:?}"),
        }
    }

    fn before(&self) -> (Status, Snapshot) {
        (self.s.status(), self.s.snapshot(self.wall))
    }

    /// A full break becomes its minimal form or goes, as the setting for fullscreen apps says;
    /// there is nothing else to give way.
    fn give_way(&mut self) {
        let now = self.wall;
        let before = self.before();
        let full = before
            .0
            .current
            .filter(|c| c.phase == PhaseKind::Break && !c.minimal);
        let policy = self.settings().smart_pause.fullscreen;
        let events = self.s.give_way(now);
        let Some(c) = full.filter(|_| policy != RemindPolicy::Always) else {
            assert!(events.is_empty());
            return;
        };
        let ended = Event::BreakEnded {
            kind: c.kind,
            outcome: Outcome::Cancelled,
        };
        assert_eq!(events[0], ended);
        assert_eq!(
            events.len(),
            1 + usize::from(policy == RemindPolicy::Minimal)
        );
        if let Some(started) = events.get(1) {
            assert!(matches!(*started, Event::BreakStarted { kind, .. } if kind == c.kind));
            self.check_start(started, now, true);
        }
        // The one way out of a strict break: it never had the screen.
        if let Some(open) = &mut self.open {
            open.strict = false;
        }
        // It is not dealt with: its timers and snoozes stay as they were.
        let since = self.since;
        self.apply(&events, now, false);
        self.since = since;
        let after = self.s.snapshot(now);
        assert_eq!(
            (after.short_ms, after.long_ms, after.snoozes),
            (before.1.short_ms, before.1.long_ms, before.1.snoozes)
        );
    }

    fn take_break(&mut self, kind: BreakKind) {
        let now = self.wall;
        let before = self.before();
        let minimal = self.minimal_expected(before.0.outlasted.is_some(), self.fullscreen_attended);
        let expected = match before.0.current {
            // A minimal break starts over as the break asked for; any other is left alone.
            Some(c) if c.phase == PhaseKind::Break && !(c.minimal && !c.strict) => {
                Some(CommandError::AlreadyOnBreak)
            }
            _ => None,
        };
        let result = self.s.take_break(kind, now);
        let Some(events) = self.rejected(result, expected, before.clone()) else {
            return;
        };
        let last = events.last().expect("a break");
        assert!(matches!(*last, Event::BreakStarted { kind: k, .. } if k == kind));
        if let Some(c) = before.0.current {
            let first = &events[0];
            match c.phase {
                PhaseKind::Warning => assert_eq!(
                    *first,
                    Event::WarningEnded {
                        kind: c.kind,
                        outcome: if c.kind == kind {
                            Outcome::Started
                        } else {
                            Outcome::Cancelled
                        }
                    }
                ),
                PhaseKind::Break => assert_eq!(
                    *first,
                    Event::BreakEnded {
                        kind: c.kind,
                        outcome: Outcome::Cancelled
                    }
                ),
            }
        }
        // A break asked for is never minimal for having been snoozed.
        self.check_start(last, now, minimal);
        self.apply(&events, now, false);
        // A minimal break it replaces is over, like a skipped one; otherwise the count stays.
        let replaced = before.0.current.filter(|c| c.phase == PhaseKind::Break);
        let clears = replaced.is_some_and(|c| {
            c.kind == BreakKind::Long || before.1.snoozed_kind != Some(BreakKind::Long)
        });
        assert_eq!(
            self.s.snapshot(now).snoozes,
            if clears { 0 } else { before.1.snoozes }
        );
        self.fullscreen_was_held = false;
        assert!(self.paused.is_none(), "a break by hand ends the pause");
        self.due = [Due::Off; 2];
    }

    fn skip_or_snooze(&mut self, snooze: bool) {
        let now = self.wall;
        let before = self.before();
        let expected = match before.0.current {
            None => Some(CommandError::NothingToEnd),
            Some(c) if c.phase == PhaseKind::Break && c.strict => Some(CommandError::Strict),
            Some(_) => None,
        };
        assert_eq!(before.0.can_end(), expected.is_none());
        let result = if snooze {
            self.s.snooze(now)
        } else {
            self.s.skip(now)
        };
        let Some(events) = self.rejected(result, expected, before.clone()) else {
            return;
        };
        let c = before.0.current.unwrap();
        let outcome = if snooze {
            Outcome::Snoozed
        } else {
            Outcome::Skipped
        };
        assert_eq!(
            events,
            vec![match c.phase {
                PhaseKind::Warning => Event::WarningEnded {
                    kind: c.kind,
                    outcome
                },
                PhaseKind::Break => Event::BreakEnded {
                    kind: c.kind,
                    outcome
                },
            }]
        );
        self.apply(&events, now, false);
        let s = self.settings();
        let snap = self.s.snapshot(now);
        if snooze {
            self.since[0] = 0;
            assert_eq!(snap.blink_ms, 0);
            let enabled = match c.kind {
                BreakKind::Short => s.short_break.enabled,
                BreakKind::Long => s.long_break.enabled,
            };
            if enabled {
                let expected_snoozes = if before.1.snoozed_kind == Some(c.kind)
                    || (before.1.snoozed_kind.is_none() && before.1.snoozes > 0)
                {
                    before.1.snoozes + 1
                } else {
                    1
                };
                assert_eq!(snap.snoozes, expected_snoozes);
                assert_eq!(snap.snoozed_kind, Some(c.kind));
                // Due again in the snooze time; a long break takes the eye break with it.
                let due_in = secs(s.snooze_secs);
                self.since[1 + idx(c.kind)] = match c.kind {
                    BreakKind::Short => secs(s.short_break.interval_secs),
                    BreakKind::Long => secs(s.long_break.interval_secs),
                }
                .saturating_sub(due_in);
                match c.kind {
                    BreakKind::Short => {
                        assert_eq!(
                            snap.short_ms,
                            secs(s.short_break.interval_secs).saturating_sub(due_in)
                        );
                    }
                    BreakKind::Long => {
                        assert_eq!(
                            snap.long_ms,
                            secs(s.long_break.interval_secs).saturating_sub(due_in)
                        );
                        assert!(
                            snap.short_ms
                                <= secs(s.short_break.interval_secs).saturating_sub(due_in)
                        );
                    }
                }
            } else {
                assert_eq!(snap.snoozes, before.1.snoozes);
                assert_eq!(snap.snoozed_kind, before.1.snoozed_kind);
            }
        } else {
            let clears =
                c.kind == BreakKind::Long || before.1.snoozed_kind != Some(BreakKind::Long);
            assert_eq!(snap.snoozes, if clears { 0 } else { before.1.snoozes });
            // The next one comes a full interval later; a long break covers the others.
            match c.kind {
                BreakKind::Short => assert_eq!((snap.blink_ms, snap.short_ms), (0, 0)),
                BreakKind::Long => {
                    assert_eq!((snap.blink_ms, snap.short_ms, snap.long_ms), (0, 0, 0))
                }
            }
        }
        self.due = [Due::Off; 2];
    }

    fn pause(&mut self, duration: Option<Millis>) {
        let now = self.wall;
        let before = self.before();
        let strict = before
            .0
            .current
            .is_some_and(|c| c.phase == PhaseKind::Break && c.strict);
        let expected = strict.then_some(CommandError::Strict);
        let result = self.s.pause(now, duration);
        let Some(events) = self.rejected(result, expected, before.clone()) else {
            return;
        };
        let until = duration.map(|d| now.saturating_add(d));
        assert_eq!(events.last(), Some(&Event::Paused { until }));
        assert_eq!(events.len(), 1 + usize::from(before.0.current.is_some()));
        if let Some(c) = before.0.current {
            let outcome = Outcome::Cancelled;
            assert_eq!(
                events[0],
                match c.phase {
                    PhaseKind::Warning => Event::WarningEnded {
                        kind: c.kind,
                        outcome
                    },
                    PhaseKind::Break => Event::BreakEnded {
                        kind: c.kind,
                        outcome
                    },
                }
            );
        }
        self.apply(&events, now, false);
        // A warning cancelled by a pause restarts its timers, like a skipped one.
        if let Some(c) = before.0.current.filter(|c| c.phase == PhaseKind::Warning) {
            self.since[0] = 0;
            self.since[1 + idx(c.kind)] = 0;
            if c.kind == BreakKind::Long {
                self.since[1] = 0;
            }
        }
        // What a pause cancels is dealt with; a snoozed break that is still to come stays so.
        let clears = before.0.current.is_some_and(|c| {
            c.kind == BreakKind::Long || before.1.snoozed_kind != Some(BreakKind::Long)
        });
        assert_eq!(
            self.s.snapshot(now).snoozes,
            if clears { 0 } else { before.1.snoozes }
        );
        self.fullscreen_was_held = false;
        assert_eq!(self.s.status().paused_until, until);
        self.due = [Due::Off; 2];
    }

    fn resume(&mut self) {
        let now = self.wall;
        let was = self.paused.is_some();
        let events = self.s.resume();
        assert_eq!(events, if was { vec![Event::Resumed] } else { vec![] });
        self.apply(&events, now, false);
        self.due = [Due::Off; 2];
    }

    fn trigger_blink(&mut self) {
        let now = self.wall;
        let outlasted = self.s.status().outlasted.is_some();
        let minimal = self.minimal_expected(outlasted, self.fullscreen_attended);
        let events = self.s.trigger_blink(now);
        assert_eq!(events.len(), 1);
        self.check_start(&events[0], now, minimal);
        self.apply(&events, now, false);
        assert_eq!(self.s.snapshot(now).blink_ms, 0);
    }

    /// New settings: a warning or break keeps going, timers are kept, and a reminder switched
    /// on starts a fresh interval.
    fn set_settings(&mut self, new: Settings) {
        let old = self.settings();
        let before = self.before();
        self.s.set_settings(new.clone());
        let after = self.before();
        let mut expected = before.1;
        if new.blink.enabled && !old.blink.enabled {
            expected.blink_ms = 0;
            self.since[0] = 0;
        }
        if new.short_break.enabled && !old.short_break.enabled {
            expected.short_ms = 0;
            if expected.snoozed_kind != Some(BreakKind::Long) {
                expected.snoozes = 0;
                expected.snoozed_kind = None;
            }
            self.since[1] = 0;
        }
        if new.long_break.enabled && !old.long_break.enabled {
            expected.long_ms = 0;
            if expected.snoozed_kind != Some(BreakKind::Short) {
                expected.snoozes = 0;
                expected.snoozed_kind = None;
            }
            self.since[2] = 0;
        }
        let snooze_invalid = match expected.snoozed_kind {
            Some(BreakKind::Short) => !new.short_break.enabled,
            Some(BreakKind::Long) => !new.long_break.enabled,
            None => !new.short_break.enabled && !new.long_break.enabled,
        };
        if snooze_invalid {
            expected.snoozes = 0;
            expected.snoozed_kind = None;
        }
        if new.smart_pause.calls == RemindPolicy::Always {
            self.call_since = None;
            self.on_call = false;
            self.hold_started[1] = None;
        } else if new.smart_pause.calls == RemindPolicy::Minimal && self.on_call {
            self.hold_started[1] = None;
        }
        if new.smart_pause.fullscreen != RemindPolicy::Never {
            self.fullscreen_at = None;
            self.fullscreen_was_held = false;
            self.hold_started[2] = None;
        }
        assert_eq!(after.1, expected);
        let phase = |s: &Status| {
            s.current
                .map(|c| (c.phase, c.kind, c.started_at, c.ends_at))
        };
        assert_eq!(phase(&after.0), phase(&before.0));
        if let Some(c) = before.0.current.filter(|c| c.phase == PhaseKind::Break) {
            let a = after.0.current.unwrap();
            assert_eq!(
                (a.strict, a.minimal),
                (c.strict, c.minimal),
                "a break keeps its form"
            );
        }
        self.due = [Due::Off; 2];
    }

    /// The app quits (saving its snapshot) and starts again: time closed counts as time away,
    /// a pause is kept, a warning or break in progress is not.
    fn restart(&mut self, offset: Millis, back: bool) {
        let snap = self.s.snapshot(self.wall);
        let json = serde_json::to_string(&snap).unwrap();
        assert_eq!(serde_json::from_str::<Snapshot>(&json).unwrap(), snap);
        if back {
            self.wall -= offset;
            self.mono += 1;
        } else {
            self.advance(offset);
        }
        let settings = self.settings();
        self.s = Scheduler::restore(settings.clone(), snap, self.wall);
        let restored = self.s.snapshot(self.wall);
        let closed = if back { 0 } else { offset };
        let mut expected = Snapshot {
            saved_at: self.wall,
            ..snap
        };
        if closed >= secs(settings.smart_pause.idle_threshold_secs) {
            expected.blink_ms = 0;
            if closed >= secs(settings.short_break.duration_secs) {
                expected.short_ms = 0;
                if settings.short_break.enabled && expected.snoozed_kind != Some(BreakKind::Long) {
                    expected.snoozes = 0;
                    expected.snoozed_kind = None;
                }
            }
            if closed >= secs(settings.long_break.duration_secs) {
                expected.long_ms = 0;
                if settings.long_break.enabled && expected.snoozed_kind != Some(BreakKind::Short) {
                    expected.snoozes = 0;
                    expected.snoozed_kind = None;
                }
            }
        }
        assert_eq!(restored, expected, "restored after {closed} ms closed");
        self.since = [restored.blink_ms, restored.short_ms, restored.long_ms];
        // What the new process starts from.
        self.open = None;
        self.last_tick = None;
        self.last_engaged = None;
        self.hold_started = [None; 3];
        self.fullscreen_was_held = false;
        self.fullscreen_attended = false;
        self.fullscreen_since = None;
        self.fullscreen_at = None;
        self.call_since = None;
        self.on_call = false;
        self.due = [Due::Off; 2];
        self.unseen.clear();
        self.last_tick_mono = 0;
        self.was_off = false;
        if back {
            self.set_back_at = Some(self.mono);
        }
    }
}

fn cases(default: u32) -> ProptestConfig {
    let cases = std::env::var("PROPTEST_CASES")
        .ok()
        .and_then(|c| c.parse().ok())
        .unwrap_or(default);
    ProptestConfig {
        cases,
        ..ProptestConfig::default()
    }
}

proptest! {
    #![proptest_config(cases(1000))]

    /// Any sequence of ticks, signals and commands keeps every invariant above.
    #[test]
    fn random_sessions((settings, offset) in arb_session(), steps in prop::collection::vec(arb_step(), 1..80)) {
        let mut h = Harness::at(settings, offset);
        h.tick();
        for step in &steps {
            h.step(step);
        }
    }

}

proptest! {
    #![proptest_config(cases(200))]

    /// No hold lasts for ever: after `MAX_HOLD_MS` of a call or a fullscreen app whose reminders
    /// wait, due reminders play in their minimal form; a pause on the way starts the count again.
    #[test]
    fn holds_end(
        settings in arb_settings_with(2 * 60 * 60, 30 * 60),
        prefix in prop::collection::vec(arb_step(), 0..12),
        call in any::<bool>(),
        extra in 0..HOUR,
        pause_at in prop::option::of(0..MAX_HOLD_MS),
        seed in any::<u64>(),
    ) {
        let mut h = Harness::new(Settings { work_hours: WorkHours::default(), ..settings });
        h.tick();
        for step in &prefix {
            h.step(step);
        }
        let mut s = h.settings();
        // Hours of the user's own would hold them for as long as they say.
        s.work_hours.enabled = false;
        if call {
            s.smart_pause.calls = RemindPolicy::Never;
        } else {
            s.smart_pause.fullscreen = RemindPolicy::Never;
        }
        h.step(&Step::SetSettings(Box::new(s)));
        h.step(&Step::Resume);
        h.step(&Step::Excluded(false));
        h.step(&Step::Input);
        h.step(&Step::Call(call));
        h.step(&Step::Fullscreen(!call));
        // The hold starts on the next tick; a minute's margin covers it.
        let start = h.wall + MIN;
        let mut pause_at = pause_at.map(|at| start + at);
        let mut end = start + MAX_HOLD_MS + extra;
        let mut n = 0u64;
        while h.wall < end {
            if pause_at.is_some_and(|at| h.wall >= at) {
                pause_at = None;
                let strict = h.s.status().current.is_some_and(|c| c.strict && c.phase == PhaseKind::Break);
                h.step(&Step::Pause(None));
                h.step(&Step::Run { ticks: 10, gap: Gap::Steady, typing: true, seed });
                h.step(&Step::Resume);
                if !strict {
                    end = h.wall + MAX_HOLD_MS + extra;
                }
            }
            n += 1;
            // Now and then a key press; the user is at the screen.
            h.step(&Step::Run { ticks: 20, gap: Gap::Uneven, typing: n.is_multiple_of(3), seed: seed ^ n });
        }
        let reason = if call { Hold::Call } else { Hold::Fullscreen };
        let status = h.s.status();
        prop_assert_eq!(status.outlasted, Some(reason));
        prop_assert_eq!(status.held_by, None);
        prop_assert!(h.outlasted_ticks > 0);
    }

}

proptest! {
    #![proptest_config(cases(200))]

    /// A user who stays active, with nothing holding and no pause, gets every enabled break on
    /// time, warning included (checked on every tick), and so meets each at least once.
    #[test]
    fn an_active_user_gets_every_break(
        settings in arb_settings_with(60 * 60, 10 * 60),
        fullscreen in any::<bool>(),
        uneven in any::<bool>(),
        seed in any::<u64>(),
    ) {
        let settings = Settings { work_hours: WorkHours::default(), ..settings };
        let mut h = Harness::new(settings.clone());
        h.tick();
        // A fullscreen app that doesn't hold the reminders, or none.
        h.step(&Step::Fullscreen(fullscreen && settings.smart_pause.fullscreen != RemindPolicy::Never));
        let longest = [settings.short_break, settings.long_break]
            .iter()
            .filter(|r| r.enabled)
            .map(|r| secs(r.interval_secs))
            .max()
            .unwrap_or(0);
        let gap = if uneven || longest > 20 * MIN { Gap::Uneven } else { Gap::Steady };
        let mut n = 0u64;
        while h.active < longest + MIN {
            n += 1;
            h.step(&Step::Run { ticks: 50, gap, typing: true, seed: seed ^ n });
        }
        let started = |kinds: &[BreakKind]| {
            h.log.iter().any(|(_, e)| matches!(e, Event::BreakStarted { kind, .. } if kinds.contains(kind)))
        };
        if settings.short_break.enabled {
            prop_assert!(started(&[BreakKind::Short, BreakKind::Long]));
        }
        if settings.long_break.enabled {
            prop_assert!(started(&[BreakKind::Long]));
        }
    }
}

/// The behaviour the "no reminder starts while away" property leaves out: a warning that is
/// showing when the user leaves still runs out into its break. Only the warning's start is
/// checked against the user being there.
#[test]
fn a_warning_runs_out_while_away() {
    let mut s = Settings::default();
    s.blink.enabled = false;
    s.long_break.enabled = false;
    s.short_break.interval_secs = 60;
    s.pre_break_warning_secs = 60;
    s.smart_pause.idle_threshold_secs = 15;
    let mut h = Harness::new(s);
    h.tick();
    h.step(&Step::Run {
        ticks: 120,
        gap: Gap::Steady,
        typing: true,
        seed: 1,
    });
    assert_eq!(h.s.status().state, State::Warning);
    // The user leaves as the warning appears and is away for its whole minute.
    h.step(&Step::Run {
        ticks: 121,
        gap: Gap::Steady,
        typing: false,
        seed: 1,
    });
    assert_eq!(h.s.status().state, State::OnBreak);
}

/// The steps a user can take outside the hours without leaving them: commands, signals and a few
/// minutes at a time at the screen (no sleep, travel, restart or new settings).
fn arb_command_step() -> impl Strategy<Value = Step> {
    prop_oneof![
        4 => (1u16..=200, any::<bool>(), any::<u64>())
            .prop_map(|(ticks, typing, seed)| Step::Run { ticks, gap: Gap::Steady, typing, seed }),
        1 => any::<bool>().prop_map(Step::Fullscreen),
        1 => any::<bool>().prop_map(Step::FullscreenBehind),
        1 => any::<bool>().prop_map(Step::Call),
        1 => Just(Step::Input),
        3 => arb_kind().prop_map(Step::TakeBreak),
        2 => Just(Step::Skip),
        2 => Just(Step::Snooze),
        2 => prop_oneof![Just(None), (1..=10 * MIN).prop_map(Some)].prop_map(Step::Pause),
        2 => Just(Step::Resume),
        2 => Just(Step::TriggerBlink),
    ]
}

proptest! {
    #![proptest_config(cases(200))]

    /// Whatever the user asks for by hand works outside the hours (the harness checks each
    /// command's result), and nothing starts by itself there: the state is only ever what the
    /// user asked for, or outside the hours.
    #[test]
    fn commands_work_outside_the_hours(
        settings in arb_settings_with(2 * 60 * 60, 10 * 60),
        offset in arb_offset(),
        steps in prop::collection::vec(arb_command_step(), 1..40),
    ) {
        // Hours that begin twelve hours from now and last six at most: forty steps of a few
        // minutes each stay outside them.
        let mut s = settings;
        let length = 1 + (s.work_hours.end_minute + 24 * 60 - s.work_hours.start_minute) % (6 * 60);
        let start = ((start_minute(offset) + 12 * 60) % (24 * 60)) as u32;
        s.work_hours = WorkHours {
            enabled: true,
            days: Weekday::ALL.to_vec(),
            start_minute: start,
            end_minute: (start + length) % (24 * 60),
        };
        let mut h = Harness::at(s, offset);
        h.tick();
        let mut by_hand = 0;
        for step in &steps {
            let before = h.log.len();
            h.step(step);
            let state = h.s.status().state;
            prop_assert!(
                matches!(state, State::OffHours | State::Paused | State::OnBreak),
                "{state:?} outside the hours after {step:?}"
            );
            let started = h.log[before..].iter().any(|(_, e)| matches!(e, Event::BreakStarted { .. } | Event::BlinkNudge { .. }));
            if matches!(step, Step::TakeBreak(_) | Step::TriggerBlink) && started {
                by_hand += 1;
            }
        }
        let asked = steps.iter().filter(|s| matches!(s, Step::TriggerBlink)).count();
        prop_assert!(by_hand >= asked, "a nudge asked for didn't come");
    }

    /// With the hours off, nothing about the scheduler changes: the same session gives the same
    /// events, status and timers whatever days and times the hours have and whatever the time
    /// zone, as with no hours at all.
    #[test]
    fn with_the_hours_off_nothing_changes(
        settings in arb_settings(),
        hours in arb_work_hours(),
        offset in arb_offset(),
        steps in prop::collection::vec(arb_step(), 1..60),
    ) {
        let off = WorkHours { enabled: false, ..hours };
        let plain = Settings { work_hours: WorkHours::default(), ..settings.clone() };
        let mut a = Harness::new(plain);
        let mut b = Harness::at(Settings { work_hours: off.clone(), ..settings }, offset);
        a.tick();
        b.tick();
        for step in &steps {
            match step {
                // Each keeps its own hours, off.
                Step::SetSettings(s) => {
                    a.step(&Step::SetSettings(Box::new(Settings { work_hours: WorkHours::default(), ..(**s).clone() })));
                    b.step(&Step::SetSettings(Box::new(Settings { work_hours: off.clone(), ..(**s).clone() })));
                }
                Step::Toggle(Toggle::Hours) => continue,
                // Only the one with a time zone travels.
                Step::Travel(_) => b.step(step),
                _ => {
                    a.step(step);
                    b.step(step);
                }
            }
            prop_assert_eq!(&a.log, &b.log, "after {:?}", step);
            prop_assert_eq!(a.s.status(), b.s.status());
            prop_assert_eq!(a.s.snapshot(a.wall), b.s.snapshot(b.wall));
            prop_assert_eq!((a.active, a.retracted), (b.active, b.retracted));
        }
    }
}

/// Hours across midnight in the harness's own arithmetic agree with what the examples say.
#[test]
fn the_models_hours_cross_midnight() {
    let nights = WorkHours {
        enabled: true,
        days: vec![Weekday::Mon],
        start_minute: 22 * 60,
        end_minute: 6 * 60,
    };
    // Monday 2024-01-01, local.
    let monday = 19_723 * DAY;
    let at = |h: i64| monday + h * HOUR as i64;
    assert!(model_quiet(&nights, at(21)));
    assert!(!model_quiet(&nights, at(22)));
    assert!(!model_quiet(&nights, at(29)));
    assert!(model_quiet(&nights, at(30)));
    assert_eq!(
        model_next(&nights, at(30)),
        HoursStart {
            day: Weekday::Mon,
            minute: 22 * 60,
            in_days: 6
        }
    );
    assert_eq!(
        model_next(&nights, at(21)),
        HoursStart {
            day: Weekday::Mon,
            minute: 22 * 60,
            in_days: 0
        }
    );
}
