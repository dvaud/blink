use blink_core::{BreakKind, DayStats, Event, Outcome, ReminderStyle, Settings, Stats};

#[test]
fn defaults_are_valid() {
    assert_eq!(Settings::default().validate(), Ok(()));
}

#[test]
fn validate_reports_every_problem() {
    let mut s = Settings::default();
    s.blink.interval_secs = 5;
    s.short_break.duration_secs = s.short_break.interval_secs;
    s.snooze_secs = 0;
    let errors = s.validate().unwrap_err();
    let fields: Vec<&str> = errors.iter().map(|e| e.field).collect();
    assert!(fields.contains(&"blink.intervalSecs"));
    assert!(fields.contains(&"shortBreak"));
    assert!(fields.contains(&"snoozeSecs"));
    // Limits read in the units the settings window shows.
    let message = |field: &str| &errors.iter().find(|e| e.field == field).unwrap().message;
    assert_eq!(
        message("blink.intervalSecs"),
        "must be between 30 s and 24 h"
    );
    assert_eq!(message("snoozeSecs"), "must be between 30 s and 2 h");
}

#[test]
fn json_round_trip_uses_camel_case() {
    let s = Settings::default();
    let json = s.to_json();
    assert!(json.contains("\"shortBreak\""));
    assert!(json.contains("\"intervalSecs\""));
    assert_eq!(Settings::from_json(&json).unwrap(), s);
}

#[test]
fn loading_fills_missing_fields_and_clamps_bad_values() {
    let s = Settings::from_json(
        r#"{"strictMode": true, "snoozeSecs": 1,
        "blink": {"enabled": true, "intervalSecs": 60, "durationSecs": 600}}"#,
    )
    .unwrap();
    assert!(s.strict_mode);
    assert_eq!(s.snooze_secs, 30);
    assert_eq!(s.short_break, Settings::default().short_break);
    assert!(s.blink.duration_secs < s.blink.interval_secs);
    assert_eq!(s.validate(), Ok(()));
}

#[test]
fn the_minimal_style_and_the_fullscreen_choice_load_and_default_to_off() {
    let defaults = Settings::default();
    assert_eq!(defaults.style, ReminderStyle::Full);
    assert!(!defaults.smart_pause.fullscreen_minimal);
    // A file from before these settings existed keeps what it had.
    let old = Settings::from_json(r#"{"smartPause": {"fullscreenEnabled": false}}"#).unwrap();
    assert_eq!(old.style, ReminderStyle::Full);
    assert!(!old.smart_pause.fullscreen_enabled);
    assert!(!old.smart_pause.fullscreen_minimal);
    let new =
        Settings::from_json(r#"{"style": "minimal", "smartPause": {"fullscreenMinimal": true}}"#)
            .unwrap();
    assert_eq!(new.style, ReminderStyle::Minimal);
    assert!(new.smart_pause.fullscreen_minimal);
    // A style this version doesn't know falls back without losing the rest.
    let odd = Settings::from_json(r#"{"style": "tiny", "strictMode": true}"#).unwrap();
    assert_eq!(odd.style, ReminderStyle::Full);
    assert!(odd.strict_mode);
}

#[test]
fn loading_rejects_garbage() {
    assert!(Settings::from_json("not json").is_err());
}

#[test]
fn loading_keeps_good_values_next_to_missing_or_bad_ones() {
    // A file from another version: a reminder missing a field, a value of the wrong type, a
    // negative number and a key this version doesn't know.
    let s = Settings::from_json(
        r#"{
            "blink": {"enabled": false, "intervalSecs": 120},
            "shortBreak": {"enabled": "yes", "intervalSecs": 900, "durationSecs": -5},
            "smartPause": {"idleThresholdSecs": 300, "someFutureOption": true},
            "launchAtLogin": true,
            "theme": "dark"
        }"#,
    )
    .unwrap();
    let d = Settings::default();
    assert!(!s.blink.enabled);
    assert_eq!(s.blink.interval_secs, 120);
    assert_eq!(s.blink.duration_secs, d.blink.duration_secs);
    assert_eq!(s.short_break.enabled, d.short_break.enabled);
    assert_eq!(s.short_break.interval_secs, 900);
    assert_eq!(s.short_break.duration_secs, d.short_break.duration_secs);
    assert_eq!(s.smart_pause.idle_threshold_secs, 300);
    assert!(s.launch_at_login);
    assert_eq!(s.long_break, d.long_break);
}

#[test]
fn loading_something_other_than_an_object_gives_defaults() {
    assert_eq!(Settings::from_json("[1, 2]").unwrap(), Settings::default());
    assert_eq!(Settings::from_json("null").unwrap(), Settings::default());
}

#[test]
fn stats_count_outcomes_per_day() {
    let mut stats = Stats::default();
    let day = "2026-11-30";
    stats.record(
        day,
        &Event::BlinkNudge {
            started_at: 0,
            duration_ms: 3000,
            minimal: false,
        },
    );
    stats.record(
        day,
        &Event::BreakEnded {
            kind: BreakKind::Short,
            outcome: Outcome::Completed,
        },
    );
    stats.record(
        day,
        &Event::WarningEnded {
            kind: BreakKind::Short,
            outcome: Outcome::Skipped,
        },
    );
    stats.record(
        day,
        &Event::BreakEnded {
            kind: BreakKind::Long,
            outcome: Outcome::Snoozed,
        },
    );
    stats.record(
        day,
        &Event::WarningEnded {
            kind: BreakKind::Short,
            outcome: Outcome::Started,
        },
    );
    stats.add_active(day, 1500);
    assert_eq!(
        stats.day(day),
        DayStats {
            blink_nudges: 1,
            breaks_completed: 1,
            breaks_skipped: 1,
            breaks_snoozed: 1,
            active_ms: 1500
        }
    );
    assert_eq!(stats.day("2026-12-01"), DayStats::default());

    // The history lists the days asked for, in order, with zeros where nothing was recorded.
    let history = stats.history(["2026-11-29", "2026-11-30"].map(String::from));
    assert_eq!(history.len(), 2);
    assert_eq!(history[0].date, "2026-11-29");
    assert_eq!(history[0].stats, DayStats::default());
    assert_eq!(history[1].stats.breaks_completed, 1);
}

#[test]
fn stats_take_back_time_that_turned_out_to_be_away() {
    let mut stats = Stats::default();
    stats.add_active("2026-11-30", 5 * 60_000);
    stats.retract_active("2026-11-30", 2 * 60_000);
    assert_eq!(stats.day("2026-11-30").active_ms, 3 * 60_000);
    // Never below zero (the time may have been counted the day before), and no empty days.
    stats.retract_active("2026-11-30", 10 * 60_000);
    assert_eq!(stats.day("2026-11-30").active_ms, 0);
    stats.retract_active("2026-12-01", 1000);
    assert!(!stats.days.contains_key("2026-12-01"));
}

#[test]
fn stats_prune_keeps_recent_days() {
    let mut stats = Stats::default();
    for day in ["2026-11-28", "2026-11-29", "2026-11-30"] {
        stats.add_active(day, 1);
    }
    stats.prune(2);
    assert_eq!(
        stats.days.keys().collect::<Vec<_>>(),
        ["2026-11-29", "2026-11-30"]
    );
}

#[test]
fn generated_files_are_up_to_date() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    for (path, expected) in blink_core::generated_files() {
        let actual = std::fs::read_to_string(root.join(&path)).unwrap_or_default();
        assert!(
            actual == expected,
            "{path} is stale: run `cargo run -p blink-core --example codegen`"
        );
    }
}
