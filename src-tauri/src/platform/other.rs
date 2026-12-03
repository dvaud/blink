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

pub fn set_above_overlays(window: &WebviewWindow, above: bool) {
    let _ = window.set_always_on_top(above);
}

pub fn show_without_focus(window: &WebviewWindow) {
    let _ = window.show();
}
