//! The app's windows ("surfaces"): per-monitor overlays, the warning toast and settings.
//!
//! - Blink nudge overlays: one per monitor, created hidden shortly before a reminder they draw
//!   is due and let go when nothing is (`keep_light`), so a nudge starts at once and they hold
//!   no memory in between. Click-through and never focused. They also draw the light of the
//!   pre-break warning (behind the pill, and on the screen edges before the break), and the
//!   minimal reminders, breaks included: those cover nothing and take no click.
//! - Break screens: one per monitor, created when the pre-break warning starts (hidden behind
//!   the warning) and closed after the break, so nothing heavy sits in memory between breaks.
//! - Toast: the pre-break warning pill on the primary monitor, in a window just big enough for
//!   it, so the rest of the screen stays clickable.
//!
//! Every overlay learns about its monitor through `surface_info`. The geometry itself is computed
//! in `blink_core::layout`.
//!
//! A reminder is not the same on every monitor: on one with a fullscreen app, while the user
//! works on another, it is only its line of light, or nothing (`plan_reminder`). The windows
//! are not asked to work that out: each is told what its monitor shows (`engine::emit`,
//! `current_phase`), and which monitor has the pill, the keyboard and the chime
//! (`SurfaceInfo::lead`).
//!
//! The nudge overlays are hidden most of the time they exist, and the minimal reminders are
//! drawn by nothing else. So they are checked whenever they have something to draw
//! (`engine::watch_overlays`): each page says when it has loaded and answers a ping
//! (`surface_alive`), and overlays that stay silent are built again.

