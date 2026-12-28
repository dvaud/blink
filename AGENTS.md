# Blink: notes for coding agents

A cross-platform (Windows, macOS) desktop app that reminds people to blink and rest their eyes. Tauri 2 shell,
Rust core, TypeScript frontend. Read `docs/development.md` for the architecture.

## Layout

- `crates/core`: `blink-core`, the scheduler state machine, settings, stats, and the data types the pages
  receive (`ipc`, `layout`). No UI or OS code; time is passed in.
- `src-tauri`: the app shell. Tray, windows (`surfaces.rs`), ticker and event dispatcher (`engine.rs`), global
  shortcuts (`shortcuts.rs`), self-update (`updater.rs`), OS adapters (`platform/`).
- `ui`: Vite multi-page frontend. `settings` is React; `nudge`, `break` and `toast` are framework-free TypeScript.
  Visual effects live in `ui/src/effects` as framework-agnostic WebGL2 modules. `ui/src/lib/bindings.ts` is
  generated; `api.ts` wraps commands and events.
- `schema`: JSON Schemas generated from the core types.

## Commands

```bash
cargo test -p blink-core                                  # core tests (fast, run these for core changes)
PROPTEST_CASES=20000 cargo test -p blink-core --test scheduler_props   # a deeper search with the scheduler's property tests
cargo run -p blink-core --example simulate                # print a simulated work session
cargo run -p blink-core --example codegen                 # regenerate bindings.ts and schema/ after changing core types
npm ci && npm run build                                   # type-check and build the frontend
npm test                                                  # frontend unit tests (vitest)
npm run tauri dev                                         # run the app (needs Windows/macOS, or WebKitGTK dev libs on Linux)
cargo fmt --all && cargo clippy -p blink-core --all-targets
CHECK_ARGS=-j2 scripts/check-targets.sh                   # lint src-tauri for Windows and macOS (run after shell changes)
scripts/linux-smoke.sh                                    # run the real app in a container: screenshots + log checks (CI runs all six variants)
npm run build && node scripts/settings-preview.mjs        # settings window states: screenshots + axe audit
node scripts/third-party-licenses.mjs                     # rewrite THIRD-PARTY-LICENSES.txt after adding or removing a dependency (CI checks it)
uvx --from actionlint-py actionlint                       # lint .github/workflows after changing them
node scripts/render-icon.mjs                              # rebuild src-tauri/icons (app, tray, menu bar) from design/icon.html and menu-bar-icon.html (--preview: target/icon only)
scripts/set-version.sh 0.2.0                              # bump the version for a release (docs/development.md, "Releases")
```

## Rules

- Keep `blink-core` free of Tauri and OS code. Every behaviour change there gets a test in `crates/core/tests`.
- Types the pages see are defined in `blink-core` (derive `TS` and list them in `typescript()` in `lib.rs`), never
  written by hand in TypeScript. Regenerate with the `codegen` example; a test fails while the output is stale.
- Commands return `Result<_, AppError>`; give new failure kinds their own `ErrorCode`.
- Scheduler state that must survive a restart goes in `Snapshot` (`Scheduler::snapshot` / `restore`); the shell
  writes it to `state.json` every minute and on pause, resume and exit.
- Events reach the pages only through the engine's queue (`Engine::absorb`), which keeps them in order. Don't
  `emit` scheduler events from elsewhere. `engine::emit` sends them window by window, each as its display
  shows the reminder (`Event::on`), and the pages listen as their own window (`onBlinkEvent`): a page that
  listens with the plain `listen` gets what is meant for every other window too (Tauri hands targeted
  events to every catch-all listener).
