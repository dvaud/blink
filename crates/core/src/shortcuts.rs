//! Global keyboard shortcuts: which actions have one, the accelerator format, and what each
//! action does to the scheduler.
//!
//! Accelerators are strings such as `CmdOrCtrl+Alt+Shift+B`, the format the shell's shortcut
//! plugin registers. [`Accelerator::parse`] accepts the usual aliases (`Cmd`, `Option`,
//! `Control`, lower case) and [`Accelerator`]'s `Display` writes the canonical form the
//! settings window produces, so equal shortcuts compare equal.

use crate::scheduler::{BreakKind, CommandError, Event, Millis, PhaseKind, Scheduler, State};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::fmt;
use ts_rs::TS;

/// The shortcut for each action, or `None` for no shortcut.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema, TS)]
#[serde(default, rename_all = "camelCase")]
pub struct Shortcuts {
    /// Start an eye break now, or the break a warning announces.
    pub take_break: Option<String>,
    /// Pause until resumed; resume when paused.
    pub toggle_pause: Option<String>,
    /// Skip the warning or break that is showing.
    pub skip_break: Option<String>,
    /// Snooze the warning or break that is showing.
    pub snooze_break: Option<String>,
}

impl Default for Shortcuts {
    /// Three modifiers, so they don't collide with the shortcuts of other apps.
    fn default() -> Self {
        let key = |k: &str| Some(format!("CmdOrCtrl+Alt+Shift+{k}"));
        Self {
            take_break: key("B"),
            toggle_pause: key("P"),
            skip_break: key("S"),
            snooze_break: key("N"),
        }
    }
}

/// Something a global shortcut does.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ShortcutAction {
    TakeBreak,
    TogglePause,
    SkipBreak,
    SnoozeBreak,
}

impl ShortcutAction {
    pub const ALL: [ShortcutAction; 4] = [
        ShortcutAction::TakeBreak,
        ShortcutAction::TogglePause,
        ShortcutAction::SkipBreak,
        ShortcutAction::SnoozeBreak,
    ];

    /// The settings field, as named in [`crate::SettingsError::field`].
    pub fn field(self) -> &'static str {
        match self {
            ShortcutAction::TakeBreak => "shortcuts.takeBreak",
            ShortcutAction::TogglePause => "shortcuts.togglePause",
            ShortcutAction::SkipBreak => "shortcuts.skipBreak",
            ShortcutAction::SnoozeBreak => "shortcuts.snoozeBreak",
        }
    }

    /// What the action does, for messages and logs.
    pub fn label(self) -> &'static str {
        match self {
            ShortcutAction::TakeBreak => "taking a break",
            ShortcutAction::TogglePause => "pause and resume",
            ShortcutAction::SkipBreak => "skipping a break",
            ShortcutAction::SnoozeBreak => "snoozing a break",
        }
    }

    /// Runs the action, the way the tray or a button would.
    pub fn run(self, scheduler: &mut Scheduler, now: Millis) -> Result<Vec<Event>, CommandError> {
        match self {
            ShortcutAction::TakeBreak => {
                // During a warning, start the break it announces ("Start now"). Otherwise start
                // an eye break (including when replacing a minimal long break).
                let kind = scheduler
                    .current()
                    .filter(|c| c.phase == PhaseKind::Warning)
                    .map_or(BreakKind::Short, |c| c.kind);
                scheduler.take_break(kind, now)
            }
            ShortcutAction::TogglePause => {
                if scheduler.status().state == State::Paused {
                    Ok(scheduler.resume())
                } else {
                    scheduler.pause(now, None)
                }
            }
            ShortcutAction::SkipBreak => scheduler.skip(now),
            ShortcutAction::SnoozeBreak => scheduler.snooze(now),
        }
    }
}

