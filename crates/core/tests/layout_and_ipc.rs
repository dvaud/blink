use blink_core::layout::{
    self, DESKTOP_ICON_LAYER, Display, FULLSCREEN_BACKDROP_LAYER, Form, FrontWindow, Fullscreen,
    FullscreenApps, Plan, Rect, ScreenWindow, ViewedWindow,
};
use blink_core::{
    AppError, BreakKind, CommandError, CurrentPhase, ErrorCode, Event, Outcome, PhaseKind,
    RemindPolicy, SettingsError, TourCue,
};

fn display(x: f64, y: f64, width: f64, height: f64, primary: bool) -> Display {
    Display {
        rect: Rect {
            x,
            y,
            width,
            height,
        },
        primary,
        scale: 1.0,
    }
}

#[test]
fn every_display_gets_a_surface_and_one_is_the_primary() {
    // A laptop (primary) with a larger monitor to its right, top-aligned.
    let displays = [
        display(0.0, 0.0, 1440.0, 900.0, true),
        display(1440.0, 0.0, 2560.0, 1440.0, false),
    ];
    let surfaces = layout::surfaces(&displays);
    assert_eq!(surfaces.len(), 2);
    assert!(surfaces[0].primary && !surfaces[1].primary);
    // Without a plan that says otherwise, the primary display leads.
    assert!(surfaces[0].lead && !surfaces[1].lead);
    assert_eq!(surfaces[1].rect, displays[1].rect);
}

#[test]
fn without_a_marked_primary_the_first_display_is_used() {
    let displays = [
        display(-1920.0, 0.0, 1920.0, 1080.0, false),
        display(0.0, 0.0, 1920.0, 1080.0, false),
    ];
    let surfaces = layout::surfaces(&displays);
    assert!(surfaces[0].primary && !surfaces[1].primary);
    assert!(layout::surfaces(&[]).is_empty());
}

#[test]
fn the_design_unit_follows_the_width_until_the_screen_is_wider_than_16_to_10() {
    // 16:10: 1% of the width.
    assert_eq!(layout::unit(&display(0.0, 0.0, 1440.0, 900.0, true)), 14.4);
    // Ultrawide: limited by the height, as if the screen were 16:10.
    assert_eq!(
        layout::unit(&display(0.0, 0.0, 3440.0, 1440.0, true)),
        23.04
    );
    // Portrait: 1% of the (short) width.
    assert_eq!(layout::unit(&display(0.0, 0.0, 1080.0, 1920.0, true)), 10.8);
    // In points, whatever the desktop units are (physical pixels on Windows).
    let mut scaled = display(0.0, 0.0, 2880.0, 1800.0, true);
    scaled.scale = 2.0;
    assert_eq!(layout::unit(&scaled), 14.4);
}

#[test]
fn top_centre_scales_points_to_desktop_units() {
    let mut d = display(1920.0, 0.0, 3840.0, 2160.0, true);
    d.scale = 2.0;
    let r = layout::top_centre(&d, 400.0, 100.0, 16.0);
    assert_eq!(
        r,
        Rect {
            x: 1920.0 + (3840.0 - 800.0) / 2.0,
            y: 32.0,
            width: 800.0,
            height: 200.0
        }
    );
}

#[test]
fn errors_serialize_with_a_code_for_the_pages() {
    let json = serde_json::to_value(AppError::from(CommandError::Strict)).unwrap();
    assert_eq!(json["code"], "strict");
    assert!(json["message"].as_str().unwrap().contains("Strict mode"));
    assert_eq!(json["fields"], serde_json::json!([]));

    let invalid = AppError::invalid_settings(vec![SettingsError {
        field: "snoozeSecs",
        message: "must be between 30 and 7200".into(),
    }]);
    assert_eq!(invalid.code, ErrorCode::InvalidSettings);
    let json = serde_json::to_value(&invalid).unwrap();
    assert_eq!(json["code"], "invalidSettings");
    assert_eq!(json["fields"][0]["field"], "snoozeSecs");
}

/// The tour's cues travel from the overlay through the shell to the settings window as plain words.
#[test]
fn tour_cues_travel_as_words_both_ways() {
    for (cue, word) in [
        (TourCue::Started, "started"),
        (TourCue::Closed, "closed"),
        (TourCue::Skipped, "skipped"),
    ] {
        assert_eq!(serde_json::to_value(cue).unwrap(), word);
        assert_eq!(serde_json::from_value::<TourCue>(word.into()).unwrap(), cue);
    }
}

// ── is the app in front fullscreen? ────────────────────────────────────────────────────────────
// The window lists are the ones a MacBook with a notch reported (1512 x 982 points, menu bar 33
// high), with the process ids kept: an ordinary desktop, and the same Mac with one app in a
// native fullscreen Space.

/// The MacBook's one display.
const NOTCHED: Rect = Rect {
    x: 0.0,
    y: 0.0,
    width: 1512.0,
    height: 982.0,
};

fn window(owner: i64, layer: i64, alpha: f64, at: (f64, f64), size: (f64, f64)) -> ScreenWindow {
    ScreenWindow {
        owner,
        layer,
        alpha,
        rect: Rect {
            x: at.0,
            y: at.1,
            width: size.0,
            height: size.1,
        },
    }
}

const EDITOR: i64 = 21492;
const BROWSER: i64 = 16438;
const DIMMER: i64 = 1676;
const FINDER: i64 = 59038;
const PLAYER: i64 = 47864;

/// What is on screen on every Space: the notch utility, the menu bar, the wallpaper.
fn always_there() -> Vec<ScreenWindow> {
    vec![
        window(1679, 27, 1.0, (436.0, 0.0), (640.0, 210.0)),
        window(605, 24, 1.0, (0.0, 0.0), (1512.0, 33.0)),
        window(9109, 3, 1.0, (1492.0, 906.0), (20.0, 72.0)),
        // A browser's helper window, two points large, on every Space.
        window(BROWSER, 0, 1.0, (756.0, 506.0), (1.0, 2.0)),
        window(1118, -2_147_483_624, 1.0, (0.0, 0.0), (1512.0, 982.0)),
        window(605, -2_147_483_626, 1.0, (0.0, 0.0), (1512.0, 982.0)),
    ]
}

