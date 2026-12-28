//! Windows: Win32 idle time, the shell's "quiet hours" state and the app windows' rectangles for
//! fullscreen apps, the privacy registry with the audio engine's sessions for microphone use, and
//! the desktop's windows for the apps that are open.

use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::{Mutex, PoisonError};

use blink_core::layout::{self, FrontWindow, FullscreenApps, Rect, ViewedWindow};
use blink_core::{DesktopApp, Fullscreen};
use tauri::WebviewWindow;
use windows::Win32::{
    Media::Audio::{
        AudioSessionStateActive, DEVICE_STATE_ACTIVE, IAudioSessionManager2, IMMDevice,
        IMMDeviceEnumerator, MMDeviceEnumerator, eCapture,
    },
    System::Com::{CLSCTX_ALL, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx},
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HWND, INVALID_HANDLE_VALUE, LPARAM, RECT},
    Graphics::Dwm::{DWM_CLOAKED_APP, DWMWA_CLOAKED, DwmGetWindowAttribute},
    Graphics::Gdi::{EnumDisplayMonitors, HDC, HMONITOR},
    Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW},
    System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    },
    System::SystemInformation::GetTickCount,
    System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    },
    UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO},
    UI::Shell::{
        QUNS_BUSY, QUNS_NOT_PRESENT, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN,
        SHQueryUserNotificationState,
    },
    UI::WindowsAndMessaging::{
        EnumChildWindows, EnumWindows, GW_OWNER, GWL_EXSTYLE, GWL_STYLE, GetClassNameW,
        GetForegroundWindow, GetShellWindow, GetWindow, GetWindowLongW, GetWindowRect,
        GetWindowTextLengthW, GetWindowThreadProcessId, HWND_TOPMOST, IsIconic, IsWindowVisible,
        IsZoomed, RemovePropW, SW_HIDE, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        SWP_NOZORDER, SWP_SHOWWINDOW, SetPropW, SetWindowLongW, SetWindowPos, ShowWindow,
        WS_CAPTION, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT,
        WS_MAXIMIZEBOX, WS_THICKFRAME,
    },
};
use windows_sys::core::BOOL;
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

/// True while the user is not present at the desktop: locked screen, screensaver, or switched
/// user session (`QUNS_NOT_PRESENT`).
pub fn screen_asleep() -> bool {
    let mut state = 0;
    // SAFETY: `state` is a valid out pointer.
    unsafe { SHQueryUserNotificationState(&mut state) == 0 && state == QUNS_NOT_PRESENT }
}

/// Whether the window in front is one of Blink's own.
fn blink_in_front() -> bool {
    let mut pid = 0;
    // SAFETY: plain calls; a null foreground window leaves `pid` at 0.
    unsafe { GetWindowThreadProcessId(GetForegroundWindow(), &mut pid) };
    pid == std::process::id()
}

