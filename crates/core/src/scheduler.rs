//! The reminder state machine.
//!
//! ```text
//!            interval reached              warning over             duration over
//!  Working ───────────────────▶ Warning ───────────────▶ Break ─────────────────▶ Working
//!     ▲  │                         │ skip / snooze          │ skip / snooze / pause
//!     │  │ pause                   ▼                        ▼
//!     │  └─────────▶ Paused     Working                  Working
//!     └── resume / timeout ─┘
//! ```
//!
//! Timers count *active* time only: they stop while the user is paused or idle, and a long enough
//! idle period (or a sleeping computer) counts as a natural break and resets them. While a
//! fullscreen app or a call keeps the user busy, timers keep counting, and reminders are held back
//! (a warning already showing is withdrawn) and fire once the user is free again, or play in their
//! minimal form: the user chooses which. A busy user is never counted as away: watching a video or
//! listening in a call without touching the keyboard is still screen time, and time away counts
//! from the last input or the end of the call, whichever is later. That holds for a few hours at
//! most ([`MAX_UNATTENDED_MS`]): an app left fullscreen overnight, or a microphone that never
//! closes, is not a person at the screen. The wait before the user counts as away (the idle
//! threshold) is screen time only until then: once the user turns out to be away, it is taken back
//! from the timers and the stats.
//!
//! What a fullscreen app does to reminders is the user's choice ([`RemindPolicy`]): they wait, they
//! play in their minimal form (the default), or they play as anywhere else. They wait for as long as
//! one is open, also while the user is in another window or on another display
//! ([`Signals::fullscreen_open`]), and a moment longer ([`FULLSCREEN_LINGERS_MS`]). The minimal form covers
//! nothing and takes no click: a nudge or break is marked `minimal` when a fullscreen app is in
//! front and gets minimal reminders, or when the user chose that style for everything. A minimal
//! break starts without a warning, because it closes nothing.
//!
//! The same three choices hold for calls ([`crate::SmartPause::calls`]), except that a microphone
//! that has just come into use may be dictation or a voice message: for its first minute
//! ([`CALL_SETTLES_MS`]) reminders wait, and come in full if it was no more than that. In a
//! fullscreen call the choice that asks for less decides.
//!
//! A break snoozed twice in a row comes back in its minimal form too
//! ([`Settings::minimise_on_second_snooze`], not in strict mode): the first return has its
//! warning and closes the screen, as promised; who then says "not now" again is busy, and gets
//! the line on the screen edges from there on. The count starts over when a break timer does:
//! the break was taken, skipped or cancelled, or the user was away for long enough to rest.
//!
//! The user may also choose the hours in which reminders come ([`WorkHours`]). Outside them
//! nothing starts by itself (a warning showing is withdrawn, a break running finishes), the
//! timers stand at zero so every interval starts fresh when the hours begin, and screen time and
//! time away count as always. Like a pause, this is the user's own choice and no signal, so it
//! holds for as long as it says ([`MAX_HOLD_MS`] is for signals). Whatever the user asks for by
//! hand works at any time. The caller passes the local time in ([`Scheduler::tick_local`]).
//!
//! The user may also name apps that pause Blink completely while they are open
//! ([`Settings::excluded_apps`], [`Signals::excluded_app`]): nothing starts by itself (a warning
//! showing is withdrawn, a break running finishes), and as in a pause the timers stand still and
//! no screen time is counted, until the last of them closes. That an app is open is a plain fact
//! and the user's own choice, so like the hours it holds for as long as it says. Whatever the
//! user asks for by hand works meanwhile.
//!
//! While the welcome tour is showing ([`Signals::tour`]) nothing starts by itself either: the tour
//! explains the reminders and plays them on request, and a real one going off in the middle would
//! only confuse. The timers stand at zero meanwhile, so the first reminder after the tour comes a
//! full interval after it ended, as the tour's last page says. The tour is a signal from a window
//! that may be left open, so its hold ends after [`MAX_HOLD_MS`] like the others.

use crate::hours::{HoursStart, LocalMillis};
use crate::layout::Form;
use crate::settings::{RemindPolicy, ReminderSettings, ReminderStyle, Settings};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::fmt;
use ts_rs::TS;

/// Milliseconds on the caller's clock. The app uses wall-clock Unix time so that pages in
/// different windows can animate from the same start time; tests use small numbers.
pub type Millis = u64;

/// A jump between ticks larger than this means the computer slept or the process was suspended.
/// The gap is treated as time away instead of active time.
pub const MAX_TICK_GAP_MS: Millis = 15_000;

/// A fullscreen app or a call stands in for input (the user is watching or talking) for at most
/// this long without any. Longer than a film; after it the user counts as away like anyone who
/// touches nothing, so a forgotten fullscreen app or an open microphone can't keep the timers and
/// the screen-time stats running all night.
pub const MAX_UNATTENDED_MS: Millis = 4 * 60 * 60 * 1000;

/// Reminders are held for at most this long at a stretch. A call or a film is over by then; what
/// still holds them is more likely something that only looks like one (an app that never closes
/// the microphone, a window mistaken for a fullscreen app), and it must not silence Blink for
/// good. From then on reminders play in their minimal form, which disturbs neither, until what
/// held them is gone.
pub const MAX_HOLD_MS: Millis = 2 * 60 * 60 * 1000;

/// A warning that is showing gives way to a fullscreen app (it is withdrawn, or becomes a
/// minimal break) only once the app has been in front for this long. The adapters sample the
/// fullscreen state every two seconds, and one reading is too little to take a break off the
/// screen the user has just been warned about: on Windows, a moment's word from the shell (which
/// counts any window over a whole display as a fullscreen app) once turned a long break into
/// its line. Three readings in a row.
pub const FULLSCREEN_SETTLES_MS: Millis = 4_000;

/// Where reminders never play over a fullscreen app, they wait for this long after it was last
/// there. Leaving one is often only for a moment: the Windows key or Alt+Tab makes some games
/// minimise themselves, a swipe shows another Space, and after a film or game finishes the user
/// gets two calm minutes before an overdue reminder comes.
pub const FULLSCREEN_LINGERS_MS: Millis = 2 * 60 * 1000;

/// A microphone counts as a call that gets minimal reminders once it has been in use for this
/// long. Until then they wait: most uses are shorter (dictation, a voice message), and a break
/// that falls due in one should still come in full after it.
pub const CALL_SETTLES_MS: Millis = 60_000;

/// Blink nudges are held back when a break is due within this margin, so the two don't collide.
const BLINK_BREAK_MARGIN_MS: Millis = 30_000;

/// During a break, the keyboard and mouse count as in use for this long after each input. A
/// break counts as worked through ([`Outcome::WorkedThrough`]) when they were in use for more
/// than half of it. Less than half of the shortest break (5 s), so one touch of the mouse never
/// tips a rested break; long enough to bridge the pauses of someone typing through one.
pub const IN_USE_AFTER_INPUT_MS: Millis = 2_000;

fn secs(s: u32) -> Millis {
    Millis::from(s) * 1000
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "camelCase")]
pub enum BreakKind {
    Short,
    Long,
}

