//! macOS: Quartz idle time, the on-screen window list for fullscreen apps, CoreAudio for
//! microphone use, and AppKit window levels so overlays also cover fullscreen Spaces.

use core_foundation::{
    base::{CFType, TCFType},
    dictionary::{CFDictionary, CFDictionaryRef},
    number::CFNumber,
    string::{CFString, CFStringRef},
};
use core_graphics::{
    display::CGDisplay,
    window::{
        copy_window_info, kCGNullWindowID, kCGWindowBounds, kCGWindowLayer,
        kCGWindowListExcludeDesktopElements, kCGWindowListOptionOnScreenOnly, kCGWindowOwnerPID,
    },
};
use objc2_app_kit::{NSScreenSaverWindowLevel, NSWindow, NSWindowCollectionBehavior};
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

/// True when another app has an on-screen, normal-level window exactly covering a display:
/// a native fullscreen app, or a video player in fullscreen.
pub fn fullscreen_app_in_front() -> bool {
    let Some(windows) = copy_window_info(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
        kCGNullWindowID,
    ) else {
        return false;
    };
    let displays: Vec<[f64; 4]> = CGDisplay::active_displays()
        .unwrap_or_default()
        .into_iter()
        .map(|id| {
            let b = CGDisplay::new(id).bounds();
            [b.origin.x, b.origin.y, b.size.width, b.size.height]
        })
        .collect();
    let own_pid = i64::from(std::process::id());
    // SAFETY: these are constant CFString keys exported by CoreGraphics.
    let key = |k: CFStringRef| unsafe { CFString::wrap_under_get_rule(k) };
    let (layer_key, bounds_key, pid_key) = unsafe {
        (
            key(kCGWindowLayer),
            key(kCGWindowBounds),
            key(kCGWindowOwnerPID),
        )
    };

    windows.iter().any(|item| {
        // SAFETY: CGWindowListCopyWindowInfo returns an array of CFDictionaries.
        let info: CFDictionary<CFString, CFType> =
            unsafe { CFDictionary::wrap_under_get_rule(*item as CFDictionaryRef) };
        let int = |k: &CFString| {
            info.find(k)
                .and_then(|v| v.downcast::<CFNumber>())
                .and_then(|n| n.to_i64())
        };
        if int(&layer_key) != Some(0) || int(&pid_key) == Some(own_pid) {
            return false;
        }
        let Some(bounds) = info.find(&bounds_key) else {
            return false;
        };
        // SAFETY: kCGWindowBounds is a CFDictionary of CFNumbers (X, Y, Width, Height).
        let bounds: CFDictionary<CFString, CFType> =
            unsafe { CFDictionary::wrap_under_get_rule(bounds.as_CFTypeRef() as CFDictionaryRef) };
        let num = |name: &'static str| {
            bounds
                .find(CFString::from_static_string(name))
                .and_then(|v| v.downcast::<CFNumber>())
                .and_then(|n| n.to_f64())
        };
        let (Some(x), Some(y), Some(w), Some(h)) =
            (num("X"), num("Y"), num("Width"), num("Height"))
        else {
            return false;
        };
        displays.iter().any(|d| {
            (x - d[0]).abs() < 2.0
                && (y - d[1]).abs() < 2.0
                && (w - d[2]).abs() < 2.0
                && (h - d[3]).abs() < 2.0
        })
    })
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

/// Brings the window to the front without activating Blink or taking keyboard focus.
pub fn show_without_focus(window: &WebviewWindow) {
    with_ns_window(window, |ns| ns.orderFrontRegardless());
}