/// An ordinary desktop: four apps with windows as large as the desktop allows (below the menu
/// bar, down to the bottom: the Dock hides itself), some smaller ones, and a dimming utility's
/// veil over the whole screen at 5% opacity.
fn desktop() -> Vec<ScreenWindow> {
    let mut windows = always_there();
    windows.extend([
        window(EDITOR, 0, 1.0, (0.0, 33.0), (1512.0, 949.0)),
        window(DIMMER, 0, 0.048, (0.0, 0.0), (1512.0, 982.0)),
        window(BROWSER, 0, 1.0, (0.0, 33.0), (1512.0, 949.0)),
        window(78302, 0, 1.0, (0.0, 33.0), (1512.0, 949.0)),
        window(42287, 0, 1.0, (498.0, 148.0), (672.0, 834.0)),
        window(FINDER, 0, 1.0, (296.0, 148.0), (920.0, 492.0)),
        window(80703, 0, 0.0, (0.0, 981.0), (1.0, 1.0)),
        window(DIMMER, -1, 0.0, (100.0, 880.0), (2.0, 2.0)),
        // Desktop widgets, and Finder's window for the desktop's icons.
        window(1066, -2_147_483_601, 1.0, (8.0, 41.0), (720.0, 360.0)),
        window(FINDER, DESKTOP_ICON_LAYER, 1.0, (0.0, 0.0), (1512.0, 982.0)),
    ]);
    windows
}

/// The same Mac with `PLAYER` in a native fullscreen Space: its window sits below the notch,
/// with the invisible strip macOS adds for its title bar, a backdrop behind it, and no desktop.
fn fullscreen_space() -> Vec<ScreenWindow> {
    let mut windows = always_there();
    windows.extend([
        window(1115, 25, 1.0, (0.0, 0.0), (1512.0, 33.0)),
        window(PLAYER, 0, 0.0, (0.0, 33.0), (1512.0, 32.0)),
        window(PLAYER, 0, 1.0, (0.0, 33.0), (1512.0, 949.0)),
        backdrop(NOTCHED),
    ]);
    windows
}

/// What macOS's window manager lays behind a fullscreen app ("Fullscreen Backdrop"), recorded for
/// a window with a title bar and for one without.
fn backdrop(display: Rect) -> ScreenWindow {
    window(
        1118,
        FULLSCREEN_BACKDROP_LAYER,
        1.0,
        (display.x, display.y),
        (display.width, display.height),
    )
}

/// A fullscreen Space of the same Mac with these windows in it, front to back.
fn fullscreen_space_with(shown: &[ScreenWindow]) -> Vec<ScreenWindow> {
    let mut windows = fullscreen_space();
    windows.retain(|w| w.owner != PLAYER);
    windows.splice(0..0, shown.iter().copied());
    windows
}

#[test]
fn a_dimming_veil_over_the_screen_is_not_a_fullscreen_app() {
    // What held every reminder back: the veil covers the display, but nobody is "in" it.
    for front in [EDITOR, BROWSER, FINDER, DIMMER] {
        assert!(
            !layout::fullscreen_in_front(&[NOTCHED], &desktop(), front),
            "{front}"
        );
    }
    // Not even at full strength, when the app in front is another one.
    let mut windows = desktop();
    for w in windows.iter_mut().filter(|w| w.owner == DIMMER) {
        w.alpha = 1.0;
    }
    assert!(!layout::fullscreen_in_front(&[NOTCHED], &windows, EDITOR));
}

#[test]
fn a_window_as_large_as_the_desktop_allows_is_not_fullscreen() {
    assert!(!layout::fullscreen_in_front(&[NOTCHED], &desktop(), EDITOR));
    // Nor when it is the only app with a window on this desktop: the desktop is behind it.
    let alone: Vec<ScreenWindow> = desktop()
        .into_iter()
        .filter(|w| w.layer != 0 || w.owner == EDITOR)
        .collect();
    assert!(!layout::fullscreen_in_front(&[NOTCHED], &alone, EDITOR));
}

#[test]
fn an_app_in_a_fullscreen_space_is_fullscreen_also_below_a_notch() {
    assert!(layout::fullscreen_in_front(
        &[NOTCHED],
        &fullscreen_space(),
        PLAYER
    ));
    // An app that comes to the front without a window of its own (a launcher's panel) leaves
    // the user where they were, in the fullscreen app: a break due just then must not cover it.
    assert!(layout::fullscreen_in_front(
        &[NOTCHED],
        &fullscreen_space(),
        EDITOR
    ));
    // Blink itself in front (its settings window, a break screen) is never a fullscreen app.
    assert!(!layout::fullscreen(&[NOTCHED], &fullscreen_space(), None).in_front);
}

/// A web app made with Chrome, as an installed video call is: its window belongs to a process of
/// its own, and the browser is another one. The windows are put together from how Chromium builds
/// them; what is around them is the recorded fullscreen Space.
const WEB_APP: i64 = 26691;
const CHROME: i64 = 26718;

#[test]
fn a_fullscreen_space_is_fullscreen_whatever_windows_the_app_is_made_of() {
    let in_front = |shown: &[ScreenWindow], front: i64| {
        layout::fullscreen_in_front(&[NOTCHED], &fullscreen_space_with(shown), front)
    };
    let call = window(WEB_APP, 0, 1.0, (0.0, 33.0), (1512.0, 949.0));
    // A panel of the browser's process over the call, with either of them as the app in front.
    let panel = window(CHROME, 0, 1.0, (1100.0, 80.0), (360.0, 240.0));
    for front in [WEB_APP, CHROME] {
        assert!(in_front(&[call], front), "{front}");
        assert!(in_front(&[panel, call], front), "{front}");
    }
    // The toolbar is a window of its own, and the page's window begins below it.
    let toolbar = window(WEB_APP, 0, 1.0, (0.0, 33.0), (1512.0, 87.0));
    let page = window(WEB_APP, 0, 1.0, (0.0, 120.0), (1512.0, 862.0));
    assert!(in_front(&[toolbar, page], WEB_APP));
    // Another app's small window that floats over every Space, in front or not.
    let floating = window(EDITOR, 0, 1.0, (1100.0, 700.0), (300.0, 200.0));
    for front in [WEB_APP, EDITOR] {
        assert!(in_front(&[floating, call], front), "{front}");
    }
    // A launcher without a window of its own leaves the user in the call.
    assert!(in_front(&[floating, call], FINDER));
    // Blink itself in front is never a fullscreen app.
    let seen = layout::fullscreen(&[NOTCHED], &fullscreen_space_with(&[call]), None);
    assert!(!seen.in_front);
    assert_eq!(seen.displays, [NOTCHED]);
}

