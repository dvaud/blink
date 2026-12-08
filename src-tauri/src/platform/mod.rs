//! OS adapters: what the user is doing (idle, fullscreen app, call) and the native window tweaks
//! overlays need. Every probe fails quietly to "nothing detected", so a missing API or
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

use blink_core::Signals;

pub use imp::{prepare_overlay, set_above_overlays, set_seamless_title_bar, show_without_focus};
#[cfg(target_os = "macos")]
pub use imp::{remember_front_app, return_to_front_app};

/// Samples the signals for each scheduler tick. Idle time is cheap and read every tick; the
/// fullscreen and microphone probes are refreshed every few ticks.
#[derive(Default)]
pub struct Sampler {
    tick: u32,
    fullscreen: bool,
    in_call: bool,
}

const SLOW_PROBE_EVERY: u32 = 4;

impl Sampler {
    pub fn sample(&mut self) -> Signals {
        if self.tick.is_multiple_of(SLOW_PROBE_EVERY) {
            self.fullscreen = imp::fullscreen_app_in_front();
            self.in_call = imp::microphone_in_use();
        }
        self.tick = self.tick.wrapping_add(1);
        Signals {
            idle_ms: imp::idle_ms(),
            fullscreen: self.fullscreen,
            in_call: self.in_call,
            // The welcome tour is the settings window's word, not the OS's: the ticker adds it.
            tour: false,
        }
    }
}
