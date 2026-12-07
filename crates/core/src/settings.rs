//! User settings: defaults, validation for user input, and lenient loading from disk.

use crate::hours::{MINUTES_PER_DAY, WorkHours};
use crate::shortcuts::Shortcuts;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fmt;
use ts_rs::TS;

/// Bumped when the settings format changes incompatibly; older files are migrated on load
/// (`migrate`). Version 2 replaced the two fullscreen switches with [`FullscreenReminders`].
pub const SETTINGS_VERSION: u32 = 2;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub version: u32,
    /// How the reminders look everywhere: in full (the default), or always as their minimal
    /// forms. An advanced setting: what happens over a fullscreen app is
    /// [`SmartPause::fullscreen`].
    pub style: ReminderStyle,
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
    /// Play a soft chime when a break has run its full length: eyes are off the screen then.
    pub break_end_sound: bool,
    /// Which sound plays when a break ends.
    pub break_end_chime: BreakChime,
    pub smart_pause: SmartPause,
    /// The days and hours in which reminders come by themselves; off by default.
    pub work_hours: WorkHours,
    pub launch_at_login: bool,
    /// Global keyboard shortcuts; each works in any app.
    pub shortcuts: Shortcuts,
    /// Check for updates in the background and download them, ready to install on a restart.
    pub auto_update: bool,
    /// Show Blink's icon in the menu bar (macOS) or the notification area (Windows). Without it
    /// Blink runs unseen: opening the app again shows the settings window, and the shortcuts
    /// keep working.
    pub menu_bar_icon: bool,
    /// macOS: show the time to the next break next to the menu bar icon. Without it the icon
    /// alone is shown, and it closes its eye while Blink is paused.
    pub menu_bar_timer: bool,
}

/// Which sound plays when a break runs its full length.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "camelCase")]
pub enum BreakChime {
    /// Light thumb-piano pluck (`A4 → C♯5 → E5`).
    #[default]
    Kalimba,
    /// Warm rosewood marimba rising fifth (`G4 → D5`).
    Marimba,
    /// Soft felt-muted upright piano open chord (`F4 → C5 → G5`).
    FeltPiano,
    /// Soft two-note Web Audio sine chime (`E5 → A5`).
    Modern,
}

/// How a reminder is shown.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "camelCase")]
pub enum ReminderStyle {
    /// Light over the whole screen; a break closes the screen after a warning.
    #[default]
    Full,
    /// Only a hairline of light on the screen edges. Nothing is covered and nothing takes a
    /// click, so a break needs no warning.
    Minimal,
}

/// Whether reminders play while a fullscreen app (a film, a game, slides) is in front.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "camelCase")]
pub enum FullscreenReminders {
    /// They wait until the app is no longer fullscreen.
    Never,
    /// They play on time in their minimal form, which covers and stops nothing.
    #[default]
    Minimal,
    /// They play as they do anywhere else.
    Always,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(rename_all = "camelCase")]
pub struct ReminderSettings {
    pub enabled: bool,
    /// Seconds of active use between reminders.
    pub interval_secs: u32,
    /// How long the reminder or break lasts, in seconds.
    pub duration_secs: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct SmartPause {
    /// Stop the timers while the user is away from the keyboard and mouse.
    pub idle_enabled: bool,
    /// Seconds without input after which the user counts as away.
    pub idle_threshold_secs: u32,
    /// What reminders do while a fullscreen app (video, game, presentation) is in front.
    pub fullscreen: FullscreenReminders,
    /// Hold reminders while the microphone is in use (calls, meetings).
    pub calls_enabled: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            version: SETTINGS_VERSION,
            style: ReminderStyle::Full,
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
            break_end_sound: true,
            break_end_chime: BreakChime::default(),
            smart_pause: SmartPause::default(),
            work_hours: WorkHours::default(),
            launch_at_login: false,
            shortcuts: Shortcuts::default(),
            auto_update: true,
            menu_bar_icon: true,
            menu_bar_timer: true,
        }
    }
}