use crate::{engine, platform, shortcuts};
use blink_core::layout::{self, Display, Form, Fullscreen, Plan, Rect, SurfaceInfo};
use blink_core::{PhaseKind, RemindPolicy, TourCue, TourEffect, TourEffectPayload};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::webview::PageLoadEvent;
use tauri::{
    AppHandle, Emitter, Manager, Monitor, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

#[derive(Default)]
pub struct Surfaces {
    info: Mutex<HashMap<String, SurfaceInfo>>,
    /// How the reminder that started last is laid out over the displays (`plan_reminder`).
    plan: Mutex<Plan>,
    /// The displays the nudge overlays were built for.
    nudge_layout: Mutex<Vec<Display>>,
    /// The display rectangles the current break screens were built for.
    break_layout: Mutex<Vec<Rect>>,
    generation: AtomicU32,
    /// Incremented whenever break screens are prepared or explicitly closed, so a delayed
    /// teardown from an earlier break never kills a newer one.
    break_gen: AtomicU64,
    /// Incremented whenever the warning toast is opened/repositioned, so a delayed teardown from
    /// an earlier warning never kills a newer toast.
    toast_gen: AtomicU64,
    /// When each nudge overlay's page last said it is loaded and listening.
    alive: Mutex<HashMap<String, Instant>>,
    /// Held while the overlays are being checked, so two checks don't both rebuild them.
    checking: Mutex<()>,
    /// When the nudge overlays were last wanted (`ensure_nudges`, `keep_light`). Held while they
    /// are built or let go, so a reminder that wants them never finds them going.
    light: Mutex<Option<Instant>>,
    /// Minimum time until which nudge overlays are kept alive (e.g. for a custom-length blink
    /// nudge or a tour outro), even if a full break starts meanwhile.
    light_hold_until: Mutex<Option<Instant>>,
}

impl Surfaces {
    fn info(&self) -> MutexGuard<'_, HashMap<String, SurfaceInfo>> {
        self.info.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn alive(&self) -> MutexGuard<'_, HashMap<String, Instant>> {
        self.alive.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn plan(&self) -> MutexGuard<'_, Plan> {
        self.plan.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn light(&self) -> MutexGuard<'_, Option<Instant>> {
        self.light.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// Whether the settings window should welcome the user: true on the first run, until the
/// settings window it opened by itself is closed.
pub struct Welcome(AtomicBool);

impl Welcome {
    pub fn new(first_run: bool) -> Self {
        Self(AtomicBool::new(first_run))
    }

    pub fn get(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }
}

/// The settings window said it shows the welcome tour (`set_tour_open`). Reminders wait while it
/// does (`Hold::Tour`): the ticker passes [`tour_showing`] to the scheduler as a signal.
#[derive(Default)]
pub struct Tour {
    open: AtomicBool,
    /// Monotonic counter incremented on each `TourEffect::Intro` so a timed-out wait thread from
    /// an earlier tour click cannot send a stale `TourCue::Skipped` to a newer tour.
    run: AtomicU64,
}

/// The settings page shows the welcome tour (`true`) or no longer does (`false`). Cleared by the
/// shell too when the window is destroyed or its page loads again, so a page that died with the
/// tour open can't leave the reminders held.
pub fn set_tour_open(app: &AppHandle, open: bool) {
    if app.state::<Tour>().open.swap(open, Ordering::Relaxed) != open {
        log::info!("welcome tour {}", if open { "opened" } else { "closed" });
    }
}

/// The welcome tour is open in a settings window that can be seen: one that is hidden or
/// minimised holds nothing (it shows nothing to explain a reminder away).
pub fn tour_showing(app: &AppHandle) -> bool {
    app.state::<Tour>().open.load(Ordering::Relaxed)
        && app
            .get_webview_window(SETTINGS)
            .is_some_and(|w| w.is_visible().unwrap_or(true) && !w.is_minimized().unwrap_or(false))
}

/// The event the nudge overlays answer with `surface_alive`.
const PING: &str = "blink://ping";
/// The event that triggers fullscreen onboarding tour effects (`intro` / `outro`) on the light
/// overlays.
pub const TOUR_EFFECT: &str = "blink://tour-effect";
/// The event that tells the settings window how the `intro` effect is getting on (`TourCue`): it
/// shows the tour's first page while the lids are closed.
pub const TOUR_CUE: &str = "blink://tour-cue";
/// How long a tour effect waits for a freshly created primary nudge overlay to finish loading.
const TOUR_OVERLAY_WAIT: Duration = Duration::from_millis(1500);

const NUDGE: &str = "nudge-";
const BREAK: &str = "break-";
pub const TOAST: &str = "toast";
pub const SETTINGS: &str = "settings";
/// The warning pill's window, in points: the pill with room for its shadow. The pill has a fixed
/// size in points like the system's own banners (`.toast` in `overlay.css`), not one that grows
/// with the screen.
const TOAST_SIZE: (f64, f64) = (420.0, 76.0);
/// The window's distance from the top of the screen, in design units. The pill sits 12 points
/// below the window's top.
const TOAST_TOP: f64 = 1.1;
/// The least distance from the top of the screen, in points: the menu bar on macOS, which the
/// window would otherwise cover and make unclickable.
const TOAST_TOP_MIN: f64 = if cfg!(target_os = "macos") { 38.0 } else { 0.0 };

/// A monitor in desktop units: points on macOS, physical pixels elsewhere.
fn display(m: &Monitor, primary: bool) -> Display {
    let (p, s, f) = (m.position(), m.size(), m.scale_factor());
    // macOS reports physical sizes but positions windows in points.
    let points = if cfg!(target_os = "macos") { f } else { 1.0 };
    Display {
        rect: Rect {
            x: f64::from(p.x) / points,
            y: f64::from(p.y) / points,
            width: f64::from(s.width) / points,
            height: f64::from(s.height) / points,
        },
        primary,
        scale: f / points,
    }
}

pub fn displays(app: &AppHandle) -> Vec<Display> {
    let primary = app.primary_monitor().ok().flatten();
    let mut monitors = app.available_monitors().unwrap_or_default();
    if monitors.is_empty() {
        monitors.extend(primary.clone());
    }
    let displays = monitors
        .iter()
        .map(|m| {
            let is_primary = primary
                .as_ref()
                .is_some_and(|p| p.position() == m.position() && p.size() == m.size());
            display(m, is_primary)
        })
        .collect();
    // Linux only, where Blink runs to be tested: one display may stand in for several.
    #[cfg(not(any(windows, target_os = "macos")))]
    let displays = platform::split_for_test(displays);
    displays
}

/// Decides how the reminder that starts now is laid out over the displays, from the `fullscreen`
/// snapshot captured for that reminder: on a display with a fullscreen app, while the user works
/// on another, the reminder is only its line, or nothing ("Reminders in fullscreen apps"). The plan holds
/// until the next reminder starts: the windows are told accordingly (`form`, `info`), and the
/// warning pill opens on the display that leads.
pub fn plan_reminder(app: &AppHandle, fullscreen: &Fullscreen) -> Plan {
    let policy = engine::lock(app)
        .scheduler
        .settings()
        .smart_pause
        .fullscreen;
    // The displays are asked for only when there is something to decide.
    let plan = if fullscreen.in_front || fullscreen.displays.is_empty() {
        Plan::default()
    } else {
        Plan::new(&displays(app), fullscreen, policy)
    };
    if let Some(form) = plan.aside_form() {
        log::info!(
            "a fullscreen app is on another display ({}): this reminder {} there",
            plan.aside_count(),
            if form == Form::Hidden {
                "is not shown"
            } else {
                "is minimised"
            }
        );
    }
    *app.state::<Surfaces>().plan() = plan.clone();
    plan
}

/// How the reminder that started last is drawn on the display of the window `label`. Windows
/// that are no overlay (settings, the pill) get every event as it is.
pub fn form(app: &AppHandle, label: &str) -> Form {
    let surfaces = app.state::<Surfaces>();
    let rect = surfaces.info().get(label).map(|info| info.rect);
    rect.map_or(Form::AsSent, |rect| surfaces.plan().form(rect))
}

/// Moves a window onto its rectangle, in desktop units.
fn place(window: &WebviewWindow, rect: Rect) -> tauri::Result<()> {
    if cfg!(target_os = "macos") {
        // Size first on macOS: AppKit's bottom-left `setContentSize:` anchor otherwise grows the
        // window upward off the top of the screen when resizing after positioning.
        window.set_size(tauri::LogicalSize::new(rect.width, rect.height))?;
        window.set_position(tauri::LogicalPosition::new(rect.x, rect.y))?;
    } else {
        // Position first: moving onto a monitor with another scale may resize the window.
        window.set_position(tauri::PhysicalPosition::new(rect.x as i32, rect.y as i32))?;
        window.set_size(tauri::PhysicalSize::new(
            rect.width as u32,
            rect.height as u32,
        ))?;
    }
    Ok(())
}

/// A hidden, frameless, always-on-top window for an overlay page, sized for `rect` on `display`.
/// The size is set at creation as well as by [`place`]: GTK ignores later resizes of a
/// non-resizable window.
fn overlay_builder<'a>(
    app: &'a AppHandle,
    label: &str,
    page: &str,
    display: &Display,
    rect: Rect,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    WebviewWindowBuilder::new(app, label, WebviewUrl::App(page.into()))
        .inner_size(rect.width / display.scale, rect.height / display.scale)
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
        // macOS: the first click on a window of an inactive app reaches the page (the toast's
        // buttons would otherwise need two clicks, and it can never become active).
        .accept_first_mouse(true)
}

fn windows_with(app: &AppHandle, prefix: &str) -> Vec<WebviewWindow> {
    app.webview_windows()
        .into_iter()
        .filter(|(label, _)| label.starts_with(prefix))
        .map(|(_, w)| w)
        .collect()
}

fn close_all(app: &AppHandle, prefix: &str) {
    let surfaces = app.state::<Surfaces>();
    for window in windows_with(app, prefix) {
        surfaces.info().remove(window.label());
        surfaces.alive().remove(window.label());
        platform::before_destroy(&window);
        // Not `close`: that asks the page first, and a page that hangs (the reason overlays
        // are replaced) would keep its window, and its place in the list, for good.
        if let Err(err) = window.destroy() {
            log::warn!("could not close {}: {err}", window.label());
        }
    }
}

/// Creates one overlay per display. Labels carry a generation number because a closed window's
/// label can stay taken for a moment.
fn create_overlays(
    app: &AppHandle,
    prefix: &str,
    page: &str,
    click_through: bool,
    displays: &[Display],
) {
    let surfaces = app.state::<Surfaces>();
    let generation = surfaces.generation.fetch_add(1, Ordering::Relaxed);
    for (i, (display, info)) in displays.iter().zip(layout::surfaces(displays)).enumerate() {
        let label = format!("{prefix}{generation}-{i}");
        // Registered before the window exists: its page may ask as soon as it loads.
        surfaces.info().insert(label.clone(), info);
        let built = overlay_builder(app, &label, page, display, info.rect)
            .focusable(!click_through)
            .build()
            .and_then(|window| {
                // Prepare window level and collection behaviour before sizing/positioning.
                platform::prepare_overlay(&window);
                place(&window, info.rect)?;
                if click_through && !CLICK_THROUGH_ON_SHOW {
                    window.set_ignore_cursor_events(true)?;
                }
                // The light overlays are only light over the user's work: never a fullscreen
                // app to the OS. Before they are first shown, or it doesn't hold.
                if click_through {
                    platform::mark_not_fullscreen(&window);
                }
                Ok(window)
            });
        if let Err(err) = built {
            log::error!("could not create {label}: {err}");
            surfaces.info().remove(&label);
        }
    }
}

/// GTK can't change the input shape of a window that was never shown (tao panics and the event
/// loop dies), so on Linux the nudge overlays become click-through when they are shown.
const CLICK_THROUGH_ON_SHOW: bool = cfg!(target_os = "linux");

/// Shows an overlay once its page has drawn its first frame. Breaks take the keyboard focus;
/// nudges and the toast appear without stealing it from the app in front.
pub fn show(window: &WebviewWindow, focus: bool) {
    let app = window.app_handle();
    if window.label().starts_with(BREAK) && !break_is_active(app) {
        log::debug!("ignoring late show for {}", window.label());
        return;
    }
    #[cfg(target_os = "macos")]
    if focus && window.label().starts_with(BREAK) {
        platform::remember_front_app();
    }
    if focus {
        let _ = window.show();
        let _ = window.set_focus();
    } else {
        platform::show_without_focus(window);
    }
    if window.label().starts_with(BREAK) {
        // A long break skipped in its open first seconds leaves its screens click-through, and
        // they may be the ones the next break is shown on.
        if let Err(err) = platform::set_click_through(window, false) {
            log::warn!("{} could not take the clicks: {err}", window.label());
        }
    }
    if !window.label().starts_with(NUDGE) {
        return;
    }
    if CLICK_THROUGH_ON_SHOW && let Err(err) = window.set_ignore_cursor_events(true) {
        log::warn!("could not make {} click-through: {err}", window.label());
    }
    let phase = engine::lock(app).scheduler.current();
    // The nudge overlays draw the light behind the warning pill. Whichever of the two shows
    // last would be in front, so put the pill back on top whenever a warning is active (do not
    // rely solely on `is_visible()`, which can race with async `orderFrontRegardless` on macOS).
    if let Some(toast) = app.get_webview_window(TOAST)
        && (phase.is_some_and(|c| c.phase == PhaseKind::Warning)
            || toast.is_visible().unwrap_or(false))
    {
        platform::show_without_focus(&toast);
    }
    // Keep visible full-screen break windows above the light overlays.
    if phase.is_some_and(|c| c.phase == PhaseKind::Break && !c.minimal) {
        for brk in windows_with(app, BREAK) {
            if brk.is_visible().unwrap_or(false) {
                platform::show_without_focus(&brk);
            }
        }
    }
}

/// Shows a break screen while the screen is still the user's: on top, but taking neither the
/// keyboard from the app in front nor the clicks, which pass through it. A long break starts so,
/// with its light over the user's work, so they can finish a thought; `take` ends it.
pub fn show_open(window: &WebviewWindow) {
    if window.label().starts_with(BREAK) && !break_is_active(window.app_handle()) {
        log::debug!("ignoring late show_open for {}", window.label());
        return;
    }
    let pass_through = |window: &WebviewWindow| {
        if let Err(err) = platform::set_click_through(window, true) {
            log::warn!("could not make {} click-through: {err}", window.label());
        }
    };
    if !CLICK_THROUGH_ON_SHOW {
        pass_through(window);
    }
    platform::show_without_focus(window);
    if CLICK_THROUGH_ON_SHOW {
        pass_through(window);
    }
    log::info!(
        "{} is shown open: the screen is still the user's",
        window.label()
    );
}

/// A break screen shown with `show_open` takes the screen: clicks reach it again, and with
/// `focus` (the display that leads) it takes the keyboard as any break screen does.
pub fn take(window: &WebviewWindow, focus: bool) {
    let app = window.app_handle();
    if window.label().starts_with(BREAK) && !break_is_active(app) {
        log::debug!("ignoring late take for {}", window.label());
        return;
    }
    let policy = engine::lock(app)
        .scheduler
        .settings()
        .smart_pause
        .fullscreen;
    if policy != RemindPolicy::Always {
        let fullscreen = platform::fullscreen();
        if fullscreen.in_front {
            log::info!("a fullscreen app came to the front: the break gives way to it");
            // On every display at once: the app may be on another one than this window.
            for screen in windows_with(app, BREAK) {
                platform::hide(&screen);
            }
            // Not hidden alone: the break would run on unseen, and end with its chime over the app.
            engine::give_way(app, fullscreen);
            return;
        }
    }
    if focus && !settings_focused(app) {
        show(window, true);
    } else if let Err(err) = platform::set_click_through(window, false) {
        log::warn!("{} could not take the clicks: {err}", window.label());
    }
    log::info!("{} has taken the screen", window.label());
}

/// Makes sure there is a hidden nudge overlay on every display. Returns true when their pages
/// may not be listening yet: the overlays had to be (re)created, or one made a moment ago (for a
/// nudge that was already due when it was built, say) has not said that it has loaded.
pub fn ensure_nudges(app: &AppHandle) -> bool {
    let surfaces = app.state::<Surfaces>();
    let mut wanted = surfaces.light();
    *wanted = Some(Instant::now());
    if build_nudges(app, false) {
        return true;
    }
    let alive = surfaces.alive();
    windows_with(app, NUDGE)
        .iter()
        .any(|w| !alive.contains_key(w.label()))
}

/// The nudge overlays were just used: they stay for `LIGHT_LINGER` from now.
pub fn light_used(app: &AppHandle) {
    *app.state::<Surfaces>().light() = Some(Instant::now());
}

/// Keeps the nudge overlays alive for at least `duration` from now (e.g. for a custom-length
/// blink nudge or a tour outro), even if a full break starts meanwhile.
pub fn hold_light_for(app: &AppHandle, duration: Duration) {
    let until = Instant::now() + duration;
    let surfaces = app.state::<Surfaces>();
    let mut hold = surfaces
        .light_hold_until
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if hold.is_none_or(|prev| prev < until) {
        *hold = Some(until);
    }
    *surfaces.light() = Some(Instant::now());
}

/// How long before the light is due (`Scheduler::light_due_within`) the nudge overlays are
/// built: time for their pages to load and their shader to compile, with plenty to spare.
pub const LIGHT_AHEAD_MS: u64 = 15_000;

/// How long the nudge overlays stay once nothing wants them: what they were playing has ended by
/// then (a nudge, a minimal break's way out, or a tour effect).
const LIGHT_LINGER: Duration = Duration::from_secs(15);

/// How long the nudge overlays stay once a full break has taken over the screen (and no aside
/// display needs a minimal line): the warning light handover finishes within ~1.05 s, so letting
/// them go after 2 s avoids holding both full-screen WebGL2 overlays in memory during the break.
const BREAK_LIGHT_LINGER: Duration = Duration::from_secs(2);

/// How long the ticker waits before it builds the nudge overlays again when they could not be.
const LIGHT_RETRY: Duration = Duration::from_secs(10);

/// Keeps the nudge overlays only while they have something to draw, or soon will, and lets them
/// go in between: a loaded page holds tens of megabytes for the minutes between reminders, more
/// than everything else in Blink together. Called on every tick. `due`: the scheduler's
/// `light_due_within(LIGHT_AHEAD_MS)`. `full_break`: a break that closes the screen is on, which
/// the overlays draw only as its line beside a fullscreen app on another display.
///
/// While the welcome tour is open they stay so its outro plays without waiting; opening Settings
/// alone does not hold them (the "Blink nudge" button and tour intro build them on demand via
/// `ensure_nudges`). A reminder that comes sooner than foreseen (a call ends with a nudge
/// overdue) builds them itself and plays once they have loaded (`watch_overlays`).
pub fn keep_light(app: &AppHandle, due: bool, full_break: bool) {
    let surfaces = app.state::<Surfaces>();
    let wanted = due
        || tour_showing(app)
        || (full_break && surfaces.plan().aside_form() == Some(Form::Minimal));
    let built = !windows_with(app, NUDGE).is_empty();
    if wanted {
        if built {
            *surfaces.light() = Some(Instant::now());
            let current = displays(app);
            let stale = *surfaces
                .nudge_layout
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                != current;
            if stale && let Ok(_checking) = surfaces.checking.try_lock() {
                build_nudges(app, false);
            }
        } else if surfaces
            .light()
            .is_none_or(|at| at.elapsed() >= LIGHT_RETRY)
        {
            // Not on every tick when building them fails: the reminder tries again itself.
            ensure_nudges(app);
        }
        return;
    }
    if !built {
        return;
    }
    let blink_secs = u64::from(engine::lock(app).scheduler.settings().blink.duration_secs);
    let linger = if full_break {
        BREAK_LIGHT_LINGER
    } else {
        LIGHT_LINGER.max(Duration::from_secs(blink_secs.saturating_add(5)))
    };
    let held = surfaces
        .light_hold_until
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .is_some_and(|until| Instant::now() < until);
    let mut last = surfaces.light();
    if held || last.is_some_and(|at| at.elapsed() < linger) {
        return;
    }
    // A check of the overlays is under way (`engine::watch_overlays`): they stay until it is done.
    let Ok(_checking) = surfaces.checking.try_lock() else {
        return;
    };
    log::info!("letting the nudge overlays go until the next reminder");
    close_all(app, NUDGE);
    surfaces
        .nudge_layout
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clear();
    *last = None;
}

/// Replaces the nudge overlays with new ones: their pages stopped answering.
pub fn rebuild_nudges(app: &AppHandle) {
    build_nudges(app, true);
}

fn build_nudges(app: &AppHandle, anyway: bool) -> bool {
    let displays = displays(app);
    let surfaces = app.state::<Surfaces>();
    let mut layout = surfaces
        .nudge_layout
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if !anyway && *layout == displays && windows_with(app, NUDGE).len() == displays.len() {
        return false;
    }
    log::info!("building nudge overlays for {} display(s)", displays.len());
    close_all(app, NUDGE);
    create_overlays(app, NUDGE, "nudge.html", true, &displays);
    *layout = displays;
    true
}

/// A nudge overlay's page is loaded and listening (it says so when it starts, and when pinged).
pub fn mark_alive(app: &AppHandle, label: &str) {
    if label.starts_with(NUDGE) {
        let surfaces = app.state::<Surfaces>();
        surfaces.alive().insert(label.to_owned(), Instant::now());
    }
}

/// Asks every nudge overlay to say that it is listening.
pub fn ping_nudges(app: &AppHandle) {
    if let Err(err) = app.emit(PING, ()) {
        log::warn!("could not ping the overlays: {err}");
    }
}

fn send_tour_effect(app: &AppHandle, payload: &TourEffectPayload) {
    if let Err(err) = app.emit(TOUR_EFFECT, payload) {
        log::warn!("could not emit tour effect {:?}: {err}", payload.effect);
        if payload.effect == TourEffect::Intro {
            send_tour_cue(app, TourCue::Skipped);
        }
    }
}

/// Passes a cue of the `intro` effect on to the settings window, which waits for the lids to close
/// before it shows the tour (and shows it with a plain fade when they won't).
pub fn send_tour_cue(app: &AppHandle, cue: TourCue) {
    log::debug!("tour intro: {cue:?}");
    if let Err(err) = app.emit_to(SETTINGS, TOUR_CUE, cue) {
        log::warn!("could not pass the tour cue {cue:?} on: {err}");
    }
}

/// Plays a fullscreen onboarding tour effect (`intro` or `outro`) on the primary light overlay.
/// When the overlays are still loading (such as right after first-run startup), waits briefly on a
/// background thread for the primary overlay to report alive before emitting, and skips the effect
/// if it does not answer in time so a stale animation never plays late.
pub fn emit_tour_effect(app: &AppHandle, effect: TourEffect) {
    let run = if effect == TourEffect::Intro {
        app.state::<Tour>().run.fetch_add(1, Ordering::SeqCst) + 1
    } else {
        app.state::<Tour>().run.load(Ordering::SeqCst)
    };
    if effect == TourEffect::Intro {
        let skip_for_break = break_is_active(app);
        let skip_for_fullscreen = {
            let engine = engine::lock(app);
            engine.scheduler.settings().smart_pause.fullscreen == RemindPolicy::Never
                && engine.fullscreen.in_front
        };
        if skip_for_break || skip_for_fullscreen {
            log::info!(
                "skipping tour intro overlay: {}",
                if skip_for_break {
                    "a break screen is active"
                } else {
                    "a fullscreen app is in front"
                }
            );
            send_tour_cue(app, TourCue::Skipped);
            return;
        }
    } else if effect == TourEffect::Outro {
        hold_light_for(app, Duration::from_secs(6));
    }
    let payload = TourEffectPayload {
        effect,
        platform: std::env::consts::OS,
    };
    let started = Instant::now();
    if !ensure_nudges(app) {
        send_tour_effect(app, &payload);
        return;
    }
    let thread_app = app.clone();
    let thread_payload = payload.clone();
    if let Err(err) = std::thread::Builder::new()
        .name("blink-tour-effect".into())
        .spawn(move || {
            // Ping any overlay that was already listening before `started` so its timestamp
            // refreshes while we wait for the primary overlay to answer.
            ping_nudges(&thread_app);
            if !primary_nudge_alive(&thread_app, started, TOUR_OVERLAY_WAIT) {
                log::info!(
                    "skipping tour effect {:?}: primary overlay did not answer in time",
                    thread_payload.effect
                );
                if thread_payload.effect == TourEffect::Intro
                    && thread_app.state::<Tour>().run.load(Ordering::SeqCst) == run
                {
                    send_tour_cue(&thread_app, TourCue::Skipped);
                }
                return;
            }
            if thread_payload.effect == TourEffect::Intro
                && thread_app.state::<Tour>().run.load(Ordering::SeqCst) != run
            {
                return;
            }
            send_tour_effect(&thread_app, &thread_payload);
        })
    {
        log::warn!("could not wait for overlays before tour effect: {err}");
        send_tour_effect(app, &payload);
    }
}

/// Waits up to `patience` for the primary nudge overlay (the only overlay that plays tour effects)
/// to have said it is alive since `since`.
fn primary_nudge_alive(app: &AppHandle, since: Instant, patience: Duration) -> bool {
    let surfaces = app.state::<Surfaces>();
    let deadline = Instant::now() + patience;
    loop {
        let primary = {
            let info = surfaces.info();
            windows_with(app, NUDGE)
                .into_iter()
                .find(|w| info.get(w.label()).is_some_and(|i| i.primary))
                .map(|w| w.label().to_owned())
        };
        if let Some(label) = primary
            && surfaces.alive().get(&label).is_some_and(|at| *at >= since)
        {
            return true;
        }
        let no_displays = surfaces
            .nudge_layout
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_empty();
        if no_displays || Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Waits up to `patience` for every nudge overlay to have said it is alive since `since`.
/// False when one stayed silent, or when a display has no overlay at all (its window could not
/// be created): nothing would draw the reminder there. With no display there is nothing to wait
/// for.
pub fn nudges_alive(app: &AppHandle, since: Instant, patience: Duration) -> bool {
    let surfaces = app.state::<Surfaces>();
    let deadline = Instant::now() + patience;
    loop {
        let wanted = surfaces
            .nudge_layout
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .len();
        let overlays = windows_with(app, NUDGE);
        let missing = wanted.saturating_sub(overlays.len());
        let silent = {
            let alive = surfaces.alive();
            overlays
                .iter()
                .filter(|w| alive.get(w.label()).is_none_or(|at| *at < since))
                .count()
        };
        if silent + missing == 0 {
            return true;
        }
        if Instant::now() >= deadline {
            log::warn!("{silent} light overlay(s) did not answer, {missing} missing");
            return false;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Runs `check` with no other overlay check running: a second one waits for the first, and then
/// finds the overlays already mended.
pub fn checking<T>(app: &AppHandle, check: impl FnOnce() -> T) -> T {
    let surfaces = app.state::<Surfaces>();
    let _guard = surfaces.checking.lock().unwrap_or_else(|e| e.into_inner());
    check()
}

/// Creates the break screens (hidden) unless they already exist for the current display layout.
pub fn ensure_breaks(app: &AppHandle) {
    let surfaces = app.state::<Surfaces>();
    surfaces.break_gen.fetch_add(1, Ordering::SeqCst);
    let current = displays(app);
    let rects: Vec<Rect> = current.iter().map(|d| d.rect).collect();
    let mut layout = surfaces
        .break_layout
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let existing = windows_with(app, BREAK);
    if !existing.is_empty() && existing.len() == current.len() && *layout == rects {
        return;
    }
    if !existing.is_empty() {
        log::info!(
            "display layout changed; rebuilding break screens for {} display(s)",
            current.len()
        );
        close_all(app, BREAK);
    }
    create_overlays(app, BREAK, "break.html", false, &current);
    *layout = rects;
}

/// Closes the break screens now: a minimal break doesn't use them.
pub fn close_breaks(app: &AppHandle) {
    app.state::<Surfaces>()
        .break_gen
        .fetch_add(1, Ordering::SeqCst);
    let in_settings = settings_focused(app);
    #[cfg(target_os = "macos")]
    if !in_settings {
        after_breaks(app, false);
    }
    close_all(app, BREAK);
    app.state::<Surfaces>()
        .break_layout
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clear();
    #[cfg(target_os = "macos")]
    if in_settings {
        after_breaks(app, true);
    }
    #[cfg(not(target_os = "macos"))]
    after_breaks(app, in_settings);
}

/// Hides the break screens and hands focus back after `outro`, then destroys them after an extra
/// `chime_tail` (while a completed break's chime finishes ringing), unless a new warning or break
/// has started by then.
pub fn close_breaks_later(app: &AppHandle, outro: Duration, chime_tail: Duration) {
    let generation = app.state::<Surfaces>().break_gen.load(Ordering::SeqCst);
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(outro);
        if app.state::<Surfaces>().break_gen.load(Ordering::SeqCst) != generation
            || engine::lock(&app).scheduler.current().is_some()
        {
            return;
        }
        let in_settings = settings_focused(&app);
        #[cfg(target_os = "macos")]
        if !in_settings {
            after_breaks(&app, false);
        }
        if chime_tail.is_zero() {
            close_all(&app, BREAK);
            app.state::<Surfaces>()
                .break_layout
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clear();
            #[cfg(target_os = "macos")]
            if in_settings {
                after_breaks(&app, true);
            }
            #[cfg(not(target_os = "macos"))]
            after_breaks(&app, in_settings);
            return;
        }
        for window in windows_with(&app, BREAK) {
            platform::hide(&window);
        }
        #[cfg(target_os = "macos")]
        if in_settings {
            after_breaks(&app, true);
        }
        #[cfg(not(target_os = "macos"))]
        after_breaks(&app, in_settings);
        std::thread::sleep(chime_tail);
        if app.state::<Surfaces>().break_gen.load(Ordering::SeqCst) == generation
            && engine::lock(&app).scheduler.current().is_none()
        {
            close_all(&app, BREAK);
            app.state::<Surfaces>()
                .break_layout
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clear();
        }
    });
}

pub fn open_toast(app: &AppHandle) {
    app.state::<Surfaces>()
        .toast_gen
        .fetch_add(1, Ordering::SeqCst);
    let displays = displays(app);
    // The primary display, unless a fullscreen app keeps the warning off it.
    let plan = app.state::<Surfaces>().plan().clone();
    let Some(lead) = plan.lead(&displays) else {
        log::warn!("no display for the warning toast");
        return;
    };
    let unit = layout::unit(lead);
    let (width, height) = TOAST_SIZE;
    let top = (TOAST_TOP * unit).max(TOAST_TOP_MIN);
    let rect = layout::top_centre(lead, width, height, top);
    if let Some(existing) = app.get_webview_window(TOAST) {
        // Reposition to the current lead display instead of keeping a stale monitor rect.
        if let Err(err) = place(&existing, rect) {
            log::warn!("could not reposition existing warning toast: {err}");
        }
        return;
    }
    let built = overlay_builder(app, TOAST, "toast.html", lead, rect)
        .focusable(false)
        .build()
        .and_then(|window| {
            platform::prepare_overlay(&window);
            place(&window, rect)?;
            #[cfg(target_os = "macos")]
            platform::never_activate(&window);
            Ok(window)
        });
    if let Err(err) = built {
        log::error!("could not create the warning toast: {err}");
    }
}

/// A button of `window` was clicked. On the warning pill that leaves the user's app in front
/// (macOS; on Windows the pill is a window that is never activated): an open settings window
/// must not jump forward because the user snoozed a break.
pub fn clicked(window: &WebviewWindow) {
    #[cfg(target_os = "macos")]
    if window.label() == TOAST {
        platform::give_back_front(window.app_handle());
    }
    #[cfg(not(target_os = "macos"))]
    let _ = window;
}

/// Closes the toast after its fade-out, unless another warning has opened by then.
pub fn close_toast_later(app: &AppHandle, delay: Duration) {
    let generation = app.state::<Surfaces>().toast_gen.load(Ordering::SeqCst);
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(delay);
        if app.state::<Surfaces>().toast_gen.load(Ordering::SeqCst) != generation {
            return;
        }
        let warning = engine::lock(&app)
            .scheduler
            .current()
            .is_some_and(|c| c.phase == PhaseKind::Warning);
        if !warning && let Some(window) = app.get_webview_window(TOAST) {
            // Destroy rather than close so a hung toast webview cannot wedge future warnings.
            let _ = window.destroy();
        }
    });
}

/// macOS: while the settings window is open, Blink is an ordinary app, in the Dock and in ⌘Tab
/// with its menus in the menu bar, so the window can't get lost behind other apps. Without it,
/// Blink lives only in the menu bar.
fn in_dock(app: &AppHandle, shown: bool) {
    #[cfg(target_os = "macos")]
    {
        use tauri::ActivationPolicy::{Accessory, Regular};
        if let Err(err) = app.set_activation_policy(if shown { Regular } else { Accessory }) {
            log::warn!("could not change the Dock icon: {err}");
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, shown);
}

/// Whether the settings window has the keyboard. Asked before the break screens close: once they
/// are gone, macOS hands the keyboard to the settings window anyway.
fn settings_focused(app: &AppHandle) -> bool {
    app.get_webview_window(SETTINGS)
        .is_some_and(|w| w.is_focused().unwrap_or(false))
}

/// Once the break screens are closed: settings becomes an ordinary window again, and on macOS the
/// keyboard goes back to the app that had it before the break, unless the user was in settings.
fn after_breaks(app: &AppHandle, in_settings: bool) {
    settings_above_breaks(app, false);
    #[cfg(target_os = "macos")]
    platform::return_to_front_app(app, !in_settings);
    #[cfg(not(target_os = "macos"))]
    let _ = in_settings;
}

/// A break is on and covers the screen (not a warning, not a minimal break).
fn break_is_active(app: &AppHandle) -> bool {
    engine::lock(app)
        .scheduler
        .current()
        .is_some_and(|c| c.phase == PhaseKind::Break && !c.minimal)
}

/// Settings opened during a break that covers the screen (⌘, or the menu) shows above the break
/// screens, and goes back to an ordinary window when they close.
fn settings_above_breaks(app: &AppHandle, above: bool) {
    if let Some(window) = app.get_webview_window(SETTINGS) {
        platform::set_above_overlays(&window, above);
    }
}

/// Shows the settings window, creating it if needed. Call it off the main thread: creating a
/// window from a synchronous handler on the main thread can deadlock on Windows.
pub fn open_settings(app: &AppHandle) {
    // Serialize concurrent tray / Reopen / single-instance calls so `SETTINGS` is never built
    // twice at the same time.
    static OPENING: Mutex<()> = Mutex::new(());
    let _guard = OPENING.lock().unwrap_or_else(|e| e.into_inner());

    let covered = break_is_active(app);
    in_dock(app, true);
    if let Some(window) = app.get_webview_window(SETTINGS) {
        platform::set_above_overlays(&window, covered);
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let built = WebviewWindowBuilder::new(app, SETTINGS, WebviewUrl::App("settings.html".into()))
        .title("Blink Settings")
        .inner_size(880.0, 660.0)
        .min_inner_size(420.0, 480.0)
        .center()
        // Over a break it is shown only once it is above the break screens, or macOS could
        // switch away from the break's fullscreen Space to show an ordinary window.
        .visible(!covered)
        // A page that loads (again) has no tour open until it says so: after a reload, or a
        // web process macOS ended, the old page's word no longer holds.
        .on_page_load(|window, payload| {
            if payload.event() == PageLoadEvent::Started {
                set_tour_open(window.app_handle(), false);
                platform::set_seamless_title_bar(&window, false);
                let _ = window.set_title("Blink Settings");
            }
        })
        .build();
    match built {
        Ok(window) => {
            // A shortcut being recorded when the window closes must not leave shortcuts off.
            let handle = app.clone();
            window.on_window_event(move |event| {
                if let tauri::WindowEvent::Destroyed = event {
                    handle.state::<Welcome>().0.store(false, Ordering::Relaxed);
                    // Guard against an old closing window clearing state for a newly opened one.
                    if handle.get_webview_window(SETTINGS).is_none() {
                        // Nor may a closed window keep the reminders held for its tour.
                        set_tour_open(&handle, false);
                        in_dock(&handle, false);
                        let handle = handle.clone();
                        std::thread::spawn(move || shortcuts::set_recording(&handle, false));
                    }
                }
            });
            if covered {
                // The break may have ended while the window was being built: then the break
                // screens are gone, and closing them has put back no window.
                platform::set_above_overlays(&window, break_is_active(app));
                let _ = window.show();
            }
            let _ = window.set_focus();
        }
        Err(err) => {
            log::error!("could not open settings: {err}");
            if app.get_webview_window(SETTINGS).is_none() {
                in_dock(app, false);
            }
        }
    }
}

/// Asks the settings window to close. Its page first applies a number still being typed, then
/// closes the window (`onCloseRequested` in `ui/src/settings/main.tsx`).
pub fn close_settings(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(SETTINGS)
        && let Err(err) = window.close()
    {
        log::warn!("could not close settings: {err}");
    }
}

/// What the overlay window `label` needs to know about its display, for the reminder that
/// started last: which display leads is part of its plan.
pub fn info(app: &AppHandle, label: &str) -> Option<SurfaceInfo> {
    let surfaces = app.state::<Surfaces>();
    let info = surfaces.info().get(label).copied()?;
    Some(surfaces.plan().info(info))
}
