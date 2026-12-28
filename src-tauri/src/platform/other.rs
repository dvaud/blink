//! Other platforms (Linux): no detection yet. Reminders still run; smart pause never triggers.
//! Blink is built for Linux only to be tested (`scripts/linux-smoke.sh`), so the stand-ins for
//! what a test container can't have, a second display and a fullscreen app, live here.

use blink_core::{DesktopApp, Display, Fullscreen, Rect};
use tauri::WebviewWindow;

pub fn idle_ms() -> u64 {
    0
}

pub fn screen_asleep() -> bool {
    false
}

/// Nothing is detected. For the smoke test (`scripts/linux-smoke.sh displays`),
/// `BLINK_TEST_FULLSCREEN` names displays that count as showing a fullscreen app the user is
/// not in, each as `x,y,width,height` in pixels, separated by `;`. For the `long` one, a fullscreen
/// app is in front for as long as the file `BLINK_TEST_FULLSCREEN_FRONT` names is there.
pub fn fullscreen() -> Fullscreen {
    let in_front = std::env::var_os("BLINK_TEST_FULLSCREEN_FRONT")
        .is_some_and(|file| std::path::Path::new(&file).exists());
    let displays: Vec<Rect> = std::env::var("BLINK_TEST_FULLSCREEN")
        .map(|list| list.split(';').filter_map(rect).collect())
        .unwrap_or_default();
    Fullscreen {
        in_front,
        open: in_front || !displays.is_empty(),
        displays,
        front_display: None,
    }
}

/// For the smoke test: with `BLINK_TEST_DISPLAYS=2`, the one display counts as two side by
/// side, the left one the primary. A virtual X display has one output, and GTK knows no monitor
/// without one, so this is the only way to run the app's own code for several displays there.
pub fn split_for_test(displays: Vec<Display>) -> Vec<Display> {
    let parts = std::env::var("BLINK_TEST_DISPLAYS")
        .ok()
        .and_then(|n| n.parse::<u32>().ok())
        .filter(|n| (2..=4).contains(n));
    let (Some(parts), [whole]) = (parts, displays.as_slice()) else {
        return displays;
    };
    let width = (whole.rect.width / f64::from(parts)).floor();
    (0..parts)
        .map(|i| Display {
            rect: Rect {
                x: whole.rect.x + f64::from(i) * width,
                width,
                ..whole.rect
            },
            primary: i == 0,
            scale: whole.scale,
        })
        .collect()
}

fn rect(text: &str) -> Option<Rect> {
    let mut sides = text.split(',').map(|side| side.trim().parse::<f64>());
    let mut side = || sides.next()?.ok();
    Some(Rect {
        x: side()?,
        y: side()?,
        width: side()?,
        height: side()?,
    })
}

pub fn microphone_in_use() -> bool {
    false
}

pub fn open_apps() -> Vec<DesktopApp> {
    Vec::new()
}

pub fn open_app_ids() -> Vec<String> {
    Vec::new()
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

pub fn set_click_through(window: &WebviewWindow, on: bool) -> tauri::Result<()> {
    window.set_ignore_cursor_events(on)
}

pub fn hide(window: &WebviewWindow) {
    let _ = window.hide();
}

/// Only Windows takes a window over a whole display for a fullscreen app.
pub fn mark_not_fullscreen(_window: &WebviewWindow) {}

pub fn before_destroy(_window: &WebviewWindow) {}
