#![allow(clippy::field_reassign_with_default)] // tests tweak a few fields of the defaults

use blink_core::{
    Accelerator, AcceleratorError, BreakKind, CommandError, Event, Outcome, ReminderStyle,
    Scheduler, Settings, ShortcutAction, Shortcuts, Signals, State,
};

fn canonical(text: &str) -> String {
    Accelerator::parse(text)
        .unwrap_or_else(|err| panic!("{text}: {err}"))
        .to_string()
}

#[test]
fn accelerators_are_written_in_one_canonical_form() {
    assert_eq!(canonical("CmdOrCtrl+Alt+Shift+B"), "CmdOrCtrl+Alt+Shift+B");
    // Aliases, case, spaces and modifier order don't matter.
    assert_eq!(
        canonical(" shift + option + commandorcontrol + b "),
        "CmdOrCtrl+Alt+Shift+B"
    );
    assert_eq!(canonical("Cmd+Control+7"), "Ctrl+Super+7");
    assert_eq!(canonical("Alt+Alt+ArrowUp"), "Alt+Up");
    assert_eq!(canonical("ctrl+esc"), "Ctrl+Escape");
    assert_eq!(canonical("Ctrl+pagedown"), "Ctrl+PageDown");
    // Function keys work alone or with Shift; other keys would take over normal typing.
    assert_eq!(canonical("F9"), "F9");
    assert_eq!(canonical("Shift+f24"), "Shift+F24");
}

#[test]
fn unusable_accelerators_say_why() {
    let err = |text: &str| Accelerator::parse(text).unwrap_err();
    assert_eq!(err(""), AcceleratorError::Empty);
    assert_eq!(err("B"), AcceleratorError::NeedsModifier);
    assert_eq!(err("Shift+B"), AcceleratorError::NeedsModifier);
    assert_eq!(err("Ctrl+Shift"), AcceleratorError::NeedsOneKey);
    assert_eq!(err("Ctrl+A+B"), AcceleratorError::NeedsOneKey);
    assert_eq!(err("Ctrl++"), AcceleratorError::NeedsOneKey);
    assert_eq!(err("Ctrl+F25"), AcceleratorError::UnknownKey("F25".into()));
    assert_eq!(err("Ctrl+F05"), AcceleratorError::UnknownKey("F05".into()));
    assert_eq!(err("Ctrl+F+5"), AcceleratorError::NeedsOneKey);
    assert_eq!(err("Ctrl+é"), AcceleratorError::UnknownKey("é".into()));
    assert_eq!(
        err("B").to_string(),
        "needs Ctrl, Alt or Cmd as well (only function keys work on their own)"
    );
}

#[test]
fn default_shortcuts_are_valid_and_distinct() {
    let shortcuts = Shortcuts::default();
    assert!(shortcuts.problems().is_empty());
    assert_eq!(shortcuts.bindings().len(), ShortcutAction::ALL.len());
    assert_eq!(shortcuts.sanitized(), shortcuts);
}

#[test]
fn settings_validation_names_bad_and_repeated_shortcuts() {
    let mut s = Settings::default();
    s.shortcuts.take_break = Some("Ctrl+Alt+K".into());
    s.shortcuts.toggle_pause = Some("alt+ctrl+k".into());
    s.shortcuts.skip_break = Some("K".into());
    s.shortcuts.snooze_break = None;
    let errors = s.validate().unwrap_err();
    let fields: Vec<_> = errors
        .iter()
        .map(|e| (e.field, e.message.as_str()))
        .collect();
    assert_eq!(
        fields,
        [
            (
                "shortcuts.togglePause",
                "is already used for taking a break"
            ),
            (
                "shortcuts.skipBreak",
                "needs Ctrl, Alt or Cmd as well (only function keys work on their own)"
            ),
        ]
    );
}

#[test]
fn saving_and_loading_keep_cleared_shortcuts_and_drop_bad_ones() {
    let mut s = Settings::default();
    s.shortcuts.take_break = Some("alt+ctrl+k".into());
    s.shortcuts.toggle_pause = None;
    s.shortcuts.skip_break = Some("   ".into());
    let s = s.sanitized();
    assert_eq!(s.shortcuts.take_break.as_deref(), Some("Ctrl+Alt+K"));
    assert_eq!(s.shortcuts.toggle_pause, None);
    assert_eq!(s.shortcuts.skip_break, None);
    // A cleared shortcut stays cleared after a restart.
    assert_eq!(Settings::from_json(&s.to_json()).unwrap(), s);

    // A hand-edited file: an unreadable shortcut and a repeat are dropped, the rest kept.
    let loaded = Settings::from_json(
        r#"{"shortcuts": {"takeBreak": "Ctrl+Alt+Nope", "togglePause": "Ctrl+Alt+P",
            "skipBreak": "ctrl+alt+p", "snoozeBreak": 7}}"#,
    )
    .unwrap();
    assert_eq!(loaded.shortcuts.take_break, None);
    assert_eq!(loaded.shortcuts.toggle_pause.as_deref(), Some("Ctrl+Alt+P"));
    assert_eq!(loaded.shortcuts.skip_break, None);
    assert_eq!(
        loaded.shortcuts.snooze_break,
        Shortcuts::default().snooze_break,
        "a value of the wrong type falls back to the default"
    );
    assert_eq!(loaded.validate(), Ok(()));

    // Files from before shortcuts existed get the defaults, and updates are on.
    let old = Settings::from_json(r#"{"strictMode": true}"#).unwrap();
    assert_eq!(old.shortcuts, Shortcuts::default());
    assert!(old.auto_update);
}

