//! macOS: Quartz idle time, the on-screen window list for fullscreen apps, CoreAudio for
//! microphone use, the workspace's running apps, and AppKit window levels so overlays also cover
//! fullscreen Spaces.

use blink_core::layout::{self, NearMiss, Rect, ScreenWindow};
use blink_core::microphone::{self, DeviceKind, InputDevice};
use blink_core::{DesktopApp, Fullscreen};
use core_foundation::{
    base::{CFType, TCFType},
    boolean::CFBoolean,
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
use objc2::{
    class, msg_send,
    runtime::{NSObject, NSObjectProtocol},
    sel,
};
use objc2_app_kit::{
    NSApplicationActivationOptions, NSApplicationActivationPolicy, NSNormalWindowLevel,
    NSRunningApplication, NSScreenSaverWindowLevel, NSWindow, NSWindowCollectionBehavior,
    NSWindowTitleVisibility, NSWorkspace,
};
use std::ffi::c_void;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};
use tauri::{Manager, WebviewWindow};

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGEventSourceSecondsSinceLastEventType(source_state: i32, event_type: u32) -> f64;
    fn CGSessionCopyCurrentDictionary() -> CFDictionaryRef;
}

#[repr(C)]
struct AudioObjectPropertyAddress {
    selector: u32,
    scope: u32,
    element: u32,
}

#[link(name = "CoreAudio", kind = "framework")]
unsafe extern "C" {
    fn AudioObjectGetPropertyDataSize(
        object: u32,
        address: *const AudioObjectPropertyAddress,
        qualifier_size: u32,
        qualifier: *const c_void,
        data_size: *mut u32,
    ) -> i32;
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

/// Whether the Quartz window-server session is locked or switched off the console.
fn session_locked_or_off_console() -> bool {
    // SAFETY: plain C call returning an owned CFDictionaryRef or null.
    let raw = unsafe { CGSessionCopyCurrentDictionary() };
    if raw.is_null() {
        return false;
    }
    // SAFETY: `CGSessionCopyCurrentDictionary` follows the Copy rule and returns a dictionary
    // with CFString keys; `wrap_under_create_rule` takes ownership and releases it on drop.
    let dict: CFDictionary<CFString, CFType> = unsafe { CFDictionary::wrap_under_create_rule(raw) };
    let flag = |name: &'static str| -> Option<bool> {
        let value = dict.find(CFString::from_static_string(name))?;
        if let Some(b) = value.downcast::<CFBoolean>() {
            return Some(bool::from(b));
        }
        value
            .downcast::<CFNumber>()
            .and_then(|n| n.to_i64())
            .map(|n| n != 0)
    };
    let locked = flag("CGSSessionScreenIsLocked").unwrap_or(false);
    let on_console = flag("kCGSSessionOnConsoleKey").unwrap_or(true);
    locked || !on_console
}

