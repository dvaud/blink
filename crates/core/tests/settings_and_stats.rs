use blink_core::{BreakKind, DayStats, Event, Outcome, Settings, Stats};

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
fn loading_rejects_garbage() {
    assert!(Settings::from_json("not json").is_err());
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
fn schema_files_are_up_to_date() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../schema");
    for (name, expected) in blink_core::schemas() {
        let actual = std::fs::read_to_string(dir.join(name)).unwrap_or_default();
        assert!(
            actual == expected,
            "schema/{name} is stale: run `cargo run -p blink-core --example gen_schema`"
        );
    }
}
