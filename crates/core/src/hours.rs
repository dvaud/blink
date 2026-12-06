//! Work hours: the days and the times of day in which reminders come by themselves.
//!
//! Every time here is *local* wall-clock time in milliseconds ([`LocalMillis`]): the caller's
//! clock plus the offset from UTC in effect at that moment. The shell asks the OS for that offset
//! on every tick ([`crate::Scheduler::tick_local`]), so the hours follow daylight saving and a
//! change of time zone as soon as the OS does, and this module needs no time-zone data. Days are
//! counted from 1970-01-01, a Thursday.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Local wall-clock time: milliseconds since 1970-01-01 00:00 *local* time. Negative before it.
pub type LocalMillis = i64;

const MINUTE: LocalMillis = 60_000;
const DAY: LocalMillis = 24 * 60 * MINUTE;
/// Minutes in a day; a time of day is a minute below it.
pub const MINUTES_PER_DAY: u32 = 24 * 60;

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema, TS,
)]
#[serde(rename_all = "camelCase")]
pub enum Weekday {
    Mon,
    Tue,
    Wed,
    Thu,
    Fri,
    Sat,
    Sun,
}

impl Weekday {
    pub const ALL: [Weekday; 7] = [
        Weekday::Mon,
        Weekday::Tue,
        Weekday::Wed,
        Weekday::Thu,
        Weekday::Fri,
        Weekday::Sat,
        Weekday::Sun,
    ];

    /// The weekday of a local day number (days since 1970-01-01, a Thursday).
    pub fn of_day(day: i64) -> Weekday {
        Self::ALL[(day + 3).rem_euclid(7) as usize]
    }

    /// "Mon", "Tue", …
    pub fn short_name(self) -> &'static str {
        match self {
            Weekday::Mon => "Mon",
            Weekday::Tue => "Tue",
            Weekday::Wed => "Wed",
            Weekday::Thu => "Thu",
            Weekday::Fri => "Fri",
            Weekday::Sat => "Sat",
            Weekday::Sun => "Sun",
        }
    }
}

/// The hours in which reminders come by themselves. Outside them Blink stays quiet: the timers
/// stand at zero, nothing starts by itself, and every interval starts fresh when the hours begin.
/// What the user asks for by hand works at any time, and screen time is counted as always.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct WorkHours {
    /// Off by default: reminders come whenever the user is at the screen.
    pub enabled: bool,
    /// The days on which the hours begin.
    pub days: Vec<Weekday>,
    /// When the hours begin, in minutes after local midnight (540 is 09:00).
    pub start_minute: u32,
    /// When they end, in minutes after local midnight. Earlier than the start means the next
    /// day: 22:00 to 06:00 is a night that belongs to the day it starts on.
    pub end_minute: u32,
}

impl Default for WorkHours {
    fn default() -> Self {
        Self {
            enabled: false,
            days: vec![
                Weekday::Mon,
                Weekday::Tue,
                Weekday::Wed,
                Weekday::Thu,
                Weekday::Fri,
            ],
            start_minute: 9 * 60,
            end_minute: 18 * 60,
        }
    }
}

/// When the hours next begin, as the user reads it: a weekday and a time of day, local time.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "camelCase")]
pub struct HoursStart {
    pub day: Weekday,
    /// Minutes after local midnight.
    pub minute: u32,
    /// Days from today: 0 is later today, 1 tomorrow.
    pub in_days: u32,
}

impl HoursStart {
    /// "09:00".
    pub fn time(&self) -> String {
        format!("{:02}:{:02}", self.minute / 60, self.minute % 60)
    }

    /// "Mon 09:00", whatever the day.
    pub fn day_and_time(&self) -> String {
        format!("{} {}", self.day.short_name(), self.time())
    }

    /// "back at 09:00" later today, "back tomorrow at 09:00", otherwise "back Mon 09:00".
    pub fn back(&self) -> String {
        match self.in_days {
            0 => format!("back at {}", self.time()),
            1 => format!("back tomorrow at {}", self.time()),
            _ => format!("back {}", self.day_and_time()),
        }
    }
}

