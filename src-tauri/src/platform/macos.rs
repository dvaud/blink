//! macOS: Quartz idle time, the on-screen window list for fullscreen apps, CoreAudio for
//! microphone use, the workspace's running apps, and AppKit window levels so overlays also cover
//! fullscreen Spaces.

use blink_core::layout::{self, Rect, ScreenWindow};
use blink_core::{DesktopApp, Fullscreen};
use core_foundation::{
    base::{CFType, TCFType},
    dictionary::{CFDictionary, CFDictionaryRef},
    number::CFNumber,
    string::{CFString, CFStringRef},
};
use core_graphics::{
    display::CGDisplay,
    window::{
        copy_window_info, kCGNullWindowID, kCGWindowAlpha, kCGWindowBounds, kCGWindowLayer,
        kCGWindowListOptionOnScreenOnly, kCGWindowOwnerPID,
    },
};
use objc2_app_kit::{
    NSApplicationActivationOptions, NSApplicationActivationPolicy, NSNormalWindowLevel,
    NSRunningApplication, NSScreenSaverWindowLevel, NSWindow, NSWindowCollectionBehavior,
    NSWindowTitleVisibility, NSWorkspace,
};
use std::ffi::c_void;
use tauri::WebviewWindow;

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGEventSourceSecondsSinceLastEventType(source_state: i32, event_type: u32) -> f64;
}

#[repr(C)]
struct AudioObjectPropertyAddress {
    selector: u32,
    scope: u32,
    element: u32,
}

#[link(name = "CoreAudio", kind = "framework")]
unsafe extern "C" {
    fn AudioObjectGetPropertyData(
        object: u32,
        address: *const AudioObjectPropertyAddress,
        qualifier_size: u32,
        qualifier: *const c_void,
        data_size: *mut u32,
        data: *mut c_void,
    ) -> i32;
}

const COMBINED_SESSION_STATE: i32 = 0;
const ANY_INPUT_EVENT: u32 = u32::MAX;

pub fn idle_ms() -> u64 {
    // SAFETY: plain C call with constant arguments.
    let secs =
        unsafe { CGEventSourceSecondsSinceLastEventType(COMBINED_SESSION_STATE, ANY_INPUT_EVENT) };
    if secs.is_finite() && secs > 0.0 {
        (secs * 1000.0) as u64
    } else {
        0
    }
}

/// The process id of the app in front (the one whose menus are in the menu bar).
fn front_app() -> Option<i64> {
    // The ticker thread has no autorelease pool of its own; without one, what AppKit hands out
    // here would never be freed.
    objc2::rc::autoreleasepool(|_| {
        NSWorkspace::sharedWorkspace()
            .frontmostApplication()
            .map(|app| i64::from(app.processIdentifier()))
    })
}

/// The app that was in front when a break took the keyboard, to hand it back when the break ends.
static BEFORE_BREAK: std::sync::Mutex<Option<i32>> = std::sync::Mutex::new(None);

/// Remembers the app in front before a break takes the keyboard (none if it is Blink itself).
pub fn remember_front_app() {
    let front = front_app().filter(|&pid| pid != i64::from(std::process::id()));
    *BEFORE_BREAK.lock().unwrap_or_else(|e| e.into_inner()) = front.map(|pid| pid as i32);
}

/// Once the break screens are closed: gives the keyboard back to the app that was in front before
/// the break (when `give_back`; not when the user has moved to the settings window). Activating
/// Blink for the break brought all its windows forward; without this, an open settings window
/// would stay in front of the user's work.
pub fn return_to_front_app(app: &tauri::AppHandle, give_back: bool) {
    let before = BEFORE_BREAK
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take();
    let Some(pid) = before.filter(|_| give_back) else {
        return;
    };
    let _ = app.run_on_main_thread(move || {
        if let Some(front) = NSRunningApplication::runningApplicationWithProcessIdentifier(pid) {
            front.activateWithOptions(NSApplicationActivationOptions::empty());
        }
    });
}

