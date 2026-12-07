use blink_core::{
    BreakChime, BreakKind, DayStats, Event, FullscreenReminders, Outcome, ReminderStyle, Settings,
    Stats,
};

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
fn reminders_are_full_and_minimal_over_fullscreen_by_default() {
    let defaults = Settings::default();
    assert_eq!(defaults.style, ReminderStyle::Full);
    assert_eq!(
        defaults.smart_pause.fullscreen,
        FullscreenReminders::Minimal
    );
    // A file that says nothing about either gets the defaults.
    let bare = Settings::from_json(r#"{"strictMode": true}"#).unwrap();
    assert_eq!(bare.style, ReminderStyle::Full);
    assert_eq!(bare.smart_pause.fullscreen, FullscreenReminders::Minimal);
    let new = Settings::from_json(r#"{"style": "minimal", "smartPause": {"fullscreen": "never"}}"#)
        .unwrap();
    assert_eq!(new.style, ReminderStyle::Minimal);
    assert_eq!(new.smart_pause.fullscreen, FullscreenReminders::Never);
    // A choice this version doesn't know falls back without losing the rest.
    let odd = Settings::from_json(
        r#"{"style": "tiny", "strictMode": true, "smartPause": {"fullscreen": "sometimes", "callsEnabled": false}}"#,
    )
    .unwrap();
    assert_eq!(odd.style, ReminderStyle::Full);
    assert_eq!(odd.smart_pause.fullscreen, FullscreenReminders::Minimal);
    assert!(odd.strict_mode);
    assert!(!odd.smart_pause.calls_enabled);
}

#[test]
fn the_two_fullscreen_switches_of_version_1_become_the_one_choice() {
    let load = |smart: &str| {
        Settings::from_json(&format!(r#"{{"version": 1, "smartPause": {smart}}}"#))
            .unwrap()
            .smart_pause
            .fullscreen
    };
    // Hold reminders was the default nobody had to choose: it becomes today's default. Minimal
    // reminders and reminders as usual were choices, and stay.
    assert_eq!(
        load(r#"{"fullscreenEnabled": true, "fullscreenMinimal": false}"#),
        FullscreenReminders::Minimal
    );
    assert_eq!(
        load(r#"{"fullscreenEnabled": true, "fullscreenMinimal": true}"#),
        FullscreenReminders::Minimal
    );
    assert_eq!(
        load(r#"{"fullscreenEnabled": false, "fullscreenMinimal": false}"#),
        FullscreenReminders::Always
    );
    // The second switch did nothing while the first was off.
    assert_eq!(
        load(r#"{"fullscreenEnabled": false, "fullscreenMinimal": true}"#),
        FullscreenReminders::Always
    );
    // A file from before the second switch existed.
    assert_eq!(
        load(r#"{"fullscreenEnabled": true}"#),
        FullscreenReminders::Minimal
    );
    assert_eq!(
        load(r#"{"fullscreenEnabled": false}"#),
        FullscreenReminders::Always
    );
    // The new field wins over leftovers of the old ones, and the rest of the group is kept.
    let mixed = Settings::from_json(
        r#"{"smartPause": {"fullscreen": "always", "fullscreenEnabled": true, "idleEnabled": false}}"#,
    )
    .unwrap();
    assert_eq!(mixed.smart_pause.fullscreen, FullscreenReminders::Always);
    assert!(!mixed.smart_pause.idle_enabled);
    // What is saved is the new format only, at the new version.
    let saved = Settings::from_json(r#"{"smartPause": {"fullscreenEnabled": false}}"#)
        .unwrap()
        .to_json();
    assert!(saved.contains(r#""fullscreen": "always""#));
    assert!(!saved.contains("fullscreenEnabled"));
    assert_eq!(
        Settings::from_json(&saved).unwrap().version,
        blink_core::settings::SETTINGS_VERSION
    );
}

#[test]
fn break_end_chime_defaults_to_kalimba_and_loads_leniently() {
    assert_eq!(Settings::default().break_end_chime, BreakChime::Kalimba);
    // Files from before the chime could be chosen get the new default.
    assert_eq!(
        Settings::from_json(r#"{"breakEndSound": true}"#)
            .unwrap()
            .break_end_chime,
        BreakChime::Kalimba
    );
    for (chime, expected) in [
        (BreakChime::Kalimba, "\"breakEndChime\": \"kalimba\""),
        (BreakChime::Marimba, "\"breakEndChime\": \"marimba\""),
        (BreakChime::FeltPiano, "\"breakEndChime\": \"feltPiano\""),
        (BreakChime::Modern, "\"breakEndChime\": \"modern\""),
    ] {
        let s = Settings {
            break_end_chime: chime,
            ..Settings::default()
        };
        let json = s.to_json();
        assert!(json.contains(expected), "{json}");
        assert_eq!(Settings::from_json(&json).unwrap(), s);
    }
    // Earlier test builds saved `modern` as `classic`.
    assert_eq!(
        Settings::from_json(r#"{"breakEndChime": "classic"}"#)
            .unwrap()
            .break_end_chime,
        BreakChime::Modern
    );
    // An unknown chime falls back to the default without losing other settings.
    let odd = Settings::from_json(r#"{"breakEndChime": "gong", "strictMode": true}"#).unwrap();
    assert_eq!(odd.break_end_chime, BreakChime::Kalimba);
    assert!(odd.strict_mode);
}

#[test]
fn the_menu_bar_timer_is_on_unless_turned_off() {
    assert!(Settings::default().menu_bar_timer);
    // Files from before the setting existed show the timer, as Blink always did.
    assert!(
        Settings::from_json(r#"{"strictMode": true}"#)
            .unwrap()
            .menu_bar_timer
    );
    let s = Settings {
        menu_bar_timer: false,
        ..Settings::default()
    };
    let json = s.to_json();
    assert!(json.contains("\"menuBarTimer\": false"));
    assert_eq!(Settings::from_json(&json).unwrap(), s);
}

#[test]
fn the_menu_bar_icon_is_shown_unless_turned_off() {
    assert!(Settings::default().menu_bar_icon);
    // Files from before the setting existed keep the icon: nobody loses the way into Blink.
    assert!(
        Settings::from_json(r#"{"menuBarTimer": false}"#)
            .unwrap()
            .menu_bar_icon
    );
    let s = Settings {
        menu_bar_icon: false,
        ..Settings::default()
    };
    let json = s.to_json();
    assert!(json.contains("\"menuBarIcon\": false"));
    assert_eq!(Settings::from_json(&json).unwrap(), s);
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
        &Event::BreakEnded {
            kind: BreakKind::Long,
            outcome: Outcome::WorkedThrough,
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
            breaks_worked_through: 1,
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
fn stats_saved_before_worked_through_breaks_were_counted_still_load() {
    let json = r#"{"days":{"2026-11-30":{"blinkNudges":4,"breaksCompleted":3,"breaksSkipped":1,"breaksSnoozed":0,"activeMs":60000}}}"#;
    let stats: Stats = serde_json::from_str(json).unwrap();
    assert_eq!(
        stats.day("2026-11-30"),
        DayStats {
            blink_nudges: 4,
            breaks_completed: 3,
            breaks_worked_through: 0,
            breaks_skipped: 1,
            breaks_snoozed: 0,
            active_ms: 60_000,
        }
    );
}

#[test]
fn stats_know_their_oldest_day() {
    let mut stats = Stats::default();
    assert_eq!(stats.first_day(), None);
    stats.add_active("2026-11-30", 1);
    stats.add_active("2026-10-02", 1);
    assert_eq!(stats.first_day(), Some("2026-10-02"));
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
