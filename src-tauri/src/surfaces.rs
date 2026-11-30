//! The app's windows ("surfaces"): per-monitor overlays, the warning toast and settings.
//!
//! - Blink nudge overlays: one per monitor, created hidden at startup and reused, so a nudge
//!   starts instantly. Click-through and never focused.
//! - Break screens: one per monitor, created when the pre-break warning starts (hidden behind
//!   the warning) and closed after the break, so nothing heavy sits in memory between breaks.
//! - Toast: the pre-break warning card on the primary monitor.
//!
//! Every overlay learns its place on the desktop through `surface_info`, so the shader draws one
//! continuous shape across monitors.

use crate::platform;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Manager, Monitor, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// A rectangle in desktop coordinates: physical pixels on Windows (consistent across mixed-DPI
/// monitors there), points on macOS (consistent there).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SurfaceInfo {
    pub rect: Rect,
    /// Where the glow grows from: the top centre of the primary monitor, near the camera.
    pub origin: Point,
    /// Distance from the origin to the farthest desktop corner.
    pub reach: f64,
    pub primary: bool,
}

#[derive(Default)]
pub struct Surfaces {
    info: Mutex<HashMap<String, SurfaceInfo>>,
    nudge_layout: Mutex<Vec<Rect>>,
    generation: AtomicU32,
}

const NUDGE: &str = "nudge-";
const BREAK: &str = "break-";
pub const TOAST: &str = "toast";
pub const SETTINGS: &str = "settings";
const TOAST_SIZE: (f64, f64) = (400.0, 104.0);

struct Display {
    rect: Rect,
    primary: bool,
    /// Physical pixels per point; only Windows needs it (macOS positions in points).
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    scale: f64,
}

fn desktop_rect(m: &Monitor) -> Rect {
    let (p, s) = (m.position(), m.size());
    #[cfg(target_os = "macos")]
    let f = m.scale_factor();
    #[cfg(not(target_os = "macos"))]
    let f = 1.0;
    Rect {
        x: f64::from(p.x) / f,
        y: f64::from(p.y) / f,
        width: f64::from(s.width) / f,
        height: f64::from(s.height) / f,
    }
}

fn displays(app: &AppHandle) -> Vec<Display> {
    let primary = app.primary_monitor().ok().flatten();
    let mut monitors = app.available_monitors().unwrap_or_default();
    if monitors.is_empty() {
        monitors.extend(primary.clone());
    }
    let mut displays: Vec<Display> = monitors
        .into_iter()
        .map(|m| {
            let primary = primary
                .as_ref()
                .is_some_and(|p| p.position() == m.position() && p.size() == m.size());
            Display {
                rect: desktop_rect(&m),
                primary,
                scale: m.scale_factor(),
            }
        })
        .collect();
    if !displays.iter().any(|d| d.primary)
        && let Some(first) = displays.first_mut()
    {
        first.primary = true;
    }
    displays
}

fn origin_and_reach(displays: &[Display]) -> (Point, f64) {
    let Some(primary) = displays.iter().find(|d| d.primary) else {
        return (Point { x: 0.0, y: 0.0 }, 1.0);
    };
    let origin = Point {
        x: primary.rect.x + primary.rect.width / 2.0,
        y: primary.rect.y,
    };
    let reach = displays
        .iter()
        .flat_map(|d| {
            let r = d.rect;
            [
                (r.x, r.y),
                (r.x + r.width, r.y),
                (r.x, r.y + r.height),
                (r.x + r.width, r.y + r.height),
            ]
        })
        .map(|(x, y)| (x - origin.x).hypot(y - origin.y))
        .fold(1.0, f64::max);
    (origin, reach)
}

/// Moves a window onto its display. macOS positions in points, Windows in physical pixels.
fn place(window: &WebviewWindow, rect: Rect) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    {
        window.set_position(tauri::LogicalPosition::new(rect.x, rect.y))?;
        window.set_size(tauri::LogicalSize::new(rect.width, rect.height))?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        window.set_position(tauri::PhysicalPosition::new(rect.x as i32, rect.y as i32))?;
        window.set_size(tauri::PhysicalSize::new(
            rect.width as u32,
            rect.height as u32,
        ))?;
    }
    Ok(())
}

fn overlay_builder<'a>(
    app: &'a AppHandle,
    label: &str,
    page: &str,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    WebviewWindowBuilder::new(app, label, WebviewUrl::App(page.into()))
        .title("Blink")
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .visible(false)
        .focused(false)
        .visible_on_all_workspaces(true)
}

fn labels_with(app: &AppHandle, prefix: &str) -> Vec<WebviewWindow> {
    app.webview_windows()
        .into_iter()
        .filter(|(label, _)| label.starts_with(prefix))
        .map(|(_, w)| w)
        .collect()
}

