//! Desktop geometry for the overlay windows: where each monitor sits, which one is the primary,
//! and the unit the reminder design is drawn in.
//!
//! Coordinates are "desktop units", whatever the OS positions windows in: physical pixels on
//! Windows (consistent across mixed-DPI monitors there) and points on macOS. [`Display::scale`]
//! converts the points a design is drawn in to desktop units.

use crate::settings::RemindPolicy;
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
    /// The primary monitor: the welcome tour's effect plays there.
    pub primary: bool,
    /// This monitor shows what a reminder has only once: the light behind the warning pill, the
    /// break screen that takes the keyboard, and the chime at the end of a break. The primary
    /// monitor, unless a fullscreen app keeps the reminder off it ([`Plan`]).
    pub lead: bool,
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
            lead: std::ptr::eq(d, main),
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

// ── where are the fullscreen apps? ──────────────────────────────────────────────────────────────

/// Where fullscreen apps (a film, a game, slides, an app in a fullscreen Space) are, as an OS
/// adapter found it.
///
/// Three things follow from it, and they are kept apart on purpose. `in_front` is the
/// scheduler's [`crate::Signals::fullscreen`]: it decides what kind of reminder comes (held,
/// minimal, or as usual) and counts as the user being there. `open` is its
/// [`crate::Signals::fullscreen_open`]: where reminders never play over a fullscreen app, it
/// holds them. `displays` only decides how a reminder is drawn on each display ([`Plan`]): a
/// mistake there costs a hairline in place of a break screen on one display, and can never hold
/// a reminder back.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Fullscreen {
    /// The window the user is working in is fullscreen.
    pub in_front: bool,
    /// A fullscreen app is open, in front or not: also behind another window, or on a display
    /// the user is not working on.
    pub open: bool,
    /// The displays a fullscreen app shows on, in desktop units. Without the display the user
    /// works on, unless the fullscreen app there is the one in front.
    pub displays: Vec<Rect>,
    /// The display with the window in front, if that is known.
    pub front_display: Option<Rect>,
}

/// The displays a fullscreen app shows on while the user works on another one: where a reminder
/// steps back. None while the fullscreen app is the one in front (then the scheduler has decided
/// for the whole reminder), and none when it would be every display: a reminder is always drawn
/// somewhere.
pub fn aside(displays: &[Display], fullscreen: &Fullscreen) -> Vec<Rect> {
    if fullscreen.in_front {
        return Vec::new();
    }
    let in_use = |d: Rect| fullscreen.front_display.is_some_and(|f| is_on(f, d));
    let aside: Vec<Rect> = displays
        .iter()
        .map(|d| d.rect)
        .filter(|&d| !in_use(d) && fullscreen.displays.iter().any(|&f| is_on(f, d)))
        .collect();
    if aside.len() == displays.len() {
        return Vec::new();
    }
    aside
}

/// How a reminder is drawn on one display.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Form {
    /// As the scheduler sent it.
    #[default]
    AsSent,
    /// In its minimal form, the hairline on the screen edges: nothing is covered.
    Minimal,
    /// Not at all.
    Hidden,
}

/// How one reminder is laid out over the displays, decided when it starts from where the
/// fullscreen apps are then. A fullscreen app is never covered unless the user chose so
/// ([`RemindPolicy::Always`]): on a display that has one while the user works on another,
/// the reminder is only its hairline, or nothing where reminders never play over fullscreen
/// apps. The default plan draws every display as the scheduler sent the reminder.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Plan {
    /// The displays the reminder steps back on ([`aside`]).
    aside: Vec<Rect>,
    /// The form it takes there.
    form: Form,
    /// The display with what a reminder has only once; `None`: the primary.
    lead: Option<Rect>,
}

impl Plan {
    pub fn new(displays: &[Display], fullscreen: &Fullscreen, policy: RemindPolicy) -> Self {
        let form = match policy {
            RemindPolicy::Always => return Self::default(),
            RemindPolicy::Minimal => Form::Minimal,
            RemindPolicy::Never => Form::Hidden,
        };
        let aside = aside(displays, fullscreen);
        if aside.is_empty() {
            return Self::default();
        }
        // The pill, the keyboard and the chime stay on the primary display if the reminder is
        // drawn there in full; otherwise they go where the user works, or to the first display
        // that is free.
        let free = |d: &&Display| !aside.iter().any(|&a| is_on(a, d.rect));
        let in_use = |d: &&Display| fullscreen.front_display.is_some_and(|f| is_on(f, d.rect));
        let lead = primary(displays)
            .filter(free)
            .or_else(|| displays.iter().filter(free).find(in_use))
            .or_else(|| displays.iter().find(free))
            .map(|d| d.rect);
        Self { aside, form, lead }
    }