/// Where the fullscreen apps are. Whether the user is in one is the shell's word, the signal
/// Windows holds back its own notifications by: a fullscreen app, a Direct3D game or
/// presentation mode. It says nothing about which monitor, so the app windows are measured as
/// well (`layout::fullscreen_on_top`, with tests): the monitors whose window in front covers
/// them, and whether the shell's word is about a monitor the user is not working on. Blink in
/// front is never "a fullscreen app": its own break screen covers the display and has the focus.
/// Nor is Blink's window over a display the user's app is not on: the shell counts that too.
///
/// The shell's word can end once another window is in front, the Start menu over a game too. So
/// the fullscreen apps it named are followed from then on (`FullscreenApps`, with tests).
pub fn fullscreen() -> Fullscreen {
    static APPS: Mutex<FullscreenApps> = Mutex::new(FullscreenApps::new());
    let own = blink_in_front();
    let mut state = 0;
    // SAFETY: `state` is a valid out pointer.
    if unsafe { SHQueryUserNotificationState(&mut state) } != 0 {
        state = 0;
    }
    let shell_says = !own && matches!(state, QUNS_BUSY | QUNS_RUNNING_D3D_FULL_SCREEN);
    // SAFETY: plain calls on a window handle, which fail harmlessly if the window is gone.
    let front = unsafe {
        let front = GetForegroundWindow();
        (!front.is_null())
            .then(|| window_rect(front))
            .flatten()
            .map(|rect| FrontWindow {
                id: front as isize,
                rect,
                maximised: is_maximised(front),
                shell: shell_window(front),
                desktop: desktop_window(front),
            })
    };
    let monitors = monitors();
    let (windows, own_windows) = windows_on_view();
    let apps: Vec<Rect> = windows.iter().filter(|w| w.app).map(|w| w.rect).collect();
    let seen = layout::fullscreen_on_top(&monitors, &apps, &own_windows, front, shell_says);
    log_shell_state(state, own);
    log_fullscreen(shell_says, &seen);
    // The shell's desktop (`Progman` / `WorkerW`) is no app's window: nothing to follow.
    let front = front.filter(|f| !f.desktop);
    let seen = APPS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .follow(&monitors, &windows, front, seen);
    log_open(&seen, shell_says);
    // Presentation mode is the user's own word that they are presenting, wherever the slides are.
    let presenting = !own && state == QUNS_PRESENTATION_MODE;
    Fullscreen {
        in_front: seen.in_front || presenting,
        open: seen.open || presenting,
        ..seen
    }
}

/// Maximised with window chrome: not fullscreen, though it spans its display when the taskbar
/// hides itself. Borderless fullscreen games don't use `WS_MAXIMIZE` (`IsZoomed`); maximised apps
/// with custom title bars (Chromium, Electron) may omit `WS_CAPTION` while keeping
/// `WS_THICKFRAME` or `WS_MAXIMIZEBOX`.
fn is_maximised(window: HWND) -> bool {
    // SAFETY: plain calls on a window handle, which fail harmlessly if the window is gone.
    unsafe {
        if IsZoomed(window) == 0 {
            return false;
        }
        let style = GetWindowLongW(window, GWL_STYLE) as u32;
        style & WS_CAPTION == WS_CAPTION || style & (WS_THICKFRAME | WS_MAXIMIZEBOX) != 0
    }
}

fn window_class(window: HWND) -> String {
    // Class names are at most 256 characters long.
    let mut name = [0u16; 257];
    // SAFETY: the buffer's length is given with it; the call fails harmlessly (0 characters) if
    // the window is gone.
    unsafe { GetClassNameW(window, name.as_mut_ptr(), name.len() as i32) };
    from_wide(&name)
}

/// Whether `window` is the desktop wallpaper host (`Progman` or `WorkerW`).
fn desktop_window(window: HWND) -> bool {
    // SAFETY: plain call; returns null if no shell window exists.
    window == unsafe { GetShellWindow() } || window_class(window) == "WorkerW"
}

/// Whether the window is one of Windows' own that open over whatever the user is doing: the Start
/// menu, the search, the notifications and the calendar (all "CoreWindow"s, which an app's own
/// never is at the top level: it sits in a frame), the taskbar, and the Alt+Tab switcher.
fn shell_window(window: HWND) -> bool {
    const CLASSES: [&str; 12] = [
        "Windows.UI.Core.CoreWindow",
        "Shell_TrayWnd",
        "Shell_SecondaryTrayWnd",
        "NotifyIconOverflowWindow",
        "TopLevelWindowForOverflowXamlIsland",
        "ControlCenterWindow",
        "XamlExplorerHostIslandWindow",
        "MultitaskingViewFrame",
        "TaskSwitcherWnd",
        "ForegroundStaging",
        "Shell_InputSwitchTopLevelWindow",
        "TaskListThumbnailWnd",
    ];
    CLASSES.contains(&window_class(window).as_str())
}