impl Shortcuts {
    pub fn get(&self, action: ShortcutAction) -> Option<&str> {
        let value = match action {
            ShortcutAction::TakeBreak => &self.take_break,
            ShortcutAction::TogglePause => &self.toggle_pause,
            ShortcutAction::SkipBreak => &self.skip_break,
            ShortcutAction::SnoozeBreak => &self.snooze_break,
        };
        value.as_deref().filter(|s| !s.trim().is_empty())
    }

    fn slot(&mut self, action: ShortcutAction) -> &mut Option<String> {
        match action {
            ShortcutAction::TakeBreak => &mut self.take_break,
            ShortcutAction::TogglePause => &mut self.toggle_pause,
            ShortcutAction::SkipBreak => &mut self.skip_break,
            ShortcutAction::SnoozeBreak => &mut self.snooze_break,
        }
    }

    /// Every action with a valid shortcut, in canonical form. An invalid or repeated shortcut
    /// is left out (with [`Shortcuts::problems`] saying why).
    pub fn bindings(&self) -> Vec<(ShortcutAction, Accelerator)> {
        let mut out: Vec<(ShortcutAction, Accelerator)> = Vec::new();
        for action in ShortcutAction::ALL {
            let Some(Ok(accel)) = self.get(action).map(Accelerator::parse) else {
                continue;
            };
            if !out.iter().any(|(_, a)| *a == accel) {
                out.push((action, accel));
            }
        }
        out
    }

    /// Problems with the shortcuts, as `(field, message)`: unreadable, missing a modifier, or
    /// used for two actions.
    pub fn problems(&self) -> Vec<(&'static str, String)> {
        let mut out = Vec::new();
        let mut seen: Vec<(ShortcutAction, Accelerator)> = Vec::new();
        for action in ShortcutAction::ALL {
            let Some(text) = self.get(action) else {
                continue;
            };
            match Accelerator::parse(text) {
                Err(err) => out.push((action.field(), err.to_string())),
                Ok(accel) => {
                    if let Some((first, _)) = seen.iter().find(|(_, a)| *a == accel) {
                        out.push((
                            action.field(),
                            format!("is already used for {}", first.label()),
                        ));
                    } else {
                        seen.push((action, accel));
                    }
                }
            }
        }
        out
    }

    /// Canonical spelling for every valid shortcut; invalid, repeated and blank ones are removed.
    pub fn sanitized(&self) -> Self {
        let mut out = Shortcuts {
            take_break: None,
            toggle_pause: None,
            skip_break: None,
            snooze_break: None,
        };
        for (action, accel) in self.bindings() {
            *out.slot(action) = Some(accel.to_string());
        }
        out
    }
}

/// Modifier keys, in the order the canonical form writes them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Modifier {
    /// Command on macOS, Control elsewhere.
    CmdOrCtrl,
    Ctrl,
    /// Command on macOS, the Windows key elsewhere.
    Super,
    Alt,
    Shift,
}

impl Modifier {
    fn parse(token: &str) -> Option<Self> {
        Some(match token.to_ascii_lowercase().as_str() {
            "cmdorctrl" | "cmdorcontrol" | "commandorctrl" | "commandorcontrol" => {
                Modifier::CmdOrCtrl
            }
            "ctrl" | "control" => Modifier::Ctrl,
            "super" | "cmd" | "command" | "meta" | "win" => Modifier::Super,
            "alt" | "option" => Modifier::Alt,
            "shift" => Modifier::Shift,
            _ => return None,
        })
    }

    fn name(self) -> &'static str {
        match self {
            Modifier::CmdOrCtrl => "CmdOrCtrl",
            Modifier::Ctrl => "Ctrl",
            Modifier::Super => "Super",
            Modifier::Alt => "Alt",
            Modifier::Shift => "Shift",
        }
    }
}

/// Keys a shortcut can end with, besides letters, digits and F1–F24. These are names the
/// shortcut plugin understands, and the ones the settings window records.
const NAMED_KEYS: &[&str] = &[
    "Space",
    "Enter",
    "Tab",
    "Backspace",
    "Delete",
    "Insert",
    "Escape",
    "Home",
    "End",
    "PageUp",
    "PageDown",
    "Up",
    "Down",
    "Left",
    "Right",
    "Minus",
    "Equal",
    "BracketLeft",
    "BracketRight",
    "Backslash",
    "Semicolon",
    "Quote",
    "Backquote",
    "Comma",
    "Period",
    "Slash",
];