- Pages: `await onBlinkEvent(...)` before asking for the current state. Import `lib/log` first in every entry.
- Animation loops write styles through `styleWriter` (`effects/styleWriter.ts`), which skips values that
  haven't changed, and anything that moves on every frame gets a layer of its own (`will-change`). On macOS an
  element moved by script without one repaints the full-screen layer under it on every frame, and each repaint
  costs the web process, WebKit's GPU process and Blink's own process: on the break screen that was most of
  the break's CPU (profiled on an M4, 2026-12-10). Once a break's lid is closed, the page sleeps between two
  draws of the light: its frame function returns how long to rest (`animate` in `effects/timeline.ts`), so no
  animation frame wakes it in between, and anything that changes the picture meanwhile calls `waker.wake()`.
  How often is `breakFrameIntervalMs` (`effects/frames.ts`): whatever moves by itself is drawn on every frame
  and a calm break every other frame at 60 Hz. The user found 1.4.1's 30 fps cap on the eye break's fade-in
  and 10 fps silk stuttery and wants smooth by default; the fewer frames are only for
  `Settings::power_saving` (the "Power saving" switch on "Advanced", off by default).
- The pages run under a strict content security policy (`tauri.conf.json`): no inline scripts or styles, no `data:`
  or `blob:` addresses, nothing from the network. Set styles through the DOM (`el.style`, React's `style`), and widen
  the policy only for something the app needs. `lib/log.ts` logs what it blocks.
- Log with the `log` macros (Rust) or `lib/log.ts` (pages), not `eprintln!` or `console`: release builds have no
  console, and testers send `Blink.log`.
- Overlay animations derive progress from shared timestamps (`startedAt`, `endsAt`) so windows on different
  monitors stay in sync. The blink nudge is the exception: it is short, so each window plays it from its first
  frames on screen (a hidden window takes a moment to appear), and logs how smoothly it played to `Blink.log`. Stop every animation loop when a window is hidden. Honour `prefers-reduced-motion`:
  the frame functions in `effects/frames.ts` take a `reduced` flag and return a still frame that fades, and
  new CSS motion needs a reduced-motion rule.
- The reminders are one design: `design/reminders.html` is the mock-up it was agreed on. Colours, roles and
  timings live in `effects/design.ts`, the shader in `effects/material.ts`, the text layer in
  `styles/overlay.css`. Build new visuals from these (the lid, the line of light, the type scale, the unit
  `--u`) instead of adding styles, and change the mock-up along with the app.
- The reminders' typeface is Josefin Sans, which the user chose from a specimen of thirteen
  (`styles/type.css`; the file comes from `@fontsource-variable/josefin-sans`, its licence ships as
  `ui/public/licenses/josefin-sans.txt`). It stands high in its line and has no tabular numerals, so
  every piece of text is set `--type-drop` lower (`top`, or uneven padding in a button) and a count
  is written with `writeCount` (`effects/count.ts`) into cells of one width, or it shifts with every
  second. Do both for new text. Its weights stop at 700. The settings window keeps the system font.
- The onboarding's second page plays the reminders one after another on a small screen
  (`ui/src/settings/ReminderPreview.tsx`) in the stage deck (`.ob-stage-*`: bezel, floor glow, entry sheen;
  sits flat at rest — the user removed interactive 3D pointer tilting): the nudge, the eye break, the long break, and around again (a tab jumps to one;
  nothing plays by itself under reduced motion). Under it are only two single-line controls, the reminder
  and "Full / Minimised", which is the real `Settings::style` (the user removed a "Try a nudge" button and
  two-line tabs; don't bring them back). Page 3's presets ("20-20-20", "Relaxed") set intervals only and
  leave the style alone; its third card, "Custom", is the one selected for intervals of one's own.
  It must show the real thing: the light is the same material (through `MaterialLayer`), the moments come
  from the frame functions at their real pace (`previewModel.ts`, with tests; it shortens only how much is
  shown, so the eye break's screen closes within about 6 s), and the break's column and the warning pill
  are laid out by rules in `onboarding.css` (`.obs-…`) that repeat the ones in `overlay.css` in the same
  unit. Change those two together, and don't draw a reminder there that the app doesn't draw. A canvas
  whose GPU context was given back (`Material.destroy`) can't be drawn on again: a page that swaps what
  it shows keeps one `MaterialLayer` and calls `prepare`, as the preview does. Swapping materials on one
  canvas once left every preview but the first on its CSS fallback. The screen's width follows from the
  window's height (`--ob-col`), so the page fits the window with its steps in view;
  `settings-preview.mjs` checks both.
- The welcome tour opens with the desktop closing its eyes: the primary light overlay plays the `intro`
  (`effects/tourOverlay.ts`, `TOUR_LID`: the lids close, stay closed and opaque for 400 ms, then open), and
  the settings window shows the tour's first page only while they are closed. The overlay says how it is
  getting on (`tour_cue`: `started`, `closed`, `skipped`; the shell says `skipped` when no overlay
  answered), the shell passes it to the settings window (`blink://tour-cue`), and `settings/tourOpening.ts`
  (pure, with tests) decides: swap under the lids, or fade the tour in when no cue comes in time, the
  effect was skipped or motion is reduced. Nothing waits for ever. Until then a replayed tour lies unseen
  over Settings, which stays as it was and can't be used; the reminders are held from the click (the
  window is titled "Blink" meanwhile). Page 1's light (`onboardingAurora.ts`) awakens only once the tour is
  visible (`OnboardingAurora.awaken`): under the lids its silk veil falls at once as they part, on a fade
  after the usual lead-in; until then the window shows only the tour's night.
- The tour has its own look, chosen by the user variant by variant from mock-ups ("dark cinema"), and the
  settings window's "plain, no glows, no gradients" rule does not apply to it: Blink's brand there is
  semi-transparent light and depth. Page 1 is the headline and two buttons over the awakening aurora (a
  veil falls, lands as a pool and creeps for 10 s into the icon's S-curve, a soft rim breathing round the
  window). Pages change with a choreographed depth transition per pair of pages (`TransitionKind`,
  `.tx-*` in `onboarding.css`): both pages overlap in one 3D chamber (`perspective` on `.ob-content`,
  `preserve-3d` on the layers; nothing between them may clip with `overflow: hidden`, which flattens it in
  WebKit) while the aurora zooms with them. Pages 2 and 3 are left-aligned between the centred first and
  last; page 3 is three stepper tiles, three preset cards and a sheet of behaviours, page 4 a title and
  three rows. Every page fits the window without scrolling, and no click on a page moves it.
  The page that leaves is taken off as soon as its exit has played (`EXIT_MS`), not at the end of the
  turn: in WebKit a faded `preserve-3d` layer came back over the arriving page. On macOS the tour has no
  title bar strip (`set_tour_chrome`: the page reaches under it, the traffic lights stay, `.ob-top` is the
  drag region); Settings gets the ordinary title bar back. The top bar has the ✕ alone: no "Skip", no logo.
  `settings-preview.mjs` checks each.
- The blink nudge is light alone (the edges and the lids): no word, label, box or glass may ever appear on it.
  The user removed the "Blink" word that once sat in the lid.
- A break screen's column is the break's name, the countdown, the line of light and Snooze / Skip (nothing
  under the line in strict mode), the same in both breaks. The user had the rest taken off as junk: the tip
  under the name ("Look at something far away…", one of several per break) and the long break's "Breathe
  in" / "Breathe out" under the buttons. Don't put a sentence that tells the user what to do on it.
- The long break is its own picture, chosen by the user from mock-ups over many rounds
  (`design/long-break-silk.html`): aurora curtains fade in over the desktop and themselves turn into the
  folds of a dark silk (one phase field in the shader, `silk` and `age` in `MaterialInputs`; never a
  cross-fade of two pictures, and nothing that wipes, drops or bursts: the user called those "violent").
  The paces are the user's picks (`SILK` in `design.ts`: "8 s" and "4.5 s" on the mock-up's pace
  controls). Now and then a glint runs along each fold's crest and its trail fades again; it must not
  stay lit. The ring it replaced is gone.
- The long break's aurora must not come from nothing (the user, after 1.3.0; strength picked from
  `design/long-break-lead-in.html`): during its warning the curtains come up very faintly (`silkLead`,
  to `SILK.lead` of their light), drawn by the light overlays under the pill, and the break's window
  takes them over in its first 0.6 s (`TIME.longIn.handover`): the overlay lets its share go as the
  break brings the same share up, so the two always add up to what was there. Both draw the same
  curtains in the same places because they count the sway from one moment, the time the break is due
  (`sway` in `MaterialInputs`), and the light's drift from the warning's start; keep both when changing
  either page. The break page learns of the warning it came out of from `warningStarted` or, created
  after it, from `currentPhase` (`warned` in `break.ts`); a break without a warning starts as before.