/// What the OS adapters report about the user on each tick.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Signals {
    /// Time since the last keyboard or mouse input.
    pub idle_ms: Millis,
    /// The window the user is working in is fullscreen ([`crate::layout::Fullscreen::in_front`]).
    pub fullscreen: bool,
    /// A fullscreen app is open, whether or not the user is working in it
    /// ([`crate::layout::Fullscreen::open`]): also behind the window in front, or on another
    /// display. It holds the reminders where they never play over a fullscreen app, and does
    /// nothing else: it doesn't say that the user is there, and with the other choices it only
    /// changes how a reminder is drawn on its display ([`crate::layout::Plan`]).
    pub fullscreen_open: bool,
    /// The microphone is in use (a call or meeting, [`crate::microphone::in_use`]).
    pub in_call: bool,
    /// An app the user excluded ([`Settings::excluded_apps`]) is open.
    pub excluded_app: bool,
    /// The welcome tour is showing in the settings window.
    pub tour: bool,
}

/// How a warning or break ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "camelCase")]
pub enum Outcome {
    /// The break ran its full length and the user rested: the keyboard and mouse were left
    /// alone for at least half of it. Also a break the user was away or asleep for.
    Completed,
    /// The break ran its full length, but the keyboard or mouse was in use for more than half
    /// of it ([`IN_USE_AFTER_INPUT_MS`]). The timers reset as after a rested break.
    WorkedThrough,
    /// The warning ended because its break started.
    Started,
    Skipped,
    Snoozed,
    /// Ended by a pause, by the user being away, by another break replacing it, or by giving way
    /// to a fullscreen app.
    Cancelled,
}

/// Everything the UI needs to react to. Times are on the caller's clock.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema, TS)]
#[ts(rename = "BlinkEvent")] // `Event` would shadow the DOM type in the pages
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Event {
    BlinkNudge {
        started_at: Millis,
        duration_ms: Millis,
        /// Shown in its minimal form.
        minimal: bool,
    },
    WarningStarted {
        kind: BreakKind,
        started_at: Millis,
        ends_at: Millis,
    },
    WarningEnded {
        kind: BreakKind,
        outcome: Outcome,
    },
    BreakStarted {
        kind: BreakKind,
        started_at: Millis,
        ends_at: Millis,
        strict: bool,
        /// Shown in its minimal form: the screen stays open and usable.
        minimal: bool,
    },
    BreakEnded {
        kind: BreakKind,
        outcome: Outcome,
    },
    /// `until` is `None` for an indefinite pause.
    Paused {
        until: Option<Millis>,
    },
    Resumed,
}

impl Event {
    /// This event as a window on a display gets it, where the reminder takes `form`
    /// ([`crate::layout::Plan`]); `None`: the window is not told. Only what starts a reminder
    /// differs between displays. A minimal reminder has no warning, and what ends a reminder
    /// goes to every window: one that shows nothing has nothing to end.
    pub fn on(&self, form: Form) -> Option<Event> {
        let starts = matches!(
            self,
            Event::BlinkNudge { .. } | Event::WarningStarted { .. } | Event::BreakStarted { .. }
        );
        match (form, self) {
            (Form::Hidden, _) if starts => None,
            (Form::Minimal, Event::WarningStarted { .. }) => None,
            (
                Form::Minimal,
                &Event::BlinkNudge {
                    started_at,
                    duration_ms,
                    ..
                },
            ) => Some(Event::BlinkNudge {
                started_at,
                duration_ms,
                minimal: true,
            }),
            (
                Form::Minimal,
                &Event::BreakStarted {
                    kind,
                    started_at,
                    ends_at,
                    strict,
                    ..
                },
            ) => Some(Event::BreakStarted {
                kind,
                started_at,
                ends_at,
                strict,
                minimal: true,
            }),
            _ => Some(self.clone()),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "camelCase")]
pub enum Activity {
    Active,
    Idle,
    Busy,
}

/// The overall state, as shown in the tray.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "camelCase")]
pub enum State {
    Working,
    Idle,
    Busy,
    Paused,
    /// An app the user excluded is open: Blink is paused until it closes.
    Excluded,
    /// Outside the user's work hours: no reminder starts by itself.
    OffHours,
    Warning,
    OnBreak,
}

/// Why reminders are being held back.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "camelCase")]
pub enum Hold {
    /// A fullscreen app is open ([`Signals::fullscreen_open`]), or was a moment ago
    /// ([`FULLSCREEN_LINGERS_MS`]), and reminders never play over one.
    Fullscreen,
    /// The microphone is in use, and reminders never play during calls, or it has only just come
    /// into use ([`CALL_SETTLES_MS`]).
    Call,
    /// Outside the user's work hours ([`crate::WorkHours`]). The user's choice, not a signal:
    /// it holds for as long as it says, and is never `outlasted`.
    OffHours,
    /// An app the user excluded is open ([`Signals::excluded_app`]): Blink is paused until it
    /// closes. The user's choice like the hours: it holds for as long as it says, and is never
    /// `outlasted`.
    ExcludedApp,
    /// The welcome tour is showing ([`Signals::tour`]). The timers stand at zero meanwhile, so
    /// every interval starts afresh when it ends.
    Tour,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "camelCase")]
pub enum PhaseKind {
    Warning,
    Break,
}

/// The warning or break in progress, if any.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "camelCase")]
pub struct CurrentPhase {
    pub phase: PhaseKind,
    pub kind: BreakKind,
    pub started_at: Millis,
    pub ends_at: Millis,
    pub strict: bool,
    /// A break shown in its minimal form. Always false for a warning.
    pub minimal: bool,
}

impl CurrentPhase {
    /// The warning or break in progress as a window on a display gets it, where the reminder
    /// takes `form` ([`Event::on`]): a window that loads late asks for it.
    pub fn on(self, form: Form) -> Option<CurrentPhase> {
        match (form, self.phase) {
            (Form::AsSent, _) => Some(self),
            (Form::Minimal, PhaseKind::Break) => Some(CurrentPhase {
                minimal: true,
                ..self
            }),
            (Form::Minimal, PhaseKind::Warning) | (Form::Hidden, _) => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "camelCase")]
pub struct Upcoming {
    pub kind: BreakKind,
    /// Active time left until the break is due.
    pub in_ms: Millis,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub state: State,
    /// What holds the reminders back; set while the state is `busy`, `excluded` or `offHours`.
    pub held_by: Option<Hold>,
    /// What held the reminders back for so long ([`MAX_HOLD_MS`]) that they now play anyway, in
    /// their minimal form, until it is gone.
    pub outlasted: Option<Hold>,
    /// Set while paused; `None` with state `paused` means paused until resumed.
    pub paused_until: Option<Millis>,
    pub current: Option<CurrentPhase>,
    pub next_break: Option<Upcoming>,
    pub next_blink_in_ms: Option<Millis>,
    /// When the work hours begin again; set while the state is `offHours`.
    pub hours_begin: Option<HoursStart>,
    /// The break was snoozed twice in a row, so it comes back (or is playing) in its minimal
    /// form ([`Settings::minimise_on_second_snooze`]).
    pub minimised_by_snooze: bool,
}

impl Status {
    /// Whether the warning or break on now can be skipped or snoozed: there is one, and it is not
    /// a break in strict mode (a warning can always be).
    pub fn can_end(&self) -> bool {
        self.current.is_some_and(|c| !Self::strict_break(c))
    }

    /// Whether a pause would be accepted: not paused already, and no break in strict mode on.
    pub fn can_pause(&self) -> bool {
        self.state != State::Paused && !self.current.is_some_and(Self::strict_break)
    }