    /// How the reminder is drawn on `display`.
    pub fn form(&self, display: Rect) -> Form {
        if self.aside.iter().any(|&a| is_on(a, display)) {
            self.form
        } else {
            Form::AsSent
        }
    }

    /// The form the reminder takes on the displays it steps back on; `None` when there are none.
    pub fn aside_form(&self) -> Option<Form> {
        (!self.aside.is_empty()).then_some(self.form)
    }

    /// On how many displays the reminder steps back.
    pub fn aside_count(&self) -> usize {
        self.aside.len()
    }

    /// `info` for this reminder: whether its display is the one that leads.
    pub fn info(&self, info: SurfaceInfo) -> SurfaceInfo {
        SurfaceInfo {
            lead: self
                .lead
                .map_or(info.primary, |lead| is_on(lead, info.rect)),
            ..info
        }
    }

    /// The display that leads, among `displays`: the one for the warning pill.
    pub fn lead<'a>(&self, displays: &'a [Display]) -> Option<&'a Display> {
        self.lead
            .and_then(|lead| displays.iter().find(|d| is_on(lead, d.rect)))
            .or_else(|| primary(displays))
    }
}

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
/// The level of the window macOS itself lays behind a fullscreen app ("Fullscreen Backdrop", of
/// its window manager), one above the desktop picture: every fullscreen Space has it, and no
/// ordinary desktop. Other apps may use the level (a moving wallpaper), but then the desktop's
/// icons are there too.
pub const FULLSCREEN_BACKDROP_LAYER: i64 = -2_147_483_622;
/// A window fainter than this is not what the user is looking at. Utilities that dim or tint the
/// screen keep faint windows of the size of the screen open all day.
const VISIBLE_ALPHA: f64 = 0.5;
/// A window of an app that is not in front covers a display only if it is as good as opaque: a
/// film is, and a dimming utility's veil over the displays the user is not working on (which
/// may well be strong) is not.
const OPAQUE_ALPHA: f64 = 0.95;
/// How much of the top of a screen a fullscreen window may leave free, in points: on a display
/// with a camera notch, macOS keeps fullscreen windows below it (the height of the menu bar).
const NOTCH_STRIP: f64 = 50.0;
/// Windows smaller than this in either direction are helpers, not something to look at.
const HELPER_SIZE: f64 = 64.0;
/// The highest elevated window level that fullscreen apps use on macOS (`kCGScreenSaverWindowLevel`,
/// used by games; Keynote and PowerPoint use 25, IINA/VLC legacy fullscreen sit in between).
const ELEVATED_MAX_LAYER: i64 = 1000;
/// Window and display edges count as the same within this many desktop units.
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

/// A window a user could be looking at: an app's ordinary window, visible and not a helper.
fn to_look_at(w: &ScreenWindow) -> bool {
    w.layer == NORMAL_LAYER
        && w.alpha >= VISIBLE_ALPHA
        && w.rect.width >= HELPER_SIZE
        && w.rect.height >= HELPER_SIZE
}

/// An opaque elevated-layer window belonging to an app that fills `display` (e.g. Keynote slides,
/// PowerPoint, IINA/VLC legacy fullscreen, or a game at `kCGScreenSaverWindowLevel`).
fn elevated_fullscreen(w: &ScreenWindow, display: Rect) -> bool {
    w.layer > NORMAL_LAYER
        && w.layer <= ELEVATED_MAX_LAYER
        && w.alpha >= OPAQUE_ALPHA
        && fills(w.rect, display, 0.0)
}

/// A window of the size of `display` on `layer`.
fn backed_by(layer: i64, display: Rect, windows: &[ScreenWindow]) -> bool {
    windows
        .iter()
        .any(|w| w.layer == layer && fills(w.rect, display, 0.0))
}

