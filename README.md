# Blink

A desktop app for Windows and macOS that reminds you to blink and rest your eyes: soft blink nudges, 20-20-20 eye
breaks and longer breaks, which pause by themselves while you're away or in a call. Every reminder also has a
minimal form: only a thin line of light on the screen edges, which covers and stops nothing. That is how
reminders play over a fullscreen app (a film, a game, slides), and for those who want less, everywhere.

This is the MVP: every core function works, with a basic but animated UI to test it.

## What it does

- **Blink nudges** (default every 5 min, 3 s): the edges of every monitor light up and light dips down from the
  top edge like an eyelid while a lower lid rises to meet it, with no word or box; a longer nudge blinks more than once. Translucent and
  click-through: you can keep working.
- **Eye breaks** (every 20 min, 20 s) and **long breaks** (every 60 min, 5 min): a 10-second warning pill at the
  top of the screen (Start now / Snooze / Skip) with light growing behind it; in its last 3 s the screen edges
  light up. Then the light comes down over every monitor and closes it into a night sky, with a countdown over
  a line of light that runs out with the time. The long break adds a ring that swells and settles at breathing
  pace (4 s in, 6 s out). At the end the sky brightens for a moment and lifts.
  The break screen suggests something to do, a different tip from break to break. A break that ran its full
  length ends with a soft chime, so you can keep your eyes off the screen.
- **Minimal reminders** (over fullscreen apps unless you choose otherwise, see "Remind on fullscreen" below;
  everywhere with Settings → Advanced → Always minimised): the
  same reminders as nothing but a hairline of the edge light round every monitor. There is no box, word, count
  or sound: the light arrives and leaves slowly, so you can notice it and can just as well ignore it. Nothing
  is covered, nothing takes a click or the keyboard focus, and whatever is playing goes on. Each reminder
  moves in its own way:
  - Blink nudge: the top line bows down and the bottom line rises a little, once, like lids, and the light
    fades.
  - Eye break: the hairline is the line of light. It runs out with the 20 seconds, from the bottom centre up
    both sides to the top centre; when it is gone, the break is over.
  - Long break: the hairline, in the long break's colours, swells and settles at breathing pace (4 s in, 6 s
    out) for the whole break, and brightens for a moment before it leaves.
  A minimal break starts without a warning (it interrupts nothing) and has no buttons: skip or snooze it from
  the tray or with the shortcuts. It ends without the chime (it may be playing over a film) and counts in the
  stats like any break.
- **Reduce motion**: with the system's reduce-motion setting on (Windows: Accessibility → Visual effects →
  Animation effects off; macOS: Accessibility → Display → Reduce motion), every reminder fades in and out as a
  still image, nothing slides, and the long break says "Breathe slowly" instead of pacing the breath. The
  minimal forms fade in and out too: the nudge shows its lids already lowered, the eye break's line stays
  whole and the long break's line doesn't swell.