    /// Whether a break asked for by hand would start: no break is on, or only a minimal one
    /// (which starts over as the break asked for) outside strict mode.
    pub fn can_take_break(&self) -> bool {
        !self
            .current
            .is_some_and(|c| c.phase == PhaseKind::Break && (c.strict || !c.minimal))
    }

    fn strict_break(current: CurrentPhase) -> bool {
        current.strict && current.phase == PhaseKind::Break
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct TickOutput {
    pub events: Vec<Event>,
    /// Active time counted on this tick, for screen-time stats.
    pub active_ms: Millis,
    /// Active time counted on earlier ticks that turned out to be time away (the wait before the
    /// user counted as away). Subtract it from the screen-time stats.
    pub retracted_ms: Millis,
    /// The work hours began on this tick: the last tick was outside them, and they are still on.
    pub hours_began: bool,
}

/// What survives a restart of the app: the active time each timer has counted, how often the
/// break that is coming was snoozed, and a pause.
/// A warning or break in progress is not kept; its timer is still due, so it is warned about
/// again after a quick restart.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Snapshot {
    /// When the snapshot was taken, on the caller's clock.
    pub saved_at: Millis,
    pub blink_ms: Millis,
    pub short_ms: Millis,
    pub long_ms: Millis,
    /// Snoozes in a row of the break that is coming.
    pub snoozes: u32,
    /// Which break those snoozes belong to (`None` when none, or from an older snapshot).
    pub snoozed_kind: Option<BreakKind>,
    pub paused: bool,
    /// When a timed pause ends. `None` with `paused` set means paused until resumed.
    pub paused_until: Option<Millis>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommandError {
    /// Strict mode forbids leaving a running break.
    Strict,
    NothingToEnd,
    AlreadyOnBreak,
}

impl fmt::Display for CommandError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            CommandError::Strict => "Strict mode is on: breaks can't be skipped, snoozed or paused",
            CommandError::NothingToEnd => "No break or warning is running",
            CommandError::AlreadyOnBreak => "A break is already running",
        })
    }
}

impl std::error::Error for CommandError {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Working,
    Warning {
        kind: BreakKind,
        started_at: Millis,
        ends_at: Millis,
    },
    Break {
        kind: BreakKind,
        started_at: Millis,
        ends_at: Millis,
        /// Strict mode as it was when the break started, so toggling the setting mid-break never
        /// disagrees with the buttons the break screen shows.
        strict: bool,
        /// Its form is fixed at the start too: a break doesn't change shape half-way.
        minimal: bool,
        /// How long the keyboard or mouse has been in use during the break, counting the
        /// [`IN_USE_AFTER_INPUT_MS`] after each input seen so far (to the break's end at most).
        in_use: Millis,
        /// Where the time counted in `in_use` ends, so overlapping inputs count once.
        in_use_until: Millis,
    },
}

/// Active time since each reminder last happened.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct Elapsed {
    blink: Millis,
    short: Millis,
    long: Millis,
}

/// Indices into [`Scheduler::hold_started`] for the three signal-based holds.
fn hold_index(hold: Hold) -> Option<usize> {
    match hold {
        Hold::Tour => Some(0),
        Hold::Call => Some(1),
        Hold::Fullscreen => Some(2),
        Hold::OffHours | Hold::ExcludedApp => None,
    }
}

#[derive(Debug, Clone)]
pub struct Scheduler {
    settings: Settings,
    phase: Phase,
    elapsed: Elapsed,
    /// How many times in a row the break that is coming was snoozed. Back to 0 whenever its
    /// break timer starts over.
    snoozes: u32,
    /// Which break [`Self::snoozes`] belongs to (`None` when 0, or restored from an older
    /// snapshot without the field).
    snoozed_kind: Option<BreakKind>,
    /// `Some(None)`: paused until resumed. `Some(Some(t))`: paused until `t`.
    paused: Option<Option<Millis>>,
    activity: Activity,
    last_tick: Option<Millis>,
    /// The last tick on which a call or fullscreen app kept the user busy: they were at the
    /// screen then, whatever the idle time says.
    busy_at: Option<Millis>,
    /// Active time counted since the user last showed up (input, or being busy). It is taken
    /// back if they turn out to be away.
    unconfirmed: Millis,
    /// A fullscreen app was in front on the last tick (and the user still counted as there).
    fullscreen: bool,
    /// Since when a fullscreen app has counted without a break in it: one in front, or where
    /// reminders never play over one, one that is open.
    fullscreen_since: Option<Millis>,
    /// The last tick on which a fullscreen app counted that had stayed
    /// ([`FULLSCREEN_SETTLES_MS`]).
    fullscreen_at: Option<Millis>,
    /// Since when the microphone has been in use without a break in it, where calls count.
    call_since: Option<Millis>,
    /// The microphone has been in use for long enough to be a call ([`CALL_SETTLES_MS`]).
    on_call: bool,
    /// What held the reminders back on the last tick, if anything.
    held_by: Option<Hold>,
    /// What would hold the reminders back, had it not done so for [`MAX_HOLD_MS`] already.
    outlasted: Option<Hold>,
    /// Since when each signal-based hold (`[Tour, Call, Fullscreen]`) has been running without
    /// a break in it, so a brief preempting hold cannot reset or un-outlast an existing hold.
    hold_started: [Option<Millis>; 3],
    /// Whether reminders were held by a fullscreen app (not outlasted), preserved across a
    /// transient `< CALL_SETTLES_MS` dictation during [`FULLSCREEN_LINGERS_MS`].
    fullscreen_was_held: bool,
    /// Local time minus the caller's clock, as last given to [`Scheduler::tick_local`].
    utc_offset: i64,
    /// Local time at the last tick; `None` before the first.
    local: Option<LocalMillis>,
    /// The last tick was outside the work hours.
    was_off: bool,
    /// An app the user excluded was open on the last tick.
    excluded: bool,
}

impl Scheduler {
    pub fn new(settings: Settings) -> Self {
        Self {
            settings,
            phase: Phase::Working,
            elapsed: Elapsed::default(),
            snoozes: 0,
            snoozed_kind: None,
            paused: None,
            activity: Activity::Active,
            last_tick: None,
            busy_at: None,
            unconfirmed: 0,
            fullscreen: false,
            fullscreen_since: None,
            fullscreen_at: None,
            call_since: None,
            on_call: false,
            held_by: None,
            outlasted: None,
            hold_started: [None; 3],
            fullscreen_was_held: false,
            utc_offset: 0,
            local: None,
            was_off: false,
            excluded: false,
        }
    }

    /// Continues from a [`Snapshot`] taken before the app was closed. The time it wasn't running
    /// counts as time away, like a sleeping computer: a quick restart keeps the timers, a night
    /// off restarts them. A timed pause that ran out in between ends on the first tick.
    pub fn restore(settings: Settings, snapshot: Snapshot, now: Millis) -> Self {
        const MAX_ELAPSED: Millis = u64::MAX / 2;
        let mut scheduler = Self::new(settings);
        scheduler.elapsed = Elapsed {
            blink: snapshot.blink_ms.min(MAX_ELAPSED),
            short: snapshot.short_ms.min(MAX_ELAPSED),
            long: snapshot.long_ms.min(MAX_ELAPSED),
        };
        scheduler.snoozes = snapshot.snoozes;
        scheduler.snoozed_kind = (snapshot.snoozes > 0)
            .then_some(snapshot.snoozed_kind)
            .flatten();
        if !scheduler.snooze_target_enabled() {
            scheduler.clear_snoozes();
        }
        if snapshot.paused {
            scheduler.paused = Some(snapshot.paused_until);
        }
        scheduler.natural_break(now.saturating_sub(snapshot.saved_at));
        scheduler
    }