/// Every window on screen that is not Blink's own, front to back, the desktop's included.
fn screen_windows() -> Vec<ScreenWindow> {
    let Some(windows) = copy_window_info(kCGWindowListOptionOnScreenOnly, kCGNullWindowID) else {
        return Vec::new();
    };
    let own_pid = i64::from(std::process::id());
    // SAFETY: these are constant CFString keys exported by CoreGraphics.
    let key = |k: CFStringRef| unsafe { CFString::wrap_under_get_rule(k) };
    let (layer_key, bounds_key, pid_key, alpha_key) = unsafe {
        (
            key(kCGWindowLayer),
            key(kCGWindowBounds),
            key(kCGWindowOwnerPID),
            key(kCGWindowAlpha),
        )
    };
    windows
        .iter()
        .filter_map(|item| {
            // SAFETY: CGWindowListCopyWindowInfo returns an array of CFDictionaries.
            let info: CFDictionary<CFString, CFType> =
                unsafe { CFDictionary::wrap_under_get_rule(*item as CFDictionaryRef) };
            let number = |k: &CFString| info.find(k).and_then(|v| v.downcast::<CFNumber>());
            let owner = number(&pid_key)?.to_i64()?;
            if owner == own_pid {
                return None;
            }
            let layer = number(&layer_key)?.to_i64()?;
            let alpha = number(&alpha_key).and_then(|n| n.to_f64()).unwrap_or(1.0);
            let bounds = info.find(&bounds_key)?;
            // SAFETY: kCGWindowBounds is a CFDictionary of CFNumbers (X, Y, Width, Height).
            let bounds: CFDictionary<CFString, CFType> = unsafe {
                CFDictionary::wrap_under_get_rule(bounds.as_CFTypeRef() as CFDictionaryRef)
            };
            let side = |name: &'static str| {
                bounds
                    .find(CFString::from_static_string(name))
                    .and_then(|v| v.downcast::<CFNumber>())
                    .and_then(|n| n.to_f64())
            };
            Some(ScreenWindow {
                owner,
                layer,
                alpha,
                rect: Rect {
                    x: side("X")?,
                    y: side("Y")?,
                    width: side("Width")?,
                    height: side("Height")?,
                },
            })
        })
        .collect()
}

/// Where the fullscreen apps are: an app in a fullscreen Space, or with a window covering a
/// display (a film, a game, slides), on each display, and whether the user is in one. What
/// counts is decided in `blink_core::layout`, where it is tested against real window lists.
/// Blink in front is never "a fullscreen app", and nothing is while the display sleeps.
pub fn fullscreen() -> Fullscreen {
    if CGDisplay::main().is_asleep() {
        return Fullscreen::default();
    }
    let own_pid = i64::from(std::process::id());
    let front = front_app().filter(|&pid| pid > 0 && pid != own_pid);
    let displays: Vec<Rect> = CGDisplay::active_displays()
        .unwrap_or_default()
        .into_iter()
        .map(|id| {
            let b = CGDisplay::new(id).bounds();
            Rect {
                x: b.origin.x,
                y: b.origin.y,
                width: b.size.width,
                height: b.size.height,
            }
        })
        .collect();
    layout::fullscreen(&displays, &screen_windows(), front)
}

const fn fourcc(code: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*code)
}

const SYSTEM_OBJECT: u32 = 1;
const DEFAULT_INPUT_DEVICE: u32 = fourcc(b"dIn ");
const DEVICE_IS_RUNNING_SOMEWHERE: u32 = fourcc(b"gone");
const SCOPE_GLOBAL: u32 = fourcc(b"glob");
const ELEMENT_MAIN: u32 = 0;

fn audio_u32(object: u32, selector: u32) -> Option<u32> {
    let address = AudioObjectPropertyAddress {
        selector,
        scope: SCOPE_GLOBAL,
        element: ELEMENT_MAIN,
    };
    let mut value: u32 = 0;
    let mut size = size_of::<u32>() as u32;
    // SAFETY: `value` is a u32 and `size` says so; both properties are UInt32.
    let status = unsafe {
        AudioObjectGetPropertyData(
            object,
            &address,
            0,
            std::ptr::null(),
            &mut size,
            (&mut value as *mut u32).cast(),
        )
    };
    (status == 0).then_some(value)
}

/// True while any process is using the default input device. This reads device state only, so
/// it needs no microphone permission and never turns the microphone on.
pub fn microphone_in_use() -> bool {
    audio_u32(SYSTEM_OBJECT, DEFAULT_INPUT_DEVICE)
        .filter(|&device| device != 0)
        .and_then(|device| audio_u32(device, DEVICE_IS_RUNNING_SOMEWHERE))
        .is_some_and(|running| running != 0)
}