/// Says in the log when the shell starts or stops reporting a fullscreen app, and which kind:
/// a fullscreen app in front holds or minimises the reminders (and withdraws a warning that is
/// showing), so why a break came minimised, or not at all, is then answered by Blink.log.
fn log_shell_state(state: i32, own: bool) {
    static SAID: Mutex<i32> = Mutex::new(0);
    let word = match state {
        QUNS_BUSY => Some("a fullscreen app is in front"),
        QUNS_RUNNING_D3D_FULL_SCREEN => Some("a Direct3D app is running fullscreen"),
        QUNS_PRESENTATION_MODE => Some("presentation mode is on"),
        _ => None,
    };
    let key = if word.is_some() { state } else { 0 };
    let mut said = SAID.lock().unwrap_or_else(PoisonError::into_inner);
    if *said == key {
        return;
    }
    *said = key;
    match word {
        // Blink's own window in front: its break screen covers the display, and is no app.
        Some(what) if own => {
            log::info!("fullscreen: Windows says {what}, but it is Blink's: not counted");
        }
        Some(what) => log::info!("fullscreen: Windows says {what}"),
        None => log::info!("fullscreen: Windows no longer reports a fullscreen app"),
    }
}

/// Says in the log when Windows reports a fullscreen app that the user is not in (it is on
/// another monitor), and when that ends: why a break came in full "over a fullscreen app" is
/// then answered by Blink.log.
fn log_fullscreen(shell_says: bool, seen: &Fullscreen) {
    static SAID: Mutex<bool> = Mutex::new(false);
    let elsewhere = shell_says && !seen.in_front;
    let mut said = SAID.lock().unwrap_or_else(PoisonError::into_inner);
    if *said != elsewhere {
        *said = elsewhere;
        if elsewhere {
            log::info!(
                "fullscreen: Windows reports a fullscreen app, but the window in front leaves \
                 its monitor open while another app or Blink's own window covers a monitor; not \
                 counted as in front"
            );
        }
    }
}

/// Says in the log when a fullscreen app stays open though Windows no longer reports it (another
/// window is in front, such as the Start menu), and when that ends: why reminders wait then, or
/// come minimised, is answered by Blink.log.
fn log_open(seen: &Fullscreen, shell_says: bool) {
    static SAID: Mutex<bool> = Mutex::new(false);
    let behind = seen.open && !shell_says;
    let mut said = SAID.lock().unwrap_or_else(PoisonError::into_inner);
    if *said != behind {
        *said = behind;
        if behind {
            log::info!(
                "fullscreen: the fullscreen app is still open behind the window in front, or on \
                 another monitor"
            );
        } else {
            log::info!("fullscreen: no fullscreen app is open behind another window any more");
        }
    }
}

/// A window's rectangle in physical pixels of the desktop, if it has one.
fn window_rect(window: HWND) -> Option<Rect> {
    let mut r = RECT::default();
    // SAFETY: `r` is a valid RECT; the call fails harmlessly if the window is gone.
    if unsafe { GetWindowRect(window, &mut r) } == 0 {
        return None;
    }
    let rect = rect_of(&r);
    (rect.width > 0.0 && rect.height > 0.0).then_some(rect)
}

fn rect_of(r: &RECT) -> Rect {
    Rect {
        x: f64::from(r.left),
        y: f64::from(r.top),
        width: f64::from(r.right - r.left),
        height: f64::from(r.bottom - r.top),
    }
}

/// `EnumDisplayMonitors` callback: collects every monitor's rectangle.
///
/// # Safety
/// `found` must be the `*mut Vec<Rect>` the enumeration was started with.
unsafe extern "system" fn collect_monitor(
    _monitor: HMONITOR,
    _dc: HDC,
    rect: *mut RECT,
    found: LPARAM,
) -> BOOL {
    // SAFETY: the caller's; Windows passes the monitor's rectangle, and the vector outlives the
    // enumeration, which runs on this thread.
    unsafe {
        if let Some(rect) = rect.as_ref() {
            (*(found as *mut Vec<Rect>)).push(rect_of(rect));
        }
    }
    1 // go on
}

