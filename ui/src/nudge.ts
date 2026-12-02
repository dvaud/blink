// The light overlay: one hidden, click-through window per monitor, created at startup so a
// reminder never has to wait for a window. It shows itself, plays, and hides again.
//
// It draws three things. The blink nudge: light on the screen edges while the lid dips like a
// blink. The light of the pre-break warning, under the pill (which has its own small window,
// toast.ts): light leaking from behind the pill on the primary monitor, and the screen edges
// lighting up on every monitor before the break. When the break starts, its window opens on top
// of this one and this light fades out under the closing lid. And the minimal reminders, breaks
// included: a hairline on the screen edges and a chip at the top, which cover nothing and take
// no click, so they need no window of their own.

import { log } from "./lib/log";
import "./styles/overlay.css";
import { chime } from "./effects/chime";
import { Chip, type ChipState } from "./effects/chip";
import { ROLES, TIME, applyDesign } from "./effects/design";
import { miniBreakFrame, miniNudgeFrame, nudgeFrame, warningFrame, type Frame } from "./effects/frames";
import { OFF } from "./effects/material";
import { MaterialLayer, prefersReducedMotion } from "./effects/materialLayer";
import { animate } from "./effects/timeline";
import { api, errorMessage, onBlinkEvent, type BreakKind, type SurfaceInfo } from "./lib/api";

/** Let go of a warning or a minimal break whose end never arrived this long after it was due. */
const END_GRACE_MS = 3000;
/**
 * Once a minimal break has arrived, little moves, and slowly: draw it this often. It may run for
 * minutes over a film or a game, and should cost them next to nothing.
 */
const CALM_FRAME_MS = 50;

const layer = new MaterialLayer(document.querySelector<HTMLCanvasElement>("#light")!);
const label = document.querySelector<HTMLElement>("#label")!;
const chip = new Chip(document.querySelector<HTMLElement>("#chip")!);

interface Nudge {
  /** When the scheduler started it. */
  startedAt: number;
  durationMs: number;
  /** Shown in its minimal form: the hairline and the chip. */
  minimal: boolean;
  /**
   * When it began to play here. A hidden window takes a moment to appear, and a nudge is short:
   * timed from `startedAt`, it would come up part-way through with its soft start already over.
   * So it plays from the first frames that are on screen.
   */
  shownAt: number | null;
  /** Frames on screen so far, when the last one was, and the longest wait between two. */
  frames: number;
  lastFrameAt: number;
  longestGapMs: number;
}
interface Warning {
  kind: BreakKind;
  startedAt: number;
  endsAt: number;
  ended: { at: number; breakFollows: boolean } | null;
}
/** A break in its minimal form. */
interface Rest {
  kind: BreakKind;
  startedAt: number;
  endsAt: number;
  /** When it began to leave (it ended, or was skipped or snoozed); `null` while it runs. */
  leavingAt: number | null;
}

let nudge: Nudge | null = null;
let warning: Warning | null = null;
let rest: Rest | null = null;
let info: SurfaceInfo | null = null;
let running = false;
/** The primary monitor's window plays the chime when a minimal break has run its full length. */
let chimeAtEnd = false;
let drawnAt = 0;

/** Whose colours are on screen: a break's or a warning's own, otherwise the eye break's. */
const roles = () => ROLES[rest?.kind ?? warning?.kind ?? "short"];

applyDesign(roles());

/** A new window's first frame may still be on its way to the screen: play from the second. */
const FRAMES_BEFORE_PLAYING = 2;

/** Counts a frame of the nudge that is on screen; returns how far into the nudge it is. */
function nudgeTime(playing: Nudge, now: number): number {
  playing.frames += 1;
  if (playing.frames > 1) playing.longestGapMs = Math.max(playing.longestGapMs, now - playing.lastFrameAt);
  playing.lastFrameAt = now;
  if (playing.shownAt === null && playing.frames >= FRAMES_BEFORE_PLAYING) playing.shownAt = now;
  return playing.shownAt === null ? 0 : now - playing.shownAt;
}

