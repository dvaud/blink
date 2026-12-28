# Blink — Development, Testing & Releases

Engineering guide for building, testing, and releasing Blink. For an overview of the app, see the [README](../README.md).

## Architecture

```text
crates/core   blink-core: pure Rust, no OS or UI code; the caller passes the time in, so tests run
              hours of simulated use instantly.
  scheduler     the reminder state machine, and the snapshot of it that survives a restart
  hours         work hours: inside them now, and when they next begin, in local time the shell passes in
  settings      defaults, validation, lenient loading (old and new files keep every valid value)
  stats         per-day counters
  shortcuts     the shortcut format (parsing, validation) and what each shortcut does
  ipc, layout   what the pages receive: overview, update state, command errors, overlay geometry
src-tauri     Tauri 2 shell
  engine.rs     ticker thread (500 ms: sample OS signals → scheduler.tick()) and dispatcher thread
                (events → windows, tray, pages, in the order the scheduler produced them)
  surfaces.rs   windows: per-monitor nudge overlays (built hidden shortly before a reminder they draw,
                let go between reminders), per-monitor break screens
                (created at the warning, closed after the break), warning toast, settings
  platform/     idle time, fullscreen and microphone detection, overlay window levels (Windows, macOS)
  shortcuts.rs  registers the global shortcuts with the OS
  updater.rs    background update check, download, install on restart
  tray.rs, commands.rs, persist.rs
ui            Vite multi-page frontend, one entry per window
  settings      React
  nudge, break, toast   framework-free TypeScript
  effects/      the design's tokens and timings (design.ts), its shader (material.ts), what each reminder
                looks like at a moment in time (frames.ts), the chime
  lib/          bindings.ts (generated types), api.ts (typed commands and events), log.ts
design        reminders.html: the mock-up the reminders' look and motion were agreed on (open it in a browser)
              icon.html, menu-bar-icon.html: source designs rendered by scripts/render-icon.mjs
schema        JSON Schemas generated from the core types shared with the frontend
scripts       check-targets.sh: lint the shell for Windows and macOS from Linux
              linux-smoke.sh: run the real app in a container and check a short session
              settings-preview.mjs: the settings window in Chromium with a stand-in backend:
                screenshots of its states and an accessibility audit (axe-core)
              set-version.sh, check-version.sh, ci-signing.sh: releases (see "Releases")
```

The Rust types are the single source of truth for everything the pages exchange with the shell:
`ui/src/lib/bindings.ts` and `schema/` are generated from them, and a core test fails while either is stale.
Commands reject with an `AppError` (`{ code, message, fields }`), so pages can react to `strict`,
`invalidSettings` and so on without parsing messages.

### Frontend principles

- Visual effects are GPU fragment shaders (WebGL2) in framework-agnostic modules that take progress values.
  All reminders are drawn with one shader ("the material") and one set of colours and timings, so they look
  like one design; `design/reminders.html` is the reference.
- Every overlay computes its animation from timestamps set by the Rust core, so the windows on different
  monitors show the same frame.
- One window per monitor, at that monitor's scale.
- Windows appear only after their first frame is drawn, and animation loops stop when a window is hidden.
- Pages subscribe to events first and then ask for the current state, so nothing is missed while a window loads.

## Development

Requirements: Rust (stable, 1.92+), Node 22.

```bash
npm ci
cargo test -p blink-core                      # core tests
PROPTEST_CASES=20000 cargo test -p blink-core --test scheduler_props   # deeper scheduler property tests
cargo run -p blink-core --example simulate    # print a simulated 2-hour session
npm run build                                 # type-check + build the frontend
npm test                                      # frontend unit tests (vitest)
npm run tauri dev                             # run the app (Windows/macOS)
npm run tauri build                           # installers for the current OS
```

After changing core types shared with the frontend, run `cargo run -p blink-core --example codegen` to
regenerate `ui/src/lib/bindings.ts` and `schema/` (a core test fails while they are stale).

