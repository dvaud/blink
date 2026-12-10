// Break screen: one window per monitor, created when the pre-break warning starts and closed after
// the break. The lid closes into a night sky, a countdown runs over a line of light, and at the
// end the lid lifts. Both breaks show the same column, and it holds only what the break is, how
// long is left and the way out of it: no tips, no instructions. The long break's light adds a ring.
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
import { breakFrame } from "./effects/frames";
import { MaterialLayer, prefersReducedMotion } from "./effects/materialLayer";
import { quantize, styleWriter } from "./effects/styleWriter";
import { Waker, animate } from "./effects/timeline";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, errorMessage, formatDuration, onBlinkEvent, type BreakChime, type BreakKind } from "./lib/api";

/** Leave on our own if the end of the break is this late: never stay up over the desktop. */
const END_GRACE_MS = 3000;
/**
 * Once the lid is closed, the light only drifts slowly: draw the screen this often (every other
 * frame at 60 Hz), to spare the GPU and the windows' compositing.
 */
const CALM_FRAME_MS = 30;
/**
 * Between two calm draws the page sleeps this long, then asks for the frame that comes
 * `CALM_FRAME_MS` after the last draw: it isn't woken for the frames in between. The margin leaves
 * a late timer time to still catch that frame.
 */
const CALM_REST_MS = CALM_FRAME_MS - 8;
const CALM_AFTER_MS = TIME.breakIn.ring + TIME.breakIn.bloom;

const TITLES: Record<BreakKind, string> = { short: "Eye break", long: "Long break" };

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const layer = new MaterialLayer($<HTMLCanvasElement>("#light"));
const ui = {
  content: $("#content"),
  title: $("#title"),
  countdown: $("#countdown"),
  line: $("#line"),
  actions: $("#actions"),
  error: $("#error"),
};

interface ActiveBreak {
  kind: BreakKind;
  startedAt: number;
  endsAt: number;
  strict: boolean;
}

let active: ActiveBreak | null = null;
let leavingAt: number | null = null;
let chimeAtEnd = false;
let chimeKind: BreakChime = "kalimba";
let token = 0;
/** Wakes the drawing between two calm frames: the break is ending. */
const waker = new Waker();

async function start(next: ActiveBreak) {
  if (active && active.startedAt === next.startedAt) return;
  active = next;
  leavingAt = null;
  chimeAtEnd = false;
  const my = ++token;

  const info = await api.surfaceInfo();
  if (my !== token) return;
  if (!info) {
    log.error("no surface info for this window; the break screen stays hidden");
    return;
  }
  applyDesign(ROLES[next.kind]);
  const webgl = layer.prepare(ROLES[next.kind]);
  document.body.classList.toggle("no-webgl", !webgl);
  if (info.lead) {
    void api.getSettings().then((settings) => {
      if (my !== token) return;
      chimeAtEnd = settings.breakEndSound;
      chimeKind = settings.breakEndChime;
      if (chimeAtEnd) preloadChime(chimeKind);
    });
  }

  document.body.dataset.kind = next.kind;
  ui.title.textContent = TITLES[next.kind];
  // The window's title is what VoiceOver says when the break takes the focus, so it is set
  // before the window is shown.
  document.title = TITLES[next.kind];
  await getCurrentWindow()
    .setTitle(TITLES[next.kind])
    .catch((err) => log.warn(`window title: ${errorMessage(err)}`));
  if (my !== token) return;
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
  const draw = (now: number): boolean | number => {
    if (my !== token) return false;
    if (leavingAt === null && now >= next.endsAt + END_GRACE_MS) {
      log.warn("break end not received in time; leaving on our own");
      leavingAt = now;
    }
    const ms = now - next.startedAt;
    // Once the lid is closed, nothing on the screen changes between two draws of the light (the
    // line's end moves less than a pixel), so the frames between them touch nothing, and the page
    // sleeps through them.
    const calm = leavingAt === null && ms > CALM_AFTER_MS;
    if (calm && now - drawnAt < CALM_FRAME_MS) return true;
    if (calm) {
      if (pace.frames === 0) pace.firstAt = now;
      else pace.longestGapMs = Math.max(pace.longestGapMs, now - drawnAt);
      pace.frames += 1;
      pace.lastAt = now;
    }
    drawnAt = now;
    const frame = breakFrame(
      { ms, lengthMs: next.endsAt - next.startedAt, leavingMs: leavingAt === null ? null : now - leavingAt },
      next.kind,
      prefersReducedMotion(),
    );
    // A GPU context lost during the break: the plain night sky takes over.
    const drawn = layer.render(frame, ms);
    document.body.classList.toggle("no-webgl", !drawn);
    // Without WebGL2: a plain night sky that fades like the lid closes.
    bodyStyle("--light", String(Math.min(1, frame.u.lid) * frame.fade));
    contentStyle("opacity", String(frame.text));
    lineStyle("transform", `scaleX(${quantize(frame.left, lineSteps)})`);
    writeCount(ui.countdown, formatDuration(next.endsAt - now));
    if (frame.done) return false;
    return calm ? CALM_REST_MS : true;
  };

  draw(Date.now());
  // Only one display's screen takes the keyboard: with several, they would take it from one
  // another, and Tab and VoiceOver would land on whichever came last.
  await api.showSurface(info.lead);
  try {
    await animate(draw, undefined, waker);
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
    await api.hideSurface();
  }
}

function leave(completed: boolean) {
  if (!active || leavingAt !== null) return;
  leavingAt = Date.now();
  // The lid lifts from the next frame, not after the calm rest.
  waker.wake();
  if (completed && chimeAtEnd) {
    void chime(chimeKind).catch((err) => log.warn(`no chime: ${errorMessage(err)}`));
  }
}

async function run(action: () => Promise<void>) {
  try {
    await action();
  } catch (err) {
    ui.error.textContent = errorMessage(err);
  }
}

$("#snooze").addEventListener("click", () => run(api.snoozeBreak));
$("#skip").addEventListener("click", () => run(api.skipBreak));

async function init() {
  // Listen first, then ask: this window may load after the break started (it is created on
  // demand), and an event sent in between must not be missed.
  await onBlinkEvent((event) => {
    // A minimal break is drawn by the light overlays (nudge.ts): this screen stays away.
    if (event.type === "breakStarted" && !event.minimal) void start(event);
    // A break ran its length whether the user rested or worked through it: both end with the chime.
    if (event.type === "breakEnded") leave(event.outcome === "completed" || event.outcome === "workedThrough");
  });
  const phase = await api.currentPhase();
  if (phase?.phase === "break" && !phase.minimal) void start(phase);
}

void init();