fn scheduler() -> Scheduler {
    let mut s = Settings::default();
    s.pre_break_warning_secs = 10;
    let mut scheduler = Scheduler::new(s);
    scheduler.tick(0, Signals::default());
    scheduler
}

#[test]
fn take_break_starts_an_eye_break_or_the_announced_one() {
    let mut s = scheduler();
    let events = ShortcutAction::TakeBreak.run(&mut s, 1000).unwrap();
    assert!(matches!(
        events[..],
        [Event::BreakStarted {
            kind: BreakKind::Short,
            ..
        }]
    ));
    assert_eq!(
        ShortcutAction::TakeBreak.run(&mut s, 2000),
        Err(CommandError::AlreadyOnBreak)
    );

    // During a long break's warning, the shortcut starts that long break.
    let mut settings = Settings::default();
    settings.short_break.enabled = false;
    let mut s = Scheduler::new(settings);
    let mut now = 0;
    let warned = loop {
        now += 500;
        let out = s.tick(now, Signals::default());
        if let Some(Event::WarningStarted { kind, .. }) = out.events.last() {
            break *kind;
        }
        assert!(now < 2 * 3_600_000, "no warning came");
    };
    assert_eq!(warned, BreakKind::Long);
    let events = ShortcutAction::TakeBreak.run(&mut s, now + 1).unwrap();
    assert_eq!(
        events[0],
        Event::WarningEnded {
            kind: warned,
            outcome: Outcome::Started
        }
    );
    assert!(matches!(events[1], Event::BreakStarted { kind, .. } if kind == warned));

    // During a running minimal long break, the TakeBreak shortcut replaces it with a short break,
    // not another long break.
    let mut settings = Settings::default();
    settings.style = ReminderStyle::Minimal;
    let mut s = Scheduler::new(settings);
    s.tick(0, Signals::default());
    s.take_break(BreakKind::Long, 1000).unwrap();
    let events = ShortcutAction::TakeBreak.run(&mut s, 2000).unwrap();
    assert_eq!(
        events[0],
        Event::BreakEnded {
            kind: BreakKind::Long,
            outcome: Outcome::Cancelled
        }
    );
    assert!(matches!(
        events[1],
        Event::BreakStarted {
            kind: BreakKind::Short,
            ..
        }
    ));
}

#[test]
fn toggle_pause_pauses_until_resumed_then_resumes() {
    let mut s = scheduler();
    let events = ShortcutAction::TogglePause.run(&mut s, 1000).unwrap();
    assert_eq!(events, [Event::Paused { until: None }]);
    assert_eq!(s.status().state, State::Paused);
    let events = ShortcutAction::TogglePause.run(&mut s, 2000).unwrap();
    assert_eq!(events, [Event::Resumed]);
    assert_ne!(s.status().state, State::Paused);
}

#[test]
fn skip_and_snooze_need_something_showing_and_respect_strict_mode() {
    let mut s = scheduler();
    for action in [ShortcutAction::SkipBreak, ShortcutAction::SnoozeBreak] {
        assert_eq!(action.run(&mut s, 1000), Err(CommandError::NothingToEnd));
    }

    let mut strict = Settings::default();
    strict.strict_mode = true;
    let mut s = Scheduler::new(strict);
    s.tick(0, Signals::default());
    s.take_break(BreakKind::Short, 1000).unwrap();
    for action in [
        ShortcutAction::SkipBreak,
        ShortcutAction::SnoozeBreak,
        ShortcutAction::TogglePause,
    ] {
        assert_eq!(action.run(&mut s, 2000), Err(CommandError::Strict));
    }

    let mut s = scheduler();
    s.take_break(BreakKind::Short, 1000).unwrap();
    let events = ShortcutAction::SkipBreak.run(&mut s, 2000).unwrap();
    assert_eq!(
        events,
        [Event::BreakEnded {
            kind: BreakKind::Short,
            outcome: Outcome::Skipped
        }]
    );
}
