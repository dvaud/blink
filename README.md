# Blink

A desktop app for Windows and macOS that reminds you to blink and rest your eyes: soft blink nudges, 20-20-20 eye
breaks and longer breaks, which pause by themselves while you're away, in a call or watching something fullscreen.

This is the MVP: every core function works, with a basic but animated UI to test it.

## What it does

- **Blink nudges** (default every 5 min, 3 s): a glowing gradient grows from the top of the primary screen until it
  covers every monitor, holds while "Blink" shows, then recedes. Translucent and click-through: you can keep
  working.
- **Eye breaks** (every 20 min, 20 s) and **long breaks** (every 60 min, 5 min): a 10-second warning card at the
  top of the screen (Start now / Snooze / Skip), then a full-screen break on every monitor with a countdown.
- **Smart pause**:
  - Timers stop while you're away (no input for 2 min). Being away longer than a break counts as that break.
  - Reminders wait while a fullscreen app is in front or the microphone is in use (calls).
  - A sleeping computer counts as time away.
- **Tray / menu bar**: time to the next break (shown next to the icon on macOS); take a break now; pause for
  30 min, 1 h or until tomorrow; resume; settings; quit. No Dock icon on macOS.
- **Settings window**: intervals and durations, warning and snooze length, strict mode (no skip, snooze or pause
  during a break), smart pause options, launch at login. It also shows live detection values (idle seconds,
  fullscreen, microphone) and today's stats, to make testing easy.

## Architecture

```text
crates/core   blink-core: scheduler state machine, settings, stats. Pure Rust, no OS or UI code;
              the caller passes the time in, so tests run hours of simulated use instantly.
src-tauri     Tauri 2 shell
  engine.rs     500 ms tick loop: sample OS signals → scheduler.tick() → events → windows/tray/pages
  surfaces.rs   windows: per-monitor nudge overlays (pre-created, hidden), per-monitor break screens
                (created at the warning, closed after the break), warning toast, settings
  platform/     idle time, fullscreen and microphone detection, overlay window levels (Windows, macOS)
  tray.rs, commands.rs, persist.rs
ui            Vite multi-page frontend, one entry per window
  settings      React
  nudge, break, toast   framework-free TypeScript
  effects/      framework-agnostic WebGL2 renderers (glowMorph) and time-based keyframes
schema        JSON Schemas generated from the core types shared with the frontend
```

Frontend principles (from the stack decision):

- Visual effects are GPU fragment shaders (WebGL2) in framework-agnostic modules that take a progress value.
- Every overlay computes its animation from timestamps set by the Rust core. Each window knows its place on the
  desktop, so the glow is one continuous shape across monitors.
- One window per monitor, at that monitor's scale.
- Windows appear only after their first frame is drawn, and animation loops stop when a window is hidden.

## Testing on Windows and macOS

Installers are built by GitHub Actions (`.github/workflows/ci.yml`) on every push to `main`, on pull requests, and on
demand ("Run workflow"). Download them from the run's **Artifacts**: `Blink-Windows` (`.exe` and `.msi`) and
`Blink-macOS` (universal `.dmg` for Apple Silicon and Intel).

The builds are not code-signed yet:

- **Windows**: SmartScreen warns about an unknown publisher: click **More info → Run anyway**.
- **macOS**: drag Blink to Applications, then run `xattr -dr com.apple.quarantine /Applications/Blink.app` once
  (or right-click the app → **Open**). Blink lives in the menu bar; there is no Dock icon.

### Test checklist

Tip: set **Eye breaks every 0.5 min** in settings to see the full warning → break cycle quickly.

1. First launch: the tray/menu bar icon appears and the settings window opens.
2. **Blink nudge** (settings or tray): the glow grows from the top centre, covers all monitors, shows "Blink", and
   recedes after 3 s. You can click and type through it, and keyboard focus stays in your app.
3. **Eye break now**: a break screen covers every monitor with a countdown. Snooze and Skip work, and it ends on
   its own after 20 s.
4. With a 0.5 min interval: the warning card appears 10 s before the break; try Start now, Snooze and Skip.
5. **Idle**: stop touching the keyboard and mouse. The idle counter in settings climbs, and after 2 min the state
   becomes "Away".
6. **Calls**: open anything that records audio (a call, Voice Recorder or QuickTime audio recording).
   "Microphone in use" turns yes, the state becomes "Holding reminders", and a due break waits until you stop.
7. **Fullscreen**: play a video fullscreen. "Fullscreen app" turns yes.
8. macOS only: with an app in native fullscreen, trigger a nudge from the menu bar. The overlay must appear over
   the fullscreen app.
9. Tray: pause 30 min shows "Paused for 30 min"; Resume works. Strict mode hides Skip/Snooze on the break screen.
10. Launch at login: toggle on, save, log out and in.
11. Quit Blink from the tray. Stats and settings persist across restarts.

### Known limitations (MVP)

- Focus behaviour of nudges and the warning card, and macOS fullscreen-Space coverage, are implemented but have
  not been verified on real hardware yet.
- macOS microphone detection watches the default input device. A headset used for both input and output may count
  as "in use" while audio plays.
- No global shortcuts, no code signing or auto-update yet. Linux runs but has no detection and isn't a target.

## Development

Requirements: Rust (stable), Node 22.

```bash
npm ci
cargo test -p blink-core                      # core tests
cargo run -p blink-core --example simulate    # print a simulated 2-hour session
npm run build                                 # type-check + build the frontend
npm run tauri dev                             # run the app (Windows/macOS)
npm run tauri build                           # installers for the current OS
```

After changing core types shared with the frontend, update `ui/src/lib/api.ts` and run
`cargo run -p blink-core --example gen_schema` (a test fails while `schema/` is stale).

Settings live in the OS config folder (`settings.json`), stats in the data folder (`stats.json`), under the app
identifier `com.blinkreminder.desktop`.

### Type-checking on Linux

Building the app on Linux needs the WebKitGTK development packages. Without them you can still type-check the
shell for the real targets, since `cargo check` never links:

```bash
rustup target add x86_64-pc-windows-msvc aarch64-apple-darwin
cargo check -p blink-app --target x86_64-pc-windows-msvc   # needs an `llvm-rc` on PATH
cargo check -p blink-app --target aarch64-apple-darwin     # needs CC/AR for the target (clang)
```

Where those tools are missing, stub scripts that only create their output files are enough for `cargo check`.