/// True while the display is asleep (clamshell, DarkWake), the screen is locked, or the session
/// is no longer on the console.
pub fn screen_asleep() -> bool {
    CGDisplay::main().is_asleep() || session_locked_or_off_console()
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
static BEFORE_BREAK: Mutex<Option<i32>> = Mutex::new(None);

/// The app other than Blink that the ticker (`fullscreen`) last saw in front, and when.
static LAST_IN_FRONT: Mutex<Option<(i32, Instant)>> = Mutex::new(None);
/// An app seen in front this recently was there when the user clicked: the ticker looks every two
/// seconds, and may have looked between the click and the command it sent.
const JUST_IN_FRONT: Duration = Duration::from_secs(3);

/// Remembers the app in front before a break takes the keyboard. Leaves any remembered app alone
/// if Blink is already in front (e.g. a break webview reloaded mid-break, or settings opened
/// during a long break's open lead-in) or if no front app is reported.
pub fn remember_front_app() {
    if let Some(pid) = front_app().filter(|&pid| pid > 0 && pid != i64::from(std::process::id())) {
        *BEFORE_BREAK.lock().unwrap_or_else(PoisonError::into_inner) = Some(pid as i32);
    }
}

/// Gives the keyboard back to the app that was in front before the break (when `give_back`; not
/// when the user has moved to the settings window). Called before hiding/destroying break windows
/// so AppKit never promotes an open Settings window on Desktop 1 and yanks the Space away.
pub fn return_to_front_app(app: &tauri::AppHandle, give_back: bool) {
    let before = BEFORE_BREAK
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take();
    if let Some(pid) = before.filter(|_| give_back) {
        activate(app, pid);
    }
}

/// Activates `pid` on the main thread, yielding cooperative activation first on macOS 14+.
fn activate_on_main(pid: i32) {
    objc2::rc::autoreleasepool(|_| {
        let Some(front) = NSRunningApplication::runningApplicationWithProcessIdentifier(pid) else {
            return;
        };
        // SAFETY: `sharedApplication` returns the singleton NSApplication on the main thread.
        let ns_app: Option<objc2::rc::Retained<NSObject>> =
            unsafe { msg_send![class!(NSApplication), sharedApplication] };
        if let Some(ns_app) = ns_app
            && ns_app.respondsToSelector(sel!(yieldActivationToApplication:))
        {
            // SAFETY: `ns_app` responds to `yieldActivationToApplication:` (macOS 14+).
            let () = unsafe { msg_send![&*ns_app, yieldActivationToApplication: &*front] };
        }
        front.activateWithOptions(NSApplicationActivationOptions::empty());
    });
}

/// Brings the app with this process id to the front, synchronously on the main thread so callers
/// that hide break windows immediately afterwards don't race AppKit's window promotion.
fn activate(app: &tauri::AppHandle, pid: i32) {
    if objc2::MainThreadMarker::new().is_some() {
        activate_on_main(pid);
        return;
    }
    let (done_tx, done_rx) = std::sync::mpsc::sync_channel::<()>(1);
    if app
        .run_on_main_thread(move || {
            activate_on_main(pid);
            let _ = done_tx.send(());
        })
        .is_ok()
    {
        let _ = done_rx.recv_timeout(Duration::from_secs(1));
    }
}

/// Keeps a click on `window` (the warning pill) from making Blink the app in front. The pill
/// can't take the keyboard, so macOS would give it to the one Blink window that can, and an open
/// settings window would jump in front of the user's work. This is what AppKit itself does for a
/// panel that doesn't activate its app; tao's windows are no panels, and the method is not a
/// public one, so it is asked for first. Without it, `give_back_front` puts things right.
pub fn never_activate(window: &WebviewWindow) {
    with_ns_window(window, |ns| {
        if ns.respondsToSelector(sel!(_setPreventsActivation:)) {
            // SAFETY: the window has the method; it takes one BOOL and returns nothing.
            let () = unsafe { msg_send![ns, _setPreventsActivation: true] };
        } else {
            log::warn!("a click on the warning will bring Blink to the front on this macOS");
        }
    });
}

/// After a click on the warning pill: if it did make Blink the app in front, the app the user was
/// in comes back. Not when they are focused in the settings window.
pub fn give_back_front(app: &tauri::AppHandle) {
    if app
        .get_webview_window(crate::surfaces::SETTINGS)
        .is_some_and(|w| w.is_focused().unwrap_or(false))
    {
        return;
    }
    let before = *LAST_IN_FRONT.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some((pid, seen)) = before
        && seen.elapsed() < JUST_IN_FRONT
        && front_app() == Some(i64::from(std::process::id()))
    {
        log::info!("a click on the warning brought Blink to the front; giving it back");
        activate(app, pid);
    }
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
    if screen_asleep() {
        return Fullscreen::default();
    }
    let own_pid = i64::from(std::process::id());
    let front = front_app().filter(|&pid| pid > 0 && pid != own_pid);
    if let Some(pid) = front {
        *LAST_IN_FRONT.lock().unwrap_or_else(PoisonError::into_inner) =
            Some((pid as i32, Instant::now()));
    }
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
    let windows = screen_windows();
    log_near_miss(layout::near_miss(&displays, &windows, front).as_ref());
    layout::fullscreen(&displays, &windows, front)
}

/// What the log last said about a window that may be fullscreen and was not taken for it.
static SAID_NEAR_MISS: Mutex<Option<[bool; 5]>> = Mutex::new(None);

/// Says in the log what spoke against a window that may be fullscreen (`layout::near_miss`), when
/// that changes, and again when a microphone comes into use: why a reminder covered a fullscreen
/// call is then answered by Blink.log. A maximised window makes such a line too, once.
fn log_near_miss(miss: Option<&NearMiss>) {
    let Some(miss) = miss else { return };
    let mut said = SAID_NEAR_MISS
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    if said.replace(miss.gist()) == Some(miss.gist()) {
        return;
    }
    let describe = |w: &ScreenWindow| {
        let r = w.rect;
        format!(
            "{} ({}x{} at {},{}, opacity {:.2})",
            app_name(w.owner),
            r.width,
            r.height,
            r.x,
            r.y,
            w.alpha
        )
    };
    // The first few say enough: the one in the way is in front.
    let others: Vec<String> = miss.others.iter().take(3).map(describe).collect();
    log::info!(
        "fullscreen: not counted: {}, {}, {} on a display of {}x{}; desktop behind it: {}; \
         fullscreen backdrop: {}; other apps' windows there: {}",
        describe(&miss.window),
        if miss.of_front_app {
            "in front"
        } else {
            "not the app in front"
        },
        if miss.fills {
            "as large as a fullscreen window"
        } else {
            "not as large as a fullscreen window"
        },
        miss.display.width,
        miss.display.height,
        if miss.desktop_behind { "yes" } else { "no" },
        if miss.backdrop { "yes" } else { "no" },
        if others.is_empty() {
            "none".to_owned()
        } else {
            format!("{} ({})", miss.others.len(), others.join(", "))
        }
    );
}

/// An app's name, for the log.
fn app_name(pid: i64) -> String {
    objc2::rc::autoreleasepool(|_| {
        NSRunningApplication::runningApplicationWithProcessIdentifier(pid as i32)
            .and_then(|app| app.localizedName())
            .map_or_else(|| format!("process {pid}"), |name| name.to_string())
    })
}

const fn fourcc(code: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*code)
}

