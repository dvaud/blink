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
//! fullscreen app or a call keeps the user busy, timers keep counting but reminders are held back
//! and fire once the user is free again.

use crate::settings::{ReminderSettings, Settings};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::fmt;

/// Milliseconds on the caller's clock. The app uses wall-clock Unix time so that pages in
/// different windows can animate from the same start time; tests use small numbers.
pub type Millis = u64;

/// A jump between ticks larger than this means the computer slept or the process was suspended.
/// The gap is treated as time away instead of active time.
pub const MAX_TICK_GAP_MS: Millis = 15_000;

/// Blink nudges are held back when a break is due within this margin, so the two don't collide.
const BLINK_BREAK_MARGIN_MS: Millis = 30_000;

fn secs(s: u32) -> Millis {
    Millis::from(s) * 1000
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum BreakKind {
    Short,
    Long,
}

/// What the OS adapters report about the user on each tick.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Signals {
    /// Time since the last keyboard or mouse input.
    pub idle_ms: Millis,
    /// A fullscreen app is in front.
    pub fullscreen: bool,
    /// The microphone is in use (a call or meeting).
    pub in_call: bool,
}

/// How a warning or break ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum Outcome {
    /// The break ran its full length (or the user was away for it).
    Completed,
    /// The warning ended because its break started.
    Started,
    Skipped,
    Snoozed,
    /// Ended by a pause, by the user being away, or by another break replacing it.
    Cancelled,
}

/// Everything the UI needs to react to. Times are on the caller's clock.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Event {
    BlinkNudge {
        started_at: Millis,
        duration_ms: Millis,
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum Activity {
    Active,
    Idle,
    Busy,
}

/// The overall state, as shown in the tray.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum State {
    Working,
    Idle,
    Busy,
    Paused,
    Warning,
    OnBreak,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum PhaseKind {
    Warning,
    Break,
}

/// The warning or break in progress, if any.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CurrentPhase {
    pub phase: PhaseKind,
    pub kind: BreakKind,
    pub started_at: Millis,
    pub ends_at: Millis,
    pub strict: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Upcoming {
    pub kind: BreakKind,
    /// Active time left until the break is due.
    pub in_ms: Millis,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub state: State,
    /// Set while paused; `None` with state `paused` means paused until resumed.
    pub paused_until: Option<Millis>,
    pub current: Option<CurrentPhase>,
    pub next_break: Option<Upcoming>,
    pub next_blink_in_ms: Option<Millis>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct TickOutput {
    pub events: Vec<Event>,
    /// Active time counted on this tick, for screen-time stats.
    pub active_ms: Millis,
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
    },
}

/// Active time since each reminder last happened.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct Elapsed {
    blink: Millis,
    short: Millis,
    long: Millis,
}

#[derive(Debug, Clone)]
pub struct Scheduler {
    settings: Settings,
    phase: Phase,
    elapsed: Elapsed,
    /// `Some(None)`: paused until resumed. `Some(Some(t))`: paused until `t`.
    paused: Option<Option<Millis>>,
    activity: Activity,
    last_tick: Option<Millis>,
}

impl Scheduler {
    pub fn new(settings: Settings) -> Self {
        Self {
            settings,
            phase: Phase::Working,
            elapsed: Elapsed::default(),
            paused: None,
            activity: Activity::Active,
            last_tick: None,
        }
    }

    pub fn settings(&self) -> &Settings {
        &self.settings
    }

    /// Applies new settings. A running warning or break keeps going; timers are kept.
    pub fn set_settings(&mut self, settings: Settings) {
        self.settings = settings;
    }

