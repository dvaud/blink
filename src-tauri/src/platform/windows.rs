//! Windows: Win32 idle time, the shell's "quiet hours" state for fullscreen apps, and the
//! privacy registry for microphone use.

use tauri::WebviewWindow;
use windows_sys::Win32::{
    Foundation::HWND,
    System::SystemInformation::GetTickCount,
    UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO},
    UI::Shell::{
        QUNS_BUSY, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN,
        SHQueryUserNotificationState,
    },
    UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowThreadProcessId, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE,
        SWP_NOSIZE, SWP_SHOWWINDOW, SetWindowPos,
    },
};
use winreg::{RegKey, enums::HKEY_CURRENT_USER};

pub fn idle_ms() -> u64 {
    let mut info = LASTINPUTINFO {
        cbSize: size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    // SAFETY: `info` is a valid, correctly sized LASTINPUTINFO.
    if unsafe { GetLastInputInfo(&mut info) } == 0 {
        return 0;
    }
    // Both are milliseconds since boot and wrap together after ~49 days.
    u64::from(unsafe { GetTickCount() }.wrapping_sub(info.dwTime))
}

/// Whether the window in front is one of Blink's own.
fn blink_in_front() -> bool {
    let mut pid = 0;
    // SAFETY: plain calls; a null foreground window leaves `pid` at 0.
    unsafe { GetWindowThreadProcessId(GetForegroundWindow(), &mut pid) };
    pid == std::process::id()
}

/// True while a fullscreen app, a Direct3D game or presentation mode is active: the same signal
/// Windows uses to hold back its own notifications. Blink in front is never "a fullscreen app":
/// its own break screen covers the display and has the focus.
pub fn fullscreen_app_in_front() -> bool {
    if blink_in_front() {
        return false;
    }
    let mut state = 0;
    // SAFETY: `state` is a valid out pointer.
    if unsafe { SHQueryUserNotificationState(&mut state) } != 0 {
        return false;
    }
    matches!(
        state,
        QUNS_BUSY | QUNS_RUNNING_D3D_FULL_SCREEN | QUNS_PRESENTATION_MODE
    )
}

/// Windows records microphone use per app under the privacy "consent store". An app that has
/// started but not stopped using the microphone has `LastUsedTimeStop == 0`. Desktop apps are one
/// level deeper, under `NonPackaged`.
pub fn microphone_in_use() -> bool {
    const KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone";
    RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(KEY)
        .is_ok_and(|key| any_app_using(&key, 2))
}

fn any_app_using(key: &RegKey, depth: u8) -> bool {
    key.enum_keys().flatten().any(|name| {
        let Ok(app) = key.open_subkey(&name) else {
            return false;
        };
        let start = app.get_value::<u64, _>("LastUsedTimeStart").unwrap_or(0);
        let stop = app.get_value::<u64, _>("LastUsedTimeStop");
        (start > 0 && matches!(stop, Ok(0))) || (depth > 1 && any_app_using(&app, depth - 1))
    })
}

/// Overlays are made topmost and click-through by Tauri; nothing extra is needed on Windows.
pub fn prepare_overlay(_window: &WebviewWindow) {}

/// Puts an ordinary window (settings) above the topmost break screens, or back.
pub fn set_above_overlays(window: &WebviewWindow, above: bool) {
    let _ = window.set_always_on_top(above);
}

/// Shows a window on top without taking keyboard focus from the app the user is typing in.
pub fn show_without_focus(window: &WebviewWindow) {
    match window.hwnd() {
        Ok(hwnd) => {
            // SAFETY: `hwnd` is a live window handle owned by this process.
            unsafe {
                SetWindowPos(
                    hwnd.0 as HWND,
                    HWND_TOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
            }
        }
        Err(_) => {
            let _ = window.show();
        }
    }
}