/// The Finder is always open, so excluding it would pause Blink for good: it is not offered.
const FINDER: &str = "com.apple.finder";

/// The apps open now: the ones in the Dock (activation policy "regular"), whether or not they
/// have a window, each by its bundle identifier and its name. Without Blink itself (it is in the
/// Dock while its settings window is open) and the Finder. Menu bar apps and background helpers
/// are not "open apps" to a user and are left out.
pub fn open_apps() -> Vec<DesktopApp> {
    let own_pid = std::process::id() as i32;
    // The calling threads (the ticker, a command's) have no autorelease pool of their own.
    objc2::rc::autoreleasepool(|_| {
        NSWorkspace::sharedWorkspace()
            .runningApplications()
            .iter()
            .filter(|app| {
                app.activationPolicy() == NSApplicationActivationPolicy::Regular
                    && app.processIdentifier() != own_pid
            })
            .filter_map(|app| {
                let id = app.bundleIdentifier()?.to_string();
                if id.is_empty() || id.eq_ignore_ascii_case(FINDER) {
                    return None;
                }
                let name = app
                    .localizedName()
                    .map(|name| name.to_string())
                    .filter(|name| !name.is_empty())
                    .unwrap_or_else(|| id.clone());
                Some(DesktopApp { id, name })
            })
            .collect()
    })
}

/// The bundle identifiers of the apps open now (`open_apps`).
pub fn open_app_ids() -> Vec<String> {
    open_apps().into_iter().map(|app| app.id).collect()
}

fn with_ns_window(window: &WebviewWindow, f: impl FnOnce(&NSWindow) + Send + 'static) {
    let target = window.clone();
    let _ = window.run_on_main_thread(move || {
        if let Ok(ptr) = target.ns_window() {
            // SAFETY: Tauri hands out the live NSWindow, and we are on the main thread.
            f(unsafe { &*(ptr as *const NSWindow) });
        }
    });
}

/// Lifts the overlay above the menu bar and other apps' fullscreen Spaces, on every Space.
pub fn prepare_overlay(window: &WebviewWindow) {
    with_ns_window(window, |ns| {
        ns.setLevel(NSScreenSaverWindowLevel);
        ns.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::Stationary
                | NSWindowCollectionBehavior::IgnoresCycle,
        );
        ns.setHidesOnDeactivate(false);
    });
}

/// Puts an ordinary window (settings) above the break screens, on the Space they cover, or back
/// to an ordinary window. The break screens sit at the screen saver level, far above what
/// "always on top" (the floating level) reaches.
pub fn set_above_overlays(window: &WebviewWindow, above: bool) {
    with_ns_window(window, move |ns| {
        if above {
            ns.setLevel(NSScreenSaverWindowLevel + 1);
            ns.setCollectionBehavior(
                NSWindowCollectionBehavior::MoveToActiveSpace
                    | NSWindowCollectionBehavior::FullScreenAuxiliary,
            );
            ns.orderFrontRegardless();
        } else {
            ns.setLevel(NSNormalWindowLevel);
            ns.setCollectionBehavior(NSWindowCollectionBehavior::Default);
        }
    });
}

/// The settings window as one surface while the welcome tour fills it: the page reaches under the
/// title bar, the title's text is hidden and only the traffic lights remain (the page leaves
/// room for them and is its own drag region). `false` gives the ordinary title bar back.
pub fn set_seamless_title_bar(window: &WebviewWindow, on: bool) {
    let style = if on {
        tauri::TitleBarStyle::Overlay
    } else {
        tauri::TitleBarStyle::Visible
    };
    if let Err(err) = window.set_title_bar_style(style) {
        log::warn!("could not set the settings window's title bar style: {err}");
    }
    with_ns_window(window, move |ns| {
        ns.setTitleVisibility(if on {
            NSWindowTitleVisibility::Hidden
        } else {
            NSWindowTitleVisibility::Visible
        });
    });
}

/// Brings the window to the front without activating Blink or taking keyboard focus.
pub fn show_without_focus(window: &WebviewWindow) {
    with_ns_window(window, |ns| ns.orderFrontRegardless());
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