/// A fullscreen Space's backdrop is sliding horizontally across `display` during a Space
/// enter/exit/swipe transition (its height and top edge match `display`, and it overlaps
/// horizontally).
fn backdrop_sliding(display: Rect, windows: &[ScreenWindow]) -> bool {
    windows.iter().any(|w| {
        w.layer == FULLSCREEN_BACKDROP_LAYER
            && (w.rect.height - display.height).abs() < EDGE_SLACK
            && (w.rect.y - display.y).abs() < EDGE_SLACK
            && w.rect.x < display.x + display.width - EDGE_SLACK
            && w.rect.x + w.rect.width > display.x + EDGE_SLACK
    })
}

/// `display` shows a fullscreen Space, by macOS's own word: its backdrop is there (or sliding
/// across the display during a transition) and the desktop is not.
fn fullscreen_space(display: Rect, windows: &[ScreenWindow]) -> bool {
    (backed_by(FULLSCREEN_BACKDROP_LAYER, display, windows) || backdrop_sliding(display, windows))
        && !backed_by(DESKTOP_ICON_LAYER, display, windows)
}

/// Two apps' windows share `display` side by side, from its left edge to its right one (Split
/// View), and none spans it. Windows of the same app (e.g. side panels) never count as Split View.
fn split(display: Rect, windows: &[ScreenWindow]) -> bool {
    let tall = || {
        windows
            .iter()
            .filter(|w| to_look_at(w) && is_on(w.rect, display))
            .filter(|w| w.alpha >= OPAQUE_ALPHA && w.rect.height > display.height / 2.0)
            .map(|w| {
                let left = w.rect.x < display.x + EDGE_SLACK;
                let right = w.rect.x + w.rect.width > display.x + display.width - EDGE_SLACK;
                (w.owner, left, right)
            })
    };
    let spanned = tall().any(|(_, left, right)| left && right);
    !spanned
        && tall()
            .filter(|(_, left, _)| *left)
            .any(|(lo, _, _)| tall().any(|(ro, _, right)| right && ro != lo))
}

/// What makes a display's app a fullscreen one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Cover {
    /// The display shows a fullscreen Space. Whoever works there is in the fullscreen app,
    /// whichever process the window in front belongs to.
    Space,
    /// A window of this process covers the display (a film or a game on an ordinary desktop).
    App(i64),
}

/// What is fullscreen on `display`, if anything (`windows` is front to back).
///
/// A fullscreen Space is known by what macOS lays behind it ([`fullscreen_space`]), and then
/// neither the size of the app's windows nor whose they are matters: a browser draws its toolbar
/// as a window of its own above a shorter one, a web app's window belongs to another process than
/// the browser's panels over it, and other apps' small windows float over any Space. Judging by
/// those once let breaks cover a fullscreen call. Two apps side by side are not fullscreen.
///
/// Otherwise it is the app whose window is in front there, when one of its windows covers the
/// display. On a display with a notch a fullscreen window stays below the notch, and then measures
/// exactly like a window that was merely made as large as the desktop allows; without the
/// backdrop (a macOS that doesn't have it) it counts only when there is no other app's window and
/// no desktop behind it. Only the app in front on the display counts. Other apps keep windows of
/// the size of the screen open without being fullscreen in any sense the user would recognise (a
/// dimming utility's veil did, and held every reminder back for as long as it ran); for the same
/// reason a window of an app that is not `front_app` must be opaque to count.
fn cover_on(display: Rect, windows: &[ScreenWindow], front_app: Option<i64>) -> Option<Cover> {
    if fullscreen_space(display, windows) {
        return (!split(display, windows)).then_some(Cover::Space);
    }
    if let Some(front) = front_app
        && windows
            .iter()
            .any(|w| w.owner == front && elevated_fullscreen(w, display))
    {
        return Some(Cover::App(front));
    }
    let mut seen = windows.iter().filter(|w| {
        to_look_at(w)
            && is_on(w.rect, display)
            && (Some(w.owner) == front_app || w.alpha >= OPAQUE_ALPHA)
    });
    let app = seen.clone().next()?.owner;
    let covers = |strip: f64| {
        seen.clone()
            .any(|w| w.owner == app && fills(w.rect, display, strip))
    };
    if covers(0.0) {
        return Some(Cover::App(app));
    }
    let below_the_notch = covers(NOTCH_STRIP);
    let alone = seen.all(|w| w.owner == app);
    let desktop_behind = backed_by(DESKTOP_ICON_LAYER, display, windows);
    (below_the_notch && alone && !desktop_behind).then_some(Cover::App(app))
}

