// Break screen: one window per monitor, created when the pre-break warning starts and closed after
// the break. The lid closes into a night sky, a countdown runs over a line of light, and at the
// end the lid lifts. Both breaks show the same column, and it holds only what the break is, how
// long is left and the way out of it: no tips, no instructions. The long break has no lid coming
// down: an aurora comes up over the desktop and turns into a sheet of silk, and for its first
// seconds the screen is still the user's (keys and clicks reach their work), so a thought can be
// finished; when the count comes in, the break takes the screen.
// A break that ran its full length ends with a chime (if the setting is on), played by one
// window only: the one on the monitor that leads (the primary one, unless a fullscreen app keeps
// the break off it). A monitor with a fullscreen app the user is not in gets no break screen:
// its window is told the break is `minimal`, and stays away like for any minimal break.
// The buttons carry an explicit tabindex: macOS's WebKit leaves buttons out of the Tab order
// unless "Keyboard navigation" is on in System Settings, and a break screen takes the keyboard.

import { log } from "./lib/log";
import "./styles/overlay.css";
import { chime, preloadChime } from "./effects/chime";
import { writeCount } from "./effects/count";
import { ROLES, TIME, applyDesign } from "./effects/design";
import { breakFrame, breakFrameIntervalMs, breakOpenMs, nightCover, restForCadence } from "./effects/frames";
import { BREAK_MAX_PIXELS, BREAK_RESOLUTION } from "./effects/material";
import { MaterialLayer, prefersReducedMotion } from "./effects/materialLayer";
import { quantize, styleWriter } from "./effects/styleWriter";
import { Waker, animate } from "./effects/timeline";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, errorMessage, formatDuration, onBlinkEvent, type BreakChime, type BreakKind } from "./lib/api";

/** Leave on our own if the end of the break is this late: never stay up over the desktop. */
const END_GRACE_MS = 3000;
/** From when a break is calm: the lid is closed, or the long break's cloth has settled. */
const CALM_AFTER_MS: Record<BreakKind, number> = { short: TIME.breakIn.calm, long: TIME.longIn.settled };

const TITLES: Record<BreakKind, string> = { short: "Eye break", long: "Long break" };

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const layer = new MaterialLayer($<HTMLCanvasElement>("#light"), BREAK_RESOLUTION, BREAK_MAX_PIXELS);
const ui = {
  content: $("#content"),
  title: $("#title"),
  countdown: $("#countdown"),
  line: $("#line"),
  actions: $("#actions"),
  snooze: $<HTMLButtonElement>("#snooze"),
  skip: $<HTMLButtonElement>("#skip"),
  error: $("#error"),
};

interface ActiveBreak {
  kind: BreakKind;
  startedAt: number;
  endsAt: number;
  strict: boolean;
}

let active: ActiveBreak | null = null;
/**
 * The warning that is running, or that the break came out of: a long break's aurora carries on
 * from what the warning's window showed of it (`BreakTimes.lead`).
 */
let warned: { kind: BreakKind; startedAt: number; endsAt: number } | null = null;
/** A break follows its warning if it starts during it ("Start now") or no later than this after its time. */
const FOLLOWS_WITHIN_MS = 2000;
let leavingAt: number | null = null;
let chimeAtEnd = false;
let chimeKind: BreakChime = "kalimba";
/** `Settings::powerSaving`, read again as each break starts. */
let powerSaving = false;
let token = 0;
let actionInFlight = false;
/** Wakes the active run's drawing between two calm frames: the break is ending. */
let activeWaker: Waker | null = null;

function setButtonsDisabled(disabled: boolean) {
  ui.snooze.disabled = disabled;
  ui.skip.disabled = disabled;
}

const isLeaving = () => leavingAt !== null;

