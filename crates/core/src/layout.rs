//! Desktop geometry for the overlay windows: where each monitor sits, and where the glow grows
//! from so that one continuous shape spans every monitor.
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

#[derive(Debug, Clone, Copy, PartialEq, Serialize, TS)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

/// A monitor, as the shell reads it from the OS.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Display {
    pub rect: Rect,
    pub primary: bool,
    /// Desktop units per point: the monitor's scale factor on Windows, 1 on macOS.
    pub scale: f64,
}

/// What an overlay window needs to know to draw its part of the desktop-wide glow.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SurfaceInfo {
    /// This window's monitor, in desktop units.
    pub rect: Rect,
    /// Where the glow grows from: the top centre of the primary monitor, near the camera.
    pub origin: Point,
    /// Distance from the origin to the farthest desktop corner: progress 1 covers everything.
    pub reach: f64,
    pub primary: bool,
}

/// The primary display: the one the OS marks, or else the first.
pub fn primary(displays: &[Display]) -> Option<&Display> {
    displays
        .iter()
        .find(|d| d.primary)
        .or_else(|| displays.first())
}

/// The overlay layout: one [`SurfaceInfo`] per display, in the same order, sharing one origin
/// and reach.
pub fn surfaces(displays: &[Display]) -> Vec<SurfaceInfo> {
    let Some(main) = primary(displays) else {
        return Vec::new();
    };
    let origin = Point {
        x: main.rect.x + main.rect.width / 2.0,
        y: main.rect.y,
    };
    let reach = displays
        .iter()
        .flat_map(|d| corners(d.rect))
        .map(|(x, y)| (x - origin.x).hypot(y - origin.y))
        .fold(1.0, f64::max);
    displays
        .iter()
        .map(|d| SurfaceInfo {
            rect: d.rect,
            origin,
            reach,
            primary: std::ptr::eq(d, main),
        })
        .collect()
}

fn corners(r: Rect) -> [(f64, f64); 4] {
    [
        (r.x, r.y),
        (r.x + r.width, r.y),
        (r.x, r.y + r.height),
        (r.x + r.width, r.y + r.height),
    ]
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