impl WorkHours {
    /// How long the hours last each day they begin on.
    fn length(&self) -> LocalMillis {
        let minutes = (i64::from(self.end_minute) - i64::from(self.start_minute))
            .rem_euclid(i64::from(MINUTES_PER_DAY));
        minutes * MINUTE
    }

    fn start_of(&self, day: i64) -> LocalMillis {
        day * DAY + i64::from(self.start_minute) * MINUTE
    }

    fn begins_on(&self, day: i64) -> bool {
        self.days.contains(&Weekday::of_day(day))
    }

    /// The day whose hours `local` falls in: today's, or yesterday's when they cross midnight.
    fn day_of_hours(&self, local: LocalMillis) -> Option<i64> {
        let today = local.div_euclid(DAY);
        [today, today - 1].into_iter().find(|&day| {
            let start = self.start_of(day);
            self.begins_on(day) && (start..start + self.length()).contains(&local)
        })
    }

    /// For the log: "off", or "Mon Tue Wed Thu Fri 09:00-18:00".
    pub fn describe(&self) -> String {
        if !self.enabled {
            return "off".into();
        }
        let time = |m: u32| format!("{:02}:{:02}", m / 60, m % 60);
        let days: Vec<_> = self.days.iter().map(|d| d.short_name()).collect();
        format!(
            "{} {}-{}",
            days.join(" "),
            time(self.start_minute),
            time(self.end_minute)
        )
    }

    /// Whether `local` falls in the hours, whether or not they are switched on.
    pub fn contains(&self, local: LocalMillis) -> bool {
        self.day_of_hours(local).is_some()
    }

    /// Whether reminders stay quiet at `local`: the hours are on and this is outside them.
    pub fn quiet(&self, local: LocalMillis) -> bool {
        self.enabled && !self.contains(local)
    }

    /// When the hours next begin after `local` (within a week; `None` without any day).
    pub fn next_start(&self, local: LocalMillis) -> Option<LocalMillis> {
        let today = local.div_euclid(DAY);
        (today..=today + 7)
            .filter(|&day| self.begins_on(day))
            .map(|day| self.start_of(day))
            .find(|&start| start > local)
    }

    /// [`WorkHours::next_start`] as the user reads it.
    pub fn next_start_at(&self, local: LocalMillis) -> Option<HoursStart> {
        let start = self.next_start(local)?;
        let day = start.div_euclid(DAY);
        Some(HoursStart {
            day: Weekday::of_day(day),
            minute: self.start_minute,
            in_days: u32::try_from(day - local.div_euclid(DAY)).unwrap_or(0),
        })
    }

    /// Where "Pause until tomorrow" ends while the hours are on: when the hours begin on a later
    /// day than the hours in progress, or than today outside them. So a night shift paused after
    /// midnight is paused until the next night, not until the next midnight in the middle of
    /// this one; with daytime hours it ends when the hours that follow midnight begin.
    pub fn tomorrow(&self, local: LocalMillis) -> Option<LocalMillis> {
        let from = self
            .day_of_hours(local)
            .unwrap_or_else(|| local.div_euclid(DAY));
        (from + 1..=from + 7)
            .find(|&day| self.begins_on(day))
            .map(|day| self.start_of(day))
    }

    /// Lenient fix-up for hours read from disk: times past the end of the day are clamped, the
    /// days put in week order, and hours that can't be used (no day, or no time between start
    /// and end) go back to the defaults, keeping whether they are on.
    pub(crate) fn sanitized(self) -> Self {
        let last = MINUTES_PER_DAY - 1;
        let mut hours = WorkHours {
            start_minute: self.start_minute.min(last),
            end_minute: self.end_minute.min(last),
            ..self
        };
        hours.days.sort();
        hours.days.dedup();
        let default = WorkHours::default();
        if hours.days.is_empty() {
            hours.days = default.days;
        }
        if hours.start_minute == hours.end_minute {
            hours.start_minute = default.start_minute;
            hours.end_minute = default.end_minute;
        }
        hours
    }
}