After adding or removing a dependency (Rust or npm), run `node scripts/third-party-licenses.mjs` to rewrite
`THIRD-PARTY-LICENSES.txt`, which is installed with the app (CI fails while it is stale).

The pages run under a content security policy (`app.security.csp` in `src-tauri/tauri.conf.json`): scripts, styles,
fonts and sounds from the app itself, and nothing from the network. What it blocks is logged to `Blink.log` as an error
(`content security policy: …`), which fails the Linux smoke test. `npm run tauri dev` loads the pages from Vite, without it.

Settings live in the OS config folder (`settings.json`); stats (`stats.json`) and the timers saved for the next
start (`state.json`, rewritten every minute) live in the data folder, under the app identifier
`com.blinkreminder.desktop`.

### Type-checking on Linux

Building the app on Linux needs the WebKitGTK development packages. Without them you can still lint the shell
for the real targets, since `cargo clippy` never links:

```bash
scripts/check-targets.sh            # Windows and macOS; or pass `windows` or `macos`
```

It adds the Rust targets if needed and puts stand-ins for the Windows resource compiler and the macOS C
toolchain on `PATH` (they only create empty output files).

### Running on Linux

`scripts/linux-smoke.sh` builds the app in a podman container with WebKitGTK and plays a short session on a
virtual display: the settings window (opened by a second launch, with a week of made-up stats), a blink nudge, a
warning and a break, then a restart that must pick up the saved timers. It checks the log for those events and
for errors, and leaves a screenshot of each step, `Blink.log` and stdout in
`target/linux-smoke/`.

- `scripts/linux-smoke.sh minimal` plays the same session with the minimal reminder style (no warning, the break
  drawn by the light overlay) into `target/linux-smoke-minimal/`.
- `scripts/linux-smoke.sh recover` is the minimal session with the pages' web processes killed after the nudge:
  the break must be drawn all the same, by overlays built anew (`target/linux-smoke-recover/`).
- `scripts/linux-smoke.sh first-run` launches twice from no settings file: the first launch must write it and
  open the settings window, the second neither (`target/linux-smoke-first-run/`). A third launch finds its
  settings and stats damaged: it must keep a copy of both and start all the same. A fourth, a first run again, is
  clicked through the welcome tour: "Start Blink" must close the window.
- `scripts/linux-smoke.sh displays` plays the full session on two displays with a fullscreen app on the second:
  the nudge, the warning and the break must play in full on the first, and the nudge and the break as their
  line on the second (`target/linux-smoke-displays/`). Both are stand-ins, since a virtual display has one
  output and nothing is detected on Linux: the screen is twice as wide and counts as two displays
  (`BLINK_TEST_DISPLAYS`), and the second is said to have a fullscreen app (`BLINK_TEST_FULLSCREEN`; see
  `platform/other.rs`). What it runs for real is everything after detection: the plan, what each window is
  told, where the pill and the break screen open.
- `scripts/linux-smoke.sh long` plays the full session with a 12 s long break in the eye break's place
  (`target/linux-smoke-long/`): its screen must be shown open first (on the screen, the keyboard left where it
  was) and take the screen 5 s later. Two more long breaks find a fullscreen app in front at that moment
  (a stand-in again, `BLINK_TEST_FULLSCREEN_FRONT`): with "Reminders in fullscreen apps" off the break must be
  withdrawn, with "Minimised" go on as its line, and no warning may follow over the app.

The windows, pages, commands and events are the same code as on Windows and macOS, so it is a quick end-to-end
check after changing the shell or the pages. The first run builds the image and the app (a few minutes); later
runs take about two.

CI runs all six sessions on every push to `main` and every pull request (the "Linux smoke" jobs) and keeps each
one's screenshots, `Blink.log`, stdout and console output as an artifact, also when it fails.

### Settings window preview & accessibility audit

```bash
npm run build && node scripts/settings-preview.mjs
```