/// `F1` to `F24`.
fn is_function_key(key: &str) -> bool {
    key.strip_prefix(['F', 'f']).is_some_and(|num| {
        !num.starts_with('0')
            && num.bytes().all(|b| b.is_ascii_digit())
            && matches!(num.parse::<u8>(), Ok(1..=24))
    })
}

/// The canonical name of a key, if it can end a shortcut.
fn key_name(token: &str) -> Option<String> {
    let upper = token.to_ascii_uppercase();
    let mut chars = upper.chars();
    if let (Some(c), None) = (chars.next(), chars.next())
        && c.is_ascii_alphanumeric()
    {
        return Some(upper);
    }
    if is_function_key(&upper) {
        return Some(upper);
    }
    let alias = match upper.as_str() {
        "ARROWUP" => "Up",
        "ARROWDOWN" => "Down",
        "ARROWLEFT" => "Left",
        "ARROWRIGHT" => "Right",
        "ESC" => "Escape",
        "RETURN" => "Enter",
        _ => "",
    };
    if !alias.is_empty() {
        return Some(alias.into());
    }
    NAMED_KEYS
        .iter()
        .find(|k| k.eq_ignore_ascii_case(token))
        .map(|k| (*k).to_owned())
}

/// A parsed shortcut: some modifiers and one key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Accelerator {
    /// Sorted, without repeats.
    pub modifiers: Vec<Modifier>,
    /// Canonical key name: `B`, `7`, `F5`, `Space`, `Up`.
    pub key: String,
}

/// Why a shortcut can't be used. Its `Display` continues a sentence that starts with the
/// shortcut's name, like [`crate::SettingsError`]'s message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AcceleratorError {
    Empty,
    UnknownKey(String),
    /// No key, or more than one.
    NeedsOneKey,
    /// Only Shift (or nothing) besides the key, which would take over normal typing.
    NeedsModifier,
}

impl fmt::Display for AcceleratorError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            AcceleratorError::Empty => f.write_str("is empty"),
            AcceleratorError::UnknownKey(key) => {
                write!(f, "uses a key Blink can't listen to: {key}")
            }
            AcceleratorError::NeedsOneKey => {
                f.write_str("needs exactly one key besides the modifiers")
            }
            AcceleratorError::NeedsModifier => {
                f.write_str("needs Ctrl, Alt or Cmd as well (only function keys work on their own)")
            }
        }
    }
}

impl std::error::Error for AcceleratorError {}

impl Accelerator {
    pub fn parse(text: &str) -> Result<Self, AcceleratorError> {
        let text = text.trim();
        if text.is_empty() {
            return Err(AcceleratorError::Empty);
        }
        let mut modifiers = Vec::new();
        let mut key = None;
        for token in text.split('+').map(str::trim) {
            if token.is_empty() {
                return Err(AcceleratorError::NeedsOneKey);
            }
            if let Some(m) = Modifier::parse(token) {
                modifiers.push(m);
            } else if key.is_some() {
                return Err(AcceleratorError::NeedsOneKey);
            } else {
                key = Some(
                    key_name(token).ok_or_else(|| AcceleratorError::UnknownKey(token.into()))?,
                );
            }
        }
        let key = key.ok_or(AcceleratorError::NeedsOneKey)?;
        modifiers.sort();
        modifiers.dedup();
        if !is_function_key(&key) && modifiers.iter().all(|m| *m == Modifier::Shift) {
            return Err(AcceleratorError::NeedsModifier);
        }
        Ok(Self { modifiers, key })
    }
}

impl fmt::Display for Accelerator {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        for m in &self.modifiers {
            write!(f, "{}+", m.name())?;
        }
        f.write_str(&self.key)
    }
}
