//! Per-day counters. The caller supplies the local date (`YYYY-MM-DD`), so this module needs no
//! time-zone handling.

use crate::scheduler::{Event, Millis, Outcome};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use ts_rs::TS;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct DayStats {
    pub blink_nudges: u32,
    /// Breaks that ran their full length while the user rested (or was away).
    pub breaks_completed: u32,
    /// Breaks that ran their full length while the user kept typing or using the mouse
    /// (`Outcome::WorkedThrough`). Stats saved before this was counted have none: their
    /// `breaks_completed` include such breaks.
    pub breaks_worked_through: u32,
    pub breaks_skipped: u32,
    pub breaks_snoozed: u32,
    /// Active screen time counted by the scheduler.
    pub active_ms: Millis,
}

/// One day of the history the settings window charts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
pub struct HistoryDay {
    /// Local date, `YYYY-MM-DD`.
    pub date: String,
    pub stats: DayStats,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Stats {
    /// Keyed by local date, `YYYY-MM-DD`, so keys sort chronologically.
    pub days: BTreeMap<String, DayStats>,
}

impl Stats {
    pub fn record(&mut self, day: &str, event: &Event) {
        match event {
            Event::BlinkNudge { .. } => {
                self.days.entry(day.to_owned()).or_default().blink_nudges += 1;
            }
            Event::BreakEnded {
                outcome: Outcome::Completed,
                ..
            } => {
                self.days
                    .entry(day.to_owned())
                    .or_default()
                    .breaks_completed += 1;
            }
            Event::BreakEnded {
                outcome: Outcome::WorkedThrough,
                ..
            } => {
                self.days
                    .entry(day.to_owned())
                    .or_default()
                    .breaks_worked_through += 1;
            }
            Event::BreakEnded {
                outcome: Outcome::Skipped,
                ..
            }
            | Event::WarningEnded {
                outcome: Outcome::Skipped,
                ..
            } => {
                self.days.entry(day.to_owned()).or_default().breaks_skipped += 1;
            }
            Event::BreakEnded {
                outcome: Outcome::Snoozed,
                ..
            }
            | Event::WarningEnded {
                outcome: Outcome::Snoozed,
                ..
            } => {
                self.days.entry(day.to_owned()).or_default().breaks_snoozed += 1;
            }
            _ => {}
        }
    }

    pub fn add_active(&mut self, day: &str, ms: Millis) {
        if ms > 0 {
            self.days.entry(day.to_owned()).or_default().active_ms += ms;
        }
    }

    /// Takes back active time counted earlier that turned out to be time away. If the wait
    /// crossed midnight, any remainder is taken from the previous calendar day when present.
    pub fn retract_active(&mut self, day: &str, ms: Millis) {
        let mut remainder = ms;
        if let Some(entry) = self.days.get_mut(day) {
            let taken = entry.active_ms.min(remainder);
            entry.active_ms -= taken;
            remainder -= taken;
        }
        if remainder > 0
            && let Some(prev) = prev_day(day)
            && let Some(entry) = self.days.get_mut(&prev)
        {
            entry.active_ms = entry.active_ms.saturating_sub(remainder);
        }
    }

    pub fn day(&self, day: &str) -> DayStats {
        self.days.get(day).copied().unwrap_or_default()
    }

    /// The oldest day on record, `YYYY-MM-DD`.
    pub fn first_day(&self) -> Option<&str> {
        self.days.keys().next().map(String::as_str)
    }

    /// The stats for each of `dates`, in that order; days without a record count as zero.
    pub fn history(&self, dates: impl IntoIterator<Item = String>) -> Vec<HistoryDay> {
        dates
            .into_iter()
            .map(|date| HistoryDay {
                stats: self.day(&date),
                date,
            })
            .collect()
    }

    /// Keeps only the most recent `keep` days.
    pub fn prune(&mut self, keep: usize) {
        while self.days.len() > keep {
            self.days.pop_first();
        }
    }
}

fn is_leap_year(year: u32) -> bool {
    year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400))
}

fn days_in_month(year: u32, month: u32) -> Option<u32> {
    Some(match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if is_leap_year(year) => 29,
        2 => 28,
        _ => return None,
    })
}

/// The calendar day before `day` (`YYYY-MM-DD`), or `None` if `day` is not a valid date.
fn prev_day(day: &str) -> Option<String> {
    let mut parts = day.split('-');
    let y: u32 = parts.next()?.parse().ok()?;
    let m: u32 = parts.next()?.parse().ok()?;
    let d: u32 = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    let max_d = days_in_month(y, m)?;
    if d == 0 || d > max_d {
        return None;
    }
    let (py, pm, pd) = if d > 1 {
        (y, m, d - 1)
    } else if m > 1 {
        let pm = m - 1;
        (y, pm, days_in_month(y, pm)?)
    } else {
        let py = y.checked_sub(1)?;
        (py, 12, 31)
    };
    Some(format!("{py:04}-{pm:02}-{pd:02}"))
}