#[test]
fn two_apps_side_by_side_in_a_fullscreen_space_are_not_fullscreen() {
    let left = window(PLAYER, 0, 1.0, (0.0, 33.0), (754.0, 949.0));
    let right = window(EDITOR, 0, 1.0, (758.0, 33.0), (754.0, 949.0));
    let mut windows = fullscreen_space_with(&[left, right]);
    for front in [PLAYER, EDITOR] {
        assert!(!layout::fullscreen_in_front(&[NOTCHED], &windows, front));
    }
    // Nor with the dimming utility's veil over both.
    windows.insert(0, window(DIMMER, 0, 0.6, (0.0, 0.0), (1512.0, 982.0)));
    assert!(!layout::fullscreen_in_front(&[NOTCHED], &windows, PLAYER));
    // Nor where macOS has no backdrop.
    windows.retain(|w| w.layer != FULLSCREEN_BACKDROP_LAYER);
    assert!(!layout::fullscreen_in_front(&[NOTCHED], &windows, PLAYER));
    // Two panels at the sides of an app that spans the display are no Split View.
    let film = window(PLAYER, 0, 1.0, (0.0, 33.0), (1512.0, 949.0));
    let side = |x| window(PLAYER, 0, 1.0, (x, 33.0), (300.0, 949.0));
    let windows = fullscreen_space_with(&[side(0.0), side(1212.0), film]);
    assert!(layout::fullscreen_in_front(&[NOTCHED], &windows, PLAYER));
}

#[test]
fn a_backdrop_without_a_fullscreen_space_says_nothing() {
    // A moving wallpaper on the backdrop's level: the desktop's icons are over it.
    let mut windows = desktop();
    windows.push(backdrop(NOTCHED));
    for front in [EDITOR, BROWSER, FINDER] {
        assert!(!layout::fullscreen_in_front(&[NOTCHED], &windows, front));
    }
    // A fullscreen Space on the laptop, the user at work on the monitor: not in front, and the
    // laptop is where reminders step back.
    let mut windows = fullscreen_space();
    windows.insert(0, window(EDITOR, 0, 1.0, (1600.0, 100.0), (1200.0, 900.0)));
    let seen = layout::fullscreen(&[NOTCHED, MONITOR], &windows, Some(EDITOR));
    assert!(!seen.in_front);
    assert_eq!(seen.displays, [NOTCHED]);
    assert_eq!(seen.front_display, Some(MONITOR));
}

#[test]
fn without_a_backdrop_a_fullscreen_space_is_known_by_the_app_being_alone() {
    // A macOS that has no such window: the app fills the screen below the notch, no other app
    // and no desktop are there.
    let mut windows = fullscreen_space();
    windows.retain(|w| w.layer != FULLSCREEN_BACKDROP_LAYER);
    assert!(layout::fullscreen_in_front(&[NOTCHED], &windows, PLAYER));
    let floating = window(EDITOR, 0, 1.0, (1100.0, 700.0), (300.0, 200.0));
    windows.insert(0, floating);
    assert!(!layout::fullscreen_in_front(&[NOTCHED], &windows, PLAYER));
}

#[test]
fn a_window_covering_a_whole_display_is_fullscreen_if_its_app_is_in_front() {
    // An external monitor to the right of the MacBook, a film on it, the desktop behind.
    let monitor = Rect {
        x: 1512.0,
        y: 0.0,
        width: 2560.0,
        height: 1440.0,
    };
    let mut windows = desktop();
    windows.push(window(PLAYER, 0, 1.0, (1512.0, 0.0), (2560.0, 1440.0)));
    windows.push(window(
        FINDER,
        DESKTOP_ICON_LAYER,
        1.0,
        (1512.0, 0.0),
        (2560.0, 1440.0),
    ));
    let displays = [NOTCHED, monitor];
    assert!(layout::fullscreen_in_front(&displays, &windows, PLAYER));
    // The user works in another app on the laptop while the film runs: not in front.
    assert!(!layout::fullscreen_in_front(&displays, &windows, EDITOR));
    // An invisible window of that size is not a film, another app's elevated panel is not,
    // and layers above kCGScreenSaverWindowLevel (1000) are not.
    let ghost = [window(PLAYER, 0, 0.0, (1512.0, 0.0), (2560.0, 1440.0))];
    assert!(!layout::fullscreen_in_front(&displays, &ghost, PLAYER));
    let other_panel = [window(FINDER, 20, 1.0, (1512.0, 0.0), (2560.0, 1440.0))];
    assert!(!layout::fullscreen_in_front(
        &displays,
        &other_panel,
        PLAYER
    ));
    let above_saver = [window(PLAYER, 1001, 1.0, (1512.0, 0.0), (2560.0, 1440.0))];
    assert!(!layout::fullscreen_in_front(
        &displays,
        &above_saver,
        PLAYER
    ));
    // Nothing on screen, no displays: nothing is fullscreen.
    assert!(!layout::fullscreen_in_front(&displays, &[], PLAYER));
    assert!(!layout::fullscreen_in_front(&[], &windows, PLAYER));
}

#[test]
fn a_window_that_may_be_fullscreen_but_was_not_taken_for_it_is_explained() {
    let seen = |windows: &[ScreenWindow], front| layout::near_miss(&[NOTCHED], windows, front);
    // In a fullscreen app there is nothing to explain.
    assert_eq!(seen(&fullscreen_space(), Some(PLAYER)), None);
    // A fullscreen window without the backdrop, and another app's window over it: not taken for
    // fullscreen, and the window that was in the way is named.
    let mut windows = fullscreen_space();
    windows.retain(|w| w.layer != FULLSCREEN_BACKDROP_LAYER);
    let floating = window(EDITOR, 0, 1.0, (1100.0, 700.0), (300.0, 200.0));
    windows.insert(0, floating);
    assert!(!layout::fullscreen_in_front(&[NOTCHED], &windows, PLAYER));
    let miss = seen(&windows, Some(PLAYER)).expect("a near miss");
    assert_eq!(miss.window.owner, PLAYER);
    assert!(miss.of_front_app && miss.fills && !miss.desktop_behind && !miss.backdrop);
    assert_eq!(miss.others, [floating]);
    // A window that measures unlike any fullscreen window known, with no desktop behind it.
    let mut windows = always_there();
    windows.push(window(PLAYER, 0, 1.0, (0.0, 60.0), (1512.0, 900.0)));
    let miss = seen(&windows, Some(PLAYER)).expect("a near miss");
    assert!(!miss.fills && !miss.desktop_behind && miss.others.is_empty());
    // A maximised window on an ordinary desktop, the windows behind it and the desktop.
    let miss = seen(&desktop(), Some(EDITOR)).expect("a near miss");
    assert!(miss.fills && miss.desktop_behind && !miss.others.is_empty());
    // The same with Blink in front: the window is not the front app's.
    assert!(!seen(&desktop(), None).expect("a near miss").of_front_app);
    // An ordinary window on an ordinary desktop is no near miss, and neither is nothing at all.
    assert_eq!(seen(&desktop(), Some(FINDER)), None);
    assert_eq!(seen(&[], Some(PLAYER)), None);
    assert_eq!(layout::near_miss(&[], &desktop(), Some(EDITOR)), None);
}

