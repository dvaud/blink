//! Blink's core: everything that decides *when* to remind the user, with no UI or OS code.
//!
//! The app shell feeds the [`Scheduler`] a clock reading and the latest [`Signals`] (idle time,
//! fullscreen, call) on every tick, and turns the [`Event`]s it returns into windows, tray
//! updates and stats. Time is plain milliseconds supplied by the caller, so tests can drive the
//! scheduler through hours of simulated use instantly.

pub mod scheduler;
pub mod settings;
pub mod stats;

pub use scheduler::{
    Activity, BreakKind, CommandError, CurrentPhase, Event, Millis, Outcome, PhaseKind, Scheduler,
    Signals, State, Status, TickOutput, Upcoming,
};
pub use settings::{ReminderSettings, Settings, SettingsError, SmartPause};
pub use stats::{DayStats, Stats};

/// JSON Schemas for the types shared with the frontend, as `(file name, pretty JSON)` pairs.
///
/// The files live in `schema/` at the repo root; `cargo run -p blink-core --example gen_schema`
/// rewrites them and a test checks they are up to date.
pub fn schemas() -> Vec<(&'static str, String)> {
    let pretty = |schema: schemars::Schema| {
        let mut json = serde_json::to_string_pretty(&schema).expect("schemas serialize");
        json.push('\n');
        json
    };
    vec![
        (
            "settings.schema.json",
            pretty(schemars::schema_for!(Settings)),
        ),
        ("event.schema.json", pretty(schemars::schema_for!(Event))),
        ("status.schema.json", pretty(schemars::schema_for!(Status))),
        (
            "day-stats.schema.json",
            pretty(schemars::schema_for!(DayStats)),
        ),
    ]
}