    pub fn snapshot(&self, now: Millis) -> Snapshot {
        Snapshot {
            saved_at: now,
            blink_ms: self.elapsed.blink,
            short_ms: self.elapsed.short,
            long_ms: self.elapsed.long,
            snoozes: self.snoozes,
            snoozed_kind: self.snoozed_kind,
            paused: self.paused.is_some(),
            paused_until: self.paused.flatten(),
        }
    }

    pub fn settings(&self) -> &Settings {
        &self.settings
    }

    /// Applies new settings. A running warning or break keeps going and timers are kept, except
    /// that a reminder being switched on starts a fresh interval instead of firing at once.
    pub fn set_settings(&mut self, settings: Settings) {
        let old_blink = self.settings.blink.enabled;
        let old_short = self.settings.short_break.enabled;
        let old_long = self.settings.long_break.enabled;
        if settings.blink.enabled && !old_blink {
            self.elapsed.blink = 0;
        }
        if settings.short_break.enabled && !old_short {
            self.elapsed.short = 0;
            if self.snoozed_kind != Some(BreakKind::Long) {
                self.clear_snoozes();
            }
        }
        if settings.long_break.enabled && !old_long {
            self.elapsed.long = 0;
            if self.snoozed_kind != Some(BreakKind::Short) {
                self.clear_snoozes();
            }
        }
        if settings.smart_pause.calls == RemindPolicy::Always {
            self.call_since = None;
            self.on_call = false;
            self.hold_started[1] = None;
            if self.held_by == Some(Hold::Call) {
                self.held_by = None;
            }
            if self.outlasted == Some(Hold::Call) {
                self.outlasted = None;
            }
        } else if settings.smart_pause.calls == RemindPolicy::Minimal && self.on_call {
            self.hold_started[1] = None;
            if self.held_by == Some(Hold::Call) {
                self.held_by = None;
            }
            if self.outlasted == Some(Hold::Call) {
                self.outlasted = None;
            }
        }
        if settings.smart_pause.fullscreen != RemindPolicy::Never {
            self.fullscreen_at = None;
            self.fullscreen_was_held = false;
            self.hold_started[2] = None;
            if self.held_by == Some(Hold::Fullscreen) {
                self.held_by = None;
            }
            if self.outlasted == Some(Hold::Fullscreen) {
                self.outlasted = None;
            }
        }
        self.settings = settings;
        if !self.snooze_target_enabled() {
            self.clear_snoozes();
        }
        self.sync_activity();
    }

    /// [`Scheduler::tick`] with the offset of local time from `now`, in milliseconds (the UTC
    /// offset in effect at `now` when `now` is Unix time): the work hours go by local time. The
    /// caller asks for the offset at every tick, so it follows daylight saving and travel.
    pub fn tick_local(&mut self, now: Millis, utc_offset_ms: i64, signals: Signals) -> TickOutput {
        self.utc_offset = utc_offset_ms;
        self.tick(now, signals)
    }

