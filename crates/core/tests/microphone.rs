//! Which of a Mac's audio devices tell that the user is in a call.

use blink_core::microphone::{DeviceKind, InputDevice, in_use, in_use_on};

/// The MacBook's own microphone, idle, with a headset as the default input.
const BUILT_IN: InputDevice = InputDevice {
    kind: DeviceKind::BuiltIn,
    default: false,
    plays: false,
    running: false,
};

/// A Bluetooth headset's microphone: its speakers are a device of their own.
const HEADSET: InputDevice = InputDevice {
    kind: DeviceKind::Bluetooth,
    default: true,
    plays: false,
    running: false,
};

/// A USB headset: one device that records and plays.
const USB_HEADSET: InputDevice = InputDevice {
    kind: DeviceKind::Usb,
    default: false,
    plays: true,
    running: false,
};

/// The cable a meeting app installs to share the computer's sound.
const CABLE: InputDevice = InputDevice {
    kind: DeviceKind::Virtual,
    default: false,
    plays: true,
    running: false,
};

fn running(device: InputDevice) -> InputDevice {
    InputDevice {
        running: true,
        ..device
    }
}

#[test]
fn a_call_on_a_microphone_that_is_not_the_default_counts() {
    // 15 December 2026: Chrome recorded from the MacBook for 26 minutes while the sound went to
    // a Bluetooth headset, and a long break covered the call.
    let devices = [HEADSET, running(BUILT_IN), CABLE];
    for recording in [None, Some(true), Some(false)] {
        assert_eq!(in_use(&devices, recording), Some(running(BUILT_IN)));
    }
    // On the default one as ever, and nobody recording is no call.
    let devices = [running(HEADSET), BUILT_IN, CABLE];
    assert_eq!(in_use(&devices, None), Some(running(HEADSET)));
    assert_eq!(in_use(&[HEADSET, BUILT_IN, CABLE], Some(true)), None);
    assert_eq!(in_use(&[], Some(true)), None);
}

#[test]
fn music_on_a_headset_that_also_records_is_no_call() {
    let devices = [BUILT_IN, running(USB_HEADSET)];
    assert_eq!(in_use(&devices, Some(false)), None);
    assert_eq!(in_use(&devices, Some(true)), Some(running(USB_HEADSET)));
    // Older systems can't say who records: only the default input is believed then.
    assert_eq!(in_use(&devices, None), None);
    let default = InputDevice {
        default: true,
        ..running(USB_HEADSET)
    };
    assert_eq!(in_use(&[BUILT_IN, default], None), Some(default));
    assert_eq!(in_use(&[BUILT_IN, default], Some(false)), None);
}

#[test]
fn a_virtual_device_counts_only_as_the_default_input() {
    // An app that records the computer's own sound (a visualiser) through a cable.
    assert_eq!(in_use(&[BUILT_IN, running(CABLE)], Some(true)), None);
    let default = InputDevice {
        default: true,
        ..running(CABLE)
    };
    assert_eq!(in_use(&[BUILT_IN, default], Some(true)), Some(default));
}

#[test]
fn in_use_on_matches_recording_device_ids_for_duplex_devices() {
    let usb = running(USB_HEADSET);
    let cable = running(CABLE);
    let devices = [(10, usb), (20, cable)];

    // Music on duplex USB headset (10) while OBS records non-default virtual cable (20): no call.
    assert_eq!(in_use_on(&devices, Some(&[20])), None);

    // Actual call recording on the duplex USB headset (10): counts.
    assert_eq!(in_use_on(&devices, Some(&[10])), Some(&usb));

    // Empty recording device list with music on default duplex USB headset: no call.
    let default_usb = InputDevice {
        default: true,
        ..usb
    };
    assert_eq!(in_use_on(&[(10, default_usb)], Some(&[])), None);

    // Without per-device info (None), falls back to trusting the default input only.
    assert_eq!(in_use_on(&[(10, default_usb)], None), Some(&default_usb));
    assert_eq!(in_use_on(&[(10, usb)], None), None);

    // An input-only microphone still counts when running.
    let built_in = running(BUILT_IN);
    assert_eq!(in_use_on(&[(30, built_in)], Some(&[])), Some(&built_in));
}
