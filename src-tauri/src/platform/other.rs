//! Other platforms (Linux): no detection yet. Reminders still run; smart pause never triggers.

use tauri::WebviewWindow;

pub fn idle_ms() -> u64 {
    0
}

pub fn fullscreen_app_in_front() -> bool {
    false
}

pub fn microphone_in_use() -> bool {
    false
}

pub fn prepare_overlay(_window: &WebviewWindow) {}

/// Only macOS has a title bar the tour can reach under.
pub fn set_seamless_title_bar(_window: &WebviewWindow, _on: bool) {}

pub fn set_above_overlays(window: &WebviewWindow, above: bool) {
    let _ = window.set_always_on_top(above);
}

pub fn show_without_focus(window: &WebviewWindow) {
    let _ = window.show();
}