/// macOS: where the fullscreen apps are. `windows` is everything on screen but Blink's own
/// windows, front to back, the desktop's own windows included; `front_app` is the process id of
/// the app in front (`None`: Blink itself, or nobody).
///
/// The window the user is working in is fullscreen when the display that holds the frontmost
/// window of the app in front shows a fullscreen Space, or is covered by that app. So a film on one display does not make the
/// same browser's ordinary window on another display "fullscreen". An app in front without a
/// window of its own (a launcher's panel) leaves the user where they were: in front of the
/// fullscreen apps, if every display has one.
pub fn fullscreen(
    displays: &[Rect],
    windows: &[ScreenWindow],
    front_app: Option<i64>,
) -> Fullscreen {
    let covers: Vec<Option<Cover>> = displays
        .iter()
        .map(|&d| cover_on(d, windows, front_app))
        .collect();
    let front_window = front_app.and_then(|front| {
        windows
            .iter()
            .find(|w| w.owner == front && displays.iter().any(|&d| elevated_fullscreen(w, d)))
            .or_else(|| windows.iter().find(|w| w.owner == front && to_look_at(w)))
    });
    let front_at = front_window.and_then(|w| displays.iter().position(|&d| is_on(w.rect, d)));
    let in_front = match (front_app, front_at) {
        (Some(front), Some(at)) => match covers[at] {
            Some(Cover::Space) => true,
            Some(Cover::App(app)) => app == front,
            None => false,
        },
        (Some(_), None) => {
            front_window.is_none() && !covers.is_empty() && covers.iter().all(Option::is_some)
        }
        (None, _) => false,
    };
    Fullscreen {
        in_front,
        open: in_front || covers.iter().any(Option::is_some),
        displays: displays
            .iter()
            .zip(&covers)
            .enumerate()
            .filter(|(i, (_, cover))| cover.is_some() && (in_front || Some(*i) != front_at))
            .map(|(_, (&d, _))| d)
            .collect(),
        front_display: front_at.map(|at| displays[at]),
    }
}

/// macOS: a window in front that [`fullscreen`] did not take for a fullscreen app although it may
/// be one, with all that was weighed. For the log: a reminder that covered a fullscreen app is
/// explained by the line it makes there.
#[derive(Debug, Clone, PartialEq)]
pub struct NearMiss {
    pub display: Rect,
    /// The window in question: the one that is as large as a fullscreen one, or else the
    /// frontmost.
    pub window: ScreenWindow,
    /// It belongs to the app in front.
    pub of_front_app: bool,
    /// It is as large as a fullscreen window.
    pub fills: bool,
    /// The desktop is behind it, as it is on every ordinary Space.
    pub desktop_behind: bool,
    /// The backdrop of a fullscreen Space is behind it.
    pub backdrop: bool,
    /// Other apps' windows to look at on the same display, front to back.
    pub others: Vec<ScreenWindow>,
}

impl NearMiss {
    /// What it comes down to: the log has a line when this changes, not for every window the
    /// user goes to.
    pub fn gist(&self) -> [bool; 5] {
        [
            self.of_front_app,
            self.fills,
            self.desktop_behind,
            self.backdrop,
            self.others.is_empty(),
        ]
    }
}

