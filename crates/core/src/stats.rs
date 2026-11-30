//! Per-day counters. The caller supplies the local date (`YYYY-MM-DD`), so this module needs no
//! time-zone handling.

use crate::scheduler::{Event, Millis, Outcome};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(default, rename_all = "camelCase")]
pub struct DayStats {
    pub blink_nudges: u32,
    pub breaks_completed: u32,
    pub breaks_skipped: u32,
    pub breaks_snoozed: u32,
    /// Active screen time counted by the scheduler.
    pub active_ms: Millis,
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

    pub fn day(&self, day: &str) -> DayStats {
        self.days.get(day).copied().unwrap_or_default()
    }

    /// Keeps only the most recent `keep` days.
    pub fn prune(&mut self, keep: usize) {
        while self.days.len() > keep {
            self.days.pop_first();
        }
    }
}
