//! Whether somebody is using a microphone, from what macOS says about its audio devices.
//!
//! A call may record from any microphone, not only from the one the system calls the default: a
//! call site remembers the laptop's own while a headset is the default, and Blink, which once
//! watched the default alone, put a long break over a call that way. So every microphone counts.
//! What has to be kept out is sound that only plays: macOS says that a device runs, not in which
//! direction, and a USB headset is one device for both.
//!
//! (Windows says which apps record, whatever they record from; it needs none of this.)

/// An audio device that can record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InputDevice {
    pub kind: DeviceKind,
    /// It is the system's default input.
    pub default: bool,
    /// It plays sound too, so that it runs is no proof that it records.
    pub plays: bool,
    /// Some process is using it.
    pub running: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeviceKind {
    BuiltIn,
    Bluetooth,
    Usb,
    /// Made by software: a virtual cable, or several devices joined into one. What it records
    /// comes from somewhere else, from a real microphone (which then runs as well) or from
    /// sound that plays.
    Virtual,
    Other,
}

/// The microphone somebody is using, if any. `recording` is whether any process is recording at
/// all, where the system can tell (macOS 14.2 and later).
///
/// - A microphone that plays nothing is in use when it runs.
/// - One that also plays is in use when it runs and something records. Where the system can't
///   tell, the default input gets the benefit of the doubt and any other device doesn't:
///   music on a USB headset must not pass for a call all day.
/// - A virtual device counts only as the default input.
pub fn in_use(devices: &[InputDevice], recording: Option<bool>) -> Option<InputDevice> {
    devices.iter().copied().find(|d| {
        let records = !d.plays || recording.unwrap_or(d.default);
        d.running && records && (d.default || d.kind != DeviceKind::Virtual)
    })
}
