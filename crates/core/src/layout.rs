//! Desktop geometry for the overlay windows: where each monitor sits, which one is the primary,
//! and the unit the reminder design is drawn in.
//!
//! Coordinates are "desktop units", whatever the OS positions windows in: physical pixels on
//! Windows (consistent across mixed-DPI monitors there) and points on macOS. [`Display::scale`]
//! converts the points a design is drawn in to desktop units.

use serde::Serialize;
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, TS)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// A monitor, as the shell reads it from the OS.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Display {
    pub rect: Rect,
    pub primary: bool,
    /// Desktop units per point: the monitor's scale factor on Windows, 1 on macOS.
    pub scale: f64,
}

/// What an overlay window needs to know about the monitor it covers.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SurfaceInfo {
    /// This window's monitor, in desktop units.
    pub rect: Rect,
    /// The primary monitor shows what exists only once: the light behind the warning pill, and
    /// the chime at the end of a break.
    pub primary: bool,
}

/// The primary display: the one the OS marks, or else the first.
pub fn primary(displays: &[Display]) -> Option<&Display> {
    displays
        .iter()
        .find(|d| d.primary)
        .or_else(|| displays.first())
}

/// The overlay layout: one [`SurfaceInfo`] per display, in the same order.
pub fn surfaces(displays: &[Display]) -> Vec<SurfaceInfo> {
    let Some(main) = primary(displays) else {
        return Vec::new();
    };
    displays
        .iter()
        .map(|d| SurfaceInfo {
            rect: d.rect,
            primary: std::ptr::eq(d, main),
        })
        .collect()
}

/// The unit the reminders are drawn in on `display`, in points: 1% of the screen's width on a
/// 16:10 screen, less on a wider one, so the layout also holds on ultrawide and portrait screens.
/// The overlay pages compute the same value in CSS (`--u` in `overlay.css`).
pub fn unit(display: &Display) -> f64 {
    let (width, height) = (
        display.rect.width / display.scale,
        display.rect.height / display.scale,
    );
    (width / 100.0).min(height * 1.6 / 100.0)
}

/// A window of `width` × `height` points, centred horizontally on `display`, `top` points below
/// its top edge. The result is in desktop units, rounded to whole units.
pub fn top_centre(display: &Display, width: f64, height: f64, top: f64) -> Rect {
    let (r, s) = (display.rect, display.scale);
    Rect {
        x: (r.x + (r.width - width * s) / 2.0).round(),
        y: (r.y + top * s).round(),
        width: (width * s).round(),
        height: (height * s).round(),
    }
}