fn close_all(app: &AppHandle, prefix: &str) {
    let surfaces = app.state::<Surfaces>();
    for window in labels_with(app, prefix) {
        surfaces
            .info
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(window.label());
        let _ = window.close();
    }
}

/// Creates one overlay per display. Labels carry a generation number because a closed window's
/// label can stay taken for a moment.
fn create_overlays(app: &AppHandle, prefix: &str, page: &str, click_through: bool) -> Vec<Rect> {
    let surfaces = app.state::<Surfaces>();
    let displays = displays(app);
    let (origin, reach) = origin_and_reach(&displays);
    let generation = surfaces.generation.fetch_add(1, Ordering::Relaxed);
    for (i, display) in displays.iter().enumerate() {
        let label = format!("{prefix}{generation}-{i}");
        let built = overlay_builder(app, &label, page)
            .focusable(!click_through)
            .build()
            .and_then(|window| {
                place(&window, display.rect)?;
                if click_through {
                    window.set_ignore_cursor_events(true)?;
                }
                platform::prepare_overlay(&window);
                Ok(window)
            });
        match built {
            Ok(_) => {
                let info = SurfaceInfo {
                    rect: display.rect,
                    origin,
                    reach,
                    primary: display.primary,
                };
                surfaces
                    .info
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(label, info);
            }
            Err(err) => eprintln!("blink: could not create {label}: {err}"),
        }
    }
    displays.iter().map(|d| d.rect).collect()
}

/// Makes sure there is a hidden nudge overlay on every display. Returns true when the overlays
/// had to be (re)created, i.e. their pages are still loading.
pub fn ensure_nudges(app: &AppHandle) -> bool {
    let rects: Vec<Rect> = displays(app).iter().map(|d| d.rect).collect();
    let surfaces = app.state::<Surfaces>();
    let mut layout = surfaces
        .nudge_layout
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if *layout == rects && labels_with(app, NUDGE).len() == rects.len() {
        return false;
    }
    close_all(app, NUDGE);
    *layout = create_overlays(app, NUDGE, "nudge.html", true);
    true
}

/// Creates the break screens (hidden) unless they already exist.
pub fn ensure_breaks(app: &AppHandle) {
    if labels_with(app, BREAK).is_empty() {
        create_overlays(app, BREAK, "break.html", false);
    }
}

/// Closes the break screens after `delay`, unless a new warning or break has started by then.
pub fn close_breaks_later(app: &AppHandle, delay: Duration) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(delay);
        if crate::engine::lock(&app).scheduler.current().is_none() {
            close_all(&app, BREAK);
        }
    });
}

pub fn open_toast(app: &AppHandle) {
    if app.get_webview_window(TOAST).is_some() {
        return;
    }
    let displays = displays(app);
    let Some(primary) = displays.iter().find(|d| d.primary) else {
        return;
    };
    let (w, h) = TOAST_SIZE;
    let built = overlay_builder(app, TOAST, "toast.html")
        .focusable(false)
        .build()
        .and_then(|window| {
            #[cfg(target_os = "macos")]
            {
                let r = primary.rect;
                window.set_position(tauri::LogicalPosition::new(
                    r.x + (r.width - w) / 2.0,
                    r.y + 36.0,
                ))?;
                window.set_size(tauri::LogicalSize::new(w, h))?;
            }
            #[cfg(not(target_os = "macos"))]
            {
                let (r, scale) = (primary.rect, primary.scale);
                let x = r.x + (r.width - w * scale) / 2.0;
                window.set_position(tauri::PhysicalPosition::new(
                    x as i32,
                    (r.y + 16.0 * scale) as i32,
                ))?;
                window.set_size(tauri::PhysicalSize::new(
                    (w * scale) as u32,
                    (h * scale) as u32,
                ))?;
            }
            platform::prepare_overlay(&window);
            Ok(window)
        });
    if let Err(err) = built {
        eprintln!("blink: could not create the warning toast: {err}");
    }
}

/// Closes the toast after its fade-out, unless another warning is running by then.
pub fn close_toast_later(app: &AppHandle, delay: Duration) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(delay);
        let warning = crate::engine::lock(&app)
            .scheduler
            .current()
            .is_some_and(|c| c.phase == blink_core::PhaseKind::Warning);
        if !warning && let Some(window) = app.get_webview_window(TOAST) {
            let _ = window.close();
        }
    });
}

pub fn open_settings(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(SETTINGS) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let built = WebviewWindowBuilder::new(app, SETTINGS, WebviewUrl::App("settings.html".into()))
        .title("Blink")
        .inner_size(600.0, 780.0)
        .min_inner_size(420.0, 480.0)
        .center()
        .build();
    match built {
        Ok(window) => {
            let _ = window.set_focus();
        }
        Err(err) => eprintln!("blink: could not open settings: {err}"),
    }
}

pub fn info(app: &AppHandle, label: &str) -> Option<SurfaceInfo> {
    app.state::<Surfaces>()
        .info
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(label)
        .cloned()
}