// ── a fullscreen app on one display, the user at work on another ─────────────────────────────────

/// An external monitor to the right of the MacBook.
const MONITOR: Rect = Rect {
    x: 1512.0,
    y: 0.0,
    width: 2560.0,
    height: 1440.0,
};

/// The MacBook's desktop with `app`'s window over the whole of the external monitor (a film),
/// the desktop behind it.
fn film_on_the_monitor(app: i64) -> Vec<ScreenWindow> {
    let mut windows = desktop();
    windows.push(window(app, 0, 1.0, (1512.0, 0.0), (2560.0, 1440.0)));
    windows.push(window(
        FINDER,
        DESKTOP_ICON_LAYER,
        1.0,
        (1512.0, 0.0),
        (2560.0, 1440.0),
    ));
    windows
}

#[test]
fn a_film_on_another_display_is_fullscreen_there_and_not_in_front() {
    let displays = [NOTCHED, MONITOR];
    // The user works in the editor on the laptop while the film runs on the monitor.
    let seen = layout::fullscreen(&displays, &film_on_the_monitor(PLAYER), Some(EDITOR));
    assert_eq!(
        seen,
        Fullscreen {
            in_front: false,
            open: true,
            displays: vec![MONITOR],
            front_display: Some(NOTCHED),
        }
    );
    // In the film: fullscreen in front, as on one display.
    let seen = layout::fullscreen(&displays, &film_on_the_monitor(PLAYER), Some(PLAYER));
    assert!(seen.in_front);
    assert_eq!(seen.displays, [MONITOR]);
    assert_eq!(seen.front_display, Some(MONITOR));
    // Blink's settings window in front (its windows are not in the list): the film is still
    // on the monitor.
    let seen = layout::fullscreen(&displays, &film_on_the_monitor(PLAYER), None);
    assert!(!seen.in_front);
    assert_eq!(seen.displays, [MONITOR]);
    assert_eq!(seen.front_display, None);
}

#[test]
fn the_same_app_in_a_window_on_one_display_and_fullscreen_on_another() {
    let displays = [NOTCHED, MONITOR];
    // A browser's film on the monitor, and the user in another window of that browser on the
    // laptop: its window there is the one in front. Not "a fullscreen app in front", which it
    // once was, minimising every reminder for somebody at work in a window.
    let mut windows = film_on_the_monitor(BROWSER);
    let seen = layout::fullscreen(&displays, &windows, Some(BROWSER));
    assert!(!seen.in_front);
    assert_eq!(seen.displays, [MONITOR]);
    assert_eq!(seen.front_display, Some(NOTCHED));
    // The film's window in front (the user clicked it): now they are in the film.
    let film = windows.remove(windows.len() - 2);
    windows.insert(0, film);
    let seen = layout::fullscreen(&displays, &windows, Some(BROWSER));
    assert!(seen.in_front);
    assert_eq!(seen.front_display, Some(MONITOR));
}

#[test]
fn a_veil_or_a_covered_window_on_another_display_is_no_fullscreen_app() {
    let displays = [NOTCHED, MONITOR];
    // A dimming utility dims the display the user is not working on, strongly.
    let mut windows = desktop();
    windows.push(window(DIMMER, 0, 0.8, (1512.0, 0.0), (2560.0, 1440.0)));
    let seen = layout::fullscreen(&displays, &windows, Some(EDITOR));
    assert!(!seen.in_front && !seen.open);
    assert!(seen.displays.is_empty());
    // A film's window that another app's window lies on is not what that display shows.
    let mut windows = desktop();
    windows.push(window(EDITOR, 0, 1.0, (1700.0, 200.0), (900.0, 700.0)));
    windows.push(window(PLAYER, 0, 1.0, (1512.0, 0.0), (2560.0, 1440.0)));
    let seen = layout::fullscreen(&displays, &windows, Some(BROWSER));
    assert!(seen.displays.is_empty());
    // The film's own small window on it (its controls) changes nothing.
    let mut windows = desktop();
    windows.push(window(PLAYER, 0, 1.0, (2400.0, 1200.0), (600.0, 120.0)));
    windows.push(window(PLAYER, 0, 1.0, (1512.0, 0.0), (2560.0, 1440.0)));
    let seen = layout::fullscreen(&displays, &windows, Some(EDITOR));
    assert_eq!(seen.displays, [MONITOR]);
}

#[test]
fn a_launcher_in_front_counts_as_fullscreen_only_if_every_display_is() {
    // The launcher (no window of its own) over a fullscreen Space on the laptop, an ordinary
    // desktop on the monitor: the user may as well be at the monitor.
    let displays = [NOTCHED, MONITOR];
    let mut windows = fullscreen_space();
    windows.push(window(EDITOR, 0, 1.0, (1600.0, 100.0), (1200.0, 900.0)));
    let seen = layout::fullscreen(&displays, &windows, Some(FINDER));
    assert!(!seen.in_front);
    assert_eq!(seen.displays, [NOTCHED]);
    // A film on the monitor too: fullscreen apps are all there is to look at.
    let mut windows = fullscreen_space();
    windows.push(window(BROWSER, 0, 1.0, (1512.0, 0.0), (2560.0, 1440.0)));
    let seen = layout::fullscreen(&displays, &windows, Some(FINDER));
    assert!(seen.in_front);
    assert_eq!(seen.displays, [NOTCHED, MONITOR]);
}

// ── Windows: the app windows front to back, and the shell's word ─────────────────────────────────

/// Two 1920 x 1080 monitors, the second to the left of the primary.
const RIGHT: Rect = Rect {
    x: 0.0,
    y: 0.0,
    width: 1920.0,
    height: 1080.0,
};
const LEFT: Rect = Rect {
    x: -1920.0,
    y: 0.0,
    width: 1920.0,
    height: 1080.0,
};

/// A maximised window on `display`: it overhangs the display by its frame and stops at the
/// taskbar.
fn maximised(display: Rect) -> Rect {
    Rect {
        x: display.x - 8.0,
        y: display.y - 8.0,
        width: display.width + 16.0,
        height: display.height - 32.0,
    }
}

/// A window in front that is not maximised.
fn front(rect: Rect) -> Option<FrontWindow> {
    Some(FrontWindow {
        id: 0,
        rect,
        maximised: false,
        shell: false,
        desktop: false,
    })
}