- A long break's first 5 s are open on purpose (`TIME.longIn.text[0]`, `breakOpenMs`): the user wants a
  moment to notice the break and finish a thought while the aurora is already coming in. The break window
  is shown without focus and click-through (`surface_show_open`), and takes the mouse and keyboard when
  the count comes in (`surface_take`). Not under reduced motion, and not for the eye break. The desktop
  only dims in those seconds; blurring it (what the mock-up shows) needs the OS's window blur and is not
  built.
- The light overlays (`nudge.ts`, click-through, one per monitor) also draw the warning's light, under the
  pill's own small window (`toast.ts`) and under the break screens. `surfaces::show` keeps the pill in front.
- Reminders must never go missing without the app saying why. Whatever holds them back is in
  `Status::held_by`, shown in the tray and the settings window and logged (`engine::log_state`); a new reason
  to hold needs all three. Nothing may hold for ever on a signal alone: a hold ends after `MAX_HOLD_MS` (the
  reminders then play minimised, `Status::outlasted`), and a fullscreen app or an open microphone stands in
  for the user for `MAX_UNATTENDED_MS` at most. The ticker and dispatcher loops run each step in
  `engine::survive`, so a panic costs one tick, not every reminder after it.
  Being outside the work hours (`State::OffHours`, `Hold::OffHours`, with `Status::hours_begin`) is such
  a reason too, but the user's own choice and no signal: like a pause, `MAX_HOLD_MS` doesn't apply to it.