    /// Advances the clock to `now`, with local time at the offset last given to
    /// [`Scheduler::tick_local`] (none: the caller's clock). Call this regularly (the app ticks
    /// twice a second).
    pub fn tick(&mut self, now: Millis, signals: Signals) -> TickOutput {
        let mut out = TickOutput::default();
        self.local = Some((now as i64).saturating_add(self.utc_offset));
        // Outside the user's hours: nothing starts by itself.
        let off = self.off_hours();
        // The hours began since the last tick: the time before them doesn't count.
        // Hours switched off are not hours that began.
        let begun =
            std::mem::replace(&mut self.was_off, off) && !off && self.settings.work_hours.enabled;
        let gap = self.last_tick.map_or(0, |last| now.saturating_sub(last));
        // Any backward jump of the wall clock, even a small NTP step.
        let clock_back = self.last_tick.is_some_and(|last| now < last);
        // The clock was set back: the end of a running warning or break is now further away
        // than it was meant to be, so it is let go like after a gap.
        let set_back = self
            .last_tick
            .is_some_and(|last| last.saturating_sub(now) > MAX_TICK_GAP_MS);
        self.last_tick = Some(now);
        let (mut dt, away) = if gap > MAX_TICK_GAP_MS {
            (0, gap)
        } else {
            (gap, 0)
        };

        if let Some(Some(until)) = self.paused
            && now >= until
        {
            self.paused = None;
            out.events.push(Event::Resumed);
            dt = 0; // the time since the last tick was paused time
        }

        // An app the user excluded is open: Blink is paused, as by hand, until it closes.
        let excluded = signals.excluded_app;
        self.excluded = excluded;

        let smart = self.settings.smart_pause;
        // A fullscreen app or a call says the user is there without input, but not for ever.
        // Who switched "pause while I'm away" off is never away, though: for them it does.
        let attended = !smart.idle_enabled || signals.idle_ms < MAX_UNATTENDED_MS;
        let in_call = smart.calls != RemindPolicy::Always && signals.in_call && attended;
        self.call_since = match self.call_since {
            Some(since) if in_call && away == 0 && !set_back => Some(since),
            _ => in_call.then_some(now),
        };
        self.on_call = self
            .call_since
            .is_some_and(|since| now.saturating_sub(since) >= CALL_SETTLES_MS);
        self.fullscreen = signals.fullscreen && attended;
        let engaged = self.fullscreen || in_call;
        if engaged {
            self.busy_at = Some(now);
        } else if let Some(at) = &mut self.busy_at {
            // A clock set back must not leave the end of the call in the future, where no time
            // away would ever be counted until the clock caught up.
            *at = (*at).min(now);
        }
        // Time away counts from the last input or the end of a call, whichever is later. Not so
        // once a call or fullscreen app has stood in for the user for too long: then nobody was
        // there, and the time away is all of the time without input.
        let away_for = match self.busy_at {
            Some(at) if attended => signals.idle_ms.min(now.saturating_sub(at)),
            _ => signals.idle_ms,
        };
        // No input during a call or a fullscreen video doesn't mean the user is away.
        let idle = !engaged && smart.idle_enabled && away_for >= secs(smart.idle_threshold_secs);

        // Where reminders never play over a fullscreen app, one that is open is enough: the user
        // may only have the Start menu or another window over it for a moment.
        let never = smart.fullscreen == RemindPolicy::Never;
        let fullscreen = self.fullscreen || (never && signals.fullscreen_open && attended);
        self.fullscreen_since = match self.fullscreen_since {
            Some(since) if fullscreen && away == 0 && !set_back => Some(since),
            _ => fullscreen.then_some(now),
        };
        // A fullscreen app that has been there long enough to withdraw a warning.
        let settled = self
            .fullscreen_since
            .is_some_and(|since| now.saturating_sub(since) >= FULLSCREEN_SETTLES_MS);
        if !never || !attended || away > 0 || set_back {
            self.fullscreen_at = None;
        } else if settled {
            self.fullscreen_at = Some(now);
        } else if clock_back {
            self.fullscreen_at = self.fullscreen_at.map(|at| at.min(now));
        }
        // It was there a moment ago.
        let lingers = self
            .fullscreen_at
            .is_some_and(|at| now.saturating_sub(at) < FULLSCREEN_LINGERS_MS);
        // Held: reminders wait. Engaged: at the screen, whatever the idle time says; that is so
        // in front of a fullscreen app whether its reminders wait, are minimal or play as usual.
        // The tour comes first: whatever else would hold the reminders, its timers start afresh.
        let tour_active = signals.tour;
        let call_hold_active = in_call && (smart.calls == RemindPolicy::Never || !self.on_call);
        let fullscreen_hold_active = never && (fullscreen || lingers);
        let reason = if tour_active {
            Some(Hold::Tour)
        } else if call_hold_active {
            Some(Hold::Call)
        } else if fullscreen_hold_active {
            Some(Hold::Fullscreen)
        } else {
            None
        };
        // No hold lasts for ever. Time asleep is no part of it, and neither is a pause (by hand
        // or by an excluded app), off-hours, or being away. Each hold keeps its own start so a
        // brief preempting hold (dictation, a tour toggle) cannot reset or un-outlast an
        // already-running hold, while a fullscreen app that only became active during a call
        // starts its own hold when the call ends.
        let reset_holds = away > 0 || set_back || self.paused.is_some() || excluded || off || idle;
        for (slot, active) in self.hold_started.iter_mut().zip([
            tour_active,
            call_hold_active,
            fullscreen_hold_active,
        ]) {
            if !active || reset_holds {
                *slot = None;
            }
        }
        if let Some(i) = reason.and_then(hold_index) {
            self.hold_started[i].get_or_insert(now);
        }
        let held_since = reason
            .and_then(hold_index)
            .and_then(|i| self.hold_started[i]);
        let outlasted = held_since.is_some_and(|since| now.saturating_sub(since) >= MAX_HOLD_MS);
        (self.held_by, self.outlasted) = if outlasted {
            (None, reason)
        } else {
            (reason, None)
        };
        // Track whether we were actively held by fullscreen, preserved across a transient
        // `< CALL_SETTLES_MS` dictation during `FULLSCREEN_LINGERS_MS`.
        let was_fullscreen_held = self.fullscreen_was_held;
        if !never
            || self.outlasted.is_some()
            || self.paused.is_some()
            || excluded
            || off
            || idle
            || away > 0
            || set_back
            || !matches!(self.phase, Phase::Working)
            || self.held_by == Some(Hold::Tour)
            || self.on_call
        {
            self.fullscreen_was_held = false;
        } else if self.held_by == Some(Hold::Fullscreen) {
            self.fullscreen_was_held = true;
        } else if self.held_by.is_none() {
            self.fullscreen_was_held = false;
        }
        // After a fullscreen hold ends (not outlasted), an overdue long break is downgraded to an
        // eye break when eye breaks are enabled, and the long-break cycle starts fresh: meeting a
        // 5-minute lockdown right after a film or game is almost always skipped.
        if was_fullscreen_held
            && self.held_by.is_none()
            && self.outlasted.is_none()
            && matches!(self.phase, Phase::Working)
            && never
            && self.paused.is_none()
            && !excluded
            && !off
            && !idle
            && !self.on_call
            && away == 0
            && !set_back
            && self.settings.short_break.enabled
            && self.settings.long_break.enabled
            && self.elapsed.long >= secs(self.settings.long_break.interval_secs)
        {
            self.elapsed.long = 0;
            self.clear_snoozes();
            self.elapsed.short = self
                .elapsed
                .short
                .max(secs(self.settings.short_break.interval_secs));
        }
        let busy = self.held_by.is_some();
        let next_activity = if idle {
            Activity::Idle
        } else if busy {
            Activity::Busy
        } else {
            Activity::Active
        };
        // Seen since the last tick: the time counted before it was screen time, even when the
        // user is away by the next tick (typed, then closed the lid), or it was counted before
        // a warning or break that the user then sat through.
        if !clock_back && away_for <= gap {
            self.unconfirmed = 0;
        }

        // While the tour holds the reminders, the timers stand at zero too (as outside the
        // hours): the first reminder after it comes a full interval after it ended, with no
        // backlog. Not once the hold is outlasted: then they count, and play minimised.
        let touring = self.held_by == Some(Hold::Tour);
        if off || touring {
            // Outside the hours the timers stand at zero on every tick (during a break, away or
            // paused too), so every interval starts fresh when the hours begin.
            self.elapsed = Elapsed::default();
            self.clear_snoozes();
        }
        out.hours_began = begun;

        match &mut self.phase {
            Phase::Break {
                kind,
                started_at,
                ends_at,
                in_use,
                in_use_until,
                ..
            } => {
                let (kind, started_at, ends_at) = (*kind, *started_at, *ends_at);
                if clock_back && !set_back {
                    *in_use_until = (*in_use_until).min(now);
                }
                // Each input since the break began keeps the keyboard and mouse in use for a
                // moment; inputs close together count their overlap once. Input from before the
                // break (the typing it interrupted) doesn't count.
                let last_input = now.saturating_sub(signals.idle_ms);
                if away == 0 && !set_back && last_input > started_at {
                    let from = last_input.max(*in_use_until);
                    let until = (last_input + IN_USE_AFTER_INPUT_MS).min(ends_at);
                    *in_use += until.saturating_sub(from);
                    *in_use_until = (*in_use_until).max(until);
                }
                let worked = in_use.saturating_mul(2) > ends_at.saturating_sub(started_at);
                // Being away during a break (laptop closed) counts as resting.
                if away > 0 || set_back || now >= ends_at {
                    let outcome = if worked && away == 0 && !set_back {
                        Outcome::WorkedThrough
                    } else {
                        Outcome::Completed
                    };
                    self.finish_break(kind, outcome, &mut out.events);
                    self.activity = next_activity;
                    // A night asleep is also time away for the timers this break doesn't cover.
                    self.natural_break(away);
                }
                return out;
            }
            Phase::Warning { kind, ends_at, .. } => {
                let (kind, ends_at) = (*kind, *ends_at);
                if away > 0 || set_back {
                    self.phase = Phase::Working;
                    self.activity = next_activity;
                    out.events.push(Event::WarningEnded {
                        kind,
                        outcome: Outcome::Cancelled,
                    });
                    self.natural_break(away);
                } else if off {
                    // The hours ended: withdraw it. The timers start fresh when they begin.
                    self.phase = Phase::Working;
                    self.activity = next_activity;
                    out.events.push(Event::WarningEnded {
                        kind,
                        outcome: Outcome::Cancelled,
                    });
                } else if excluded {
                    // An excluded app was opened during the warning: withdraw it. The timer
                    // stays due, so the break is warned about again once the app is closed.
                    self.phase = Phase::Working;
                    self.activity = next_activity;
                    out.events.push(Event::WarningEnded {
                        kind,
                        outcome: Outcome::Cancelled,
                    });
                } else if busy
                    && (self.held_by != Some(Hold::Fullscreen)
                        || settled
                        || lingers
                        || now >= ends_at)
                {
                    // A call or fullscreen app started during the warning: withdraw it. The timers
                    // stay due, so the break is held and warned about again once the user is free.
                    // A fullscreen app only once it has stayed (`FULLSCREEN_SETTLES_MS`), or when
                    // the warning runs out with the app there: its break would cover the app. If
                    // the reading was wrong, the break has only been put off for a moment.
                    self.phase = Phase::Working;
                    self.activity = next_activity;
                    out.events.push(Event::WarningEnded {
                        kind,
                        outcome: Outcome::Cancelled,
                    });
                } else if self.minimal_with(self.fullscreen && (settled || now >= ends_at))
                    || self.snoozed_twice_for(kind)
                {
                    // A fullscreen app that gets minimal reminders came to the front and stayed
                    // (or is still in front as the warning runs out), or the settings changed:
                    // the warning goes, and the break starts in its minimal form.
                    out.events.push(Event::WarningEnded {
                        kind,
                        outcome: Outcome::Cancelled,
                    });
                    self.start_break(kind, true, now, &mut out.events);
                } else if now >= ends_at {
                    out.events.push(Event::WarningEnded {
                        kind,
                        outcome: Outcome::Started,
                    });
                    self.start_break(kind, false, now, &mut out.events);
                }
                return out;
            }
            Phase::Working => {}
        }

        if away > 0 {
            self.natural_break(away);
        }

        self.unconfirmed = self.unconfirmed.min(away_for);
        self.activity = next_activity;
        if idle {
            // The time since the user was last seen was counted while it looked like reading;
            // it was time away.
            let lead = std::mem::take(&mut self.unconfirmed);
            self.elapsed.blink = self.elapsed.blink.saturating_sub(lead);
            self.elapsed.short = self.elapsed.short.saturating_sub(lead);
            self.elapsed.long = self.elapsed.long.saturating_sub(lead);
            out.retracted_ms = lead;
            // Also while paused: coming back from lunch after a pause shouldn't meet a break.
            self.natural_break(away_for);
        }
        if idle || self.paused.is_some() || excluded {
            return out;
        }

        out.active_ms = dt;
        // Busy time is confirmed screen time (`away_for` is 0 then).
        self.unconfirmed = (self.unconfirmed + dt).min(away_for);
        if off {
            // Screen time all the same: only the reminders keep to the hours.
            return out;
        }
        if !begun && !touring {
            self.elapsed.blink += dt;
            self.elapsed.short += dt;
            self.elapsed.long += dt;
        }

        if busy {
            // Keep counting, but hold every reminder until the user is free; then each fires once.
            let s = &self.settings;
            self.elapsed.blink = self.elapsed.blink.min(secs(s.blink.interval_secs));
            self.elapsed.short = self.elapsed.short.min(secs(s.short_break.interval_secs));
            self.elapsed.long = self.elapsed.long.min(secs(s.long_break.interval_secs));
            return out;
        }

        if let Some(kind) = self.due_break() {
            self.start_warning(kind, now, &mut out.events);
        } else if self.blink_due() {
            self.elapsed.blink = 0;
            out.events.push(self.blink_event(now));
        }
        out
    }