/// The [`NearMiss`] on the display the user works on (the first one with a window, if that is
/// not known). `None` when the user is in a fullscreen app, and for an ordinary window on an
/// ordinary desktop. A merely maximised window is a near miss as well: below a notch it measures
/// like a fullscreen one, and telling the two apart is what may have gone wrong.
pub fn near_miss(
    displays: &[Rect],
    windows: &[ScreenWindow],
    front_app: Option<i64>,
) -> Option<NearMiss> {
    let seen = fullscreen(displays, windows, front_app);
    if seen.in_front {
        return None;
    }
    let on = |display: Rect| {
        windows
            .iter()
            .filter(move |w| to_look_at(w) && is_on(w.rect, display))
    };
    let display = seen
        .front_display
        .or_else(|| displays.iter().copied().find(|&d| on(d).next().is_some()))?;
    let top = on(display).next()?.owner;
    let owner = front_app
        .filter(|&front| on(display).any(|w| w.owner == front))
        .unwrap_or(top);
    let as_large = on(display).find(|w| w.owner == owner && fills(w.rect, display, NOTCH_STRIP));
    let desktop_behind = backed_by(DESKTOP_ICON_LAYER, display, windows);
    if as_large.is_none() && desktop_behind {
        return None;
    }
    Some(NearMiss {
        display,
        window: *as_large.or_else(|| on(display).find(|w| w.owner == owner))?,
        of_front_app: Some(owner) == front_app,
        fills: as_large.is_some(),
        desktop_behind,
        backdrop: backed_by(FULLSCREEN_BACKDROP_LAYER, display, windows)
            || backdrop_sliding(display, windows),
        others: on(display).filter(|w| w.owner != owner).copied().collect(),
    })
}

/// macOS: whether the window the user is working in is fullscreen ([`fullscreen`]).
pub fn fullscreen_in_front(displays: &[Rect], windows: &[ScreenWindow], front_app: i64) -> bool {
    fullscreen(displays, windows, Some(front_app)).in_front
}

/// Windows: the window in front.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FrontWindow {
    /// Its handle, which tells it apart from the others.
    pub id: isize,
    pub rect: Rect,
    /// Maximised, with its title bar: not fullscreen, though it spans its display when the
    /// taskbar hides itself.
    pub maximised: bool,
    /// Windows' own (the Start menu, the search, the taskbar, the Alt+Tab switcher): the user is
    /// still where they were before it opened.
    pub shell: bool,
    /// The desktop itself (nothing open, everything minimised, or a click beside the windows):
    /// the user is in no app at all.
    pub desktop: bool,
}

/// Windows: a window of another program on view (not minimised, not on another virtual desktop).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ViewedWindow {
    /// Its handle.
    pub id: isize,
    pub rect: Rect,
    /// An app's window as a user counts them: one Alt+Tab lists, and no overlay.
    pub app: bool,
    /// Maximised, with its title bar: not fullscreen, though it spans its display when the
    /// taskbar hides itself.
    pub maximised: bool,
}

/// `window` reaches every edge of `display`, or beyond.
fn spans(window: Rect, display: Rect) -> bool {
    window.x < display.x + EDGE_SLACK
        && window.y < display.y + EDGE_SLACK
        && window.x + window.width > display.x + display.width - EDGE_SLACK
        && window.y + window.height > display.y + display.height - EDGE_SLACK
}

/// Windows: where the fullscreen apps are, by one reading alone ([`FullscreenApps`] adds what the
/// readings before it said). `app_windows` are the rectangles of the windows a user would call an
/// app's (as Alt+Tab lists them, without Blink's and without minimised ones), front to back; `own_windows` are Blink's own windows on view (its light overlays, its break
/// screens); `front` is the window in front, if it is known; `shell_says` is whether Windows
/// itself reports a fullscreen app (the signal it holds its own notifications by).
///
/// A display has a fullscreen app when the app window in front on it covers it exactly: a
/// maximised window doesn't, it overhangs the display by its frame. The shell's word decides
/// whether the user is in a fullscreen app, as it always has, with one exception: it is not
/// about the user when the window in front plainly leaves its display open (it does not reach
/// every edge, is merely maximised, or is the desktop) while something else covers a display: a fullscreen
/// app on another display, or one of Blink's own windows. The shell counts any window that
/// covers a display as a fullscreen app, a transparent click-through one too, so Blink's light
/// over the screen or its break screen on a display the user is not typing in would otherwise
/// read as the user being in a fullscreen app, and a warning would give way to a minimal break
/// (seen on Windows with 1.3.1). A window in front that spans its display without measuring
/// like a fullscreen one (a game that is larger than the screen) is not doubted.
pub fn fullscreen_on_top(
    displays: &[Rect],
    app_windows: &[Rect],
    own_windows: &[Rect],
    front: Option<FrontWindow>,
    shell_says: bool,
) -> Fullscreen {
    let covered: Vec<bool> = displays
        .iter()
        .map(|&d| {
            app_windows
                .iter()
                .find(|&&w| is_on(w, d))
                .is_some_and(|&w| fills(w, d, 0.0))
        })
        .collect();
    let on_desktop = front.is_some_and(|f| f.desktop);
    let front_at = front.filter(|f| !f.desktop).and_then(|f| {
        displays
            .iter()
            .position(|&d| is_on(f.rect, d))
            .map(|at| (at, f))
    });
    let open = on_desktop
        || front_at
            .is_some_and(|(at, f)| !covered[at] && (f.maximised || !spans(f.rect, displays[at])));
    let front_at = front_at.map(|(at, _)| at);
    let ours = displays
        .iter()
        .any(|&d| own_windows.iter().any(|&w| spans(w, d)));
    let in_front = shell_says && !(open && (covered.contains(&true) || ours));
    Fullscreen {
        in_front,
        // Windows' word may also be about an app on a monitor the user is not working on.
        open: in_front || (shell_says && covered.contains(&true)),
        displays: displays
            .iter()
            .zip(&covered)
            .enumerate()
            .filter(|(i, (_, covered))| **covered && (in_front || Some(*i) != front_at))
            .map(|(_, (&d, _))| d)
            .collect(),
        front_display: front_at.map(|at| displays[at]),
    }
}