async function start(next: ActiveBreak) {
  if (active && active.startedAt === next.startedAt) return;
  active = next;
  leavingAt = null;
  chimeAtEnd = false;
  actionInFlight = false;
  setButtonsDisabled(false);
  const my = ++token;
  const runWaker = new Waker();
  activeWaker?.wake();
  activeWaker = runWaker;

  const info = await api.surfaceInfo().catch((err) => {
    log.warn(`surface info for the break: ${errorMessage(err)}`);
    return null;
  });
  if (my !== token) return;
  if (isLeaving()) {
    active = null;
    if (activeWaker === runWaker) activeWaker = null;
    return;
  }
  if (!info) {
    log.error("no surface info for this window; the break screen stays hidden");
    active = null;
    if (activeWaker === runWaker) activeWaker = null;
    return;
  }
  applyDesign(ROLES[next.kind]);
  const webgl = layer.prepare(ROLES[next.kind]);
  document.body.classList.toggle("no-webgl", !webgl);
  // Read while the break comes in: until it is, the last break's choice holds.
  void api
    .getSettings()
    .then((settings) => {
      powerSaving = settings.powerSaving;
      if (my !== token || !info.lead) return;
      chimeAtEnd = settings.breakEndSound;
      chimeKind = settings.breakEndChime;
      if (chimeAtEnd) preloadChime(chimeKind);
    })
    .catch((err) => log.warn(`settings for the break: ${errorMessage(err)}`));

  document.body.dataset.kind = next.kind;
  ui.title.textContent = TITLES[next.kind];
  // The window's title is what VoiceOver says when the break takes the focus, so it is set
  // before the window is shown.
  document.title = TITLES[next.kind];
  await getCurrentWindow()
    .setTitle(TITLES[next.kind])
    .catch((err) => log.warn(`window title: ${errorMessage(err)}`));
  if (my !== token) return;
  if (isLeaving()) {
    active = null;
    if (activeWaker === runWaker) activeWaker = null;
    return;
  }
  ui.actions.classList.toggle("strict", next.strict);
  ui.error.textContent = "";

  let drawnAt = 0;
  const bodyStyle = styleWriter(document.body);
  const contentStyle = styleWriter(ui.content);
  const lineStyle = styleWriter(ui.line);
  // The line in quarter device pixels: it moves when its end has, and not on the frames between.
  const lineSteps = (ui.line.parentElement?.getBoundingClientRect().width ?? 0) * window.devicePixelRatio * 4;
  // How the calm frames came, for the log: their pace is the light's smoothness.
  const pace = { frames: 0, firstAt: 0, lastAt: 0, longestGapMs: 0 };
  // The warning this break came out of. Its window drew the long break's aurora on the warning's
  // clock, and this one draws it on the same: the light drifts from the warning's start.
  const lead =
    warned && warned.kind === next.kind && next.startedAt >= warned.startedAt && next.startedAt <= warned.endsAt + FOLLOWS_WITHIN_MS
      ? { ms: next.startedAt - warned.startedAt, lengthMs: warned.endsAt - warned.startedAt }
      : null;
  warned = null;
  // A long break's first seconds are the user's: the window is shown without taking anything
  // from the app in front. `open` until this window has taken the screen.
  const openMs = breakOpenMs(next.kind, prefersReducedMotion());
  const firstNow = Date.now();
  let open = openMs > 0 && firstNow - next.startedAt < openMs;
  let shownOpen = false;
  const draw = (now: number, onScreen = true): boolean | number => {
    if (my !== token) return false;
    if (leavingAt === null && now >= next.endsAt + END_GRACE_MS) {
      log.warn("break end not received in time; leaving on our own");
      leavingAt = now;
      setButtonsDisabled(true);
    }
    const ms = now - next.startedAt;
    // The count comes in: the break takes the screen. A break that is already leaving never does,
    // and never before the window has been shown open (`shownOpen`).
    if (onScreen && open && shownOpen && leavingAt === null && ms >= openMs) {
      open = false;
      void api.takeSurface(info.lead).catch((err) => log.error(`taking the screen: ${errorMessage(err)}`));
    }
    const reduced = prefersReducedMotion();
    const leaving = leavingAt !== null;
    const calm = !leaving && ms > CALM_AFTER_MS[next.kind];
    const intervalMs = breakFrameIntervalMs(next.kind, ms, { leaving, reduced, saving: powerSaving });
    if (onScreen && drawnAt > 0) {
      const wait = restForCadence(intervalMs, now - drawnAt);
      if (wait !== null) return wait;
    }
    if (onScreen && calm) {
      if (pace.frames === 0) pace.firstAt = now;
      else pace.longestGapMs = Math.max(pace.longestGapMs, now - drawnAt);
      pace.frames += 1;
      pace.lastAt = now;
    }
    if (onScreen) drawnAt = now;
    const frame = breakFrame(
      { ms, lengthMs: next.endsAt - next.startedAt, leavingMs: leavingAt === null ? null : now - leavingAt, lead },
      next.kind,
      reduced,
    );
    // A GPU context lost during the break: the plain night sky takes over.
    const drawn = layer.render(frame, ms + (lead?.ms ?? 0));
    document.body.classList.toggle("no-webgl", !drawn);
    // Without WebGL2: a plain night sky that fades like the lid closes.
    bodyStyle("--light", String(nightCover(frame.u) * frame.fade));
    contentStyle("opacity", String(frame.text));
    contentStyle("transform", frame.textDrift > 0 ? `translateY(calc(var(--u) * ${(-frame.textDrift * 1.4).toFixed(3)}))` : "none");
    lineStyle("transform", `scaleX(${quantize(frame.left, lineSteps)})`);
    writeCount(ui.countdown, formatDuration(next.endsAt - now));
    if (frame.done) return false;
    return intervalMs > 0 ? Math.max(1, intervalMs - 5) : true;
  };

  draw(firstNow, false);
  if (open && Date.now() - next.startedAt >= openMs) open = false;
  // Only one display's screen takes the keyboard: with several, they would take it from one
  // another, and Tab and VoiceOver would land on whichever came last. A long break's screen
  // takes nothing yet (`open`).
  try {
    if (open) {
      await api.showSurfaceOpen();
      shownOpen = true;
    } else {
      await api.showSurface(info.lead);
    }
  } catch (err) {
    log.warn(`showing the break window: ${errorMessage(err)}`);
  }
  if (my !== token) return;
  try {
    await animate((now) => draw(now), undefined, runWaker);
  } catch (err) {
    // Whatever went wrong drawing it, the screen must not stay closed: the app ends the break
    // on time, and this window goes now.
    log.error(`drawing the break failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (pace.frames > 1) {
    const apart = Math.round((pace.lastAt - pace.firstAt) / (pace.frames - 1));
    log.info(`break drew ${pace.frames} calm frames, ${apart} ms apart, longest gap ${pace.longestGapMs} ms`);
  }

  if (my === token) {
    active = null;
    if (activeWaker === runWaker) activeWaker = null;
    try {
      await api.hideSurface();
    } catch (err) {
      log.warn(`hiding the break window: ${errorMessage(err)}`);
    }
    layer.sleep();
  }
}

function leave(completed: boolean) {
  if (!active || leavingAt !== null) return;
  const now = Date.now();
  leavingAt = now;
  setButtonsDisabled(true);
  // The lid lifts from the next frame, not after the calm rest.
  activeWaker?.wake();
  if (completed && chimeAtEnd && now <= active.endsAt + END_GRACE_MS) {
    void chime(chimeKind).catch((err) => log.warn(`no chime: ${errorMessage(err)}`));
  }
}

async function run(action: () => Promise<void>) {
  if (isLeaving() || actionInFlight || !active) return;
  actionInFlight = true;
  setButtonsDisabled(true);
  const my = token;
  try {
    await action();
  } catch (err) {
    if (my === token) {
      ui.error.textContent = errorMessage(err);
      actionInFlight = false;
      if (!isLeaving()) setButtonsDisabled(false);
    }
  }
}

ui.snooze.addEventListener("click", () => void run(api.snoozeBreak));
ui.skip.addEventListener("click", () => void run(api.skipBreak));

async function init() {
  const bootstrap = { sawBreak: false, warningDismissed: false };
  // Listen first, then ask: this window may load after the break started (it is created on
  // demand), and an event sent in between must not be missed.
  await onBlinkEvent((event) => {
    if (event.type === "warningStarted") {
      bootstrap.warningDismissed = false;
      warned = event;
    }
    // A warning that was skipped, snoozed or withdrawn leads to no break.
    if (event.type === "warningEnded" && event.outcome !== "started") {
      bootstrap.warningDismissed = true;
      warned = null;
    }
    // A minimal break is drawn by the light overlays (nudge.ts): this screen stays away.
    if (event.type === "breakStarted") {
      bootstrap.sawBreak = true;
      if (!event.minimal) {
        void start(event).catch((err) => log.error(`starting the break failed: ${errorMessage(err)}`));
      }
    }
    // A break ran its length whether the user rested or worked through it: both end with the chime.
    if (event.type === "breakEnded") {
      bootstrap.sawBreak = true;
      leave(event.outcome === "completed" || event.outcome === "workedThrough");
    }
  });
  try {
    const phase = await api.currentPhase();
    // This window is created when the warning starts: its event came before the page listened.
    if (phase?.phase === "warning" && !bootstrap.warningDismissed) warned ??= phase;
    if (phase?.phase === "break" && !phase.minimal && !bootstrap.sawBreak) {
      void start(phase).catch((err) => log.error(`starting the break failed: ${errorMessage(err)}`));
    }
  } catch (err) {
    log.warn(`could not ask what is running: ${errorMessage(err)}`);
  }
}

void init().catch((err) => log.error(`break page init failed: ${errorMessage(err)}`));