    /// Starts a break right away (from the tray, a shortcut or the warning toast). A minimal
    /// break that is running starts over as the break asked for: it is only a line on the screen
    /// edges, and whoever asks for a break by hand has probably not seen it. A break asked for
    /// is never minimised for having been snoozed: that is for breaks that come by themselves.
    pub fn take_break(&mut self, kind: BreakKind, now: Millis) -> Result<Vec<Event>, CommandError> {
        let mut events = Vec::new();
        match self.phase {
            Phase::Break {
                kind: running,
                minimal: true,
                strict: false,
                ..
            } => {
                // Like a break that is skipped, it is over: a long one must not come straight
                // back when the eye break asked for ends.
                self.reset_for(running);
                events.push(Event::BreakEnded {
                    kind: running,
                    outcome: Outcome::Cancelled,
                });
            }
            Phase::Break { .. } => return Err(CommandError::AlreadyOnBreak),
            Phase::Warning { kind: warned, .. } => {
                let outcome = if warned == kind {
                    Outcome::Started
                } else {
                    Outcome::Cancelled
                };
                events.push(Event::WarningEnded {
                    kind: warned,
                    outcome,
                });
            }
            Phase::Working => {}
        }
        if self.paused.take().is_some() {
            events.push(Event::Resumed);
        }
        self.fullscreen_was_held = false;
        self.start_break(kind, self.minimal_now(), now, &mut events);
        Ok(events)
    }

    /// Skips the running warning or break; the next one comes a full interval later.
    pub fn skip(&mut self, _now: Millis) -> Result<Vec<Event>, CommandError> {
        let mut events = Vec::new();
        match self.phase {
            Phase::Working => return Err(CommandError::NothingToEnd),
            Phase::Warning { kind, .. } => {
                self.phase = Phase::Working;
                self.sync_activity();
                self.reset_for(kind);
                events.push(Event::WarningEnded {
                    kind,
                    outcome: Outcome::Skipped,
                });
            }
            Phase::Break { kind, strict, .. } => {
                if strict {
                    return Err(CommandError::Strict);
                }
                self.finish_break(kind, Outcome::Skipped, &mut events);
                self.sync_activity();
            }
        }
        Ok(events)
    }

    /// A break that was still leaving the screen to the user (a long break's first seconds) finds
    /// a fullscreen app in front when it would take the screen. It gives way like a warning does:
    /// it starts over in its minimal form, or, when no reminder may play over such an app, it is
    /// withdrawn and its timer stays due, so it is warned about again once the app is gone. Also in
    /// strict mode, which is about leaving a break that has the screen. Returns no events when
    /// there is nothing to give way.
    pub fn give_way(&mut self, now: Millis) -> Vec<Event> {
        let mut events = Vec::new();
        let policy = self.settings.smart_pause.fullscreen;
        if let Phase::Break {
            kind,
            minimal: false,
            ..
        } = self.phase
            && policy != RemindPolicy::Always
        {
            self.phase = Phase::Working;
            self.sync_activity();
            events.push(Event::BreakEnded {
                kind,
                outcome: Outcome::Cancelled,
            });
            if policy == RemindPolicy::Minimal {
                self.start_break(kind, true, now, &mut events);
            }
        }
        events
    }

    /// Postpones the running warning or break by the snooze time. It comes back with its warning
    /// the first time, and in its minimal form once it was snoozed twice in a row
    /// ([`Settings::minimise_on_second_snooze`]).
    pub fn snooze(&mut self, _now: Millis) -> Result<Vec<Event>, CommandError> {
        let (kind, in_break) = match self.phase {
            Phase::Working => return Err(CommandError::NothingToEnd),
            Phase::Warning { kind, .. } => (kind, false),
            Phase::Break { strict: true, .. } => return Err(CommandError::Strict),
            Phase::Break { kind, .. } => (kind, true),
        };
        self.phase = Phase::Working;
        self.sync_activity();
        self.elapsed.blink = 0;
        if self.reminder(kind).enabled {
            if self.snoozed_kind == Some(kind) || (self.snoozed_kind.is_none() && self.snoozes > 0)
            {
                self.snoozes = self.snoozes.saturating_add(1);
            } else {
                self.snoozes = 1;
            }
            self.snoozed_kind = Some(kind);
            let due_in = secs(self.settings.snooze_secs);
            let interval = secs(self.reminder(kind).interval_secs);
            *self.elapsed_mut(kind) = interval.saturating_sub(due_in);
            if kind == BreakKind::Long {
                // The long break covers the eye break, so that one waits too. Otherwise an eye break
                // due at the same time would bring the warning straight back.
                let latest = secs(self.settings.short_break.interval_secs).saturating_sub(due_in);
                self.elapsed.short = self.elapsed.short.min(latest);
            }
        }
        let event = if in_break {
            Event::BreakEnded {
                kind,
                outcome: Outcome::Snoozed,
            }
        } else {
            Event::WarningEnded {
                kind,
                outcome: Outcome::Snoozed,
            }
        };
        Ok(vec![event])
    }