/** How smoothly a finished nudge played, for Blink.log. */
function report(played: Nudge) {
  const { frames, durationMs, longestGapMs } = played;
  const late = (played.shownAt ?? played.lastFrameAt) - played.startedAt;
  const fps = Math.round((frames - FRAMES_BEFORE_PLAYING) / (durationMs / 1000));
  const form = played.minimal ? "minimal nudge" : "nudge";
  log.info(`${form} played ${late} ms after it was due: ${frames} frames (${fps} per second), longest gap ${longestGapMs} ms`);
}

interface Shown {
  frame: Frame;
  /** Opacity of the word "Blink". */
  label: number;
  /** The chip of a minimal reminder, if one is playing. */
  chip: ChipState | null;
  /** The start of whatever is playing: the light drifts from then. */
  since: number;
}

/**
 * The frame for `now`. Drops what has finished. `onScreen` is false for the frame drawn before
 * the window is shown.
 */
function frameAt(now: number, onScreen: boolean): Shown | null {
  const reduced = prefersReducedMotion();
  if (rest) {
    if (rest.leavingAt === null && now >= rest.endsAt + END_GRACE_MS) {
      log.warn("break end not received in time; the minimal break leaves on its own");
      rest.leavingAt = now;
    }
    const frame = miniBreakFrame(
      {
        ms: now - rest.startedAt,
        lengthMs: rest.endsAt - rest.startedAt,
        leavingMs: rest.leavingAt === null ? null : now - rest.leavingAt,
      },
      rest.kind,
      reduced,
    );
    if (frame.done) rest = null;
    else {
      const state = { kind: rest.kind, opacity: frame.chip, glyph: frame.glyph, left: frame.left, remainingMs: rest.endsAt - now };
      return { frame, label: 0, chip: state, since: rest.startedAt };
    }
  }
  let light: { frame: Frame; since: number } | null = null;
  if (warning) {
    if (!warning.ended && now >= warning.endsAt + END_GRACE_MS) {
      log.warn("warning end not received in time; letting go of its light");
      warning.ended = { at: now, breakFollows: false };
    }
    const frame = warningFrame(
      {
        ms: now - warning.startedAt,
        lengthMs: warning.endsAt - warning.startedAt,
        endedMs: warning.ended && warning.ended.at - warning.startedAt,
        breakFollows: warning.ended?.breakFollows ?? false,
      },
      reduced,
    );
    if (frame.done) warning = null;
    else {
      // Only the primary monitor has the pill.
      if (!info?.primary) frame.u.leak = 0;
      light = { frame, since: warning.startedAt };
    }
  }
  if (nudge) {
    const ms = onScreen ? nudgeTime(nudge, now) : 0;
    if (ms >= nudge.durationMs) {
      report(nudge);
      nudge = null;
    } else if (nudge.minimal) {
      // The hairline is a still image, so it can't join a warning's light; the nudge takes over.
      const frame = miniNudgeFrame(ms, nudge.durationMs, reduced);
      return { frame, label: 0, chip: { kind: "blink", opacity: frame.chip, glyph: frame.glyph }, since: now - ms };
    } else {
      const frame = nudgeFrame(ms, nudge.durationMs, reduced);
      // A nudge during a warning is rare (the scheduler holds nudges back before a break).
      // The two lights add up; as still images, the nudge takes over.
      if (light && !reduced) {
        frame.u.edge = Math.max(frame.u.edge, light.frame.u.edge);
        frame.u.leak = light.frame.u.leak;
      }
      return { frame, label: frame.label, chip: null, since: light?.since ?? now - ms };
    }
  }
  return light && { ...light, label: 0, chip: null };
}

