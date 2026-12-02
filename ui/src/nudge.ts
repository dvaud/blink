// The light overlay: one hidden, click-through window per monitor, created at startup so a
// reminder never has to wait for a window. It shows itself, plays, and hides again.
//
// It draws two things. The blink nudge: light on the screen edges while the lid dips like a
// blink. And the light of the pre-break warning, under the pill (which has its own small window,
// toast.ts): light leaking from behind the pill on the primary monitor, and the screen edges
// lighting up on every monitor before the break. When the break starts, its window opens on top
// of this one and this light fades out under the closing lid.

import { log } from "./lib/log";
import "./styles/overlay.css";
import { ROLES, applyDesign } from "./effects/design";
import { nudgeFrame, warningFrame, type Frame } from "./effects/frames";
import { OFF } from "./effects/material";
import { MaterialLayer, prefersReducedMotion } from "./effects/materialLayer";
import { animate } from "./effects/timeline";
import { api, onBlinkEvent, type BreakKind, type SurfaceInfo } from "./lib/api";

/** Let go of a warning whose end never arrived this long after it was due. */
const END_GRACE_MS = 3000;

const layer = new MaterialLayer(document.querySelector<HTMLCanvasElement>("#light")!);
const label = document.querySelector<HTMLElement>("#label")!;

interface Nudge {
  /** When the scheduler started it. */
  startedAt: number;
  durationMs: number;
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

let nudge: Nudge | null = null;
let warning: Warning | null = null;
let info: SurfaceInfo | null = null;
let running = false;

applyDesign(ROLES.short);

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
  log.info(`nudge played ${late} ms after it was due: ${frames} frames (${fps} per second), longest gap ${longestGapMs} ms`);
}

/**
 * The frame for `now`, and the start of whatever is playing. Drops what has finished. `onScreen`
 * is false for the frame drawn before the window is shown.
 */
function frameAt(now: number, onScreen: boolean): { frame: Frame; label: number; since: number } | null {
  const reduced = prefersReducedMotion();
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
    } else {
      const frame = nudgeFrame(ms, nudge.durationMs, reduced);
      // A nudge during a warning is rare (the scheduler holds nudges back before a break).
      // The two lights add up; as still images, the nudge takes over.
      if (light && !reduced) {
        frame.u.edge = Math.max(frame.u.edge, light.frame.u.edge);
        frame.u.leak = light.frame.u.leak;
      }
      return { frame, label: frame.label, since: light?.since ?? now - ms };
    }
  }
  return light && { ...light, label: 0 };
}

function draw(now: number, onScreen = true): boolean {
  const state = frameAt(now, onScreen);
  const frame = state?.frame ?? { u: OFF, fade: 1, still: false };
  layer.render(frame, state ? now - state.since : 0);
  label.style.opacity = String(state?.label ?? 0);
  // Without WebGL2: a plain glow on the edges, as strong as the edge light would be.
  document.body.style.setProperty("--light", String(Math.max(frame.u.edge, frame.u.leak) * frame.fade));
  return state !== null;
}

/** Shows the window and draws until nothing is playing; then hides it. */
async function play() {
  if (running) return;
  running = true;
  try {
    info ??= await api.surfaceInfo();
    if (!info) {
      log.warn("no surface info for this window; skipping the reminder light");
      nudge = warning = null;
      return;
    }
    while (nudge || warning) {
      const webgl = layer.prepare(ROLES[warning?.kind ?? "short"]);
      document.body.classList.toggle("no-webgl", !webgl);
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
  if (running) layer.prepare(ROLES[next.kind]);
  void play();
}

async function init() {
  // Listen first, then ask: this window may be created when a warning has already started.
  await onBlinkEvent((event) => {
    if (event.type === "blinkNudge") {
      const { startedAt, durationMs } = event;
      nudge = { startedAt, durationMs, shownAt: null, frames: 0, lastFrameAt: 0, longestGapMs: 0 };
      void play();
    }
    if (event.type === "warningStarted") startWarning(event);
    if (event.type === "warningEnded" && warning && !warning.ended) {
      warning.ended = { at: Date.now(), breakFollows: event.outcome === "started" };
    }
  });
  const phase = await api.currentPhase();
  if (phase?.phase === "warning") startWarning(phase);
}

void init();
