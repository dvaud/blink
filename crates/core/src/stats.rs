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
        let entry = self.days.entry(day.to_owned()).or_default();
        match event {
            Event::BlinkNudge { .. } => entry.blink_nudges += 1,
            Event::BreakEnded {
                outcome: Outcome::Completed,
                ..
            } => entry.breaks_completed += 1,
            Event::BreakEnded {
                outcome: Outcome::WorkedThrough,
                ..
            } => entry.breaks_worked_through += 1,
            Event::BreakEnded {
                outcome: Outcome::Skipped,
                ..
            }
            | Event::WarningEnded {
                outcome: Outcome::Skipped,
                ..
            } => entry.breaks_skipped += 1,
            Event::BreakEnded {
                outcome: Outcome::Snoozed,
                ..
            }
            | Event::WarningEnded {
                outcome: Outcome::Snoozed,
                ..
            } => entry.breaks_snoozed += 1,
            _ => {}
        }
    }

    pub fn add_active(&mut self, day: &str, ms: Millis) {
        if ms > 0 {
            self.days.entry(day.to_owned()).or_default().active_ms += ms;
        }
    }

    /// Takes back active time counted earlier that turned out to be time away.
    pub fn retract_active(&mut self, day: &str, ms: Millis) {
        if let Some(entry) = self.days.get_mut(day) {
            entry.active_ms = entry.active_ms.saturating_sub(ms);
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