#[test]
fn windows_a_film_on_the_other_monitor_is_not_the_user_in_a_fullscreen_app() {
    let displays = [RIGHT, LEFT];
    let editor = maximised(RIGHT);
    // A film over the whole left monitor, the user in a maximised editor on the right one.
    // Whatever the shell says about "a fullscreen app": the user is not in it.
    for shell_says in [true, false] {
        let seen =
            layout::fullscreen_on_top(&displays, &[editor, LEFT], &[], front(editor), shell_says);
        assert_eq!(
            seen,
            Fullscreen {
                in_front: false,
                open: shell_says,
                displays: vec![LEFT],
                front_display: Some(RIGHT),
            },
            "{shell_says}"
        );
    }
    // The same with a taskbar that hides itself: the maximised editor then reaches every edge
    // of its monitor and beyond, and is still only maximised.
    let wide = Rect {
        height: RIGHT.height + 16.0,
        ..editor
    };
    let in_editor = Some(FrontWindow {
        id: 0,
        rect: wide,
        maximised: true,
        shell: false,
        desktop: false,
    });
    let seen = layout::fullscreen_on_top(&displays, &[wide, LEFT], &[], in_editor, true);
    assert!(!seen.in_front);
    assert_eq!(seen.displays, [LEFT]);
    // In the film: the shell's word stands.
    let seen = layout::fullscreen_on_top(&displays, &[LEFT, editor], &[], front(LEFT), true);
    assert!(seen.in_front);
    assert_eq!(seen.displays, [LEFT]);
    // A window on top of the film on its monitor: the film is not what that monitor shows.
    let chat = Rect {
        x: -1500.0,
        y: 200.0,
        width: 800.0,
        height: 600.0,
    };
    let seen =
        layout::fullscreen_on_top(&displays, &[editor, chat, LEFT], &[], front(editor), false);
    assert!(seen.displays.is_empty());
}

#[test]
fn windows_the_shell_decides_unless_another_display_explains_it() {
    // One monitor, a game: as it always was.
    let seen = layout::fullscreen_on_top(&[RIGHT], &[RIGHT], &[], front(RIGHT), true);
    assert!(seen.in_front);
    assert_eq!(seen.displays, [RIGHT]);
    // The shell says fullscreen and no window covers a display (presentation settings, a
    // window that is no app's): the shell knows better.
    let odd = maximised(RIGHT);
    assert!(layout::fullscreen_on_top(&[RIGHT, LEFT], &[odd], &[], front(odd), true).in_front);
    // A game whose window is larger than its monitor, a film on the other: the game does not
    // measure like a fullscreen app, but it leaves nothing of its monitor open, so the shell's
    // word about the user is not doubted and no break covers the game.
    let game = Rect {
        x: -1.0,
        y: -24.0,
        width: 1922.0,
        height: 1105.0,
    };
    let seen = layout::fullscreen_on_top(&[RIGHT, LEFT], &[game, LEFT], &[], front(game), true);
    assert!(seen.in_front);
    // Nor is the shell doubted when the window in front is not known.
    assert!(layout::fullscreen_on_top(&[RIGHT, LEFT], &[LEFT], &[], None, true).in_front);
    // A window that covers the display the user works on, which the shell does not call
    // fullscreen: the reminder is never taken off the display in use on that evidence.
    let seen = layout::fullscreen_on_top(&[RIGHT, LEFT], &[RIGHT], &[], front(RIGHT), false);
    assert!(!seen.in_front);
    assert!(seen.displays.is_empty());
    // A maximised window is not fullscreen, and nothing is without displays.
    let seen = layout::fullscreen_on_top(&[RIGHT], &[maximised(RIGHT)], &[], None, false);
    assert!(seen.displays.is_empty());
    assert_eq!(
        layout::fullscreen_on_top(&[], &[RIGHT], &[], front(RIGHT), false),
        Fullscreen::default()
    );
}

#[test]
fn windows_blinks_own_light_is_no_fullscreen_app() {
    // Seen with 1.3.1: a long break's warning on two monitors, the user in a maximised chat app
    // (its own title bar, so not "maximised" to Windows) on the right one. Blink's light overlays
    // cover both monitors, transparent and click-through; the shell counts them as fullscreen
    // apps all the same, and the warning gave way to a minimal break a few seconds in.
    let displays = [RIGHT, LEFT];
    let chat = maximised(RIGHT);
    let light = [RIGHT, LEFT];
    let seen = layout::fullscreen_on_top(&displays, &[chat], &light, front(chat), true);
    assert_eq!(
        seen,
        Fullscreen {
            in_front: false,
            open: false,
            displays: vec![],
            front_display: Some(RIGHT),
        }
    );
    // A break screen on the left monitor only, the chat app keeping the keyboard on the right:
    // the same.
    let seen = layout::fullscreen_on_top(&displays, &[chat], &[LEFT], front(chat), true);
    assert!(!seen.in_front);
    // A game in front, which leaves nothing of its monitor open: the shell's word stands, Blink's
    // light or not.
    let seen = layout::fullscreen_on_top(&displays, &[RIGHT], &light, front(RIGHT), true);
    assert!(seen.in_front);
    // Nor is it doubted when the window in front is not known, or when Blink's window covers
    // no display (the warning pill).
    assert!(layout::fullscreen_on_top(&displays, &[chat], &light, None, true).in_front);
    let pill = Rect {
        x: 750.0,
        y: 12.0,
        width: 420.0,
        height: 76.0,
    };
    assert!(layout::fullscreen_on_top(&displays, &[chat], &[pill], front(chat), true).in_front);
    // Blink's light never makes a fullscreen app where the shell sees none.
    assert!(!layout::fullscreen_on_top(&displays, &[chat], &light, front(chat), false).in_front);
}

#[test]
fn windows_blinks_break_over_the_desktop_is_no_fullscreen_app() {
    // Everything minimised, or a click on the desktop, as a long break begins: its screen covers
    // the monitor without taking the keyboard, and the shell may count it as a fullscreen app. The
    // user is in no app at all, so the break must not give way to one.
    let displays = [RIGHT, LEFT];
    let whole = Rect {
        x: LEFT.x.min(RIGHT.x),
        y: 0.0,
        width: LEFT.width + RIGHT.width,
        height: LEFT.height.max(RIGHT.height),
    };
    let desktop = Some(FrontWindow {
        id: 0,
        rect: whole,
        maximised: false,
        shell: false,
        desktop: true,
    });
    for own in [&[RIGHT, LEFT][..], &[LEFT][..]] {
        let seen = layout::fullscreen_on_top(&displays, &[], own, desktop, true);
        assert_eq!(seen, Fullscreen::default());
    }
    // A film on the left monitor while the user is on the desktop: open, but they are not in it.
    let seen = layout::fullscreen_on_top(&displays, &[LEFT], &[], desktop, true);
    assert!(seen.open && !seen.in_front);
    assert_eq!(seen.displays, [LEFT]);
    // With nothing of Blink's or an app's over a monitor, the shell's word stands.
    assert!(layout::fullscreen_on_top(&displays, &[], &[], desktop, true).in_front);
}

