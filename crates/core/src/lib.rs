//! Blink's core: everything that decides *when* to remind the user, with no UI or OS code.
//!
//! The app shell feeds the [`Scheduler`] a clock reading, the offset of local time from it (for
//! the user's [`WorkHours`]) and the latest [`Signals`] (idle time, fullscreen, call, an excluded
//! app, the welcome tour) on every tick, and turns the [`Event`]s it returns into windows, tray
//! updates and stats. Time is plain milliseconds supplied by the caller, so tests can drive the
//! scheduler through hours of simulated use instantly.
//!
//! The types the frontend sees are defined here too ([`ipc`], [`layout`]), so their TypeScript
//! and JSON Schema mirrors are generated from one place (see [`generated_files`]).

pub mod hours;
pub mod ipc;
pub mod layout;
pub mod microphone;
pub mod scheduler;
pub mod settings;
pub mod shortcuts;
pub mod stats;

pub use hours::{HoursStart, LocalMillis, Weekday, WorkHours};
pub use ipc::{
    AppError, ErrorCode, Overview, TourCue, TourEffect, TourEffectPayload, UpdateStatus,
};
pub use layout::{Display, Form, Fullscreen, Plan, Rect, SurfaceInfo};
pub use scheduler::{
    Activity, BreakKind, CALL_SETTLES_MS, CommandError, CurrentPhase, Event, FULLSCREEN_LINGERS_MS,
    FULLSCREEN_SETTLES_MS, Hold, IN_USE_AFTER_INPUT_MS, MAX_HOLD_MS, MAX_UNATTENDED_MS, Millis,
    Outcome, PhaseKind, Scheduler, Signals, Snapshot, State, Status, TickOutput, Upcoming,
};
pub use settings::{
    BreakChime, DesktopApp, RemindPolicy, ReminderSettings, ReminderStyle, Settings, SettingsError,
    SmartPause, open_excluded,
};
pub use shortcuts::{Accelerator, AcceleratorError, ShortcutAction, Shortcuts};
pub use stats::{DayStats, HistoryDay, Stats};

use ts_rs::TS;

/// Where the generated TypeScript bindings live, relative to the repo root.
pub const TYPESCRIPT_PATH: &str = "ui/src/lib/bindings.ts";

/// Every generated file, as `(path relative to the repo root, contents)`: the TypeScript types
/// the pages import and the JSON Schemas in `schema/`.
///
/// `cargo run -p blink-core --example codegen` writes them, and a test fails while any is stale.
pub fn generated_files() -> Vec<(String, String)> {
    let mut files = vec![(TYPESCRIPT_PATH.to_owned(), typescript())];
    for (name, json) in schemas() {
        files.push((format!("schema/{name}"), json));
    }
    files
}

/// TypeScript declarations for every type shared with the frontend, as one module.
pub fn typescript() -> String {
    // serde_json writes u64 as a plain number; every u64 here (milliseconds) fits in one.
    let cfg = ts_rs::Config::new().with_large_int("number");
    let decls = [
        // Settings
        Settings::decl(&cfg),
        BreakChime::decl(&cfg),
        ReminderStyle::decl(&cfg),
        RemindPolicy::decl(&cfg),
        ReminderSettings::decl(&cfg),
        SmartPause::decl(&cfg),
        DesktopApp::decl(&cfg),
        WorkHours::decl(&cfg),
        Weekday::decl(&cfg),
        Shortcuts::decl(&cfg),
        SettingsError::decl(&cfg),
        // Scheduler state and events
        Event::decl(&cfg),
        BreakKind::decl(&cfg),
        Outcome::decl(&cfg),
        Status::decl(&cfg),
        State::decl(&cfg),
        Hold::decl(&cfg),
        HoursStart::decl(&cfg),
        CurrentPhase::decl(&cfg),
        PhaseKind::decl(&cfg),
        Upcoming::decl(&cfg),
        Signals::decl(&cfg),
        DayStats::decl(&cfg),
        HistoryDay::decl(&cfg),
        // Commands
        Overview::decl(&cfg),
        UpdateStatus::decl(&cfg),
        AppError::decl(&cfg),
        ErrorCode::decl(&cfg),
        SurfaceInfo::decl(&cfg),
        Rect::decl(&cfg),
        TourEffect::decl(&cfg),
        TourEffectPayload::decl(&cfg),
        TourCue::decl(&cfg),
    ];
    let mut out = String::from(
        "// Generated from the Rust types in crates/core by \
         `cargo run -p blink-core --example codegen`.\n\
         // Do not edit by hand.\n",
    );
    for decl in decls {
        out.push('\n');
        out.push_str("export ");
        out.push_str(&decl);
        out.push('\n');
    }
    out
}

/// JSON Schemas for the types shared with the frontend, as `(file name, pretty JSON)` pairs.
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