    /// Advances the clock to `now`. Call this regularly (the app ticks twice a second).
    pub fn tick(&mut self, now: Millis, signals: Signals) -> TickOutput {
        let mut out = TickOutput::default();
        let gap = self.last_tick.map_or(0, |last| now.saturating_sub(last));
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

        match self.phase {
            Phase::Break { kind, ends_at, .. } => {
                // Being away during a break (laptop closed) still counts as resting.
                if away > 0 || now >= ends_at {
                    self.finish_break(kind, Outcome::Completed, &mut out.events);
                }
                return out;
            }
            Phase::Warning { kind, ends_at, .. } => {
                if away > 0 {
                    self.phase = Phase::Working;
                    out.events.push(Event::WarningEnded {
                        kind,
                        outcome: Outcome::Cancelled,
                    });
                    self.natural_break(away);
                } else if now >= ends_at {
                    out.events.push(Event::WarningEnded {
                        kind,
                        outcome: Outcome::Started,
                    });
                    self.start_break(kind, now, &mut out.events);
                }
                return out;
            }
            Phase::Working => {}
        }

        if away > 0 {
            self.natural_break(away);
        }
        if self.paused.is_some() {
            return out;
        }

        let smart = self.settings.smart_pause;
        if smart.idle_enabled && signals.idle_ms >= secs(smart.idle_threshold_secs) {
            self.activity = Activity::Idle;
            self.natural_break(signals.idle_ms);
            return out;
        }
        let busy = (smart.fullscreen_enabled && signals.fullscreen)
            || (smart.calls_enabled && signals.in_call);
        self.activity = if busy {
            Activity::Busy
        } else {
            Activity::Active
        };

        self.elapsed.blink += dt;
        self.elapsed.short += dt;
        self.elapsed.long += dt;
        out.active_ms = dt;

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

    /// Starts a break right away (from the tray or the warning toast).
    pub fn take_break(&mut self, kind: BreakKind, now: Millis) -> Result<Vec<Event>, CommandError> {
        let mut events = Vec::new();
        match self.phase {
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
        self.start_break(kind, now, &mut events);
        Ok(events)
    }

    /// Skips the running warning or break; the next one comes a full interval later.
    pub fn skip(&mut self, _now: Millis) -> Result<Vec<Event>, CommandError> {
        let mut events = Vec::new();
        match self.phase {
            Phase::Working => return Err(CommandError::NothingToEnd),
            Phase::Warning { kind, .. } => {
                self.phase = Phase::Working;
                self.reset_for(kind);
                events.push(Event::WarningEnded {
                    kind,
                    outcome: Outcome::Skipped,
                });
            }
            Phase::Break { kind, .. } => {
                if self.settings.strict_mode {
                    return Err(CommandError::Strict);
                }
                self.finish_break(kind, Outcome::Skipped, &mut events);
            }
        }
        Ok(events)
    }

    /// Postpones the running warning or break by the snooze time.
    pub fn snooze(&mut self, _now: Millis) -> Result<Vec<Event>, CommandError> {
        let (kind, in_break) = match self.phase {
            Phase::Working => return Err(CommandError::NothingToEnd),
            Phase::Warning { kind, .. } => (kind, false),
            Phase::Break { kind, .. } => (kind, true),
        };
        if in_break && self.settings.strict_mode {
            return Err(CommandError::Strict);
        }
        self.phase = Phase::Working;
        let due_in = secs(self.settings.snooze_secs);
        let interval = secs(self.reminder(kind).interval_secs);
        *self.elapsed_mut(kind) = interval.saturating_sub(due_in);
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
            Phase::Break { kind, .. } => {
                if self.settings.strict_mode {
                    return Err(CommandError::Strict);
                }
                self.finish_break(kind, Outcome::Cancelled, &mut events);
            }
        }
        let until = duration.map(|d| now + d);
        self.paused = Some(until);
        events.push(Event::Paused { until });
        Ok(events)
    }

    pub fn resume(&mut self) -> Vec<Event> {
        if self.paused.take().is_some() {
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
        let strict = self.settings.strict_mode;
        match self.phase {
            Phase::Working => None,
            Phase::Warning {
                kind,
                started_at,
                ends_at,
            } => Some(CurrentPhase {
                phase: PhaseKind::Warning,
                kind,
                started_at,
                ends_at,
                strict,
            }),
            Phase::Break {
                kind,
                started_at,
                ends_at,
            } => Some(CurrentPhase {
                phase: PhaseKind::Break,
                kind,
                started_at,
                ends_at,
                strict,
            }),
        }
    }

    pub fn status(&self) -> Status {
        let paused = self.paused.is_some();
        let state = match self.phase {
            Phase::Warning { .. } => State::Warning,
            Phase::Break { .. } => State::OnBreak,
            Phase::Working if paused => State::Paused,
            Phase::Working => match self.activity {
                Activity::Active => State::Working,
                Activity::Idle => State::Idle,
                Activity::Busy => State::Busy,
            },
        };
        let working = matches!(self.phase, Phase::Working) && !paused;
        let blink = self.settings.blink;
        Status {
            state,
            paused_until: self.paused.flatten(),
            current: self.current(),
            next_break: if working { self.next_break() } else { None },
            next_blink_in_ms: (working && blink.enabled)
                .then(|| secs(blink.interval_secs).saturating_sub(self.elapsed.blink)),
        }
    }

    // ── internals ────────────────────────────────────────────────────────────────────────────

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

    /// The soonest enabled break. On a tie the long break wins.
    fn next_break(&self) -> Option<Upcoming> {
        match (
            self.remaining(BreakKind::Long),
            self.remaining(BreakKind::Short),
        ) {
            (Some(long), Some(short)) if short < long => Some(Upcoming {
                kind: BreakKind::Short,
                in_ms: short,
            }),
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
        }
    }

    fn start_warning(&mut self, kind: BreakKind, now: Millis, events: &mut Vec<Event>) {
        let warning = secs(self.settings.pre_break_warning_secs);
        if warning == 0 {
            self.start_break(kind, now, events);
            return;
        }
        let ends_at = now + warning;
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

    fn start_break(&mut self, kind: BreakKind, now: Millis, events: &mut Vec<Event>) {
        let ends_at = now + secs(self.reminder(kind).duration_secs);
        self.phase = Phase::Break {
            kind,
            started_at: now,
            ends_at,
        };
        events.push(Event::BreakStarted {
            kind,
            started_at: now,
            ends_at,
            strict: self.settings.strict_mode,
        });
    }

    fn finish_break(&mut self, kind: BreakKind, outcome: Outcome, events: &mut Vec<Event>) {
        self.phase = Phase::Working;
        self.reset_for(kind);
        events.push(Event::BreakEnded { kind, outcome });
    }

    /// A long break also covers the short break and blink; a short break covers blink.
    fn reset_for(&mut self, kind: BreakKind) {
        match kind {
            BreakKind::Long => self.elapsed = Elapsed::default(),
            BreakKind::Short => {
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
        }
        if idle >= secs(self.settings.long_break.duration_secs) {
            self.elapsed.long = 0;
        }
    }
}