/// The handles of the windows in the tests below.
const GAME: isize = 1;
const START: isize = 2;
const CHAT: isize = 3;
const OVERLAY: isize = 4;

/// One reading of the Windows desktop, as the adapter makes it: `windows` front to back, the
/// first one in front.
fn reading(
    apps: &mut FullscreenApps,
    displays: &[Rect],
    windows: &[(isize, Rect)],
    shell_says: bool,
) -> Fullscreen {
    let viewed: Vec<ViewedWindow> = windows
        .iter()
        .map(|&(id, rect)| ViewedWindow {
            id,
            rect,
            app: id != START,
            maximised: false,
        })
        .collect();
    let rects: Vec<Rect> = viewed.iter().filter(|w| w.app).map(|w| w.rect).collect();
    let front = windows.first().map(|&(id, rect)| FrontWindow {
        id,
        rect,
        maximised: false,
        shell: id == START,
        desktop: false,
    });
    let seen = layout::fullscreen_on_top(displays, &rects, &[], front, shell_says);
    apps.follow(displays, &viewed, front, seen)
}

/// The Start menu on `display`.
fn start_menu(display: Rect) -> Rect {
    Rect {
        x: display.x + 560.0,
        y: display.y + 300.0,
        width: 800.0,
        height: 730.0,
    }
}

#[test]
fn windows_the_start_menu_over_a_game_leaves_the_user_in_the_game() {
    // Reported with 1.5.0: the Windows key in a fullscreen game. Windows reports no fullscreen app
    // while the Start menu is in front, and a break covered the game.
    let mut apps = FullscreenApps::default();
    let seen = reading(&mut apps, &[RIGHT], &[(GAME, RIGHT)], true);
    assert!(seen.in_front && seen.open);
    let seen = reading(
        &mut apps,
        &[RIGHT],
        &[(START, start_menu(RIGHT)), (GAME, RIGHT)],
        false,
    );
    assert_eq!(
        seen,
        Fullscreen {
            in_front: true,
            open: true,
            displays: vec![RIGHT],
            front_display: Some(RIGHT),
        }
    );
    // The Start menu over an ordinary window, the game behind it: open, and not what they are in.
    let chat = maximised(RIGHT);
    let seen = reading(
        &mut apps,
        &[RIGHT],
        &[(START, start_menu(RIGHT)), (CHAT, chat), (GAME, RIGHT)],
        false,
    );
    assert!(!seen.in_front && seen.open);
    // The Start menu on a desktop without a fullscreen app.
    let mut apps = FullscreenApps::default();
    let seen = reading(
        &mut apps,
        &[RIGHT],
        &[(START, start_menu(RIGHT)), (CHAT, chat)],
        false,
    );
    assert!(!seen.in_front && !seen.open);
}

#[test]
fn windows_a_fullscreen_app_stays_open_behind_other_windows_until_it_is_gone() {
    let displays = [RIGHT, LEFT];
    let chat = maximised(RIGHT);
    let in_game = |apps: &mut FullscreenApps| {
        assert!(reading(apps, &displays, &[(GAME, LEFT), (CHAT, chat)], true).in_front);
    };
    let mut apps = FullscreenApps::default();
    // The user goes to the other monitor, or to a window on top of the game: still open, and the
    // user is not in it.
    in_game(&mut apps);
    let on_top = Rect {
        x: -1500.0,
        y: 200.0,
        width: 800.0,
        height: 600.0,
    };
    for windows in [[(CHAT, chat), (GAME, LEFT)], [(CHAT, on_top), (GAME, LEFT)]] {
        let seen = reading(&mut apps, &displays, &windows, false);
        assert!(!seen.in_front && seen.open);
    }
    // Minimised, closed or on another virtual desktop: no longer on view, and gone.
    let seen = reading(&mut apps, &displays, &[(CHAT, chat)], false);
    assert!(!seen.open);
    let seen = reading(&mut apps, &displays, &[(CHAT, chat), (GAME, LEFT)], false);
    assert!(!seen.open, "until Windows names it again");
    // A minor focus-loss adjustment that still spans the display stays open.
    in_game(&mut apps);
    let nudged = Rect {
        width: LEFT.width + 1.0,
        ..LEFT
    };
    let seen = reading(&mut apps, &displays, &[(CHAT, chat), (GAME, nudged)], false);
    assert!(!seen.in_front && seen.open);
    // Out of fullscreen: the same window, maximised (even if it still spans the display when the
    // taskbar hides itself).
    let seen = reading(
        &mut apps,
        &displays,
        &[(GAME, maximised(LEFT)), (CHAT, chat)],
        false,
    );
    assert!(!seen.open && !seen.in_front);
    in_game(&mut apps);
    let viewed = [
        ViewedWindow {
            id: GAME,
            rect: LEFT,
            app: true,
            maximised: true,
        },
        ViewedWindow {
            id: CHAT,
            rect: chat,
            app: true,
            maximised: false,
        },
    ];
    let seen = apps.follow(
        &displays,
        &viewed,
        Some(FrontWindow {
            id: GAME,
            rect: LEFT,
            maximised: true,
            shell: false,
            desktop: false,
        }),
        Fullscreen::default(),
    );
    assert!(!seen.open && !seen.in_front);
}

#[test]
fn windows_only_a_window_windows_named_counts_as_an_open_fullscreen_app() {
    // A utility's invisible window over the whole monitor, on view all day: never in front, so
    // Windows never reported it. It must not hold the reminders.
    let mut apps = FullscreenApps::default();
    let chat = maximised(RIGHT);
    let windows = [(CHAT, chat), (OVERLAY, RIGHT)];
    let seen = reading(&mut apps, &[RIGHT], &windows, false);
    assert!(!seen.open);
    // Nor does it with the Start menu in front of it.
    let seen = reading(
        &mut apps,
        &[RIGHT],
        &[(START, start_menu(RIGHT)), (OVERLAY, RIGHT)],
        false,
    );
    assert!(!seen.open && !seen.in_front);
    // Windows' word while an ordinary window is in front says nothing about that window.
    let seen = reading(&mut apps, &[RIGHT], &[(CHAT, chat)], true);
    assert!(seen.in_front);
    let seen = reading(&mut apps, &[RIGHT], &[(CHAT, chat)], false);
    assert!(!seen.open);
}

// ── how a reminder is laid out over the displays ─────────────────────────────────────────────────

/// A laptop (primary) and a monitor to its right, as displays.
fn laptop_and_monitor() -> [Display; 2] {
    [
        display(0.0, 0.0, 1512.0, 982.0, true),
        display(1512.0, 0.0, 2560.0, 1440.0, false),
    ]
}