const SYSTEM_OBJECT: u32 = 1;
const DEVICES: u32 = fourcc(b"dev#");
const DEFAULT_INPUT_DEVICE: u32 = fourcc(b"dIn ");
const DEVICE_IS_RUNNING_SOMEWHERE: u32 = fourcc(b"gone");
const DEVICE_STREAMS: u32 = fourcc(b"stm#");
const DEVICE_TRANSPORT_TYPE: u32 = fourcc(b"tran");
/// The processes that use audio, whether one of them records, and which devices it records from:
/// macOS 14.2 and later.
const PROCESSES: u32 = fourcc(b"prs#");
const PROCESS_IS_RUNNING_INPUT: u32 = fourcc(b"piri");
const PROCESS_DEVICES: u32 = fourcc(b"pdv#");
const BAD_PROPERTY_SIZE: i32 = fourcc(b"!siz") as i32;
const SCOPE_GLOBAL: u32 = fourcc(b"glob");
const SCOPE_INPUT: u32 = fourcc(b"inpt");
const SCOPE_OUTPUT: u32 = fourcc(b"outp");
const ELEMENT_MAIN: u32 = 0;

const fn audio_address(selector: u32, scope: u32) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress {
        selector,
        scope,
        element: ELEMENT_MAIN,
    }
}