    /// Pauses all reminders, for `duration` or (with `None`) until [`Scheduler::resume`].
    /// A running warning or break is cancelled.
    pub fn pause(
        &mut self,
        now: Millis,
        duration: Option<Millis>,
    ) -> Result<Vec<Event>, CommandError> {
        let mut events = Vec::new();
        match self.phase {
            Phase::Working => {}
            Phase::Warning { kind, .. } => {
                self.phase = Phase::Working;
                self.reset_for(kind);
                events.push(Event::WarningEnded {
                    kind,
                    outcome: Outcome::Cancelled,
                });
            }
            Phase::Break { kind, strict, .. } => {
                if strict {
                    return Err(CommandError::Strict);
                }
                self.finish_break(kind, Outcome::Cancelled, &mut events);
            }
        }
        let until = duration.map(|d| now.saturating_add(d));
        self.paused = Some(until);
        self.fullscreen_was_held = false;
        events.push(Event::Paused { until });
        Ok(events)
    }

    pub fn resume(&mut self) -> Vec<Event> {
        if self.paused.take().is_some() {
            self.sync_activity();
            vec![Event::Resumed]
        } else {
            Vec::new()
        }
    }

    /// Shows a blink nudge now (the "test" button), restarting the blink timer.
    pub fn trigger_blink(&mut self, now: Millis) -> Vec<Event> {
        self.elapsed.blink = 0;
        vec![self.blink_event(now)]
    }

    pub fn current(&self) -> Option<CurrentPhase> {
        match self.phase {
            Phase::Working => None,
            // A warning reports whether the break it leads to will be strict.
            Phase::Warning {
                kind,
                started_at,
                ends_at,
            } => Some(CurrentPhase {
                phase: PhaseKind::Warning,
                kind,
                started_at,
                ends_at,
                strict: self.settings.strict_mode,
                minimal: false,
            }),
            Phase::Break {
                kind,
                started_at,
                ends_at,
                strict,
                minimal,
                ..
            } => Some(CurrentPhase {
                phase: PhaseKind::Break,
                kind,
                started_at,
                ends_at,
                strict,
                minimal,
            }),
        }
    }

    pub fn status(&self) -> Status {
        let paused = self.paused.is_some();
        let state = match self.phase {
            Phase::Warning { .. } => State::Warning,
            Phase::Break { .. } => State::OnBreak,
            Phase::Working if paused => State::Paused,
            Phase::Working if self.excluded => State::Excluded,
            Phase::Working if self.off_hours() => State::OffHours,
            Phase::Working => match self.activity {
                Activity::Active => State::Working,
                Activity::Idle => State::Idle,
                Activity::Busy => State::Busy,
            },
        };
        let working = matches!(state, State::Working | State::Idle | State::Busy);
        let blink = self.settings.blink;
        let off = state == State::OffHours;
        Status {
            state,
            held_by: match state {
                State::OffHours => Some(Hold::OffHours),
                State::Excluded => Some(Hold::ExcludedApp),
                State::Busy => self.held_by,
                _ => None,
            },
            outlasted: self.outlasted,
            paused_until: self.paused.flatten(),
            current: self.current(),
            next_break: if working { self.next_break() } else { None },
            next_blink_in_ms: (working && blink.enabled)
                .then(|| secs(blink.interval_secs).saturating_sub(self.elapsed.blink)),
            hours_begin: self
                .local
                .filter(|_| off)
                .and_then(|local| self.settings.work_hours.next_start_at(local)),
            // Not during a break asked for by hand meanwhile, which closes the screen.
            minimised_by_snooze: self.snoozed_twice(),
        }
    }

    /// Whether the light (the blink nudge, the warning's light, a minimal break) is on now or
    /// due within `within` of active time. The shell keeps the windows that draw it only while
    /// this holds, and builds them this long before they are needed, so they hold no memory in
    /// the minutes between reminders. A break that closes the screen has windows of its own; a
    /// line of it beside a fullscreen app on another display is the shell's to know.
    ///
    /// Held reminders (a call, a fullscreen app) wait for the hold to end, so nothing is due
    /// meanwhile; once they have waited too long they play minimised, and are due again. While
    /// away nothing is due either.
    pub fn light_due_within(&self, within: Millis) -> bool {
        let status = self.status();
        if let Some(current) = status.current {
            return current.phase == PhaseKind::Warning || current.minimal;
        }
        if status.state == State::Idle
            || (status.state == State::Busy && status.outlasted.is_none())
        {
            return false;
        }
        let margin = secs(self.settings.pre_break_warning_secs) + BLINK_BREAK_MARGIN_MS;
        let blink_due = status.next_blink_in_ms.is_some_and(|ms| {
            ms <= within
                && status
                    .next_break
                    .is_none_or(|next| next.in_ms.saturating_sub(ms) > margin)
        });
        // A break that falls due starts with its warning, or, minimal, with the break itself.
        blink_due || status.next_break.is_some_and(|next| next.in_ms <= within)
    }

    // ── internals ────────────────────────────────────────────────────────────────────────────

    /// Keeps `activity` consistent with `held_by` outside a tick (e.g. when a command leaves a
    /// break or settings clear a hold).
    fn sync_activity(&mut self) {
        if self.held_by.is_some() && self.activity == Activity::Active {
            self.activity = Activity::Busy;
        } else if self.held_by.is_none() && self.activity == Activity::Busy {
            self.activity = Activity::Active;
        }
    }

    fn clear_snoozes(&mut self) {
        self.snoozes = 0;
        self.snoozed_kind = None;
    }

    /// Whether the break that [`Self::snoozes`] belongs to is still enabled.
    fn snooze_target_enabled(&self) -> bool {
        match self.snoozed_kind {
            Some(kind) => self.reminder(kind).enabled,
            None => self.settings.short_break.enabled || self.settings.long_break.enabled,
        }
    }

    /// Outside the user's work hours at the last tick, by the settings in effect now (so a
    /// change shows at once, and applies from the next tick).
    fn off_hours(&self) -> bool {
        self.local
            .is_some_and(|local| self.settings.work_hours.quiet(local))
    }

    /// Reminders that start now take their minimal form: the user's style, a call or a fullscreen
    /// app in front that gets minimal reminders, or one that held them for too long.
    fn minimal_now(&self) -> bool {
        self.minimal_with(self.fullscreen)
    }

    /// [`Scheduler::minimal_now`], with or without a fullscreen app in front.
    fn minimal_with(&self, fullscreen: bool) -> bool {
        self.settings.style == ReminderStyle::Minimal
            || self.outlasted.is_some()
            || (self.settings.smart_pause.fullscreen == RemindPolicy::Minimal && fullscreen)
            || (self.settings.smart_pause.calls == RemindPolicy::Minimal && self.on_call)
    }

