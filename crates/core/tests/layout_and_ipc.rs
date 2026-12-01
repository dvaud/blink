use blink_core::layout::{self, Display, Rect};
use blink_core::{AppError, CommandError, ErrorCode, SettingsError};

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
fn the_glow_grows_from_the_top_centre_of_the_primary_display() {
    // A laptop (primary) with a larger monitor to its right, top-aligned.
    let displays = [
        display(0.0, 0.0, 1440.0, 900.0, true),
        display(1440.0, 0.0, 2560.0, 1440.0, false),
    ];
    let surfaces = layout::surfaces(&displays);
    assert_eq!(surfaces.len(), 2);
    for s in &surfaces {
        assert_eq!((s.origin.x, s.origin.y), (720.0, 0.0));
    }
    // The farthest corner is the bottom right of the big monitor.
    let expected = (4000.0f64 - 720.0).hypot(1440.0);
    assert!((surfaces[0].reach - expected).abs() < 1e-9);
    assert_eq!(surfaces[0].reach, surfaces[1].reach);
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
    assert_eq!(surfaces[0].origin.x, -960.0);
    assert!(layout::surfaces(&[]).is_empty());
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