fn audio_u32(object: u32, selector: u32) -> Option<u32> {
    let address = audio_address(selector, SCOPE_GLOBAL);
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

/// The size of a property's value in bytes.
fn audio_size(object: u32, address: &AudioObjectPropertyAddress) -> Option<u32> {
    let mut size: u32 = 0;
    // SAFETY: `size` is a valid out pointer.
    let status =
        unsafe { AudioObjectGetPropertyDataSize(object, address, 0, std::ptr::null(), &mut size) };
    (status == 0).then_some(size)
}

/// A property that is a list of audio objects (devices, processes).
fn audio_objects(object: u32, selector: u32, scope: u32) -> Option<Vec<u32>> {
    let address = audio_address(selector, scope);
    for attempt in 0..2 {
        let mut size = audio_size(object, &address)?;
        if size == 0 {
            return Some(Vec::new());
        }
        let mut objects = vec![0_u32; size as usize / size_of::<u32>()];
        size = (objects.len() * size_of::<u32>()) as u32;
        // SAFETY: `objects` has room for `size` bytes; the call writes at most that many and says
        // in `size` how many it wrote.
        let status = unsafe {
            AudioObjectGetPropertyData(
                object,
                &address,
                0,
                std::ptr::null(),
                &mut size,
                objects.as_mut_ptr().cast(),
            )
        };
        if status == 0 {
            // The list may have got shorter between the two calls.
            objects.truncate(size as usize / size_of::<u32>());
            return Some(objects);
        }
        // A device or process may have been added between the size and data queries.
        if status != BAD_PROPERTY_SIZE || attempt == 1 {
            return None;
        }
    }
    None
}

/// The microphones somebody is using, paired with their CoreAudio object ids. A device that
/// doesn't run is not looked at any further: this is asked every two seconds.
fn running_inputs() -> Vec<(u32, InputDevice)> {
    let default = audio_u32(SYSTEM_OBJECT, DEFAULT_INPUT_DEVICE).filter(|&device| device != 0);
    let has_streams = |device: u32, scope: u32| {
        audio_size(device, &audio_address(DEVICE_STREAMS, scope)).is_some_and(|size| size > 0)
    };
    audio_objects(SYSTEM_OBJECT, DEVICES, SCOPE_GLOBAL)
        // Without the list, the default input is still known.
        .unwrap_or_else(|| default.into_iter().collect())
        .into_iter()
        .filter(|&d| audio_u32(d, DEVICE_IS_RUNNING_SOMEWHERE).is_some_and(|running| running != 0))
        .filter(|&d| Some(d) == default || has_streams(d, SCOPE_INPUT))
        .map(|d| {
            (
                d,
                InputDevice {
                    kind: match audio_u32(d, DEVICE_TRANSPORT_TYPE).map(u32::to_be_bytes) {
                        Some([b'b', b'l', b't', b'n']) => DeviceKind::BuiltIn,
                        Some([b'b', b'l', b'u', b'e'] | [b'b', b'l', b'e', b'a']) => {
                            DeviceKind::Bluetooth
                        }
                        Some([b'u', b's', b'b', b' ']) => DeviceKind::Usb,
                        // Virtual, aggregate and auto-aggregate.
                        Some(
                            [b'v', b'i', b'r', b't']
                            | [b'g', b'r', b'u', b'p']
                            | [b'f', b'g', b'r', b'p'],
                        ) => DeviceKind::Virtual,
                        _ => DeviceKind::Other,
                    },
                    default: Some(d) == default,
                    plays: has_streams(d, SCOPE_OUTPUT),
                    running: true,
                },
            )
        })
        .collect()
}

/// The CoreAudio device ids currently being recorded from by any process (macOS 14.2 and later).
/// Returns `None` where macOS can't tell (before 14.2, or a CoreAudio error), and `Some(vec![])`
/// when macOS answered and no process is recording.
fn recording_devices() -> Option<Vec<u32>> {
    let processes = audio_objects(SYSTEM_OBJECT, PROCESSES, SCOPE_GLOBAL)?;
    let mut devices = Vec::new();
    for process in processes {
        if audio_u32(process, PROCESS_IS_RUNNING_INPUT).is_some_and(|running| running != 0)
            && let Some(used) = audio_objects(process, PROCESS_DEVICES, SCOPE_INPUT)
        {
            devices.extend(used);
        }
    }
    devices.sort_unstable();
    devices.dedup();
    Some(devices)
}

/// True while somebody is using a microphone, whichever it is (`blink_core::microphone`, with
/// tests). This reads device state only, so it needs no microphone permission and never turns a
/// microphone on.
pub fn microphone_in_use() -> bool {
    let devices = running_inputs();
    // Who records matters only for a device that also plays, and there are many to ask.
    let recording = devices
        .iter()
        .any(|(_, d)| d.plays)
        .then(recording_devices)
        .flatten();
    let device = microphone::in_use_on(&devices, recording.as_deref()).copied();
    log_microphone(device);
    device.is_some()
}

/// Says in the log which kind of microphone is in use, when that changes. Not its name, which is
/// often the user's own.
fn log_microphone(device: Option<InputDevice>) {
    static SAID: Mutex<Option<InputDevice>> = Mutex::new(None);
    let before = std::mem::replace(
        &mut *SAID.lock().unwrap_or_else(PoisonError::into_inner),
        device,
    );
    if before == device {
        return;
    }
    let Some(device) = device else {
        log::info!("microphone: no longer in use");
        return;
    };
    log::info!(
        "microphone: in use: {}{}",
        match device.kind {
            DeviceKind::BuiltIn => "the built-in one",
            DeviceKind::Bluetooth => "a Bluetooth one",
            DeviceKind::Usb => "a USB one",
            DeviceKind::Virtual => "a virtual one",
            DeviceKind::Other => "another one",
        },
        if device.default {
            ""
        } else {
            ", not the default input"
        }
    );
    if before.is_none() {
        // A call begins: the log says once more how its window measures.
        *SAID_NEAR_MISS
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = None;
    }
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
    let focused = !above && window.is_focused().unwrap_or(false);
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
            // Keep `FullScreenAuxiliary` while focused (e.g. Settings opened over a break on a
            // fullscreen Space) so AppKit doesn't immediately evict it back to Desktop 1.
            if !focused && !ns.isKeyWindow() {
                ns.setCollectionBehavior(NSWindowCollectionBehavior::Default);
            }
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
