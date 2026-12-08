//! Windows: Win32 idle time, the shell's "quiet hours" state for fullscreen apps, and the
//! privacy registry with the audio engine's sessions for microphone use.

use std::sync::{Mutex, PoisonError};

use tauri::WebviewWindow;
use windows::Win32::{
    Media::Audio::{
        AudioSessionStateActive, DEVICE_STATE_ACTIVE, IAudioSessionManager2, IMMDevice,
        IMMDeviceEnumerator, MMDeviceEnumerator, eCapture,
    },
    System::Com::{CLSCTX_ALL, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx},
};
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

/// Whether an app is recording from a microphone right now.
///
/// Windows records microphone use per app under the privacy "consent store": an app that has
/// started but not stopped using the microphone has `LastUsedTimeStop == 0`. Desktop apps are one
/// level deeper, under `NonPackaged`. That record alone can't be trusted: an app that crashed, was
/// ended or lost its microphone while recording never writes its stop time, and would hold the
/// reminders back until it next records. So a listed app counts only while a recording really
/// runs on an input device, which the audio engine knows (`recording_runs`). If the engine can't
/// be asked, the record decides, as it did before.
pub fn microphone_in_use() -> bool {
    const KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone";
    let mut apps = Vec::new();
    if let Ok(key) = RegKey::predef(HKEY_CURRENT_USER).open_subkey(KEY) {
        apps_using(&key, 2, &mut apps);
    }
    // An app that updates into a new folder (Discord's `app-1.0.9004`) is listed once per version.
    apps.sort_unstable();
    apps.dedup();
    // Nothing listed: the usual case, and the audio engine isn't asked at all.
    let recording = (!apps.is_empty()).then(recording_runs);
    let in_use = matches!(recording, Some(Ok(true) | Err(_)));
    log_microphone(apps, recording);
    in_use
}

/// The apps the consent store lists as using the microphone now, by name.
fn apps_using(key: &RegKey, depth: u8, found: &mut Vec<String>) {
    for name in key.enum_keys().flatten() {
        let Ok(app) = key.open_subkey(&name) else {
            continue;
        };
        let start = app.get_value::<u64, _>("LastUsedTimeStart").unwrap_or(0);
        let stop = app.get_value::<u64, _>("LastUsedTimeStop");
        if start > 0 && matches!(stop, Ok(0)) {
            found.push(app_name(&name).to_owned());
        }
        if depth > 1 {
            apps_using(&app, depth - 1, found);
        }
    }
}

/// A desktop app's key is its path with `#` for `\` ("C:#Program Files#Zoom#bin#Zoom.exe"), a
/// Store app's its package family ("Microsoft.WindowsCamera_8wekyb3d8bbwe").
fn app_name(key: &str) -> &str {
    match key.rsplit_once('#') {
        Some((_, exe)) => exe,
        None => key.split_once('_').map_or(key, |(name, _)| name),
    }
}

/// True while any app has a recording running on any input device: an audio session on a capture
/// endpoint is "active" exactly while one of its streams runs. This reads the audio engine's
/// state only and never opens a microphone.
fn recording_runs() -> windows::core::Result<bool> {
    thread_local! {
        // COM for this thread, for good: the ticker thread lives as long as the app does. A
        // thread that already has COM in another mode can use it as it is, so the result is
        // not looked at.
        static COM: () = {
            // SAFETY: plain call; never balanced by CoUninitialize, the thread keeps COM.
            let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        };
    }
    COM.with(|()| ());
    // SAFETY: COM is initialised on this thread, and every interface is used on it and dropped
    // before returning.
    unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let devices = enumerator.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE)?;
        for index in 0..devices.GetCount()? {
            // A device unplugged in the meantime is no reason to give up on the others.
            if devices
                .Item(index)
                .and_then(|device| device_records(&device))
                .unwrap_or(false)
            {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// Whether a stream is running in any of the device's audio sessions.
///
/// # Safety
/// COM must be initialised on the calling thread.
unsafe fn device_records(device: &IMMDevice) -> windows::core::Result<bool> {
    // SAFETY: the caller's; a fresh session manager each time, since its list of sessions is
    // the one from when it was made.
    unsafe {
        let manager: IAudioSessionManager2 = device.Activate(CLSCTX_ALL, None)?;
        let sessions = manager.GetSessionEnumerator()?;
        for index in 0..sessions.GetCount()? {
            if sessions.GetSession(index)?.GetState()? == AudioSessionStateActive {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// Says in `Blink.log` who has the microphone, when that changes: "the microphone is in use" is
/// no help to a tester without the app's name, least of all when Windows got it wrong.
fn log_microphone(apps: Vec<String>, recording: Option<windows::core::Result<bool>>) {
    static SAID: Mutex<Option<(Vec<String>, Option<bool>)>> = Mutex::new(None);
    let now = (
        apps,
        recording.as_ref().and_then(|r| r.as_ref().ok().copied()),
    );
    let mut said = SAID.lock().unwrap_or_else(PoisonError::into_inner);
    if said.as_ref() == Some(&now) {
        return;
    }
    let names = now.0.join(", ");
    match &recording {
        Some(Ok(true)) => log::info!("microphone: in use by {names}"),
        Some(Ok(false)) => log::info!(
            "microphone: Windows lists {names} as using it, but nothing is recording; \
             not counted"
        ),
        Some(Err(err)) => log::warn!(
            "microphone: Windows lists {names} as using it; the audio engine couldn't be \
             asked ({err}), so that is taken as true"
        ),
        None if said.is_some() => log::info!("microphone: no app is listed as using it any more"),
        None => {}
    }
    *said = Some(now);
}

/// Overlays are made topmost and click-through by Tauri; nothing extra is needed on Windows.
pub fn prepare_overlay(_window: &WebviewWindow) {}

/// Only macOS has a title bar the tour can reach under.
pub fn set_seamless_title_bar(_window: &WebviewWindow, _on: bool) {}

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
