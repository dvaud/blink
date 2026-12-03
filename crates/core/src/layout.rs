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

// ── is the app in front fullscreen? (macOS) ─────────────────────────────────────────────────────

/// A window on screen, as macOS lists it (`CGWindowListCopyWindowInfo`), in desktop units.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ScreenWindow {
    /// The process that owns it.
    pub owner: i64,
    /// Its level: [`NORMAL_LAYER`] for an app's windows; panels, the Dock and the menu bar are
    /// above it, the desktop far below.
    pub layer: i64,
    /// 0 (invisible) to 1.
    pub alpha: f64,
    pub rect: Rect,
}

/// The level of ordinary app windows (`kCGNormalWindowLevel`).
pub const NORMAL_LAYER: i64 = 0;
/// The level of the desktop's icons (`kCGDesktopIconWindowLevel`): Finder keeps a window of the
/// size of the screen there on every ordinary desktop, and none in a fullscreen Space.
pub const DESKTOP_ICON_LAYER: i64 = -2_147_483_603;
/// A window fainter than this is not what the user is looking at. Utilities that dim or tint the
/// screen keep faint windows of the size of the screen open all day.
const VISIBLE_ALPHA: f64 = 0.5;
/// How much of the top of a screen a fullscreen window may leave free, in points: on a display
/// with a camera notch, macOS keeps fullscreen windows below it (the height of the menu bar).
const NOTCH_STRIP: f64 = 50.0;
/// Windows smaller than this in either direction are helpers, not something to look at.
const HELPER_SIZE: f64 = 64.0;
/// Window and display edges count as the same within this many points.
const EDGE_SLACK: f64 = 2.0;

/// `window` reaches the left, right and bottom edges of `display`, and its top edge is at most
/// `strip` below the display's.
fn fills(window: Rect, display: Rect, strip: f64) -> bool {
    let top = window.y - display.y;
    (window.x - display.x).abs() < EDGE_SLACK
        && (window.width - display.width).abs() < EDGE_SLACK
        && (window.y + window.height - display.y - display.height).abs() < EDGE_SLACK
        && top > -EDGE_SLACK
        && top < strip.max(EDGE_SLACK)
}

/// The window's centre is on `display`.
fn is_on(window: Rect, display: Rect) -> bool {
    let (x, y) = (
        window.x + window.width / 2.0,
        window.y + window.height / 2.0,
    );
    x >= display.x
        && x < display.x + display.width
        && y >= display.y
        && y < display.y + display.height
}

/// Whether the app in front (`front_app`, a process id) is fullscreen on one of `displays`:
/// a film, a game, slides, or any app in a fullscreen Space. `windows` is everything on screen,
/// the desktop's own windows included.
///
/// It is so when one of the app's ordinary, visible windows covers a display. On a display with
/// a notch a fullscreen window stays below the notch, and then measures exactly like a window
/// that was merely made as large as the desktop allows; what tells them apart is the Space. A
/// fullscreen Space holds nothing but the one app: no other app's windows, and no desktop
/// behind it.
///
/// Only the app in front counts. Other apps keep windows of the size of the screen open without
/// being fullscreen in any sense the user would recognise (a dimming utility's veil did, and
/// held every reminder back for as long as it ran).
pub fn fullscreen_in_front(displays: &[Rect], windows: &[ScreenWindow], front_app: i64) -> bool {
    displays.iter().any(|&display| {
        let mut seen = windows.iter().filter(|w| {
            w.layer == NORMAL_LAYER && w.alpha >= VISIBLE_ALPHA && is_on(w.rect, display)
        });
        let front = |w: &ScreenWindow| w.owner == front_app;
        let helper = |w: &ScreenWindow| w.rect.width < HELPER_SIZE || w.rect.height < HELPER_SIZE;
        if seen
            .clone()
            .any(|w| front(w) && fills(w.rect, display, 0.0))
        {
            return true;
        }
        let below_the_notch = seen
            .clone()
            .any(|w| front(w) && fills(w.rect, display, NOTCH_STRIP));
        let alone = seen.all(|w| front(w) || helper(w));
        let desktop_behind = windows
            .iter()
            .any(|w| w.layer == DESKTOP_ICON_LAYER && fills(w.rect, display, 0.0));
        below_the_notch && alone && !desktop_behind
    })
}