/// Every monitor of the desktop, in physical pixels.
fn monitors() -> Vec<Rect> {
    let mut found: Vec<Rect> = Vec::new();
    // SAFETY: `collect_monitor` gets the vector it expects, which lives until the call returns.
    unsafe {
        EnumDisplayMonitors(
            std::ptr::null_mut(),
            std::ptr::null(),
            Some(collect_monitor),
            &mut found as *mut Vec<Rect> as LPARAM,
        );
    }
    found
}

/// The windows on view, front to back: the other programs', and the rectangles of Blink's own.
/// Minimised ones and ones kept from view are not among them.
///
/// App windows are the ones Alt+Tab lists (`app_window`), without Windows' own (`shell_window`,
/// the desktop) and windows no app is "in": click-through overlays (a game overlay, a screen
/// dimmer) and ones that never take the focus.
///
/// Blink's own are all its windows on view (light overlays, break screens, the pill, settings):
/// the shell counts one that covers a display as a fullscreen app (`layout::fullscreen_on_top`).
fn windows_on_view() -> (Vec<ViewedWindow>, Vec<Rect>) {
    let mut windows: Vec<HWND> = Vec::new();
    // SAFETY: `collect_window` gets the vector it expects, which lives until the call returns;
    // the other calls are plain calls on window handles that fail harmlessly if a window is gone.
    unsafe {
        if EnumWindows(
            Some(collect_window),
            &mut windows as *mut Vec<HWND> as LPARAM,
        ) == 0
        {
            return (Vec::new(), Vec::new());
        }
        let own_pid = std::process::id();
        let shell = GetShellWindow();
        let (own, others): (Vec<HWND>, Vec<HWND>) = windows
            .into_iter()
            .filter(|&window| {
                IsWindowVisible(window) != 0 && IsIconic(window) == 0 && !cloaked(window)
            })
            .partition(|&window| window_pid(window) == own_pid);
        let others = others
            .into_iter()
            .filter_map(|window| {
                let rect = window_rect(window)?;
                let overlay = (GetWindowLongW(window, GWL_EXSTYLE) as u32)
                    & (WS_EX_TRANSPARENT | WS_EX_NOACTIVATE)
                    != 0;
                Some(ViewedWindow {
                    id: window as isize,
                    rect,
                    app: app_window(window) && !overlay && window != shell && !shell_window(window),
                    maximised: is_maximised(window),
                })
            })
            .collect();
        (others, own.into_iter().filter_map(window_rect).collect())
    }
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
            let Ok(session) = sessions.GetSession(index) else {
                continue;
            };
            if session
                .GetState()
                .is_ok_and(|state| state == AudioSessionStateActive)
            {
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

/// The host of every Store app's window: the app itself is the process of a window inside it.
const FRAME_HOST: &str = "applicationframehost.exe";

/// `EnumWindows` and `EnumChildWindows` callback: collects every window handle.
///
/// # Safety
/// `found` must be the `*mut Vec<HWND>` the enumeration was started with.
unsafe extern "system" fn collect_window(window: HWND, found: LPARAM) -> BOOL {
    // SAFETY: the caller's; the vector outlives the enumeration, which runs on this thread.
    unsafe { (*(found as *mut Vec<HWND>)).push(window) };
    1 // go on
}

/// The process a window belongs to (0 if the window is gone).
fn window_pid(window: HWND) -> u32 {
    let mut pid = 0;
    // SAFETY: plain call; a window that no longer exists leaves `pid` at 0.
    unsafe { GetWindowThreadProcessId(window, &mut pid) };
    pid
}

/// Whether a top-level window is an app's window as a user counts them, the way Alt+Tab does:
/// shown (minimised counts), not owned by another window (a dialog), not a tool window (the
/// taskbar, the desktop, floating palettes) and with a title.
fn app_window(window: HWND) -> bool {
    // SAFETY: plain calls on a window handle; each fails harmlessly if the window is gone.
    unsafe {
        IsWindowVisible(window) != 0
            && GetWindow(window, GW_OWNER).is_null()
            && (GetWindowLongW(window, GWL_EXSTYLE) as u32) & WS_EX_TOOLWINDOW == 0
            && GetWindowTextLengthW(window) > 0
    }
}

/// The DWM cloaking reason bitmask (0 if not cloaked or unavailable).
fn cloak_reason(window: HWND) -> u32 {
    let mut cloaked = 0u32;
    // SAFETY: `cloaked` is a DWORD, which is what DWMWA_CLOAKED writes, and its size is given.
    let result = unsafe {
        DwmGetWindowAttribute(
            window,
            DWMWA_CLOAKED as u32,
            (&mut cloaked as *mut u32).cast(),
            size_of::<u32>() as u32,
        )
    };
    if result == 0 { cloaked } else { 0 }
}

/// Whether the window is kept from view though "visible": one on another virtual desktop, or a
/// Store app's that Windows holds ready in the background.
fn cloaked(window: HWND) -> bool {
    cloak_reason(window) != 0
}

/// A NUL-terminated UTF-16 buffer as text, up to the NUL.
fn from_wide(buffer: &[u16]) -> String {
    let len = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
    String::from_utf16_lossy(&buffer[..len])
}

/// Text as a NUL-terminated UTF-16 string.
fn to_wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Every running process's program file name ("chrome.exe"), by process id.
fn process_names() -> HashMap<u32, String> {
    let mut names = HashMap::new();
    // SAFETY: the snapshot handle is checked and closed; `entry` is a correctly sized
    // PROCESSENTRY32W, which is what the two calls fill in.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return names;
        }
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut more = Process32FirstW(snapshot, &mut entry);
        while more != 0 {
            names.insert(entry.th32ProcessID, from_wide(&entry.szExeFile));
            more = Process32NextW(snapshot, &mut entry);
        }
        CloseHandle(snapshot);
    }
    names
}