- **Smart pause**:
  - Timers stop while you're away (no input for 2 min). Being away longer than a break counts as that break.
    The 2 minutes of waiting don't count as screen time once you turn out to be away, so the stats and
    timers only include time you were actually there.
  - Reminders wait while the microphone is in use (calls); a warning already showing is withdrawn. That time
    still counts as screen time, even without keyboard or mouse input, so a break that came due during a call
    follows right after it, also when the call ends without you touching anything (time away counts from the
    end of the call). Can be switched off.
  - **Remind on fullscreen** (Settings → Reminders) says what happens while the app in front is fullscreen:
    *Never* (reminders wait until it no longer is, like in a call), *Only minimised* (the default: they play
    over the film, game or slides in their minimal form, on time, and stop nothing) or *Always* (they play as
    anywhere else: a break covers the film). With *Only minimised*, a warning that is showing when the
    fullscreen app comes to the front turns into the minimal break, and a break keeps the form it started
    in. Watching something fullscreen counts as screen time in all three, without any input.
  - No hold lasts for ever: after 2 hours of waiting at a stretch, reminders play anyway, in their minimal
    form, until the call or the fullscreen app is over. A call or a film has ended by then; what still holds
    them is more likely an app that never closes the microphone, or a window mistaken for a fullscreen app,
    and that must not silence Blink for good.
  - While the welcome tour is showing, no reminder starts by itself (a warning showing is withdrawn), and
    every interval starts afresh when it closes: the first blink nudge comes a full interval later. What you
    ask for still plays ("Take a break now", the shortcuts). The tour holds for 2
    hours at most too, and the hold ends when the window is closed, hidden, minimised or reloaded.
  - A fullscreen app or an open microphone stands in for you for at most 4 hours without any input. After
    that you count as away: a film left running overnight can't keep the timers going till morning.
  - Whenever reminders are waiting, the tray menu and the settings window say why ("a fullscreen app is in
    front", "the microphone is in use") and which setting decides it, and `Blink.log` records it.
  - A sleeping computer counts as time away, and so does time with Blink closed: quitting and reopening
    continues the timers and a pause where they were, and a night off starts fresh intervals.
- **Work hours** (Settings → Work hours, off by default): the days and the hours in which reminders come
  (Monday to Friday, 09:00 to 18:00 unless you change them). Hours that end before they start run past
  midnight and belong to the day they start on: 22:00 to 06:00 on Friday is Friday night. Outside them no
  blink nudge, warning or break starts by itself: a warning that is showing when the hours end goes away, a
  break that is running finishes, and the timers stand at zero, so every interval starts fresh when the hours
  begin. Screen time and time away are counted as always, and what you ask for works at any time (a break,
  the blink nudge, the shortcuts, pausing). The tray says "Outside your hours · back Mon 09:00" (the menu
  bar "Off hours"), the settings window says when reminders are back, and `Blink.log` records it. The hours
  are your own choice, not a signal like a call, so the 2-hour limit doesn't apply to them. In detail:
  - A pause wins: while paused, the tray says so. A pause that ends outside the hours leaves them quiet.
  - "Pause until tomorrow" lasts until the hours begin on the next day that has them, so a night shift
    paused after midnight stays paused until the next night, not until 00:00 in the middle of this one.
    With hours on only a few days, that is the next of them: on Monday-only hours, a pause on Tuesday lasts
    until next Monday.
  - A snoozed break that would come after the hours end doesn't come; the next hours start fresh.
  - A computer that sleeps (or Blink closed) across the start of the hours wakes to fresh intervals, and
    nothing comes at once.
  - The hours go by the computer's clock and time zone, read on every tick: daylight saving, travelling to
    another time zone and a clock set back or forward apply at once. A clock set back to before the start
    makes Blink quiet until the hours begin again.
- **Tray / menu bar**: time to the next break (shown next to the icon on macOS, unless turned off in
  Settings → General; the eye closes while Blink is paused). Its menu holds only what is needed while
  working: what Blink is doing; skip or snooze the warning or break that is on (not during a strict break);
  take a break now (an eye break, or the break a warning announces); pause for 30 min, 1 h or until tomorrow
  (a submenu; Resume takes its place while paused); settings; restart to update, once an update is ready;
  quit. The rest is in the settings window: a long break or a blink nudge now, checking for updates.
  - The icon can be turned off (Settings → General → Show Blink in the menu bar / notification area). Blink
    then runs unseen: reminders and shortcuts carry on, and opening Blink again (Spotlight or Applications;
    the Start menu) shows the settings window, which then also has a **Quit Blink** button.
  - On macOS Blink lives in the menu bar; while its settings window is open it is also in the Dock and ⌘Tab
    with its own menus (View zooms, Window minimises or closes settings), so the window can't get lost
    behind other apps. The usual Mac keys work: ⌘, opens settings (above the break screen during a break),
    ⌘W closes the settings window, ⌘Q quits, and copy and paste work in its fields; ⌘H and ⌘W can't put a
    break screen away. When a break ends, the app you were in gets the keyboard back and stays in front.
- **Global shortcuts** that work in any app, each changeable or removable in settings:

  | Action | Windows | macOS |
  | --- | --- | --- |
  | Take a break (an eye break, or the break a warning announces) | Ctrl+Alt+Shift+B | ⌥⇧⌘B |
  | Pause until pressed again / resume | Ctrl+Alt+Shift+P | ⌥⇧⌘P |
  | Skip the warning or break | Ctrl+Alt+Shift+S | ⌥⇧⌘S |
  | Snooze the warning or break | Ctrl+Alt+Shift+N | ⌥⇧⌘N |

  Strict mode applies to them as to the buttons. A shortcut another app already holds is marked in settings.
- **Updates**: installed copies check for a new release a minute after start and every 6 hours, download it in
  the background and verify its signature. It installs when you choose **Restart to update** (tray or settings),
  never by itself in the middle of your work. Can be switched off.
- **Settings window**: a sidebar of pages and the page chosen. *Overview* shows what Blink is doing, the
  things to try and the last 7 days; *Reminders*, *Breaks*, *Work hours* and *Smart pause* hold intervals and
  durations, reminders over fullscreen apps, warning and snooze length, the end-of-break chime and the smart
  pause options; *Shortcuts* and *General* hold the shortcuts, launch at login, the menu bar or tray icon, the
  menu bar timer (macOS) and updates. The sidebar marks a page that needs a look (an update that is ready, a
  shortcut another app has), and a narrow window keeps only its icons. Behind it a faint aurora drifts very
  slowly (it stands still with "Reduce motion", and is off with "Increase contrast").
  Changes apply as they are made, as in macOS's own settings: a switch or a choice at once, a number when
  it is entered (Return, Tab or clicking elsewhere); a value the app can't accept is put back and the
  reason shown. On the last page, **Advanced** (marked "On" in the sidebar while one of them is on): *Always
  minimised* (every reminder in its minimal form, in any app), *Strict mode* (no skip, snooze or pause
  during a break) and the live detection values (idle seconds, fullscreen, microphone), to see what smart
  pause sees. The last 7 days on the overview: screen time per day, breaks taken and skipped, blink nudges.
  A break that ran its length counts as taken if the keyboard and mouse were left alone for at least half of
  it (each input counts as 2 s of use, so one touch doesn't tip it; being away or asleep counts as
  resting), and as *worked through* otherwise; either way the timers reset as usual. The arrows beside the
  title step back through earlier weeks, as far as the oldest day on record (stats are kept for 400 days).
  On the first run it opens by itself with a short welcome tour (the reminders played on a small screen,
  the schedule and launch at login, where Blink lives and its shortcuts); Settings → General → "Open tour" shows it again. It opens with the screen blinking: light runs
  round the edges, the lids close over the whole desktop, and they open on the tour. It follows the system's light or dark appearance and "Increase contrast", zooms with ⌘/Ctrl +,
  − and 0 (the page and its window grow together, and the level is kept), and works with VoiceOver and the keyboard alone (also without macOS's "Keyboard navigation").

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
  surfaces.rs   windows: per-monitor nudge overlays (pre-created, hidden), per-monitor break screens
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
  lib/          bindings.ts (generated types), api.ts (typed commands and events), log.ts, tips.ts
design        reminders.html: the mock-up the reminders' look and motion were agreed on (open it in a browser)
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

Frontend principles (from the stack decision):

- Visual effects are GPU fragment shaders (WebGL2) in framework-agnostic modules that take progress values.
  All reminders are drawn with one shader ("the material") and one set of colours and timings, so they look
  like one design; `design/reminders.html` is the reference.
- Every overlay computes its animation from timestamps set by the Rust core, so the windows on different
  monitors show the same frame.
- One window per monitor, at that monitor's scale.
- Windows appear only after their first frame is drawn, and animation loops stop when a window is hidden.
- Pages subscribe to events first and then ask for the current state, so nothing is missed while a window loads.

## Testing on Windows and macOS

Installers are built by GitHub Actions (`.github/workflows/ci.yml`) on every push to `main`, on pull requests, and on
demand ("Run workflow"). Download them from the run's **Artifacts**: `Blink-Windows` (`.exe` and `.msi`) and
`Blink-macOS` (universal `.dmg` for Apple Silicon and Intel). Releases are built from tags (see "Releases").

Builds are code-signed once the signing secrets are set up (see "Code signing"); until then:

- **Windows**: SmartScreen warns about an unknown publisher: click **More info → Run anyway**.
- **macOS**: drag Blink to Applications, then run `xattr -dr com.apple.quarantine /Applications/Blink.app` once
  (or right-click the app → **Open**). Blink lives in the menu bar; it shows in the Dock only while its
  settings window is open.

A signed Windows build shows the publisher in the installer's "Do you want to allow…" prompt and in the file's
Properties → Digital Signatures. A signed and notarized macOS build opens without any warning;
`spctl -a -vv /Applications/Blink.app` says `source=Notarized Developer ID`.

### Test checklist

Tip: set **Eye breaks every 0.5 min** in settings to see the full warning → break cycle quickly.

1. First launch: the tray/menu bar icon appears and the settings window opens.
2. **Blink nudge** (settings): the edges of every monitor light up, light dips from the top edge (no
   word or box), and everything is gone after 3 s. You can click and type through it, and keyboard focus
   stays in your app.
3. **Eye break now**: light comes down over every monitor into a night sky with a countdown. Snooze and Skip
   work, and it ends on its own after 20 s with a soft chime (Kalimba by default, changeable in settings to
   Marimba, Felt piano or Modern; once, also with several monitors). No
   chime after Skip or Snooze, or with "Chime when a break ends" switched off. A **long break** looks the same
   in other colours, with a ring round the text that swells and settles ("Breathe in" / "Breathe out").
4. With a 0.5 min interval: the warning pill appears 10 s before the break, in front of the light behind it,
   and the screen edges light up for its last 3 s; you can click beside the pill. Try Start now, Snooze and
   Skip. When the break starts, the edge light fades under the closing sky without a flash.
5. **Idle**: stop touching the keyboard and mouse. The idle counter (Settings → Advanced → Detection right
   now) climbs, and after 2 min the state
   becomes "Away".
6. **Calls**: open anything that records audio (a call, Voice Recorder or QuickTime audio recording).
   "Microphone in use" (under Advanced) turns yes, the state becomes "Holding reminders", and a due break waits until you stop.
7. **Fullscreen**: play a video fullscreen. "Fullscreen app" (under Advanced) turns yes, and the status card says that
   reminders are minimised. Leave fullscreen: it turns no within 2 s. It must stay no for a window that is
   merely maximised, with the settings window in front of a fullscreen video on another monitor, and while
   a utility that dims or tints the whole screen is running. macOS: try the green button (a fullscreen
   Space), also on a MacBook with a notch, and a video player's own fullscreen.
8. macOS only: with an app in native fullscreen, choose "Take a break now" from the menu bar (move the
   pointer to the top of the screen). The break's line of light must appear over the fullscreen app.
9. Tray: the menu is short (status, Take a break now, Pause, Settings, Quit). Pause → For 30 minutes shows
   "Paused for 30 min" (macOS: the menu bar eye closes) and Resume takes the place of Pause; Resume works.
   During a warning or break the menu offers "Skip this break" and "Snooze this break" under the status line.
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
12. Settings: "Last 7 days" shows today's bar growing; pointing at a day shows its numbers under the chart.
    Let an eye break run without touching anything, then type through the next one: the first adds one to
    "Breaks taken", the second to "worked through". The arrows step to earlier weeks and back, and stop at
    the oldest.
    Entering an out-of-range value (an eye break every 0.1 min) puts back the value in effect, marks the field
    and says what is allowed; a switch flipped right after it still applies. A number typed and then left
    with ⌘W (or the close button) without Return is applied before the window closes.
13. **Shortcuts**, while another app is in front: Ctrl+Alt+Shift+B (⌥⇧⌘B) starts an eye break; during a warning
    it starts the announced break. Ctrl+Alt+Shift+P pauses ("Paused" in the tray), pressing it again resumes.
    During a break, …+S skips and …+N snoozes it (not with strict mode on).
14. Settings → Keyboard shortcuts: click one and press new keys (the old shortcut must not fire while you do),
    and try it (it applies at once). Backspace while recording removes it; a plain letter without Ctrl/Alt/⌘ is refused.
15. **macOS keyboard and VoiceOver**, with System Settings → Keyboard → Keyboard navigation **off**: in
    settings, Tab reaches every switch, button and shortcut field; ⌘, opens settings and ⌘W closes it while
    a Blink window is in front, ⌘Q quits, ⌘C/⌘V work in the number fields, ⌘+ / ⌘− / ⌘0 zoom the page and
    its window together (a badge shows the level). While settings is open Blink is in the Dock and ⌘Tab;
    after closing it, it isn't. With settings open behind another app, a break that ends hands the
    keyboard back to that app, and settings stays behind it. On a break screen
    Tab reaches Snooze and Skip. With VoiceOver (⌘F5): the menu bar item reads "Blink, Eye break in …"; each
    switch, number and shortcut field reads its name; a break screen reads "Eye break" when it opens.
    With Appearance → Light the settings window is light; with Accessibility → Display → Increase contrast,
    its softer text turns full strength.
16. **Updates** (needs two published releases, see "Releases"): install the older one, wait a minute or click
    **Check now** in settings. It shows "Blink x.y.z is ready" and the tray offers **Restart to update**; after
    the restart, settings shows the new version, and the timers and stats are kept.
17. **Reduce motion** on (see "What it does"): a blink nudge fades in and out over every monitor as a still
    image; the warning pill appears without sliding; the break screen fades in with a still sky. Switched off
    again, the light moves as before.
18. **Always minimised** (Settings → Advanced → Always minimised). Blink nudge: a thin line of light fades
    in round every monitor, its top line bows down and its bottom line rises once, and it fades; no word, no
    box. Eye break now: no warning; the line runs out over 20 seconds from the bottom centre up both sides to
    the top centre, and you can keep working, clicking and typing everywhere. It ends by itself without a
    sound; …+S skips it. Long break now: the line, in violet and pink, swells and settles slowly for the whole
    break. Each should be easy to notice and easy to ignore. "Take a break now" from the tray while a
    minimal break runs starts the break over.
19. **Remind on fullscreen** (Always minimised off again; eye breaks every 0.5 min). With *Only minimised*
    (the default), play a video fullscreen: the breaks and nudges appear over it in their minimal form, the
    video keeps playing and keeps the keyboard focus (space still pauses it). Leave fullscreen: the next
    break has its warning and closes the screen again. Try a game too, in borderless and in exclusive
    fullscreen. With *Never*: nothing plays over the video, the tray says "Holding reminders: a fullscreen
    app is in front", and the held break comes when you leave fullscreen. With *Always*: the warning and
    the break screen come over the video.
20. **Settings from an older version**: a `settings.json` with `"fullscreenEnabled": false` under
    `smartPause` opens with "Remind on fullscreen" on *Always*. One with `"fullscreenEnabled": true` opens
    on *Only minimised*, whatever `"fullscreenMinimal"` says: holding reminders was the old default, not a
    choice, so it becomes the new default. *Never* shows only for a file that says `"fullscreen": "never"`.
21. **Work hours** (Settings → Work hours): switch them on and set them to end a few minutes from now. When
    they end, a warning that is showing goes away, the tray says "Outside your hours · back …" (the menu bar
    "Off hours"), the status card "Back …", and no reminder comes by itself; Eye break now and Blink nudge
    still work. Set the start a minute ahead: when it comes, the tray counts down a full eye-break interval.
    "Pause until tomorrow" outside them pauses until the next work day's start. Taking away the last day, or
    setting the end to the start, is refused with the reason shown. With 12-hour time in the system's
    settings, the From and To fields show AM and PM. Change the time zone (or wait for daylight saving): the
    hours follow local time.

### Logs

Blink writes `Blink.log` (also the pages' errors) to the OS log folder; attach it to bug reports:

- **Windows**: `%LOCALAPPDATA%\com.blinkreminder.desktop\logs\Blink.log`
- **macOS**: `~/Library/Logs/com.blinkreminder.desktop/Blink.log`

When a reminder didn't come, the log says why. At the start it has the settings that decide it
(`reminders: style …, over fullscreen apps …`, and `work hours: Mon Tue Wed Thu Fri 09:00-18:00` or `off`, also
logged when they change). Every change of state is a line (`state: active`, `state: away,
timers stopped`, `state: holding reminders, a fullscreen app is in front`), every reminder is an `event:` line,
and the light overlay reports each reminder it played (`nudge played … ms after it was due: … frames`), with a
warning when it was probably not on screen.
Leaving the work hours is a state line too (`state: outside your hours, reminders back Mon 09:00`), and so
is their start (`your work hours have begun`). An overlay that stops answering is replaced (`a light overlay is
not responding; building new ones`), and a panic is logged without ending the timers.

### Known limitations (MVP)

- Focus behaviour of nudges and the warning pill, and macOS fullscreen-Space coverage, are implemented but have
  not been verified on real hardware yet.
- The minimal reminders have played on a MacBook (its log shows them at 60 frames per second) and in the Linux
  test container, but not yet over a real fullscreen video or game. They use the same always-on-top,
  click-through windows as the blink nudge, so they should appear over fullscreen video and borderless games;
  a game in exclusive fullscreen on Windows may not show them at all.
- macOS fullscreen detection reads the window list: the app in front is fullscreen when one of its windows
  covers a display, or covers all of it below the notch in a Space with no other app's windows and no desktop
  behind it. The rule is tested against window lists recorded on a MacBook with a notch (a fullscreen Space,
  maximised windows, a screen-dimming utility's veil), but has not yet run on a Mac itself; unusual setups
  (Stage Manager, several fullscreen tiles) may be read as not fullscreen, and then reminders simply play in
  full. Two apps side by side in one fullscreen Space are not fullscreen. The other way round: on a Mac
  with a notch whose desktop is switched off altogether (Finder's `CreateDesktop` setting), one maximised
  window alone on a desktop looks like a fullscreen Space, and reminders are minimised over it.
- Windows microphone detection takes an app Windows lists as using the microphone and counts it only while
  the audio engine has a recording running (a list entry left behind by an app that crashed used to hold
  reminders back for good). That second check has not yet run on a Windows PC; `Blink.log` names the app
  and says which way it went ("microphone: …"). An app that really keeps the microphone open all day (a
  noise filter, a voice chat left connected, a streaming tool) still counts as a call.
- macOS microphone detection watches the default input device. A headset used for both input and output may count
  as "in use" while audio plays.
- The end-of-break chime has not been heard on real hardware yet (the Linux test container has no sound
  device); only its timing logic is checked.
- Linux runs (see "Running on Linux") but has no idle, fullscreen, call detection or updates and isn't a target.
- The tray writes the time the work hours begin as `09:00`, whatever the system's 12- or 24-hour setting; the
  settings window follows that setting. A change of time zone reaches Blink as soon as the OS reports it
  (on macOS through `/etc/localtime`), which has not been tried on real hardware yet.
- Code signing and updates are set up in the workflows but need the certificates and secrets listed under
  "Releases" before they take effect, and an update feed the installed apps can reach.
- Shortcut recording turns all of Blink's shortcuts off while the field is active, so recording one that is
  already taken by Blink works. Shortcuts that are reserved by the system (some Win+ keys, for example) may
  register without ever firing.
- A warning or break that is showing when Blink quits isn't resumed: its timer stays due, so the warning comes
  again right after a quick restart.

## Development

Requirements: Rust (stable), Node 22.

```bash
npm ci
cargo test -p blink-core                      # core tests
PROPTEST_CASES=20000 cargo test -p blink-core --test scheduler_props   # a deeper search with the scheduler's property tests
cargo run -p blink-core --example simulate    # print a simulated 2-hour session
npm run build                                 # type-check + build the frontend
npm test                                      # frontend unit tests (vitest)
npm run tauri dev                             # run the app (Windows/macOS)
npm run tauri build                           # installers for the current OS
```

After changing core types shared with the frontend, run `cargo run -p blink-core --example codegen` to
regenerate `ui/src/lib/bindings.ts` and `schema/` (a core test fails while they are stale).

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
`target/linux-smoke/`. `scripts/linux-smoke.sh minimal` plays the same session with the minimal reminder style
(no warning, the break drawn by the light overlay) into `target/linux-smoke-minimal/`.
`scripts/linux-smoke.sh recover` is the minimal session with the pages' web processes killed after the nudge:
the break must be drawn all the same, by overlays built anew (`target/linux-smoke-recover/`).
`scripts/linux-smoke.sh first-run` launches twice from no settings file: the first launch must write it and
open the settings window, the second neither (`target/linux-smoke-first-run/`). The windows, pages, commands and events are the same code as on Windows and macOS, so it
is a quick end-to-end check after changing the shell or the pages. The first run builds the image and the app
(a few minutes); later runs take about two.
CI runs all four sessions on every push to `main` and every pull request (the "Linux smoke" jobs) and keeps each one's
screenshots, `Blink.log`, stdout and console output as an artifact, also when it fails.

## Releases

Releases are built by `.github/workflows/release.yml` when a version tag is pushed:

```bash
scripts/set-version.sh 0.2.0        # Cargo.toml, Cargo.lock, package.json, package-lock.json
git commit -am "Blink 0.2.0" && git tag v0.2.0 && git push origin main v0.2.0
```

The workflow checks that the tag matches the version, builds signed installers for Windows and macOS (universal)
plus the signed update packages, and attaches them with `latest.json` (the update feed) to a **draft** GitHub
release. Review it and click **Publish**: installed copies only see a release once it is published and marked
latest.

### Update feed and key

Installed apps fetch `https://github.com/dvaud/blink/releases/latest/download/latest.json` (set in
`src-tauri/tauri.conf.json`, `plugins.updater.endpoints`) and accept only packages signed with the updater key
whose public half is `plugins.updater.pubkey` there. The private key is not in the repo: it must be in the
repository secrets `TAURI_SIGNING_PRIVATE_KEY` (the key file's contents) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
A release without them fails. Losing the private key means installed copies can't be updated any more (they
would need a manual reinstall of a build with a new public key), so keep a backup of it.

The feed must be reachable without signing in. While this repository is private, GitHub release downloads are
not; either make it public, or publish releases from a public repository and set the repository variable
`BLINK_UPDATE_URL` to that repository's `latest.json` URL (the release workflow builds it into the app).

Only builds made by the release workflow update themselves (it sets `BLINK_SELF_UPDATE` when building). Test
builds from CI and local builds show "This build doesn't update itself" and never contact the feed. On Windows the update runs the installer in passive mode (a progress bar, no questions) and starts Blink
again; on macOS the app bundle is replaced and Blink restarts.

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

Without the certificate the app is signed ad hoc (as before), which runs on Apple Silicon but needs the
quarantine step above.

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

