use blink_core::{
    BreakChime, BreakKind, DayStats, DesktopApp, Event, Outcome, RemindPolicy, ReminderStyle,
    Settings, Stats, open_excluded,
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
    assert_eq!(defaults.smart_pause.fullscreen, RemindPolicy::Minimal);
    // A file that says nothing about either gets the defaults.
    let bare = Settings::from_json(r#"{"strictMode": true}"#).unwrap();
    assert_eq!(bare.style, ReminderStyle::Full);
    assert_eq!(bare.smart_pause.fullscreen, RemindPolicy::Minimal);
    let new = Settings::from_json(r#"{"style": "minimal", "smartPause": {"fullscreen": "never"}}"#)
        .unwrap();
    assert_eq!(new.style, ReminderStyle::Minimal);
    assert_eq!(new.smart_pause.fullscreen, RemindPolicy::Never);
    // A choice this version doesn't know falls back without losing the rest.
    let odd = Settings::from_json(
        r#"{"style": "tiny", "strictMode": true, "smartPause": {"fullscreen": "sometimes", "callsEnabled": false}}"#,
    )
    .unwrap();
    assert_eq!(odd.style, ReminderStyle::Full);
    assert_eq!(odd.smart_pause.fullscreen, RemindPolicy::Minimal);
    assert!(odd.strict_mode);
    assert_eq!(odd.smart_pause.calls, RemindPolicy::Always);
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
        RemindPolicy::Minimal
    );
    assert_eq!(
        load(r#"{"fullscreenEnabled": true, "fullscreenMinimal": true}"#),
        RemindPolicy::Minimal
    );
    assert_eq!(
        load(r#"{"fullscreenEnabled": false, "fullscreenMinimal": false}"#),
        RemindPolicy::Always
    );
    // The second switch did nothing while the first was off.
    assert_eq!(
        load(r#"{"fullscreenEnabled": false, "fullscreenMinimal": true}"#),
        RemindPolicy::Always
    );
    // A file from before the second switch existed.
    assert_eq!(
        load(r#"{"fullscreenEnabled": true}"#),
        RemindPolicy::Minimal
    );
    assert_eq!(
        load(r#"{"fullscreenEnabled": false}"#),
        RemindPolicy::Always
    );
    // The new field wins over leftovers of the old ones, and the rest of the group is kept.
    let mixed = Settings::from_json(
        r#"{"smartPause": {"fullscreen": "always", "fullscreenEnabled": true, "idleEnabled": false}}"#,
    )
    .unwrap();
    assert_eq!(mixed.smart_pause.fullscreen, RemindPolicy::Always);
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
fn the_switch_for_calls_of_version_2_becomes_the_choice() {
    let load = |smart: &str| {
        Settings::from_json(&format!(r#"{{"version": 2, "smartPause": {smart}}}"#))
            .unwrap()
            .smart_pause
    };
    // Holding was the default nobody had to choose: it becomes today's. Off was a choice.
    let on = load(r#"{"fullscreen": "never", "callsEnabled": true}"#);
    assert_eq!(on.calls, RemindPolicy::Minimal);
    assert_eq!(on.fullscreen, RemindPolicy::Never);
    let off = load(r#"{"fullscreen": "minimal", "callsEnabled": false}"#);
    assert_eq!(off.calls, RemindPolicy::Always);
    // Both generations of switches in one file, and a file without any.
    let old = load(r#"{"fullscreenEnabled": false, "callsEnabled": false}"#);
    assert_eq!(
        (old.fullscreen, old.calls),
        (RemindPolicy::Always, RemindPolicy::Always)
    );
    assert_eq!(load("{}").calls, RemindPolicy::Minimal);
    // The new field wins over a leftover of the old one, and only it is saved.
    let new = Settings::from_json(r#"{"smartPause": {"calls": "never", "callsEnabled": false}}"#)
        .unwrap();
    assert_eq!(new.smart_pause.calls, RemindPolicy::Never);
    let saved = new.to_json();
    assert!(saved.contains(r#""calls": "never""#));
    assert!(!saved.contains("callsEnabled"));
}

#[test]
fn a_break_snoozed_twice_is_minimised_by_default_and_the_choice_is_kept() {
    assert!(Settings::default().minimise_on_second_snooze);
    // Files from before the setting get the default.
    assert!(
        Settings::from_json(r#"{"snoozeSecs": 120}"#)
            .unwrap()
            .minimise_on_second_snooze
    );
    let off = Settings {
        minimise_on_second_snooze: false,
        ..Settings::default()
    };
    let json = off.to_json();
    assert!(json.contains("\"minimiseOnSecondSnooze\": false"), "{json}");
    assert_eq!(Settings::from_json(&json).unwrap(), off);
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
fn power_saving_is_off_unless_turned_on() {
    assert!(!Settings::default().power_saving);
    // Files from before the setting existed keep every frame.
    assert!(
        !Settings::from_json(r#"{"strictMode": true}"#)
            .unwrap()
            .power_saving
    );
    let s = Settings {
        power_saving: true,
        ..Settings::default()
    };
    let json = s.to_json();
    assert!(json.contains("\"powerSaving\": true"));
    assert_eq!(Settings::from_json(&json).unwrap(), s);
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

fn app(id: &str, name: &str) -> DesktopApp {
    DesktopApp {
        id: id.into(),
        name: name.into(),
    }
}

#[test]
fn no_app_is_excluded_unless_the_user_names_one() {
    assert!(Settings::default().excluded_apps.is_empty());
    // A file from before there were excluded apps.
    let s = Settings::from_json(r#"{"strictMode": true}"#).unwrap();
    assert!(s.excluded_apps.is_empty());
}

#[test]
fn excluded_apps_are_saved_with_their_id_and_name() {
    let s = Settings {
        excluded_apps: vec![
            app("com.apple.iWork.Keynote", "Keynote"),
            app("vlc.exe", "VLC media player"),
        ],
        ..Settings::default()
    };
    assert_eq!(s.validate(), Ok(()));
    let json = s.to_json();
    assert!(json.contains("\"excludedApps\""));
    assert!(json.contains("\"id\": \"com.apple.iWork.Keynote\""));
    assert!(json.contains("\"name\": \"Keynote\""));
    assert_eq!(Settings::from_json(&json).unwrap(), s);
}

#[test]
fn excluded_apps_from_a_file_are_tidied() {
    // Written by hand: an app twice (in another case), one without a name, one without an id,
    // and spaces around.
    let s = Settings::from_json(
        r#"{"excludedApps": [
            {"id": " zoom.exe ", "name": " Zoom "},
            {"id": "ZOOM.EXE", "name": "Zoom again"},
            {"id": "us.zoom.xos"},
            {"name": "Nameless"},
            {"id": "   ", "name": "Blank"}
        ]}"#,
    )
    .unwrap();
    assert_eq!(
        s.excluded_apps,
        [app("zoom.exe", "Zoom"), app("us.zoom.xos", "us.zoom.xos")]
    );
    assert_eq!(s.validate(), Ok(()));
    // Something that is no list of apps is dropped; the rest of the file is kept.
    let s = Settings::from_json(r#"{"excludedApps": ["zoom.exe"], "strictMode": true}"#).unwrap();
    assert!(s.excluded_apps.is_empty());
    assert!(s.strict_mode);
}

#[test]
fn excluded_apps_the_app_cant_use_are_refused() {
    let mut s = Settings {
        excluded_apps: vec![app("", "Nothing")],
        ..Settings::default()
    };
    let errors = s.validate().unwrap_err();
    assert_eq!(errors.len(), 1);
    assert_eq!(errors[0].field, "excludedApps");

    s.excluded_apps = (0..51)
        .map(|n| app(&format!("app{n}.exe"), "App"))
        .collect();
    let errors = s.validate().unwrap_err();
    assert_eq!(errors[0].field, "excludedApps");
    assert_eq!(errors[0].message, "can hold 50 apps at most");
    assert_eq!(s.sanitized().excluded_apps.len(), 50);
}

#[test]
fn an_excluded_app_is_open_when_its_id_is_among_the_open_apps() {
    let excluded = [app("vlc.exe", "VLC"), app("com.apple.Keynote", "Keynote")];
    let open = |ids: &[&str]| {
        let ids: Vec<String> = ids.iter().map(|id| id.to_string()).collect();
        open_excluded(&excluded, &ids).map(|a| a.name.clone())
    };
    assert_eq!(open(&[]), None);
    assert_eq!(open(&["chrome.exe", "Code.exe"]), None);
    assert_eq!(open(&["chrome.exe", "vlc.exe"]), Some("VLC".into()));
    // Windows and macOS take upper and lower case as the same file or bundle.
    assert_eq!(open(&["VLC.EXE"]), Some("VLC".into()));
    assert_eq!(open(&["com.apple.keynote"]), Some("Keynote".into()));
    // Part of a name is another app.
    assert_eq!(open(&["vlc.exe.bak", "notvlc.exe"]), None);
    // Several open: the first in the user's list is the one named.
    assert_eq!(open(&["com.apple.Keynote", "vlc.exe"]), Some("VLC".into()));
    assert_eq!(open_excluded(&[], &["vlc.exe".to_string()]), None);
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
fn stats_retract_carries_remainder_across_midnight_and_calendar_boundaries() {
    // Ordinary midnight crossing: 20 s counted today, 40 s counted yesterday.
    let mut stats = Stats::default();
    stats.add_active("2026-11-30", 5 * 60_000);
    stats.add_active("2026-12-01", 20_000);
    stats.retract_active("2026-12-01", 60_000);
    assert_eq!(stats.day("2026-12-01").active_ms, 0);
    assert_eq!(stats.day("2026-11-30").active_ms, 5 * 60_000 - 40_000);

    // Leap day boundary (2024-03-01 -> 2024-02-29) and non-leap (2026-03-01 -> 2026-02-28).
    let mut stats = Stats::default();
    stats.add_active("2024-02-29", 10_000);
    stats.retract_active("2024-03-01", 4_000);
    assert_eq!(stats.day("2024-02-29").active_ms, 6_000);
    assert!(!stats.days.contains_key("2024-03-01"));

    let mut stats = Stats::default();
    stats.add_active("2026-02-28", 10_000);
    stats.retract_active("2026-03-01", 4_000);
    assert_eq!(stats.day("2026-02-28").active_ms, 6_000);

    // Year boundary (2026-01-01 -> 2025-12-31).
    let mut stats = Stats::default();
    stats.add_active("2025-12-31", 10_000);
    stats.add_active("2026-01-01", 1_000);
    stats.retract_active("2026-01-01", 6_000);
    assert_eq!(stats.day("2026-01-01").active_ms, 0);
    assert_eq!(stats.day("2025-12-31").active_ms, 5_000);
}

#[test]
fn stats_record_does_not_create_empty_days_for_non_counting_events() {
    let mut stats = Stats::default();
    let day = "2026-12-01";
    for event in [
        Event::Paused { until: None },
        Event::Resumed,
        Event::WarningStarted {
            kind: BreakKind::Short,
            started_at: 0,
            ends_at: 10,
        },
        Event::WarningEnded {
            kind: BreakKind::Short,
            outcome: Outcome::Started,
        },
        Event::BreakStarted {
            kind: BreakKind::Short,
            started_at: 10,
            ends_at: 30,
            strict: false,
            minimal: false,
        },
        Event::BreakEnded {
            kind: BreakKind::Short,
            outcome: Outcome::Cancelled,
        },
    ] {
        stats.record(day, &event);
    }
    assert!(!stats.days.contains_key(day));
    assert_eq!(stats.first_day(), None);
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