/// The programs that have a window open, as `(process id, program file name)`, one entry per
/// window. A Store app's window belongs to a host process shared by all of them; the app is
/// the process of a window inside it. `on_view_only` leaves out the windows that are kept from
/// view (`cloaked`): good for a list to choose from, which would otherwise offer the helpers
/// Windows keeps there; wrong for "is it open", which an app on another virtual desktop is.
fn programs_with_windows(on_view_only: bool) -> Vec<(u32, String)> {
    let mut windows: Vec<HWND> = Vec::new();
    // SAFETY: `collect_window` gets the vector it expects, which lives until the call returns.
    if unsafe {
        EnumWindows(
            Some(collect_window),
            &mut windows as *mut Vec<HWND> as LPARAM,
        )
    } == 0
    {
        return Vec::new();
    }
    let own_pid = std::process::id();
    let names = process_names();
    let name_of = |pid: u32| names.get(&pid).filter(|name| !name.is_empty());
    let mut programs = Vec::new();
    for window in windows {
        if !app_window(window) {
            continue;
        }
        let reason = cloak_reason(window);
        // Suspended UWP/Store apps stay in EnumWindows with `DWM_CLOAKED_APP`; ignore them even
        // when `!on_view_only`, while keeping `DWM_CLOAKED_SHELL` (other virtual desktops).
        if (on_view_only && reason != 0) || (reason & DWM_CLOAKED_APP) != 0 {
            continue;
        }
        let mut pid = window_pid(window);
        if name_of(pid).is_some_and(|name| name.eq_ignore_ascii_case(FRAME_HOST)) {
            let mut inside: Vec<HWND> = Vec::new();
            // SAFETY: as above.
            unsafe {
                EnumChildWindows(
                    window,
                    Some(collect_window),
                    &mut inside as *mut Vec<HWND> as LPARAM,
                );
            }
            // No window of another process inside: a frame Windows holds ready, with no app.
            match inside
                .into_iter()
                .map(window_pid)
                .find(|&p| p != 0 && p != pid)
            {
                Some(app) => pid = app,
                None => continue,
            }
        }
        if pid == 0 || pid == own_pid {
            continue;
        }
        if let Some(name) = name_of(pid) {
            programs.push((pid, name.clone()));
        }
    }
    programs
}