fn film_on(display: Rect, front_display: Option<Rect>) -> Fullscreen {
    Fullscreen {
        in_front: false,
        open: true,
        displays: vec![display],
        front_display,
    }
}

#[test]
fn a_reminder_steps_back_on_the_display_with_the_fullscreen_app() {
    let displays = laptop_and_monitor();
    let film = film_on(MONITOR, Some(NOTCHED));
    assert_eq!(layout::aside(&displays, &film), [MONITOR]);
    // "Minimised": the hairline there, the reminder in full where the user works.
    let plan = Plan::new(&displays, &film, RemindPolicy::Minimal);
    assert_eq!(plan.form(NOTCHED), Form::AsSent);
    assert_eq!(plan.form(MONITOR), Form::Minimal);
    assert_eq!(
        (plan.aside_form(), plan.aside_count()),
        (Some(Form::Minimal), 1)
    );
    // "Never": nothing there.
    let plan = Plan::new(&displays, &film, RemindPolicy::Never);
    assert_eq!(plan.form(NOTCHED), Form::AsSent);
    assert_eq!(plan.form(MONITOR), Form::Hidden);
    // "Always": a break covers the film as it covers anything else.
    let plan = Plan::new(&displays, &film, RemindPolicy::Always);
    assert_eq!(plan, Plan::default());
    assert_eq!(plan.form(MONITOR), Form::AsSent);
    assert_eq!((plan.aside_form(), plan.aside_count()), (None, 0));
}

#[test]
fn a_reminder_is_always_drawn_somewhere_and_as_the_scheduler_says_in_front() {
    let displays = laptop_and_monitor();
    for policy in [
        RemindPolicy::Never,
        RemindPolicy::Minimal,
        RemindPolicy::Always,
    ] {
        // The fullscreen app is the one in front: the scheduler has decided for every display
        // (held, minimal, or after two hours of holding minimal all the same).
        let in_front = Fullscreen {
            in_front: true,
            open: true,
            displays: vec![MONITOR],
            front_display: Some(MONITOR),
        };
        assert_eq!(Plan::new(&displays, &in_front, policy), Plan::default());
        // Every display has one and none is in front: no display would be left.
        let everywhere = Fullscreen {
            in_front: false,
            open: true,
            displays: vec![NOTCHED, MONITOR],
            front_display: None,
        };
        assert!(layout::aside(&displays, &everywhere).is_empty());
        assert_eq!(Plan::new(&displays, &everywhere, policy), Plan::default());
        // No fullscreen app at all, one display, no display.
        assert_eq!(
            Plan::new(&displays, &Fullscreen::default(), policy),
            Plan::default()
        );
        let one = [displays[0]];
        assert_eq!(
            Plan::new(&one, &film_on(NOTCHED, None), policy),
            Plan::default()
        );
        assert_eq!(
            Plan::new(&[], &film_on(NOTCHED, None), policy),
            Plan::default()
        );
    }
    // The display the user works on is never the one that steps back, whatever is said to
    // cover it.
    let odd = film_on(NOTCHED, Some(NOTCHED));
    assert!(layout::aside(&displays, &odd).is_empty());
}

#[test]
fn the_pill_the_keyboard_and_the_chime_go_to_a_display_that_shows_the_reminder() {
    let displays = laptop_and_monitor();
    let surfaces = layout::surfaces(&displays);
    // The film on the monitor: the primary display leads, as ever.
    let plan = Plan::new(
        &displays,
        &film_on(MONITOR, Some(NOTCHED)),
        RemindPolicy::Minimal,
    );
    assert!(plan.info(surfaces[0]).lead && !plan.info(surfaces[1]).lead);
    assert_eq!(plan.lead(&displays), Some(&displays[0]));
    // The film on the primary display: the monitor leads, and is still not the primary.
    let plan = Plan::new(
        &displays,
        &film_on(NOTCHED, Some(MONITOR)),
        RemindPolicy::Minimal,
    );
    let (laptop, monitor) = (plan.info(surfaces[0]), plan.info(surfaces[1]));
    assert!(!laptop.lead && laptop.primary);
    assert!(monitor.lead && !monitor.primary);
    assert_eq!(plan.lead(&displays), Some(&displays[1]));
    // Three displays, the film on the primary: the display the user works on leads, not just
    // the first that is free.
    let three = [
        displays[0],
        displays[1],
        display(4072.0, 0.0, 1920.0, 1080.0, false),
    ];
    let plan = Plan::new(
        &three,
        &film_on(NOTCHED, Some(three[2].rect)),
        RemindPolicy::Never,
    );
    assert_eq!(plan.lead(&three), Some(&three[2]));
    let plan = Plan::new(&three, &film_on(NOTCHED, None), RemindPolicy::Never);
    assert_eq!(plan.lead(&three), Some(&three[1]));
    // No plan: the primary. A display unplugged since the plan was made: the primary as well.
    assert_eq!(Plan::default().lead(&displays), Some(&displays[0]));
    assert!(Plan::default().info(surfaces[0]).lead);
    assert_eq!(plan.lead(&displays[..1]), Some(&displays[0]));
}

#[test]
fn a_window_is_told_what_its_display_shows() {
    let nudge = Event::BlinkNudge {
        started_at: 5,
        duration_ms: 3000,
        minimal: false,
    };
    let warning = Event::WarningStarted {
        kind: BreakKind::Short,
        started_at: 5,
        ends_at: 10,
    };
    let rest = Event::BreakStarted {
        kind: BreakKind::Long,
        started_at: 10,
        ends_at: 70,
        strict: true,
        minimal: false,
    };
    let ends = [
        Event::WarningEnded {
            kind: BreakKind::Short,
            outcome: Outcome::Started,
        },
        Event::BreakEnded {
            kind: BreakKind::Long,
            outcome: Outcome::Completed,
        },
        Event::Paused { until: None },
        Event::Resumed,
    ];
    for event in [&nudge, &warning, &rest].into_iter().chain(&ends) {
        assert_eq!(event.on(Form::AsSent).as_ref(), Some(event));
    }
    // The hairline: no warning, and the nudge and the break in their minimal form.
    assert_eq!(
        nudge.on(Form::Minimal),
        Some(Event::BlinkNudge {
            started_at: 5,
            duration_ms: 3000,
            minimal: true,
        })
    );
    assert_eq!(warning.on(Form::Minimal), None);
    assert_eq!(
        rest.on(Form::Minimal),
        Some(Event::BreakStarted {
            kind: BreakKind::Long,
            started_at: 10,
            ends_at: 70,
            strict: true,
            minimal: true,
        })
    );
    // Nothing starts on a display that shows nothing.
    for event in [&nudge, &warning, &rest] {
        assert_eq!(event.on(Form::Hidden), None);
    }
    // What ends a reminder, and a pause, reaches every window.
    for event in &ends {
        assert_eq!(event.on(Form::Minimal).as_ref(), Some(event));
        assert_eq!(event.on(Form::Hidden).as_ref(), Some(event));
    }

    // A window that loads late asks what is running, and gets the same answer.
    let running = |phase| CurrentPhase {
        phase,
        kind: BreakKind::Short,
        started_at: 10,
        ends_at: 30,
        strict: false,
        minimal: false,
    };
    for phase in [PhaseKind::Warning, PhaseKind::Break] {
        assert_eq!(running(phase).on(Form::AsSent), Some(running(phase)));
        assert_eq!(running(phase).on(Form::Hidden), None);
    }
    assert_eq!(running(PhaseKind::Warning).on(Form::Minimal), None);
    assert_eq!(
        running(PhaseKind::Break).on(Form::Minimal),
        Some(CurrentPhase {
            minimal: true,
            ..running(PhaseKind::Break)
        })
    );
}