- Calls get minimal reminders, not silence (the user's choice, for calls in a window and fullscreen alike):
  `SmartPause::calls` has the same three choices as `fullscreen` (`RemindPolicy`, `minimal` the default), and
  where both apply the one that asks for less decides. A microphone is a call only after `CALL_SETTLES_MS`;
  until then reminders wait, because most uses in the user's own log were shorter (dictation) and a long break
  must not shrink to its line for one. On macOS every microphone counts, not the default one alone (a break
  once covered a call that recorded from the laptop while a headset was the default); which device counts is
  `blink_core::microphone`, with tests.
- macOS: clicking the warning pill must leave the user's app in front. The pill can't take the keyboard, so a
  click that activates Blink hands it to the settings window, which jumps forward. `platform::never_activate`
  prevents that and `surfaces::clicked` undoes it where macOS doesn't allow it: give any new small window
  that is clicked over the user's work both.
- A break snoozed twice in a row comes back minimised (`Settings::minimise_on_second_snooze`, on by
  default, the switch under "Snooze for" on the "Reminders" page; never in strict mode). The first return
  stays in full with its warning: the user agreed to that because a snooze is a promise to come back, and
  minimising from the first snooze would make Snooze another Skip. The scheduler counts the snoozes in a
  row (`Scheduler::snoozes`, kept in `Snapshot`) and starts the count over wherever a break timer starts
  over; a new place that resets a break timer must reset it too, or a fresh break comes minimised for
  snoozes it never had. A break asked for by hand and the blink nudge are never minimised by it.
  `Status::minimised_by_snooze` says so on the Overview, and the log has a line for it.
- Excluded apps (`Settings::excluded_apps`, none by default, "Pause while these apps are open" on the settings
  window's "Smart pause" page) pause Blink completely while one of them is open: `Signals::excluded_app`, `State::Excluded`,
  `Hold::ExcludedApp`. It is a pause, not a hold: no reminder starts by itself, the timers stand still and
  no screen time counts (a warning is withdrawn, a running break finishes, what the user asks for by hand
  still works), and like the hours it is the user's own choice, so `MAX_HOLD_MS` doesn't apply. The tray,
  the settings window and the log name the app (`Engine::excluded_app`, `Overview::excluded_app`), so the
  user knows what to close. An app is known by `DesktopApp::id` (the bundle identifier on macOS, the program
  file's name on Windows) and matched in the core (`open_excluded`, with tests); the adapters only list what
  is open (`platform::open_apps` for the list to choose from, `open_app_ids` for the ticker, which asks
  only while an app is excluded). "Open" is what a user would call open: on macOS an app in the Dock, with
  or without windows; on Windows a program with a window Alt+Tab would list (minimised counts, a program
  left in the notification area doesn't). The user adds an app by choosing it from the open ones; don't
  make them type an identifier.
- The work hours go by local time, which the core never reads: the shell passes the UTC offset on every
  tick (`Scheduler::tick_local`, `engine::utc_offset_ms`), so daylight saving and travel apply at once. The
  rule (inside the hours now, when they next begin, where "Pause until tomorrow" ends) is
  `blink_core::hours`, with tests; change it there.
- "Reminders in fullscreen apps" is `SmartPause::fullscreen` (`never`, `minimal` the default, `always`), next to
  "Reminders during calls" on the "Smart pause" page. The tour and the settings window call the three choices
  "Off", "Minimised" and "Full" (`REMIND_OPTIONS`), so a word means one thing in the whole app; the settings
  window keeps `Settings::style` ("Always minimised") and strict mode on its last page, "Advanced",
  which is for behaviour nobody should meet by accident. A settings field that is replaced gets a migration
  in `settings::migrate` (and `SETTINGS_VERSION` goes up) with a test, so a saved choice survives the update.
- `never` means no reminder starts by itself while a fullscreen app is open anywhere, in focus or not (the
  user's word, after the Windows key over a game let a break cover it): `Signals::fullscreen_open`
  (`layout::Fullscreen::open`) holds them, with the Start menu or a chat over the app, and with the app on
  another display. Leaving it counts only after `FULLSCREEN_LINGERS_MS` (2 min: some games minimise themselves
  at the Windows key, and after a film or game ends the user gets a calm grace period), and an overdue long
  break is downgraded to an eye break (when eye breaks are enabled) with the long-break cycle reset to zero. A
  warning that runs out with the app there is withdrawn, never turned into its break. It only holds: it doesn't
  say that the user is there.
- Fullscreen apps and several displays with `minimal`, the policy the user agreed to: the window the user
  works in decides what kind of reminder comes (`Signals::fullscreen`: minimal or as usual, on every display),
  and each display decides how it is drawn. A fullscreen app is never covered unless the setting is `always`: on
  a display with one, while the user works on another, the reminder is only its line (nothing, for a break asked
  for by hand under `never`), and plays in full where the user works. Being present stays with the app in front.
  Keep the readings apart (`layout::Fullscreen`): `in_front` and `open` go to the scheduler and may hold
  reminders, so they stay strict; `displays` only shapes the drawing (`layout::Plan`, made when a reminder
  starts by `surfaces::plan_reminder`), where a mistake costs a line in place of a break screen on one display.
  The display the user works on never steps back, and a reminder is always drawn somewhere (`layout::aside`).
  The pages don't work any of this out: each window is told what its display shows (`engine::emit`,
  `current_phase`) and whether it leads (`SurfaceInfo::lead`: the warning pill and its light, the break screen
  that takes the keyboard, the chime; the primary display unless the reminder steps back there). The settings
  window says "A fullscreen app is on another display…" (`Overview::fullscreen_elsewhere`) and the log has a
  line per reminder, so a break on one display only is never a mystery.
- Where the fullscreen apps are is decided in `blink_core::layout` by pure functions, tested against window
  lists recorded on a real Mac (`crates/core/tests/layout_and_ipc.rs`); the adapters only collect: on macOS
  the windows front to back (`layout::fullscreen`), on Windows the shell's word and the app windows'
  rectangles (`layout::fullscreen_on_top`). Change the rule there, with a listing that shows the case. On a
  display only the app whose window is in front counts, and only windows a user could be looking at: a
  screen-dimming utility's invisible window of the size of the display once counted as "a fullscreen app"
  and held every reminder, so another app's window must also be opaque to count. A fullscreen Space on macOS is
  not measured at all: macOS lays its own "Fullscreen Backdrop" behind it (`FULLSCREEN_BACKDROP_LAYER`) and
  takes the desktop away. Going by the windows' size and whose they are missed a fullscreen call: a browser's
  toolbar is a window of its own, and a web app's window belongs to another process than the browser. What
  spoke against a window that may be fullscreen is in the log (`layout::near_miss`). On Windows the shell's
  word decides `in_front` as it always did, except when the window in front plainly leaves its monitor
  open while another monitor is covered, by an app or by one of Blink's own windows; the measuring alone
  never makes a fullscreen app "in front" or "open". The shell can stop naming an app
  once another window is in front, so `layout::FullscreenApps` remembers the windows it named for as long as
  they stay on view spanning a display (and not maximised with a title bar), and keeps the user "in" one while
  only the Start menu or another of Windows' own windows is over it
  (`shell_window` in `platform/windows.rs`). The shell counts any window over a whole display as a
  fullscreen app, a transparent click-through one too: Blink's light overlays once made it report one
  as a long break's warning began, and the break came as its line (1.3.1). So the light overlays carry
  `NonRudeHWND` (`platform::mark_not_fullscreen`, set before they are first shown, or it doesn't hold);
  the break screens don't, as they cover the taskbar like a fullscreen app. And a warning that is
  showing gives way to a fullscreen app only once the app has stayed `FULLSCREEN_SETTLES_MS`.
- On Windows, `platform::show_without_focus` shows a window around tao, which then still believes it
  hidden and hides it again on its next change of window flags: change the click-through of such a window
  with `platform::set_click_through` and hide it with `platform::hide`, never through tao alone (a long
  break's screen on a second monitor once vanished when its open seconds ended).
- The tray menu holds only what is needed while working: the status line, skip and snooze while a break
  is on, "Take a break now", Pause (a submenu) or Resume, Settings, "Restart to update" once an update is
  ready, Quit. The user asked for it to be cleaned up: put new actions in the settings window, not there.
  `Tray::items` is the whole menu from top to bottom. The icon can be turned off
  (`Settings::menu_bar_icon`); the ways back are opening Blink again (`single_instance`, `RunEvent::Reopen`),
  which shows the settings window, and the window's "Quit Blink" button, shown while the icon is off. Keep
  both working: without them a hidden Blink can't be reached or quit. The reason reminders are held is then
  only in the settings window and the log.
- The light overlays exist only around the reminders they draw: the ticker builds them `LIGHT_AHEAD_MS` before
  a nudge, warning or minimal break is due (`Scheduler::light_due_within`) and lets them go `LIGHT_LINGER` after
  the last one (`surfaces::keep_light`, or `BREAK_LIGHT_LINGER` once a full break has taken over and no aside
  display needs a hairline); they stay while the welcome tour is open (`tour_showing`) so its outro plays
  without waiting, while opening Settings alone does not hold them (the "Blink nudge" button and tour intro
  build them on demand). A loaded page held about 80 MB on a Mac, two thirds of Blink's memory, for the
  minutes between reminders. Something that needs them sooner calls `ensure_nudges`, which builds them and
  says whether they may still be loading. Nothing else draws the minimal reminders. Each page reports
  `surface_alive` when it has loaded and when pinged; `engine::watch_overlays` pings them with every reminder
  they draw and builds new ones when one stays silent. Keep that handshake in any page that takes over
  drawing reminders. `animate` (`effects/timeline.ts`) keeps its steps coming from a timer when a window gets
  no animation frames, so nothing a page plays can wait for ever and play late.
- Every reminder has a minimal form (`Settings::style`, or `SmartPause::fullscreen` on `minimal` while a
  fullscreen app is in front): the scheduler marks the event `minimal` (the shell does, for one display's
  windows only, where a fullscreen app shows that the user is not in), and the light overlays draw it, breaks included
  (no break window, no warning, no focus, no chime). It is only a hairline on the screen edges (the shader's
  `hair` input), with one behaviour per reminder: the nudge's top and bottom lines dip once like lids
  (`squint`), the eye break's line runs out with the time from the bottom centre to the top centre (`spent`),
  and the long break's line swells and settles with the breath (`breath`). No box, word, count or sound: the
  user rejected a version with a chip at the top as far too distracting; a minimal reminder must be easy to
  notice and easy to ignore, and must ask nothing of the user. Their frames (`miniNudgeFrame`,
  `miniBreakFrame`) are still images whose strength is the canvas's opacity, and the shader skips every pixel
  away from the edges, so a break that plays for minutes over a film or a game costs next to nothing; keep it
  that way. The user chose this look knowing that strangers shown only the picture don't name the reminder
  from it (the chip version did pass that test).
- The settings window is laid out like Raycast's, which the user asked for: a sidebar of pages
  (`ui/src/settings/Sidebar.tsx`, `PAGES`) and the page shown, built from panels of rows (`Group`, with
  `Toggle`, `Field`, `Segmented`: what it is on the left, its control on the right) and tables (the
  reminders, the shortcuts). Only the page shown is built. A new setting goes on the page it belongs to as
  a row; something on a page the user should look at gets a badge in the sidebar (`badges` in `App`), and
  a note on the overview leads to the setting that decides it (`Note.at`), with the keyboard on it. The whole page scrolls, not
  the pane, so the keyboard scrolls it from anywhere. Below 680 px the sidebar keeps only its glyphs.
- The settings window is plain on purpose. The user had the "AI-isms" taken out of it (their example: the
  status pill with a glowing dot it once had top right): no pills or glowing dots, no glows or coloured
  shadows, no gradient fills, no decorative washes behind content, no glass blur or shine lines, no
  uppercase letter-spaced labels, no bouncy or scale-on-press motion, no subtitle that repeats its title.
  Flat fills in Blink's colours, hairlines and small radii instead; keep new controls that way. The one
  decoration is the sky (`.sky`), which the user asked for afterwards and chose from a sketch ("Horizon"):
  a faint aurora behind the whole window, rising from the bottom left as on the app icon, each of its
  three lights drifting and back in about two minutes. Keep it faint and slow, moved by transforms only
  (stepped, so nothing is drawn between steps), still under reduced motion and while the window is
  hidden, and off under "increase contrast". A timer moves it (`settings/sky.ts`), not a CSS
  animation: WebKit doesn't hand a `steps()` animation to the compositor, and the timer costs half as
  much (0.4 % of a core against 0.8 %, Safari on an M4, 2026-12-14). Don't make it a smooth CSS
  animation either: that one costs macOS's WindowServer 25 % of a core, which Blink's own processes
  don't show. The sidebar and panels let a little of it through, and the
  bar with the page's name covers it only once the page is scrolled. `settings-preview.mjs` checks the
  text's contrast under each light at its strongest (`--sky-1` to `--sky-3`). Its rules
  are scoped to `.app`, because the onboarding shares `settings.css` (the tokens, the base `button`,
  `.toggle`) and has its own look.
- The settings window's words, after the user asked for "understandability vs overexplaining" in balance (hints
  had first grown into sentences under every row, then been cut so far that nothing said what an eye break is):
  a hint is one short line, and only for what the label and the control can't say, a consequence or a
  surprise ("0 turns it off."). It never repeats the label, and a thing is explained in one place: what
  "Minimised" looks like is the small screen on the choice (`SCREEN` in `App.tsx`) and one line. A setting
  that isn't in use is disabled, not explained; only when the cause is on another page does one line say so,
  with a link to it (`alwaysMinimised`). Help for a moment shows in that moment (the keys of a shortcut being
  recorded, the way back once the icon is hidden). The status card's headline says what Blink is waiting for,
  its note only what the headline doesn't.
- Everything about a reminder is on "Reminders" (its times, then the warning, the snooze and the chime of
  breaks), everything that holds reminders back on "Smart pause". There is no "Breaks" page: its settings and
  the breaks' own lengths were on two pages, and nobody could know which.
- Numbers in the settings window have their own arrows (`NumberInput`, `settings/stepping.ts`): WebKit and
  Chromium draw theirs differently, between the number and its unit, and step by what may be typed (half
  minutes). `step` is for the arrows only; any number can be typed.
- The settings window applies each change as it is made (`useSettings` in `ui/src/settings/App.tsx`); there is
  no Save button. It follows the system's light/dark appearance and contrast setting through the tokens at
  the top of `settings.css`. Give new controls an accessible name, and new buttons, switches and other
  controls an explicit `tabIndex={0}`: macOS's WebKit leaves them out of the Tab order otherwise (unless
  "Keyboard navigation" is on). After changing the window, run `scripts/settings-preview.mjs`: it must
  report no axe violations, and look at its screenshots (dark, light, narrow, first run).
  The window reads the overview every 5 s (`OVERVIEW_EVERY_MS`), and every second only on "Advanced"
  for its live detection readings. The Overview's counts tick on between two reads by themselves
  (`Remaining` in `App.tsx`, `settings/countdown.ts`), redrawing only their text, and read the overview
  again when they run out. Reading it every second redrew the whole window each time and cost 1.8 % of a
  core, three quarters of what the open window cost (an M4, 2026-12-15). Don't put a value that changes
  every second at the top of the tree.
- A still frame is drawn again a few times a second (`MaterialLayer`), never just once: WebKit drops what a
  page drew while its window was hidden.
- This Linux machine has no WebKitGTK headers, so the app can't be built on the host. Windows and macOS builds run
  in CI (`.github/workflows/ci.yml`). `scripts/check-targets.sh` lints the shell for both targets locally with
  stand-in `llvm-rc`/`cc`/`ar` tools (clippy never links). `scripts/linux-smoke.sh` builds and runs the app in a
  podman container (about 2 GB of RAM while compiling; run it alone) and leaves screenshots of each step in
  `target/linux-smoke/`: use it to check shell or page changes end to end, and look at the screenshots.
  `scripts/linux-smoke.sh minimal` does the same with the minimal reminder style, and
  `scripts/linux-smoke.sh recover` kills the pages' web processes half-way and checks that the next reminder
  is still drawn: run it after changing how the overlays are created, checked or rebuilt.
  `scripts/linux-smoke.sh first-run` launches twice from no settings file, once with damaged files, and once
  clicking through the welcome tour to "Start Blink": run it after changing startup, how files are read
  (`persist.rs`), the tour, or what the settings window is allowed to do (`capabilities/`).
  `scripts/linux-smoke.sh displays` plays the full session on two displays with a fullscreen app on the
  second (stand-ins from `platform/other.rs`, the only code for several displays that runs here): run it
  after changing how reminders are laid out over the displays or what the windows are told.
  `scripts/linux-smoke.sh long` plays a long break in the eye break's place: run it after changing the
  long break or its open first seconds (`show_open`, `take`). It then plays two breaks that find a fullscreen
  app in front when they would take the screen (`engine::give_way`).
- What a global shortcut does lives in `blink_core::shortcuts` (`ShortcutAction::run`), with tests; the shell
  only registers them. The accelerator strings the settings window records (`ui/src/settings/shortcut.ts`) must
  stay in the canonical form `Accelerator` prints.
- Signing and updates: the updater's public key is in `tauri.conf.json`; the private key never goes in the repo
  (it is a repository secret). Signing secrets are optional in `scripts/ci-signing.sh`, so unsigned builds keep
  working. Update packages are built only by the release workflow (`tauri.release.conf.json`), and only its builds
  update themselves (`BLINK_SELF_UPDATE`); CI test builds don't look for updates.