/// The full path of a process's program file, NUL-terminated, if Windows lets us ask.
fn process_path(pid: u32) -> Option<Vec<u16>> {
    // SAFETY: the handle is checked and closed; the buffer's length is passed in `len`, which
    // comes back as the number of characters written, without the NUL.
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return None;
        }
        let mut path = vec![0u16; 1024];
        let mut len = path.len() as u32 - 1;
        let ok = QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut len);
        CloseHandle(process);
        if ok == 0 {
            return None;
        }
        path.truncate(len as usize);
        path.push(0);
        Some(path)
    }
}

/// A program's name as Task Manager shows it: the "file description" in its version resource
/// ("Google Chrome" for chrome.exe). `None` for a program without one.
fn file_description(path: &[u16]) -> Option<String> {
    // SAFETY: `path` is NUL-terminated (`process_path`). The version data is copied into `data`,
    // whose size the first call gave; `VerQueryValueW` hands out pointers into `data`, which are
    // read before it is dropped and without assuming any alignment.
    unsafe {
        let size = GetFileVersionInfoSizeW(path.as_ptr(), std::ptr::null_mut());
        if size == 0 {
            return None;
        }
        let mut data = vec![0u8; size as usize];
        if GetFileVersionInfoW(path.as_ptr(), 0, size, data.as_mut_ptr().cast()) == 0 {
            return None;
        }
        let query = |what: &str| -> Option<(*const u8, usize)> {
            let what = to_wide(what);
            let mut value: *mut c_void = std::ptr::null_mut();
            let mut len = 0u32;
            let found = VerQueryValueW(data.as_ptr().cast(), what.as_ptr(), &mut value, &mut len);
            (found != 0 && !value.is_null() && len > 0)
                .then_some((value as *const u8, len as usize))
        };
        // The languages the strings come in: pairs of a language and a code page, 16 bits each.
        // The first is the one the program was made in.
        let (pair, bytes) = query("\\VarFileInfo\\Translation")?;
        if bytes < 4 {
            return None;
        }
        let language = pair.cast::<u16>().read_unaligned();
        let code_page = pair.add(2).cast::<u16>().read_unaligned();
        // A string's length is in characters, and includes its NUL.
        let (text, chars) = query(&format!(
            "\\StringFileInfo\\{language:04x}{code_page:04x}\\FileDescription"
        ))?;
        let text: Vec<u16> = (0..chars)
            .map(|i| text.add(2 * i).cast::<u16>().read_unaligned())
            .collect();
        let text = from_wide(&text).trim().to_owned();
        (!text.is_empty()).then_some(text)
    }
}

/// "vlc" for "vlc.exe".
fn without_exe(name: &str) -> &str {
    match name.len().checked_sub(4) {
        Some(at) if name.is_char_boundary(at) && name[at..].eq_ignore_ascii_case(".exe") => {
            &name[..at]
        }
        _ => name,
    }
}

/// The apps with a window on view now (minimised counts), each by its program file name
/// ("chrome.exe": what tells it apart, whatever folder it runs from) and its name as Task
/// Manager shows it. Without Blink itself.
pub fn open_apps() -> Vec<DesktopApp> {
    let mut apps: Vec<DesktopApp> = Vec::new();
    for (pid, id) in programs_with_windows(true) {
        if apps.iter().any(|app| app.is(&id)) {
            continue;
        }
        let name = process_path(pid)
            .and_then(|path| file_description(&path))
            .unwrap_or_else(|| without_exe(&id).to_owned());
        apps.push(DesktopApp { id, name });
    }
    apps
}

