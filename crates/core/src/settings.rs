//! User settings: defaults, validation for user input, and lenient loading from disk.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::fmt;

/// Bumped when the settings format changes incompatibly; older files are migrated on load.
pub const SETTINGS_VERSION: u32 = 1;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub version: u32,
    /// Short, click-through nudges to blink.
    pub blink: ReminderSettings,
    /// Eye breaks (20-20-20 rule by default).
    pub short_break: ReminderSettings,
    /// Longer breaks to get up and move.
    pub long_break: ReminderSettings,
    /// Seconds of warning before a break starts (0 starts breaks without warning).
    pub pre_break_warning_secs: u32,
    /// How long "Snooze" postpones a break.
    pub snooze_secs: u32,
    /// Strict mode removes Skip, Snooze and Pause while a break is running.
    pub strict_mode: bool,
    pub smart_pause: SmartPause,
    pub launch_at_login: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReminderSettings {
    pub enabled: bool,
    /// Seconds of active use between reminders.
    pub interval_secs: u32,
    /// How long the reminder or break lasts, in seconds.
    pub duration_secs: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(default, rename_all = "camelCase")]
pub struct SmartPause {
    /// Stop the timers while the user is away from the keyboard and mouse.
    pub idle_enabled: bool,
    /// Seconds without input after which the user counts as away.
    pub idle_threshold_secs: u32,
    /// Hold reminders while a fullscreen app (video, game, presentation) is in front.
    pub fullscreen_enabled: bool,
    /// Hold reminders while the microphone is in use (calls, meetings).
    pub calls_enabled: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            version: SETTINGS_VERSION,
            blink: ReminderSettings {
                enabled: true,
                interval_secs: 5 * 60,
                duration_secs: 3,
            },
            short_break: ReminderSettings {
                enabled: true,
                interval_secs: 20 * 60,
                duration_secs: 20,
            },
            long_break: ReminderSettings {
                enabled: true,
                interval_secs: 60 * 60,
                duration_secs: 5 * 60,
            },
            pre_break_warning_secs: 10,
            snooze_secs: 5 * 60,
            strict_mode: false,
            smart_pause: SmartPause::default(),
            launch_at_login: false,
        }
    }
}

impl Default for SmartPause {
    fn default() -> Self {
        Self {
            idle_enabled: true,
            idle_threshold_secs: 2 * 60,
            fullscreen_enabled: true,
            calls_enabled: true,
        }
    }
}

/// Allowed ranges, shared by [`Settings::validate`] and [`Settings::sanitized`].
mod limits {
    use std::ops::RangeInclusive;
    pub const INTERVAL: RangeInclusive<u32> = 30..=24 * 60 * 60;
    pub const BLINK_DURATION: RangeInclusive<u32> = 1..=30;
    pub const BREAK_DURATION: RangeInclusive<u32> = 5..=60 * 60;
    pub const WARNING: RangeInclusive<u32> = 0..=120;
    pub const SNOOZE: RangeInclusive<u32> = 30..=2 * 60 * 60;
    pub const IDLE_THRESHOLD: RangeInclusive<u32> = 15..=60 * 60;
}

/// One invalid field, with a message fit to show in the settings window.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SettingsError {
    pub field: &'static str,
    pub message: String,
}

impl fmt::Display for SettingsError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.field, self.message)
    }
}

impl Settings {
    /// Strict check for settings coming from the user. Returns every problem, not just the first.
    pub fn validate(&self) -> Result<(), Vec<SettingsError>> {
        let mut errors = Vec::new();
        let mut check = |field: &'static str, value: u32, range: std::ops::RangeInclusive<u32>| {
            if !range.contains(&value) {
                errors.push(SettingsError {
                    field,
                    message: format!("must be between {} and {}", range.start(), range.end()),
                });
            }
        };
        check(
            "blink.intervalSecs",
            self.blink.interval_secs,
            limits::INTERVAL,
        );
        check(
            "blink.durationSecs",
            self.blink.duration_secs,
            limits::BLINK_DURATION,
        );
        check(
            "shortBreak.intervalSecs",
            self.short_break.interval_secs,
            limits::INTERVAL,
        );
        check(
            "shortBreak.durationSecs",
            self.short_break.duration_secs,
            limits::BREAK_DURATION,
        );
        check(
            "longBreak.intervalSecs",
            self.long_break.interval_secs,
            limits::INTERVAL,
        );
        check(
            "longBreak.durationSecs",
            self.long_break.duration_secs,
            limits::BREAK_DURATION,
        );
        check(
            "preBreakWarningSecs",
            self.pre_break_warning_secs,
            limits::WARNING,
        );
        check("snoozeSecs", self.snooze_secs, limits::SNOOZE);
        check(
            "smartPause.idleThresholdSecs",
            self.smart_pause.idle_threshold_secs,
            limits::IDLE_THRESHOLD,
        );

        for (field, reminder) in [
            ("blink", &self.blink),
            ("shortBreak", &self.short_break),
            ("longBreak", &self.long_break),
        ] {
            if reminder.duration_secs >= reminder.interval_secs {
                errors.push(SettingsError {
                    field,
                    message: "duration must be shorter than the interval".into(),
                });
            }
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors)
        }
    }

    /// Lenient fix-up for settings read from disk: clamps every value into range so a hand-edited
    /// or outdated file never stops the app from starting.
    pub fn sanitized(mut self) -> Self {
        fn clamp(value: &mut u32, range: std::ops::RangeInclusive<u32>) {
            *value = (*value).clamp(*range.start(), *range.end());
        }
        fn fix(reminder: &mut ReminderSettings, duration: std::ops::RangeInclusive<u32>) {
            clamp(&mut reminder.interval_secs, limits::INTERVAL);
            clamp(&mut reminder.duration_secs, duration.clone());
            if reminder.duration_secs >= reminder.interval_secs {
                reminder.duration_secs = (reminder.interval_secs / 2).max(*duration.start());
            }
        }
        self.version = SETTINGS_VERSION;
        fix(&mut self.blink, limits::BLINK_DURATION);
        fix(&mut self.short_break, limits::BREAK_DURATION);
        fix(&mut self.long_break, limits::BREAK_DURATION);
        clamp(&mut self.pre_break_warning_secs, limits::WARNING);
        clamp(&mut self.snooze_secs, limits::SNOOZE);
        clamp(
            &mut self.smart_pause.idle_threshold_secs,
            limits::IDLE_THRESHOLD,
        );
        self
    }

    /// Parses a settings file. Missing fields take their defaults; out-of-range values are clamped.
    pub fn from_json(json: &str) -> Result<Self, serde_json::Error> {
        serde_json::from_str::<Settings>(json).map(Settings::sanitized)
    }

    pub fn to_json(&self) -> String {
        serde_json::to_string_pretty(self).expect("settings serialize")
    }
}
