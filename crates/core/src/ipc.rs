//! What the app shell sends its pages besides settings and events: the live overview and the
//! errors commands fail with.

use crate::scheduler::{CommandError, Millis, Signals, Status};
use crate::settings::SettingsError;
use crate::stats::HistoryDay;
use serde::{Deserialize, Serialize};
use std::fmt;
use ts_rs::TS;

/// Everything the settings window shows live, fetched in one call.
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    pub status: Status,
    /// The latest detection readings, to make smart pause easy to test.
    pub signals: Signals,
    /// A fullscreen app shows on a display other than the one the user works on
    /// ([`crate::layout::aside`]): reminders step back there (they are minimised, or don't show,
    /// as "Reminders in fullscreen apps" says) and play as usual on the other displays.
    pub fullscreen_elsewhere: bool,
    /// The name of the excluded app that is open (the first, if several are); `None` while none
    /// is. Blink is paused for as long as one is (`State::Excluded`).
    pub excluded_app: Option<String>,
    /// The last seven days, oldest first; the last entry is today.
    pub history: Vec<HistoryDay>,
    /// The oldest day on record (`YYYY-MM-DD`), as far back as earlier weeks of the history go;
    /// `None` before anything is recorded.
    pub first_day: Option<String>,
    /// `windows`, `macos` or `linux`.
    pub platform: &'static str,
    /// The app's version, such as `0.2.0`.
    pub version: String,
    /// Shortcuts that are set but couldn't be registered, usually because another app holds
    /// them. Fields are named as in [`SettingsError`] (`shortcuts.takeBreak`).
    pub shortcut_problems: Vec<SettingsError>,
    pub update: UpdateStatus,
    /// Blink is running for the first time: the settings window, opened by itself, welcomes
    /// the user and says where Blink lives.
    pub welcome: bool,
}

/// Where the app's self-update stands.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum UpdateStatus {
    /// This build can't update itself: a development build, or a platform without updates.
    Unavailable,
    /// Not checked since Blink started.
    Idle,
    Checking,
    UpToDate {
        checked_at: Millis,
    },
    Downloading {
        version: String,
        /// Unknown until the server says how big the download is.
        percent: Option<u8>,
    },
    /// Downloaded and verified; installs when Blink restarts.
    Ready {
        version: String,
        /// The release notes, if the release has any.
        notes: Option<String>,
    },
    Failed {
        message: String,
        checked_at: Millis,
    },
}

/// Fullscreen desktop effects played by the light overlays at the start and end of the onboarding
/// tour.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum TourEffect {
    Intro,
    Outro,
}

/// Payload emitted with `blink://tour-effect` so the overlays know which effect to play and where
/// the OS tray icon sits.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TourEffectPayload {
    pub effect: TourEffect,
    /// `windows`, `macos` or `linux`.
    pub platform: &'static str,
}

/// How the desktop's `intro` effect is getting on, sent to the settings window as
/// `blink://tour-cue`: the tour's first page appears while the lids are closed over the desktop.
/// The primary light overlay sends them (`tour_cue`); the shell sends `skipped` itself when the
/// overlay never got the effect.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum TourCue {
    /// The effect's first frame is on screen; the lids close a fixed time later.
    Started,
    /// The lids are closed: nothing of the desktop shows until they open again.
    Closed,
    /// The lids will not close (no overlay, a reminder took over, reduced motion, an error).
    Skipped,
}

/// Machine-readable reason a command failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ErrorCode {
    /// Strict mode forbids leaving the running break.
    Strict,
    /// Skip or snooze with no warning or break running.
    NothingToEnd,
    AlreadyOnBreak,
    /// Settings failed validation; `fields` says which.
    InvalidSettings,
    /// A file couldn't be read or written.
    Storage,
    /// An OS integration failed (for example launch at login).
    System,
    /// Checking for, downloading or installing an update failed.
    Update,
}

/// The value a failed command rejects with in the pages (`invoke(...)` throws it).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AppError {
    pub code: ErrorCode,
    /// A sentence fit to show the user.
    pub message: String,
    /// Per-field problems, for `invalidSettings`; empty otherwise.
    pub fields: Vec<SettingsError>,
}

impl AppError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            fields: Vec::new(),
        }
    }

    pub fn invalid_settings(fields: Vec<SettingsError>) -> Self {
        Self {
            code: ErrorCode::InvalidSettings,
            message: "Some settings can't be used.".into(),
            fields,
        }
    }

    pub fn storage(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Storage, message)
    }

    pub fn system(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::System, message)
    }

    pub fn update(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Update, message)
    }
}

impl From<CommandError> for AppError {
    fn from(err: CommandError) -> Self {
        let code = match err {
            CommandError::Strict => ErrorCode::Strict,
            CommandError::NothingToEnd => ErrorCode::NothingToEnd,
            CommandError::AlreadyOnBreak => ErrorCode::AlreadyOnBreak,
        };
        Self::new(code, err.to_string())
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)?;
        for field in &self.fields {
            write!(f, " {field}.")?;
        }
        Ok(())
    }
}

impl std::error::Error for AppError {}