/// Windows: the fullscreen apps that are open, followed from one reading to the next.
///
/// Windows can stop reporting a fullscreen app once another window is in front, the Start menu over
/// a game too, though the game still fills its monitor (a break that was waiting covered one when
/// the Windows key was pressed). So a window that was in front when Windows reported a fullscreen
/// app is remembered, and counts as open until it is closed, minimised, maximised with a title
/// bar, or no longer spans a display. Only such a window counts: going by the size alone, the
/// invisible windows that overlays and utilities keep over a whole monitor would hold every
/// reminder back.
#[derive(Debug, Default)]
pub struct FullscreenApps {
    /// Each window handle Windows vouched for while it spanned its display.
    known: Vec<isize>,
    /// Whether the previous reading had the user in a fullscreen app.
    was_in_front: bool,
}

impl FullscreenApps {
    pub const fn new() -> Self {
        Self {
            known: Vec::new(),
            was_in_front: false,
        }
    }

    /// `seen` is what this reading alone says ([`fullscreen_on_top`]), `windows` the other
    /// programs' windows on view, front to back, `front` the window in front, if it is known.
    ///
    /// With one of Windows' own windows in front, the user is still in the app behind it: when
    /// that is a fullscreen one (on the same monitor, or on another monitor when the user was
    /// just in a fullscreen app), so is what they are in.
    pub fn follow(
        &mut self,
        displays: &[Rect],
        windows: &[ViewedWindow],
        front: Option<FrontWindow>,
        seen: Fullscreen,
    ) -> Fullscreen {
        let display_of = |rect: Rect| displays.iter().copied().find(|&d| is_on(rect, d));
        if let Some(f) = front.filter(|f| seen.in_front && !f.maximised && !f.shell)
            && display_of(f.rect).is_some_and(|d| spans(f.rect, d))
            && !self.known.contains(&f.id)
        {
            self.known.push(f.id);
        }
        self.known.retain(|&id| {
            windows.iter().any(|w| {
                w.id == id && !w.maximised && display_of(w.rect).is_some_and(|d| spans(w.rect, d))
            })
        });
        let known = |w: &ViewedWindow| self.known.contains(&w.id);
        let top_known = |d: Rect| {
            windows
                .iter()
                .find(|w| (w.app || known(w)) && is_on(w.rect, d))
                .is_some_and(known)
        };
        let mut now = Fullscreen {
            open: seen.open || !self.known.is_empty(),
            ..seen
        };
        if let Some(f) = front.filter(|f| f.shell) {
            let behind_shell = display_of(f.rect).is_some_and(top_known);
            let other_display = self.was_in_front && displays.iter().any(|&d| top_known(d));
            if behind_shell || other_display {
                now.in_front = true;
            }
        }
        for &d in displays {
            if top_known(d)
                && (now.in_front || now.front_display.is_none_or(|f| !is_on(f, d)))
                && !now.displays.contains(&d)
            {
                now.displays.push(d);
            }
        }
        self.was_in_front = now.in_front;
        now
    }
}