/// The program file names of the apps that have a window open, on any virtual desktop.
pub fn open_app_ids() -> Vec<String> {
    let mut ids: Vec<String> = programs_with_windows(false)
        .into_iter()
        .map(|(_, name)| name)
        .collect();
    ids.sort_unstable();
    ids.dedup();
    ids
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
///
/// This goes around tao, which then still believes the window hidden: any window flag changed
/// through tao afterwards (click-through, say) makes it apply its belief and hide the window
/// again. So a window shown here changes its click-through with `set_click_through` and is hidden
/// with `hide`, never through tao alone. (A long break's screen on a second monitor vanished
/// when its open seconds ended: tao's `set_ignore_cursor_events` hid it.)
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

/// Lets the clicks through the window or takes them back, as tao's `set_ignore_cursor_events`
/// does (the same two styles), but without tao rewriting the window's style from what it
/// believes: see `show_without_focus`.
pub fn set_click_through(window: &WebviewWindow, on: bool) -> tauri::Result<()> {
    let hwnd = window.hwnd()?.0 as HWND;
    let bits = WS_EX_TRANSPARENT | WS_EX_LAYERED;
    // SAFETY: `hwnd` is a live window handle owned by this process; the calls fail harmlessly
    // if it is gone.
    unsafe {
        let style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        let next = if on { style | bits } else { style & !bits };
        if next != style {
            SetWindowLongW(hwnd, GWL_EXSTYLE, next as i32);
            SetWindowPos(
                hwnd,
                std::ptr::null_mut(),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
    }
    Ok(())
}

/// Hides a window, also one shown by `show_without_focus`: tao, believing that one hidden
/// already, does nothing when asked. Through tao first, so that it believes the window hidden
/// either way and shows it when next asked to.
pub fn hide(window: &WebviewWindow) {
    let _ = window.hide();
    if let Ok(hwnd) = window.hwnd() {
        // SAFETY: `hwnd` is a live window handle owned by this process.
        unsafe { ShowWindow(hwnd.0 as HWND, SW_HIDE) };
    }
}

/// The window property by which the shell leaves a window out when it looks for fullscreen apps.
/// Without it, any window that covers a display counts, a transparent click-through one too: a
/// light overlay over the user's work made Windows report a fullscreen app (and hold back its
/// own notifications, and put the taskbar under it). It must be set before the window is first
/// shown; set later, the shell has already counted the window.
const NOT_FULLSCREEN: windows_sys::core::PCWSTR = windows_sys::core::w!("NonRudeHWND");

/// Keeps the shell from taking the window for a fullscreen app (`NOT_FULLSCREEN`). For the light
/// overlays, which are only light over the user's work; not for the break screens, which close
/// the screen and so cover the taskbar as a fullscreen app does.
pub fn mark_not_fullscreen(window: &WebviewWindow) {
    match window.hwnd() {
        // SAFETY: `hwnd` is a live window handle owned by this process; the property holds a
        // plain flag, no handle that would need freeing.
        Ok(hwnd) => unsafe {
            if SetPropW(
                hwnd.0 as HWND,
                NOT_FULLSCREEN,
                std::ptr::without_provenance_mut(1),
            ) == 0
            {
                log::warn!(
                    "{} could not be marked as no fullscreen app",
                    window.label()
                );
            }
        },
        Err(err) => log::warn!("{} has no window handle: {err}", window.label()),
    }
}

/// Takes the window's properties off before it is destroyed, as Windows asks of whoever set them.
pub fn before_destroy(window: &WebviewWindow) {
    if let Ok(hwnd) = window.hwnd() {
        // SAFETY: `hwnd` is a live window handle owned by this process; removing a property it
        // doesn't have does nothing.
        unsafe { RemovePropW(hwnd.0 as HWND, NOT_FULLSCREEN) };
    }
}
