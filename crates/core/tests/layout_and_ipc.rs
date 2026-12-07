use blink_core::layout::{self, DESKTOP_ICON_LAYER, Display, Rect, ScreenWindow};
use blink_core::{AppError, CommandError, ErrorCode, SettingsError, TourCue};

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
        window(1118, -2_147_483_622, 1.0, (0.0, 0.0), (1512.0, 982.0)),
    ]);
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
    // Another app coming to the front without leaving the Space (a panel, Spotlight) ends it.
    assert!(!layout::fullscreen_in_front(
        &[NOTCHED],
        &fullscreen_space(),
        EDITOR
    ));
    // Two apps side by side in one fullscreen Space: neither fills the screen.
    let mut split = always_there();
    split.extend([
        window(PLAYER, 0, 1.0, (0.0, 33.0), (754.0, 949.0)),
        window(EDITOR, 0, 1.0, (758.0, 33.0), (754.0, 949.0)),
    ]);
    assert!(!layout::fullscreen_in_front(&[NOTCHED], &split, PLAYER));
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
    // An invisible window of that size is not a film, and the Dock's or a panel's is no app's.
    let ghost = [window(PLAYER, 0, 0.0, (1512.0, 0.0), (2560.0, 1440.0))];
    assert!(!layout::fullscreen_in_front(&displays, &ghost, PLAYER));
    let panel = [window(PLAYER, 20, 1.0, (1512.0, 0.0), (2560.0, 1440.0))];
    assert!(!layout::fullscreen_in_front(&displays, &panel, PLAYER));
    // Nothing on screen, no displays: nothing is fullscreen.
    assert!(!layout::fullscreen_in_front(&displays, &[], PLAYER));
    assert!(!layout::fullscreen_in_front(&[], &windows, PLAYER));
}