    /// Whether a break of `kind` was snoozed twice in a row and so takes its minimal form. Never
    /// in strict mode, and never for a disabled break or an unrelated break kind.
    fn snoozed_twice_for(&self, kind: BreakKind) -> bool {
        self.settings.minimise_on_second_snooze
            && !self.settings.strict_mode
            && self.snoozes >= 2
            && self.reminder(kind).enabled
            && match self.snoozed_kind {
                None => true,
                Some(k) if k == kind => true,
                Some(BreakKind::Short)
                    if kind == BreakKind::Long && self.settings.short_break.enabled =>
                {
                    let short_rem = secs(self.settings.short_break.interval_secs)
                        .saturating_sub(self.elapsed.short);
                    let long_rem = secs(self.settings.long_break.interval_secs)
                        .saturating_sub(self.elapsed.long);
                    short_rem <= long_rem
                }
                _ => false,
            }
    }

    /// Whether the break that is coming (or playing minimised) is minimised for having been
    /// snoozed twice in a row.
    fn snoozed_twice(&self) -> bool {
        match self.phase {
            Phase::Break {
                kind,
                minimal: true,
                ..
            } => self.snoozed_twice_for(kind),
            Phase::Break { minimal: false, .. } => false,
            Phase::Warning { kind, .. } => self.snoozed_twice_for(kind),
            Phase::Working => self
                .next_break()
                .is_some_and(|next| self.snoozed_twice_for(next.kind)),
        }
    }

    /// A break of `kind` that starts by itself now takes its minimal form: as any reminder would
    /// ([`Scheduler::minimal_now`]), or because it was snoozed twice.
    fn break_minimal_now(&self, kind: BreakKind) -> bool {
        self.minimal_now() || self.snoozed_twice_for(kind)
    }

    fn reminder(&self, kind: BreakKind) -> ReminderSettings {
        match kind {
            BreakKind::Short => self.settings.short_break,
            BreakKind::Long => self.settings.long_break,
        }
    }

    fn elapsed_mut(&mut self, kind: BreakKind) -> &mut Millis {
        match kind {
            BreakKind::Short => &mut self.elapsed.short,
            BreakKind::Long => &mut self.elapsed.long,
        }
    }

    fn remaining(&self, kind: BreakKind) -> Option<Millis> {
        let r = self.reminder(kind);
        let elapsed = match kind {
            BreakKind::Short => self.elapsed.short,
            BreakKind::Long => self.elapsed.long,
        };
        r.enabled
            .then(|| secs(r.interval_secs).saturating_sub(elapsed))
    }

    /// The soonest enabled break. On a tie, or when the long break is close enough to merge
    /// with the eye break (see [`Scheduler::due_break`]), the long break wins.
    fn next_break(&self) -> Option<Upcoming> {
        match (
            self.remaining(BreakKind::Long),
            self.remaining(BreakKind::Short),
        ) {
            (Some(long), Some(short)) if short < long => {
                let merge_window = secs(self.settings.short_break.interval_secs) / 2;
                let kind = if long - short <= merge_window {
                    BreakKind::Long
                } else {
                    BreakKind::Short
                };
                Some(Upcoming { kind, in_ms: short })
            }
            (Some(long), _) => Some(Upcoming {
                kind: BreakKind::Long,
                in_ms: long,
            }),
            (None, Some(short)) => Some(Upcoming {
                kind: BreakKind::Short,
                in_ms: short,
            }),
            (None, None) => None,
        }
    }

    fn due_break(&self) -> Option<BreakKind> {
        if self.remaining(BreakKind::Long) == Some(0) {
            return Some(BreakKind::Long);
        }
        if self.remaining(BreakKind::Short) == Some(0) {
            // If the long break is close anyway, take it now instead of two breaks in a row.
            let merge_window = secs(self.settings.short_break.interval_secs) / 2;
            if self
                .remaining(BreakKind::Long)
                .is_some_and(|long| long <= merge_window)
            {
                return Some(BreakKind::Long);
            }
            return Some(BreakKind::Short);
        }
        None
    }

    fn blink_due(&self) -> bool {
        let blink = self.settings.blink;
        blink.enabled
            && self.elapsed.blink >= secs(blink.interval_secs)
            && self.next_break().is_none_or(|next| {
                next.in_ms > secs(self.settings.pre_break_warning_secs) + BLINK_BREAK_MARGIN_MS
            })
    }

    fn blink_event(&self, now: Millis) -> Event {
        Event::BlinkNudge {
            started_at: now,
            duration_ms: secs(self.settings.blink.duration_secs),
            minimal: self.minimal_now(),
        }
    }

    fn start_warning(&mut self, kind: BreakKind, now: Millis, events: &mut Vec<Event>) {
        let warning = secs(self.settings.pre_break_warning_secs);
        // A minimal break closes nothing, so there is nothing to warn about.
        let minimal = self.break_minimal_now(kind);
        if warning == 0 || minimal {
            self.start_break(kind, minimal, now, events);
            return;
        }
        let ends_at = now.saturating_add(warning);
        self.phase = Phase::Warning {
            kind,
            started_at: now,
            ends_at,
        };
        events.push(Event::WarningStarted {
            kind,
            started_at: now,
            ends_at,
        });
    }

    fn start_break(
        &mut self,
        kind: BreakKind,
        minimal: bool,
        now: Millis,
        events: &mut Vec<Event>,
    ) {
        let ends_at = now.saturating_add(secs(self.reminder(kind).duration_secs));
        let strict = self.settings.strict_mode;
        self.phase = Phase::Break {
            kind,
            started_at: now,
            ends_at,
            strict,
            minimal,
            in_use: 0,
            in_use_until: now,
        };
        events.push(Event::BreakStarted {
            kind,
            started_at: now,
            ends_at,
            strict,
            minimal,
        });
    }

    fn finish_break(&mut self, kind: BreakKind, outcome: Outcome, events: &mut Vec<Event>) {
        self.phase = Phase::Working;
        self.reset_for(kind);
        events.push(Event::BreakEnded { kind, outcome });
    }

    /// A long break also covers the short break and blink; a short break covers blink. The
    /// break is dealt with, so the next one of its kind was not snoozed.
    fn reset_for(&mut self, kind: BreakKind) {
        match kind {
            BreakKind::Long => {
                self.clear_snoozes();
                self.elapsed = Elapsed::default();
            }
            BreakKind::Short => {
                if self.snoozed_kind != Some(BreakKind::Long) {
                    self.clear_snoozes();
                }
                self.elapsed.short = 0;
                self.elapsed.blink = 0;
            }
        }
    }

    /// Resets the timers that a period away of `idle` covers. Short idle periods (reading,
    /// watching) don't count: the user must be away for at least the idle threshold.
    fn natural_break(&mut self, idle: Millis) {
        let threshold = secs(self.settings.smart_pause.idle_threshold_secs);
        if idle < threshold {
            return;
        }
        self.elapsed.blink = 0;
        if idle >= secs(self.settings.short_break.duration_secs) {
            self.elapsed.short = 0;
            if self.settings.short_break.enabled && self.snoozed_kind != Some(BreakKind::Long) {
                self.clear_snoozes();
            }
        }
        if idle >= secs(self.settings.long_break.duration_secs) {
            self.elapsed.long = 0;
            if self.settings.long_break.enabled && self.snoozed_kind != Some(BreakKind::Short) {
                self.clear_snoozes();
            }
        }
    }
}