// ── live macOS 27.2.1 transition, elevated-layer, split-view, dimmer & Windows multi-monitor ────

#[test]
fn macos_sliding_fullscreen_backdrop_mid_transition_is_fullscreen() {
    // Recorded live on macOS 27.2.1 (notched MacBook 1512x982): while entering/exiting/swiping
    // a fullscreen Space, Fullscreen Backdrop slides horizontally at x = 750 and Desktop Icon
    // has already slid off to x = -762.
    let mut windows = always_there();
    windows.extend([
        window(PLAYER, 0, 1.0, (0.0, 0.0), (1512.0, 982.0)),
        window(
            1118,
            FULLSCREEN_BACKDROP_LAYER,
            1.0,
            (750.0, 0.0),
            (1512.0, 982.0),
        ),
        window(
            FINDER,
            DESKTOP_ICON_LAYER,
            1.0,
            (-762.0, 0.0),
            (1512.0, 982.0),
        ),
    ]);
    let seen = layout::fullscreen(&[NOTCHED], &windows, Some(PLAYER));
    assert!(seen.in_front);
    assert!(seen.open);
    assert_eq!(seen.displays, [NOTCHED]);

    // A stationary backdrop on an adjacent display must NOT bleed into an ordinary desktop.
    let right = Rect {
        x: 1512.0,
        y: 0.0,
        width: 1512.0,
        height: 982.0,
    };
    let mut two = desktop();
    two.push(backdrop(right));
    let seen = layout::fullscreen(&[NOTCHED, right], &two, Some(EDITOR));
    assert!(!seen.in_front);
    assert_eq!(seen.displays, [right]);
}

#[test]
fn macos_elevated_layer_fullscreen_apps_are_detected() {
    // Keynote / PowerPoint slides at layer 25 and games at kCGScreenSaverWindowLevel (1000).
    for layer in [25, 1000] {
        let mut windows = desktop();
        windows.insert(0, window(PLAYER, layer, 1.0, (0.0, 0.0), (1512.0, 982.0)));
        let seen = layout::fullscreen(&[NOTCHED], &windows, Some(PLAYER));
        assert!(seen.in_front, "layer {layer}");
        assert!(seen.open, "layer {layer}");
        assert_eq!(seen.displays, [NOTCHED], "layer {layer}");
        assert_eq!(seen.front_display, Some(NOTCHED), "layer {layer}");
    }
    // Semi-transparent elevated overlay is not fullscreen.
    let mut windows = desktop();
    windows.insert(0, window(PLAYER, 25, 0.6, (0.0, 0.0), (1512.0, 982.0)));
    assert!(!layout::fullscreen_in_front(&[NOTCHED], &windows, PLAYER));
}

#[test]
fn macos_same_app_side_panels_in_fullscreen_space_are_not_split_view() {
    let left_panel = window(PLAYER, 0, 1.0, (0.0, 33.0), (400.0, 949.0));
    let right_panel = window(PLAYER, 0, 1.0, (400.0, 33.0), (1112.0, 949.0));
    let windows = fullscreen_space_with(&[left_panel, right_panel]);
    assert!(layout::fullscreen_in_front(&[NOTCHED], &windows, PLAYER));
}

#[test]
fn macos_dimmer_veil_over_non_space_fullscreen_film_still_detects_the_film() {
    let mut windows = desktop();
    windows.insert(0, window(PLAYER, 0, 1.0, (0.0, 0.0), (1512.0, 982.0)));
    // Semi-transparent dimmer veil (alpha 0.6 on layer 0) sitting above the fullscreen film.
    windows.insert(0, window(DIMMER, 0, 0.6, (0.0, 0.0), (1512.0, 982.0)));
    let seen = layout::fullscreen(&[NOTCHED], &windows, Some(PLAYER));
    assert!(seen.in_front);
    assert!(seen.open);
    assert_eq!(seen.displays, [NOTCHED]);
}

#[test]
fn windows_multimonitor_known_game_stays_in_displays_and_start_on_primary_keeps_in_front() {
    let displays = [RIGHT, LEFT];
    let chat = maximised(RIGHT);
    let mut apps = FullscreenApps::default();
    // User is in a slightly oversized fullscreen game on LEFT (`spans` is true, `fills` is false);
    // Windows vouches for it.
    let nudged = Rect {
        x: LEFT.x - 2.0,
        y: LEFT.y - 2.0,
        width: LEFT.width + 4.0,
        height: LEFT.height + 4.0,
    };
    let seen = reading(&mut apps, &displays, &[(GAME, nudged), (CHAT, chat)], true);
    assert!(seen.in_front && seen.open);

    // User presses the Windows key: Start menu opens on Primary (RIGHT) while GAME is on LEFT.
    let seen = reading(
        &mut apps,
        &displays,
        &[(START, start_menu(RIGHT)), (CHAT, chat), (GAME, nudged)],
        false,
    );
    assert!(seen.in_front);
    assert!(seen.open);
    assert!(seen.displays.contains(&LEFT));

    // User clicks CHAT on RIGHT: no longer in_front, but LEFT stays in displays so Blink steps
    // back there and does not cover the game.
    let seen = reading(&mut apps, &displays, &[(CHAT, chat), (GAME, nudged)], false);
    assert!(!seen.in_front);
    assert!(seen.open);
    assert_eq!(seen.displays, [LEFT]);

    // Pressing Windows key while in CHAT on RIGHT must NOT falsely report in_front.
    let seen = reading(
        &mut apps,
        &displays,
        &[(START, start_menu(RIGHT)), (CHAT, chat), (GAME, nudged)],
        false,
    );
    assert!(!seen.in_front);
    assert!(seen.open);
    assert_eq!(seen.displays, [LEFT]);
}