Renders the settings window and welcome tour in headless Chromium with a stand-in backend, writes screenshots of
all states (dark, light, narrow, high contrast, first run) into `target/settings-preview/`, and runs an
`axe-core` accessibility audit on each. The pages are served under the app's content security policy, and what it
blocks counts as an error. All of it takes about seven minutes, most of that the welcome tour. In parts side by side,
the settings window (parts 2 and 3) is done in about one; the tour is all in part 1, which takes about six, because
two of its pages at once are too slow for the checks:

```bash
for n in 1 2 3; do node scripts/settings-preview.mjs $n/3 & done; wait
```

Linux draws the window's system font as DejaVu Sans. For the README's pictures (`docs/images/settings-dark.png`
and `settings-light.png`, the states `default` and `light-default`), `UI_FONT` sets Inter in its place, the
closest open look-alike of SF Pro:

```bash
npm pack @fontsource-variable/inter && tar xzf fontsource-variable-inter-*.tgz
UI_FONT=package/files/inter-latin-opsz-normal.woff2 node scripts/settings-preview.mjs default light-default
```

## Testing on Windows and macOS

Installers are built by GitHub Actions (`.github/workflows/ci.yml`) on every push to `main`, on pull requests, and on
demand ("Run workflow"). Download them from the run's **Artifacts**: `Blink-Windows` (`.exe` and `.msi`) and
`Blink-macOS` (universal `.dmg` for Apple Silicon and Intel). Releases are built from tags (see [Releases](#releases)).

Builds are code-signed once the signing secrets are set up (see [Code signing](#code-signing)); until then:

- **Windows**: SmartScreen warns about an unknown publisher — click **More info → Run anyway**.
- **macOS**: drag Blink to Applications, then run `xattr -dr com.apple.quarantine /Applications/Blink.app` once.

A signed Windows build shows the publisher in the installer's UAC prompt and in the file's
Properties → Digital Signatures. A signed and notarized macOS build opens without any warning;
`spctl -a -vv /Applications/Blink.app` says `source=Notarized Developer ID`.

### Manual test checklist

Tip: set **Eye breaks every 0.5 min** in settings to see the full warning → break cycle quickly.

1. First launch: the tray/menu bar icon appears and the settings window opens with the welcome tour.
2. **Blink nudge** (settings): the edges of every monitor light up, light dips from the top edge (no
   word or box), and everything is gone after 3 s. You can click and type through it, and keyboard focus
   stays in your app.
3. **Start now → Eye break**: light comes down over every monitor into a night sky with a countdown. Snooze and Skip
   work, and it ends on its own after 20 s with a soft chime (Kalimba by default, changeable in settings to
   Marimba, Felt piano or Modern; once, also with several monitors). No chime after Skip or Snooze, or with
   "Chime when a break ends" on *Off*. A **long break** comes in slowly instead: violet aurora curtains fade
   in over the desktop for about 5 s, during which you can still type and click in your app and keyboard
   focus stays there; then the count and the buttons come in, the screen takes the mouse and keyboard, and
   the curtains turn into folds of dark silk (settled after about 8 s). About once a minute a glint runs
   along the folds and fades. With "Reduce motion" on, the silk is there at once and still. Both breaks
   show only the break's name, the countdown, the line and the two buttons: no tip, no "Breathe in".
4. With a 0.5 min interval: the warning pill appears 10 s before the break, in front of the light behind it,
   and the screen edges light up for its last 3 s; you can click beside the pill. Try Start now, Snooze and
   Skip. When the break starts, the edge light fades under the closing sky without a flash.
   Before a **long break** the aurora's curtains are there too during the countdown, very faint at first and
   growing; when the break starts they carry on in the same places and brighten, without a jump, a flash or
   a dip (also after Start now half-way through the countdown). After Skip or Snooze they go with the pill.
   **Snoozed twice** (Settings → Reminders, "Snooze for" on 0.5 min): snooze the warning; the break comes back
   with its warning and closes the screen. Snooze it again: now it comes back without a warning, as the line
   on the screen edges, and the Overview says "Snoozed twice, so this break is minimised". Once it has played
   (or after Skip, or two minutes away) the next break is in full again. With "Minimise on second snooze"
   off, or with strict mode on, every return has its warning and closes the screen.
5. **Idle**: stop touching the keyboard and mouse. The idle counter (Settings → Advanced → Detection right
   now) climbs, and after 2 min the state becomes "Away".
6. **Calls**: open anything that records audio (a call, Voice Recorder or QuickTime audio recording).
   "Microphone in use" (under Advanced) turns yes and the state becomes "Holding reminders". After a minute it is active
   again, the Overview says that reminders are minimised, and a due break comes as its line, without a warning. A
   microphone in use for less than a minute (dictation) only delays a due break, which then comes in full. With "Reminders
   during calls" on *Off*, a due break waits until you stop; with *Full* it covers the call.
   macOS: also with a microphone that is not the default input (choose another one in the call's own settings); Blink.log
   names the kind (`microphone: in use: the built-in one, not the default input`). Music on a headset must leave it at "no".
   **The pill** (macOS): with the settings window open behind the app you work in, click Snooze or Skip on the warning.
   Your app stays in front and settings stays where it was.
7. **Fullscreen**: play a video fullscreen. "Fullscreen app" (under Advanced) says "in front", and the status card
   says that reminders are minimised. Leave fullscreen: it says "no" within 2 s. It must stay "no" for a window
   that is merely maximised, and while a utility that dims or tints the whole screen is running. macOS: try the
   green button (a fullscreen Space), also on a MacBook with a notch, and a video player's own fullscreen. With
   a launcher's panel (Raycast, Alfred) open over the fullscreen app it stays "in front".
   **Excluded apps**: Settings → Smart pause → "Pause while these apps are open" → "Add an app" lists the apps that are open (not Blink; on
   macOS not the Finder). Choose one: within 2 s the state becomes "Paused while … is open", the tray's eye
   closes and its menu says the same, and "Pausing app" (under Advanced) names it. No reminder comes
   and the countdowns are gone; "Take a break now" still works. Quit the app (macOS: ⌘Q, closing its last
   window is not enough; Windows: close its windows, minimising is not enough): within 2 s the countdowns
   are back where they stood. Open it again and remove it from the list: Blink resumes at once.
8. macOS only: with an app in native fullscreen, choose "Take a break now" from the menu bar (move the
   pointer to the top of the screen). The break's line of light must appear over the fullscreen app.
9. Tray: the menu is short (status, Take a break now, Pause, Settings, Quit). Pause → For 30 minutes shows
   "Paused for 30 min" (macOS: the menu bar eye closes) and Resume takes the place of Pause; Resume works.
   During a warning or break the menu offers "Skip this break" and "Snooze this break" under the status line,
   and the settings window's status card Snooze and Skip. Its Pause has the menu's lengths and "Until I resume".
   Strict mode (Settings → Advanced) hides Skip/Snooze on the break screen and in the menu, and greys out
   Pause and "Take a break now" during a break. macOS: Settings → General → turn off the menu bar time: only
   the eye is left.
   Turn off "Show Blink in the menu bar" (Windows: "… in the notification area"): the icon goes at once, a
   **Quit Blink** button appears under General, and reminders and shortcuts carry on. Close settings and
   open Blink again (Spotlight, Applications, the Start menu): the settings window comes back. Quit and
   start Blink with the icon off: no icon appears, not even for a moment. Turn it on again: the icon is
   back with its time, and (macOS, VoiceOver) still reads "Blink, Eye break in …".
10. Launch at login: switch it on (it applies at once), log out and in.
11. Quit Blink from the tray and open it again: stats and settings are still there, the countdown to the next
    break continues where it was, and a pause is still on.
12. Settings: "Last 7 days" shows today's bar growing; pointing at a day puts its numbers in place of today's, over the week's.
    Let an eye break run without touching anything, then type through the next one: the first adds one to
    "Breaks taken", the second to "worked through". The arrows step to earlier weeks and back, and stop at
    the oldest.
    Entering an out-of-range value (an eye break every 0.1 min) puts back the value in effect, marks the field
    and says what is allowed; a switch flipped right after it still applies. A number typed and then left
    with ⌘W (or the close button) without Return is applied before the window closes. The arrows of a number
    step once per press and go on while held; the field shows no second pair of arrows of the system's own.
13. **Shortcuts**, while another app is in front: Ctrl+Alt+Shift+B (⌥⇧⌘B) starts an eye break; during a warning
    it starts the announced break. Ctrl+Alt+Shift+P pauses ("Paused" in the tray), pressing it again resumes.
    During a break, …+S skips and …+N snoozes it (not with strict mode on).
14. Settings → Shortcuts: click one and press new keys (the old shortcut must not fire while you do),
    and try it (it applies at once). Backspace while recording removes it; a plain letter without Ctrl/Alt/⌘ is refused.
15. **macOS keyboard and VoiceOver**, with System Settings → Keyboard → Keyboard navigation **off**: in
    settings, Tab reaches every switch, button and shortcut field; ⌘, opens settings and ⌘W closes it while
    a Blink window is in front, ⌘Q quits, ⌘C/⌘V work in the number fields, ⌘+ / ⌘− / ⌘0 zoom the page and
    its window together (a badge shows the level). While settings is open Blink is in the Dock and ⌘Tab;
    after closing it, it isn't. With settings open behind another app, a break that ends hands the
    keyboard back to that app, and settings stays behind it. On a break screen Tab reaches Snooze and Skip.
    With VoiceOver (⌘F5): the menu bar item reads "Blink, Eye break in …"; each switch, number and shortcut
    field reads its name; a break screen reads "Eye break" when it opens. With Appearance → Light the settings
    window is light; with Accessibility → Display → Increase contrast, its softer text turns full strength.
16. **Updates** (needs two published releases, see [Releases](#releases)): install the older one, wait a minute or click
    **Check now** in settings. It shows "Blink x.y.z is ready" and the tray offers **Restart to update**; after
    the restart, settings shows the new version, and the timers and stats are kept.
17. **Reduce motion** on: a blink nudge fades in and out over every monitor as a still image; the warning pill
    appears without sliding; the break screen fades in with a still sky. Switched off again, the light moves as before.
18. **Always minimised** (Settings → Advanced → Always minimised). Blink nudge: a thin line of light fades
    in round every monitor, its top line bows down and its bottom line rises once, and it fades; no word, no
    box. Eye break: no warning; the line runs out over 20 seconds from the bottom centre up both sides to
    the top centre, and you can keep working, clicking and typing everywhere. It ends by itself without a
    sound; …+S skips it. Long break: the line, in violet and pink, swells and settles slowly for the whole
    break. Each should be easy to notice and easy to ignore. "Take a break now" from the tray while a
    minimal break runs starts the break over.
19. **Reminders in fullscreen apps** (Always minimised off again; eye breaks every 0.5 min). With *Minimised*
    (the default), play a video fullscreen: the breaks and nudges appear over it in their minimal form, the
    video keeps playing and keeps the keyboard focus (space still pauses it). Leave fullscreen: the next
    break has its warning and closes the screen again. Try a game too, in borderless and in exclusive
    fullscreen. With *Off*: nothing plays over the video, the tray says "Holding reminders: a fullscreen
    app is open", and the held break comes two minutes after you leave fullscreen (if a long break was overdue
    and eye breaks are enabled, it comes as an eye break and the long-break cycle starts fresh). With *Full*:
    the warning and the break screen come over the video.
    Windows, with *Off* and a break held: press the Windows key over the fullscreen game or video and
    leave the Start menu open for a minute, then put another window on top of it: no reminder comes, and
    Blink.log says `fullscreen: the fullscreen app is still open behind the window in front, or on another
    monitor`. A game in exclusive fullscreen minimises itself at the Windows key: going back within two
    minutes, no reminder comes either. With *Minimised*, a break that falls due with the Start menu
    over the game is its line.
    **Two displays** (the same settings): play a video fullscreen on one display and click a window on the
    other. "Fullscreen app" says "other display" and the status card "A fullscreen app is on another display, so
    reminders are minimised there". The nudge plays in full on the display you work on and as its line on the
    video's; the warning pill and the break screen come on the display you work on only (also when the video
    is on the primary display), the break's line runs round the video, and the video is never covered or
    stopped. The same when the window you work in belongs to the video's app (a browser's film on one
    display, another window of that browser on the other). Click the video: within 2 s it says "in front",
    and the next reminder is minimised on both displays. With *Off*: no reminder comes on either display
    while the video is fullscreen, and the tray says "Holding reminders"; a break you ask for shows on the
    display you work on only. With *Full*: break screens on both. With the settings window in front, a fullscreen video on the other display counts the
    same way ("other display"). Blink.log says `fullscreen: an app is fullscreen on a display the user is not
    working on` and, for each reminder, `a fullscreen app is on another display (1): this reminder is
    minimised there`.
20. **Settings from an older version**: a `settings.json` with `"fullscreenEnabled": false` under
    `smartPause` opens with "Reminders in fullscreen apps" on *Full*. One with `"fullscreenEnabled": true` opens
    on *Minimised*, whatever `"fullscreenMinimal"` says: holding reminders was the old default, not a
    choice, so it becomes the new default. *Off* shows only for a file that says `"fullscreen": "never"`.
21. **Work hours** (Settings → Work hours): switch them on and set them to end a few minutes from now. When
    they end, a warning that is showing goes away, the tray says "Outside your hours · back …" (the menu bar
    "Off hours"), the status card "Back …", and no reminder comes by itself; Start now → Eye break and Blink nudge
    still work. Set the start a minute ahead: when it comes, the tray counts down a full eye-break interval.
    "Pause until tomorrow" outside them pauses until the next work day's start. Taking away the last day, or
    setting the end to the start, is refused with the reason shown. With 12-hour time in the system's
    settings, the From and To fields show AM and PM. Change the time zone (or wait for daylight saving): the
    hours follow local time.

### Logs

Blink writes `Blink.log` (also the pages' errors) to the OS log folder; attach it to bug reports:

- **Windows**: `%LOCALAPPDATA%\com.blinkreminder.desktop\logs\Blink.log`
- **macOS**: `~/Library/Logs/com.blinkreminder.desktop/Blink.log`

At 2 MB, which takes a week or more, the log is set aside as `Blink_<date>.log` and a new one begins; the one before
that is deleted. So right after that, ask for both.

When a reminder didn't come, the log says why. At the start it has the settings that decide it
(`reminders: style …, over fullscreen apps …`, and `work hours: Mon Tue Wed Thu Fri 09:00-18:00` or `off`, also
logged when they change). Every change of state is a line (`state: active`, `state: away, timers stopped`,
`state: holding reminders, a fullscreen app is open`), every reminder is an `event:` line (followed by
`a fullscreen app is on another display (1): this reminder is minimised there` when it steps back on a
display), and the light overlay reports each reminder it played (`nudge played … ms after it was due: … frames`), with a warning when
it was probably not on screen. Leaving the work hours is a state line too (`state: outside your hours, reminders
back Mon 09:00`), and so is their start (`your work hours have begun`). An overlay that stops answering is
replaced (`a light overlay is not responding; building new ones`), and a panic is logged without ending the
timers.

### Known platform notes

- Games running in exclusive fullscreen on Windows may not display click-through overlays over them.
- With *Off*, reminders wait for as long as a fullscreen app is open, whatever window is in front and on
  whichever display, and for two minutes after; if a long break became overdue meanwhile and eye breaks are
  enabled, the first break back is an eye break and the long-break cycle starts fresh. With *Minimised*,
  fullscreen apps count in two ways. The
  window you work in being fullscreen makes every reminder minimised, on every display. A fullscreen app on a
  display you are *not* working on only changes how a reminder is drawn there: its line of light; the pill, the
  break screen that takes the keyboard and the chime then go to a display that shows the reminder in full. A
  mistake in that reading costs a line in place of a break screen on one display; the display you work on is
  never the one that steps back.
- macOS fullscreen detection reads the window list. An app in a fullscreen Space is known by the window macOS lays
  behind it (its window manager's "Fullscreen Backdrop") with no desktop there, whatever windows the app is made of.
  Recorded on macOS 27; where that window is missing, the app must fill the screen (below a notch, if there is one)
  and be alone on it. Elsewhere a display has a fullscreen app when the app whose window is in front there covers it.
  Reminders count you as in it when it is the app in front and its frontmost window is on that display. Two apps side
  by side in one fullscreen Space are not treated as fullscreen. On a Mac with a notch whose desktop icons are
  disabled altogether (`CreateDesktop = false`), a single maximised window alone on a desktop may look like a
  fullscreen Space and get minimised reminders. On an ordinary desktop a window of an app that is not in front must be
  opaque to count: a dimming utility's veil over the other display does not. A window that may be fullscreen and was
  not counted leaves a line in Blink.log with what spoke against it (`fullscreen: not counted: …`), when that changes
  and when a call begins. The rule by the backdrop has not been seen at work in the app on a Mac yet. It was written
  after a fullscreen call in Chrome (by the macOS log probably an installed web app) was missed on 15 December 2026; if
  that happens again, that line is what to look for.
- Windows: whether you are in a fullscreen app is what Windows itself reports (the state it holds its own
  notifications by), which says nothing about the monitor. So the app windows are measured too: a monitor has a
  fullscreen app when the app window in front on it covers it exactly (a maximised window overhangs it by its
  frame). When Windows reports a fullscreen app while the window in front leaves its monitor open (it does not
  reach every edge, or is merely maximised) and another monitor is covered, you are not counted as in it
  (Blink.log says so). Windows can stop reporting a fullscreen app once another window is in front, so a window it once reported
  counts as open until it is closed, minimised or no longer the same size. With the Start menu, the search, the
  taskbar or the Alt+Tab switcher in front (known by their window classes) you still count as in the app behind.
  A borderless window that
  covers a monitor without being fullscreen (some terminals and editors) looks like a fullscreen app on a
  monitor you are not working on, and gets the line there.
- Windows microphone detection checks both the OS app list and whether the audio engine has an active
  recording stream (avoiding stale entries from crashed apps). An app that genuinely keeps the microphone open
  all day (a noise filter, a voice chat left connected, a streaming tool) still counts as a call.
- macOS microphone detection watches every microphone, and reads whether a device runs (`blink_core::microphone`
  decides, with tests). A device that also plays (a USB headset) counts only while some process records; before
  macOS 14.2, which can't tell, only if it is the default input, and then also while it just plays. Virtual
  devices count only as the default input. A visualiser that records the computer's own sound while music plays
  on a USB headset can pass for a call.
- An excluded app is known on Windows by its program file's name (`chrome.exe`), so two programs with the
  same file name count as one (every Java app is `javaw.exe`), and it counts as open while it has a window
  (minimised too), not while it only sits in the notification area. On macOS it is known by its bundle
  identifier and counts as open while it is in the Dock, with or without windows; menu bar apps can't be
  excluded.
- Linux runs via `scripts/linux-smoke.sh` for testing, but has no idle, fullscreen, call or open-app
  detection or self-updates and is not a supported desktop target.
- The tray writes the time work hours begin as `09:00` regardless of the system's 12- or 24-hour setting; the
  settings window follows the system format.
- Shortcuts reserved by the OS (some Win+ combinations, for example) may register without firing.
- A warning or break that is showing when Blink quits is not resumed on restart: its timer stays due, so the
  warning appears again after a quick restart.

## Releases

Releases are built by `.github/workflows/release.yml` when a version tag is pushed:

```bash
scripts/set-version.sh 0.2.0        # Cargo.toml, Cargo.lock, package.json, package-lock.json
git commit -am "Blink 0.2.0" && git tag v0.2.0 && git push origin main v0.2.0
```

The workflow checks that the tag matches the version, builds signed installers for Windows and macOS (universal)
plus the signed update packages, and attaches them with `latest.json` (the update feed) to a **draft** GitHub
release. Review it (once installers are signed, take the note about the warnings out of `releaseBody` and the README's
"Install") and click **Publish**: installed copies only see a release once it is published and marked
latest.

### Update feed and key

Installed apps fetch `https://github.com/dvaud/blink/releases/latest/download/latest.json` (set in
`src-tauri/tauri.conf.json`, `plugins.updater.endpoints`) and accept only packages signed with the updater key
whose public half is `plugins.updater.pubkey` there. The private key is not in the repo: it must be in the
repository secrets `TAURI_SIGNING_PRIVATE_KEY` (the key file's contents) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
A release without them fails. Losing the private key means installed copies can't be updated any more (they
would need a manual reinstall of a build with a new public key), so keep a backup of it.

The feed must be reachable without signing in, which it is while this repository is public. To serve it from
elsewhere, set the repository variable `BLINK_UPDATE_URL` to that `latest.json` URL (the release workflow builds
it into the app).

Only builds made by the release workflow update themselves (it sets `BLINK_SELF_UPDATE` when building). Test
builds from CI and local builds show "This build doesn't update itself" and never contact the feed. On Windows
the update runs the installer in passive mode (a progress bar, no questions) and starts Blink again; on macOS
the app bundle is replaced and Blink restarts.

### Code signing

`scripts/ci-signing.sh` sets up signing in both workflows from whichever secrets exist, so a fork or a pull
request still builds (unsigned, with a warning in the job summary).

**macOS** (Developer ID, needs a paid Apple Developer account). Repository secrets:

| Secret | Value |
| --- | --- |
| `APPLE_CERTIFICATE` | The "Developer ID Application" certificate with its private key, exported from Keychain Access as `.p12`, then `base64 -i cert.p12 \| pbcopy` |
| `APPLE_CERTIFICATE_PASSWORD` | The password chosen for the `.p12` export |
| `APPLE_SIGNING_IDENTITY` | The certificate's name, such as `Developer ID Application: Jane Doe (ABCDE12345)` |
| `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` | For notarization: the Apple ID, an [app-specific password](https://account.apple.com) for it, and the team ID |

Without the certificate the app is signed ad hoc, which runs on Apple Silicon but needs the quarantine command above.

**Windows** ([Azure Trusted Signing](https://learn.microsoft.com/azure/trusted-signing/)): create a Trusted
Signing account and a public-trust certificate profile, and an app registration (service principal) with the
"Trusted Signing Certificate Profile Signer" role on the account. Then:

| Kind | Name | Value |
| --- | --- | --- |
| Secret | `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TENANT_ID` | The app registration's credentials |
| Variable | `AZURE_SIGNING_ENDPOINT` | The account's region endpoint, such as `https://weu.codesigning.azure.net` |
| Variable | `AZURE_SIGNING_ACCOUNT` | The Trusted Signing account name |
| Variable | `AZURE_SIGNING_PROFILE` | The certificate profile name |

Tauri then signs `blink.exe`, the NSIS installer and the MSI with
[`trusted-signing-cli`](https://crates.io/crates/trusted-signing-cli). An EV or OV certificate on a hardware
token can't be used from GitHub-hosted runners; to use one, sign on a machine that has the token with
`bundle.windows.signCommand` (see the Tauri docs on Windows code signing).
