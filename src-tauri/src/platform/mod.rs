//! OS adapters: what the user is doing (idle, fullscreen app, call, which apps are open) and the
//! native window tweaks overlays need. Every probe fails quietly to "nothing detected", so a missing API or
//! permission can never stop reminders.

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
use macos as imp;

#[cfg(windows)]
mod windows;
#[cfg(windows)]
use self::windows as imp;

#[cfg(not(any(windows, target_os = "macos")))]
mod other;
#[cfg(not(any(windows, target_os = "macos")))]
use other as imp;

use blink_core::{DesktopApp, Fullscreen, Signals, open_excluded};

#[cfg(not(any(windows, target_os = "macos")))]
pub use imp::split_for_test;
pub use imp::{
    before_destroy, fullscreen, hide, mark_not_fullscreen, prepare_overlay, screen_asleep,
    set_above_overlays, set_click_through, set_seamless_title_bar, show_without_focus,
};
#[cfg(target_os = "macos")]
pub use imp::{give_back_front, never_activate, remember_front_app, return_to_front_app};

/// Samples the signals for each scheduler tick. Idle time is cheap and read every tick; the
/// fullscreen and microphone probes and the list of open apps are refreshed every few ticks.
#[derive(Default)]
pub struct Sampler {
    tick: u32,
    fullscreen: Fullscreen,
    in_call: bool,
    /// The ids of the apps that were open at the last probe. `None` while no app is excluded:
    /// then nobody asks which apps are open.
    open_apps: Option<Vec<String>>,
}

const FULLSCREEN_PROBE_EVERY: u32 = 2;
const SLOW_PROBE_EVERY: u32 = 4;

/// What one tick's sample found.
pub struct Sample {
    pub signals: Signals,
    /// The name of the excluded app that is open (the first in the user's list).
    pub excluded_app: Option<String>,
    /// Where the fullscreen apps are: `in_front` is `signals.fullscreen` and `open` is
    /// `signals.fullscreen_open`, the rest decides how a reminder is drawn on each display.
    pub fullscreen: Fullscreen,
}

impl Sampler {
    /// `excluded`: the apps that pause Blink while they are open (`Settings::excluded_apps`).
    pub fn sample(&mut self, excluded: &[DesktopApp]) -> Sample {
        let asleep = imp::screen_asleep();
        let probe_fullscreen = !asleep && self.tick.is_multiple_of(FULLSCREEN_PROBE_EVERY);
        let slow = !asleep && self.tick.is_multiple_of(SLOW_PROBE_EVERY);
        if probe_fullscreen {
            self.fullscreen = imp::fullscreen();
        }
        if slow {
            self.in_call = imp::microphone_in_use();
        }
        if excluded.is_empty() {
            self.open_apps = None;
        } else if !asleep && (slow || self.open_apps.is_none()) {
            // Also at once when the first app is excluded, which is usually open just then.
            self.open_apps = Some(imp::open_app_ids());
        }
        self.tick = self.tick.wrapping_add(1);
        // Matched on every tick, so an app taken off the list stops counting at once.
        let excluded_app = self
            .open_apps
            .as_deref()
            .and_then(|open| open_excluded(excluded, open))
            .map(|app| app.name.clone());
        Sample {
            signals: Signals {
                idle_ms: imp::idle_ms(),
                fullscreen: self.fullscreen.in_front,
                fullscreen_open: self.fullscreen.open,
                in_call: self.in_call,
                excluded_app: excluded_app.is_some(),
                // The welcome tour is the settings window's word, not the OS's: the ticker adds
                // it.
                tour: false,
            },
            excluded_app,
            fullscreen: self.fullscreen.clone(),
        }
    }

    /// Immediately refreshes the fullscreen reading unless the display is asleep or locked,
    /// updating the cached state and returning the fresh snapshot.
    pub fn refresh_fullscreen(&mut self) -> Fullscreen {
        if !imp::screen_asleep() {
            self.fullscreen = imp::fullscreen();
        }
        self.fullscreen.clone()
    }

    /// Takes over a fullscreen reading made elsewhere, for the ticks until the next probe.
    pub fn saw_fullscreen(&mut self, seen: &Fullscreen) {
        self.fullscreen.clone_from(seen);
    }
}

/// The apps open now, for the user to choose the ones to exclude from: each once, by name.
/// Blink itself is not among them.
pub fn open_apps() -> Vec<DesktopApp> {
    let mut apps = imp::open_apps();
    apps.sort_by_cached_key(|app| (app.name.to_lowercase(), app.id.to_lowercase()));
    apps.dedup_by(|b, a| a.is(&b.id));
    apps
}