function draw(now: number, onScreen = true): boolean {
  // A minimal break that has arrived and isn't leaving: nothing in it needs every frame.
  const calm = rest !== null && rest.leavingAt === null && now - rest.startedAt > TIME.breakIn.lid;
  if (calm && onScreen && now - drawnAt < CALM_FRAME_MS) return true;
  drawnAt = now;
  const state = frameAt(now, onScreen);
  const frame = state?.frame ?? { u: OFF, fade: 1, still: false };
  layer.render(frame, state ? now - state.since : 0);
  label.style.opacity = String(state?.label ?? 0);
  chip.render(state?.chip ?? null);
  // Without WebGL2: a plain glow on the edges, as strong as the edge light or the hairline would be.
  const style = document.body.style;
  style.setProperty("--light", String(Math.max(frame.u.edge, frame.u.leak) * frame.fade));
  style.setProperty("--hair", String(frame.u.hair * frame.fade));
  return state !== null;
}

/** Sets the colours of the canvas and the text layer for what is playing, and clears the canvas. */
function prepare(): boolean {
  applyDesign(roles());
  return layer.prepare(roles());
}

/** Shows the window and draws until nothing is playing; then hides it. */
async function play() {
  if (running) return;
  running = true;
  try {
    info ??= await api.surfaceInfo();
    if (!info) {
      log.warn("no surface info for this window; skipping the reminder light");
      nudge = warning = rest = null;
      return;
    }
    while (nudge || warning || rest) {
      document.body.classList.toggle("no-webgl", !prepare());
      draw(Date.now(), false);
      await api.showSurface(false);
      await animate((now) => draw(now));
      await api.hideSurface();
    }
  } finally {
    running = false;
  }
}

function startWarning(next: Omit<Warning, "ended">) {
  if (warning?.startedAt === next.startedAt) return;
  warning = { ...next, ended: null };
  // A nudge that is playing goes on in the warning's colours.
  if (running) prepare();
  void play();
}

function startRest(next: Omit<Rest, "leavingAt">) {
  if (rest?.startedAt === next.startedAt) return;
  rest = { ...next, leavingAt: null };
  // The break takes the overlay over: a nudge, or the last of a withdrawn warning's light, goes.
  nudge = warning = null;
  chimeAtEnd = false;
  const started = rest;
  void api.getSettings().then(
    (settings) => {
      if (rest === started) chimeAtEnd = settings.breakEndSound;
    },
    (err) => log.warn(`could not read the settings for the chime: ${errorMessage(err)}`),
  );
  if (running) prepare();
  void play();
}

function endRest(completed: boolean) {
  if (!rest || rest.leavingAt !== null) return;
  rest.leavingAt = Date.now();
  // Eyes may be shut or off the screen: the chime says the break is over, as after a full break.
  if (completed && chimeAtEnd && info?.primary) {
    try {
      chime();
    } catch (err) {
      log.warn(`no chime: ${errorMessage(err)}`);
    }
  }
}

async function init() {
  // Listen first, then ask: this window may be created when a warning or a minimal break has
  // already started.
  await onBlinkEvent((event) => {
    // The scheduler sends no nudge during a break; one that came anyway would play when it ends.
    if (event.type === "blinkNudge" && !rest) {
      const { startedAt, durationMs, minimal } = event;
      nudge = { startedAt, durationMs, minimal, shownAt: null, frames: 0, lastFrameAt: 0, longestGapMs: 0 };
      void play();
    }
    if (event.type === "warningStarted") startWarning(event);
    if (event.type === "warningEnded" && warning && !warning.ended) {
      warning.ended = { at: Date.now(), breakFollows: event.outcome === "started" };
    }
    if (event.type === "breakStarted" && event.minimal) startRest(event);
    if (event.type === "breakEnded") endRest(event.outcome === "completed");
  });
  const phase = await api.currentPhase();
  if (phase?.phase === "warning") startWarning(phase);
  if (phase?.phase === "break" && phase.minimal) startRest(phase);
}

void init();
