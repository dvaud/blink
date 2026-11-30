//! Runs the scheduler through a simulated work session and prints every event.
//!
//! cargo run -p blink-core --example simulate
//!
//! The session: 70 minutes of work, a 3-minute coffee break away from the keyboard, then a
//! 15-minute video call, then more work. Default settings.

use blink_core::{Scheduler, Settings, Signals};

const TICK_MS: u64 = 500;

fn clock(ms: u64) -> String {
    let s = ms / 1000;
    format!("{:02}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60)
}

fn main() {
    let mut scheduler = Scheduler::new(Settings::default());
    let minutes = |m: u64| m * 60_000;
    let mut idle_since: Option<u64> = None;

    for now in (0..=minutes(120)).step_by(TICK_MS as usize) {
        let away = (minutes(70)..minutes(73)).contains(&now);
        let in_call = (minutes(80)..minutes(95)).contains(&now);
        let idle_ms = if away {
            now - *idle_since.get_or_insert(now)
        } else {
            idle_since = None;
            0
        };
        let out = scheduler.tick(
            now,
            Signals {
                idle_ms,
                fullscreen: false,
                in_call,
            },
        );
        for event in out.events {
            println!("{}  {}", clock(now), serde_json::to_string(&event).unwrap());
        }
        // Breaks complete on their own; skip nothing so the session shows the default rhythm.
    }

    let status = scheduler.status();
    println!(
        "\nfinal status: {}",
        serde_json::to_string_pretty(&status).unwrap()
    );
}