impl Default for SmartPause {
    fn default() -> Self {
        Self {
            idle_enabled: true,
            idle_threshold_secs: 2 * 60,
            fullscreen: FullscreenReminders::default(),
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
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
pub struct SettingsError {
    /// The camelCase path of the field, such as `shortBreak.intervalSecs`, or the group
    /// (`shortBreak`) when the problem involves several of its fields.
    pub field: &'static str,
    /// The rest of a sentence that starts with the field's name: "must be between 30 s and 24 h".
    pub message: String,
}

/// A whole number of hours, minutes or seconds, whichever reads best: `24 h`, `2 min`, `30 s`.
fn human(secs: u32) -> String {
    if secs >= 2 * 3600 && secs.is_multiple_of(3600) {
        format!("{} h", secs / 3600)
    } else if secs >= 60 && secs.is_multiple_of(60) {
        format!("{} min", secs / 60)
    } else {
        format!("{secs} s")
    }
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
                    message: format!(
                        "must be between {} and {}",
                        human(*range.start()),
                        human(*range.end())
                    ),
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
        let hours = &self.work_hours;
        for (field, minute) in [
            ("workHours.startMinute", hours.start_minute),
            ("workHours.endMinute", hours.end_minute),
        ] {
            if minute >= MINUTES_PER_DAY {
                errors.push(SettingsError {
                    field,
                    message: "must be between 00:00 and 23:59".into(),
                });
            }
        }
        if hours.start_minute == hours.end_minute {
            errors.push(SettingsError {
                field: "workHours",
                message: "must end at another time than they start".into(),
            });
        }
        if hours.days.is_empty() {
            errors.push(SettingsError {
                field: "workHours.days",
                message: "must include at least one day".into(),
            });
        }
        for (field, message) in self.shortcuts.problems() {
            errors.push(SettingsError { field, message });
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
        self.shortcuts = self.shortcuts.sanitized();
        self.work_hours = self.work_hours.sanitized();
        self
    }

    /// Parses a settings file, keeping every value it can: missing or unknown fields and values
    /// of the wrong type fall back to their defaults one by one, out-of-range values are clamped
    /// and unusable shortcuts are dropped. So files written by older or newer versions of the app
    /// load without losing the rest of the user's choices. Fails only when the file isn't JSON at
    /// all.
    pub fn from_json(json: &str) -> Result<Self, serde_json::Error> {
        let mut saved: Value = serde_json::from_str(json)?;
        migrate(&mut saved);
        let mut merged = serde_json::to_value(Settings::default()).expect("settings serialize");
        let mut leaves = Vec::new();
        leaf_pointers(&merged, String::new(), &mut leaves);
        for pointer in leaves {
            let (Some(value), Some(slot)) = (saved.pointer(&pointer), merged.pointer_mut(&pointer))
            else {
                continue;
            };
            let default = std::mem::replace(slot, value.clone());
            // Keep the saved value only if the settings still parse with it.
            if serde_json::from_value::<Settings>(merged.clone()).is_err()
                && let Some(slot) = merged.pointer_mut(&pointer)
            {
                *slot = default;
            }
        }
        Ok(serde_json::from_value::<Settings>(merged)
            .unwrap_or_default()
            .sanitized())
    }

    pub fn to_json(&self) -> String {
        serde_json::to_string_pretty(self).expect("settings serialize")
    }
}

/// Rewrites what older versions saved into today's fields, before the values are read.
fn migrate(saved: &mut Value) {
    if saved.get("breakEndChime").and_then(Value::as_str) == Some("classic")
        && let Some(obj) = saved.as_object_mut()
    {
        obj.insert("breakEndChime".into(), Value::String("modern".into()));
    }
    // Version 1 had two switches: `fullscreenEnabled` (treat fullscreen apps specially) and
    // `fullscreenMinimal` (minimal reminders there instead of none).
    let Some(smart) = saved.get_mut("smartPause").and_then(Value::as_object_mut) else {
        return;
    };
    if smart.contains_key("fullscreen") {
        return;
    }
    let enabled = smart.get("fullscreenEnabled").and_then(Value::as_bool);
    let minimal = smart.get("fullscreenMinimal").and_then(Value::as_bool);
    if enabled.is_none() && minimal.is_none() {
        return;
    }
    // Holding reminders was what version 1 did unless told otherwise, so finding it in a file
    // says nothing about what the user wanted: it becomes today's default like any other
    // untouched setting. The two things a user had to choose are kept.
    let choice = match (enabled.unwrap_or(true), minimal.unwrap_or(false)) {
        (false, _) => FullscreenReminders::Always,
        (true, true) => FullscreenReminders::Minimal,
        (true, false) => FullscreenReminders::default(),
    };
    smart.insert(
        "fullscreen".into(),
        serde_json::to_value(choice).expect("the choice serializes"),
    );
}

/// JSON pointers (`/blink/enabled`) to every non-object value in `value`.
fn leaf_pointers(value: &Value, prefix: String, out: &mut Vec<String>) {
    match value {
        Value::Object(map) => {
            for (key, child) in map {
                let key = key.replace('~', "~0").replace('/', "~1");
                leaf_pointers(child, format!("{prefix}/{key}"), out);
            }
        }
        _ => out.push(prefix),
    }
}
