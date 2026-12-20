// The light overlay: one hidden, click-through window per monitor, created a little before a
// reminder is due so it never has to wait for a window. It shows itself, plays, and hides again.
//
// It draws three things. The blink nudge: light on the screen edges while the lid dips like a
// blink. The light of the pre-break warning, under the pill (which has its own small window,
// toast.ts): light leaking from behind the pill on the monitor that has it, and the screen edges
// lighting up on every monitor before the break. When the break starts, its window opens on top
// of this one and this light fades out under the closing lid. And the minimal reminders, breaks
// included: a hairline on the screen edges, which covers nothing and takes no click, so they need
// no window of their own.
//
// What it is told is meant for its monitor: on one with a fullscreen app, while the user works on
// another, the app sends it a break or a nudge as `minimal` and no warning, or nothing at all.
//
// The app builds the window shortly before a reminder it draws and lets it go when nothing is due,
// so it holds no memory between reminders. The minimal reminders have nothing else to draw them,
// so the page tells the app when it has loaded and answers its pings (`surfaceAlive`): the app
// replaces an overlay that stays silent. And what it plays always ends, seen or not (`animate`).

import { log } from "./lib/log";
import "./styles/overlay.css";
import { ROLES, TIME, applyDesign } from "./effects/design";
import { SAVING_FRAME_MS, miniBreakFrame, miniNudgeFrame, nudgeFrame, restForCadence, warningFrame, type Frame } from "./effects/frames";
import { OFF } from "./effects/material";
import { MaterialLayer, prefersReducedMotion } from "./effects/materialLayer";
import { styleWriter } from "./effects/styleWriter";
import { Waker, animate } from "./effects/timeline";
import { TOUR_LID, TourOverlay, tourEffectFrame } from "./effects/tourOverlay";
import {
  api,
  errorMessage,
  onBlinkEvent,
  onPing,
  onTourEffect,
  type BreakKind,
  type SurfaceInfo,
  type TourCue,
  type TourEffect,
} from "./lib/api";

/** Let go of a warning or a minimal break whose end never arrived this long after it was due. */
const END_GRACE_MS = 3000;
/**
 * A nudge whose first frame comes this late is dropped: the screen was off or the window could
 * not be seen when it was due, and a nudge out of nowhere minutes later helps nobody.
 */
const NUDGE_TOO_LATE_MS = 10_000;
/** Fewer frames per second than this, and the log says the overlay was probably not on screen. */
const FEW_FRAMES_PER_SEC = 10;
/**
 * Minimal breaks intentionally sleep `CALM_FRAME_MS - 5` ms between draws (~10 fps with rAF
 * jitter), so warn only when the rate drops well below that (e.g. an occluded 1-fps overlay).
 */
const FEW_MINIMAL_FRAMES_PER_SEC = 5;
/**
 * Once a minimal break has arrived, what moves in it moves slowly: draw it at ~12 fps (a clean
 * divisor of 60/120 Hz). It may run for minutes over a film or a game, and should cost them next
 * to nothing.
 */
const CALM_FRAME_MS = 83;

const layer = new MaterialLayer(document.querySelector<HTMLCanvasElement>("#light")!);
const tourOverlay = new TourOverlay();
const bodyStyle = styleWriter(document.body);
/** Wakes the drawing between two calm frames: something new is coming, or the break ends. */
const waker = new Waker();

interface Nudge {
  /** When the scheduler started it. */
  startedAt: number;
  durationMs: number;
  /** Shown in its minimal form: the hairline. */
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
  /** Frames on screen so far, for the log. */
  frames: number;
}

/** A fullscreen onboarding tour effect (`intro` or `outro`) playing on the primary monitor. */
interface TourPlay {
  effect: TourEffect;
  platform: string;
  triggeredAt: number;
  startedAt: number | null;
  frames: number;
  /** The `intro`'s last cue to the settings window; `closed` and `skipped` are final. */
  cue: TourCue | null;
  /** Whether the late closed-lid warning has already been logged for this `intro`. */
  lateLogged: boolean;
}

let nudge: Nudge | null = null;
let warning: Warning | null = null;
let rest: Rest | null = null;
let tour: TourPlay | null = null;
let info: SurfaceInfo | null = null;
let pendingInfo: Promise<void> | null = null;
let running = false;
let drawnAt = 0;
/** `Settings::powerSaving`, read again whenever something starts playing. */
let powerSaving = false;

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
  const line = `${form} played ${late} ms after it was due: ${frames} frames (${fps} per second), longest gap ${longestGapMs} ms`;
  if (fps < FEW_FRAMES_PER_SEC) log.warn(`${line}; the overlay was probably not on screen`);
  else log.info(line);
}

/** That a minimal break played, for Blink.log: nothing else says that it was on screen. */
function reportRest(played: Rest, now: number) {
  const secs = Math.round((now - played.startedAt) / 1000);
  const line = `minimal ${played.kind === "long" ? "long" : "eye"} break played for ${secs} s: ${played.frames} frames`;
  // A window that gets no animation frames is still drawn about once a second (`animate`).
  if (played.frames < secs * FEW_MINIMAL_FRAMES_PER_SEC) log.warn(`${line}; the overlay was probably not on screen`);
  else log.info(line);
}

interface Shown {
  frame: Frame;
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
    if (frame.done) {
      reportRest(rest, now);
      rest = null;
    } else return { frame, since: rest.startedAt };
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
      warning.kind,
      reduced,
    );
    if (frame.done) {
      warning = null;
      if (nudge) prepare();
    } else {
      // Only one monitor has the pill.
      if (!info?.lead) frame.u.leak = 0;
      light = { frame, since: warning.startedAt };
    }
  }
  if (nudge && onScreen && nudge.shownAt === null && now - nudge.startedAt > NUDGE_TOO_LATE_MS) {
    log.warn(`nudge dropped: its first frame came ${now - nudge.startedAt} ms after it was due`);
    nudge = null;
  }
  if (nudge) {
    const ms = onScreen ? nudgeTime(nudge, now) : 0;
    if (ms >= nudge.durationMs) {
      report(nudge);
      nudge = null;
    } else if (nudge.minimal) {
      // The hairline is a still image, so it can't join a warning's light; the nudge takes over.
      const frame = miniNudgeFrame(ms, nudge.durationMs, reduced);
      return { frame, since: now - ms };
    } else {
      const frame = nudgeFrame(ms, nudge.durationMs, reduced);
      // A nudge during a warning is rare (the scheduler holds nudges back before a break).
      // The two lights add up; as still images, the nudge takes over.
      if (light && !reduced) {
        frame.u.edge = Math.max(frame.u.edge, light.frame.u.edge);
        frame.u.leak = light.frame.u.leak;
        if (light.frame.u.silk > 0) {
          frame.u.silk = light.frame.u.silk;
          frame.u.pre = light.frame.u.pre;
          frame.u.sway = light.frame.u.sway;
        }
      }
      return { frame, since: light?.since ?? now - ms };
    }
  }
  return light;
}

function draw(now: number, onScreen = true): boolean | number {
  // A minimal break that has arrived and isn't leaving: nothing in it needs every frame. Everything
  // else (the nudge, the warning's light, a break's hairline coming and going) moves quickly and is
  // drawn on every frame: capped at 30 fps, it visibly stepped. Power saving caps it so.
  const calm = rest !== null && rest.leavingAt === null && now - rest.startedAt > TIME.mini.in;
  const intervalMs = calm ? CALM_FRAME_MS : powerSaving ? SAVING_FRAME_MS : 0;
  if (intervalMs > 0 && onScreen && drawnAt > 0) {
    const wait = restForCadence(intervalMs, now - drawnAt);
    if (wait !== null) return wait;
  }
  if (rest && onScreen) rest.frames += 1;
  if (onScreen) drawnAt = now;
  const state = frameAt(now, onScreen);
  const frame = state?.frame ?? { u: OFF, fade: 1, still: false };
  // A GPU context lost while something plays (it happens over minutes of a minimal break): the
  // plain glow takes over until the next reminder gets a fresh canvas.
  const drawn = layer.render(frame, state ? now - state.since : 0);
  if (state && onScreen) document.body.classList.toggle("no-webgl", !drawn);
  // Without WebGL2: a plain glow on the edges, as strong as the edge light or the hairline would be.
  bodyStyle("--light", String(Math.max(frame.u.edge, frame.u.leak) * frame.fade));
  bodyStyle("--hair", String(frame.u.hair * (1 - frame.u.spent) * frame.fade));
  if (state === null) return false;
  return intervalMs > 0 && onScreen ? intervalMs - 5 : true;
}

/** Sets the colours of the canvas and the text layer for what is playing, and clears the canvas. */
function prepare(): boolean {
  applyDesign(roles());
  return layer.prepare(roles());
}

/** Clears any leftover `#light` canvas frame and CSS fallback glow. */
function resetReminderVisuals() {
  try {
    layer.render({ u: OFF, fade: 1, still: false }, 0);
  } catch {
    // Context may already be unusable; CSS fallback is cleared below.
  }
  bodyStyle("--light", "0");
  bodyStyle("--hair", "0");
  document.body.classList.remove("no-webgl");
}

/**
 * Tells the settings window how the `intro` is getting on: it shows the tour's first page while
 * the lids are closed (`closed`), or fades it in when they won't close (`skipped`). Only the
 * primary overlay plays the tour, so only it speaks.
 */
function tourCue(play: TourPlay | null, cue: TourCue) {
  if (!play || play.effect !== "intro" || !info?.primary) return;
  if (play.cue === "closed" || play.cue === "skipped" || play.cue === cue) return;
  play.cue = cue;
  void api.tourCue(cue).catch((err) => log.warn(`could not send the tour cue ${cue}: ${err instanceof Error ? err.message : String(err)}`));
}

/** Immediately cancels any running tour effect so real reminders always win. */
function cancelTour() {
  if (!tour) return;
  tourCue(tour, "skipped");
  tour = null;
  tourOverlay.destroy();
}

/** Draws one frame of the active tour effect. Returns false when finished or interrupted. */
function drawTour(now: number, onScreen = true): boolean {
  if (!tour || nudge || warning || rest) return false;
  const reduced = prefersReducedMotion();
  let ms = 0;
  if (onScreen) {
    tour.frames += 1;
    if (tour.startedAt === null && (tour.frames >= FRAMES_BEFORE_PLAYING || now - tour.triggeredAt >= 500)) {
      tour.startedAt = now;
      tourCue(tour, "started");
    }
    ms = tour.startedAt === null ? 0 : now - tour.startedAt;
  }
  const frame = tourEffectFrame(tour.effect, ms, tour.platform, reduced);
  if (frame.done) {
    log.info(`tour ${tour.effect} finished (${tour.frames} frames)`);
    tourCue(tour, "skipped");
    tour = null;
    return false;
  }
  if (!tourOverlay.render(frame.u, 20 + ms / 1000)) {
    tourCue(tour, "skipped");
    tour = null;
    return false;
  }
  // Drawn closed: the settings window may swap its page now. A frame that came too late to
  // leave it time (no animation frames for a while) says so instead, and the tour fades in.
  if (onScreen && tour.effect === "intro" && tour.cue !== "closed" && tour.cue !== "skipped" && ms >= TOUR_LID.closedMs) {
    const inTime = ms <= TOUR_LID.openMs - TOUR_LID.cueMarginMs;
    if (!inTime && !tour.lateLogged) {
      tour.lateLogged = true;
      log.warn(`tour intro: the lids' closed frame came ${Math.round(ms - TOUR_LID.closedMs)} ms late`);
    }
    tourCue(tour, inTime ? "closed" : "skipped");
  }
  return true;
}

/** Shows the window and draws until nothing is playing; then hides it. */
async function play() {
  if (running) return;
  running = true;
  try {
    if (pendingInfo) {
      const pending = pendingInfo;
      pendingInfo = null;
      await pending;
    }
    info ??= await api.surfaceInfo().catch((err) => {
      log.warn(`surface info for the light: ${errorMessage(err)}`);
      return null;
    });
    if (!info) {
      log.warn("no surface info for this window; skipping the reminder light");
      nudge = warning = rest = null;
      cancelTour();
      return;
    }
    // Not awaited: a nudge plays from its first frames. Until it is read, the last choice holds.
    void api
      .getSettings()
      .then((settings) => (powerSaving = settings.powerSaving))
      .catch((err) => log.warn(`settings for the light: ${errorMessage(err)}`));
    while (nudge || warning || rest || tour) {
      if (nudge || warning || rest) {
        cancelTour();
        drawnAt = 0;
        document.body.classList.toggle("no-webgl", !prepare());
        draw(Date.now(), false);
        try {
          await api.showSurface(false);
        } catch (err) {
          log.warn(`showing the light overlay: ${errorMessage(err)}`);
        }
        try {
          await animate((now) => draw(now), undefined, waker);
        } catch (err) {
          // Whatever went wrong drawing it, the reminder is over: the window must not stay up.
          log.error(`drawing a reminder failed: ${err instanceof Error ? err.message : String(err)}`);
          nudge = warning = rest = null;
          resetReminderVisuals();
        } finally {
          try {
            await api.hideSurface();
          } catch (err) {
            log.warn(`hiding the light overlay: ${errorMessage(err)}`);
          }
          layer.sleep();
        }
      } else if (tour) {
        if (!info.primary || prefersReducedMotion()) {
          tourCue(tour, "skipped");
          tour = null;
          continue;
        }
        let ready = false;
        try {
          ready = tourOverlay.prepare();
        } catch (err) {
          log.error(`tour overlay shader: ${err instanceof Error ? err.message : String(err)}`);
        }
        if (!ready) {
          tourCue(tour, "skipped");
          tour = null;
          continue;
        }
        resetReminderVisuals();
        drawTour(Date.now(), false);
        try {
          await api.showSurface(false);
        } catch (err) {
          log.warn(`showing the tour overlay: ${errorMessage(err)}`);
        }
        try {
          await animate((now) => drawTour(now));
        } catch (err) {
          log.error(`drawing tour effect failed: ${err instanceof Error ? err.message : String(err)}`);
          tourCue(tour, "skipped");
          tour = null;
        } finally {
          tourOverlay.destroy();
          try {
            await api.hideSurface();
          } catch (err) {
            log.warn(`hiding the tour overlay: ${errorMessage(err)}`);
          }
        }
      }
    }
  } finally {
    running = false;
  }
}

function startWarning(next: Omit<Warning, "ended">) {
  if (warning?.startedAt === next.startedAt) return;
  cancelTour();
  warning = { ...next, ended: null };
  // Which monitor has the pill is decided for each warning: the primary one, unless a fullscreen
  // app keeps the warning off it.
  const refresh = api
    .surfaceInfo()
    .then((fresh) => {
      if (!fresh) return;
      const changed = info?.lead !== fresh.lead || info?.primary !== fresh.primary;
      info = fresh;
      if (changed) waker.wake();
    })
    .catch(() => {});
  pendingInfo = refresh;
  // A nudge that is playing goes on in the warning's colours.
  if (running) prepare();
  void play();
}

function startRest(next: Pick<Rest, "kind" | "startedAt" | "endsAt">) {
  if (rest?.startedAt === next.startedAt && rest.leavingAt === null) return;
  cancelTour();
  rest = { kind: next.kind, startedAt: next.startedAt, endsAt: next.endsAt, leavingAt: null, frames: 0 };
  // The break takes the overlay over: a nudge, or the last of a withdrawn warning's light, goes.
  nudge = warning = null;
  if (running) prepare();
  void play();
}

/** The break ended, or was skipped or snoozed. No chime: a minimal break may be playing over a film. */
function endRest() {
  if (rest && rest.leavingAt === null) rest.leavingAt = Date.now();
}

async function init() {
  const bootstrap = { sawWarning: false, sawBreak: false };
  // Listen first, then ask: this window may be created when a warning or a minimal break has
  // already started.
  await onBlinkEvent((event) => {
    // The scheduler sends no nudge during a break; one that came anyway would play when it ends.
    if (event.type === "blinkNudge" && !rest) {
      cancelTour();
      const { startedAt, durationMs, minimal } = event;
      nudge = { startedAt, durationMs, minimal, shownAt: null, frames: 0, lastFrameAt: 0, longestGapMs: 0 };
      void play();
    }
    if (event.type === "warningStarted") {
      bootstrap.sawWarning = true;
      startWarning(event);
    }
    if (event.type === "warningEnded") {
      bootstrap.sawWarning = true;
      if (warning && !warning.ended) {
        warning.ended = { at: Date.now(), breakFollows: event.outcome === "started" };
      }
    }
    if (event.type === "breakStarted") {
      bootstrap.sawBreak = true;
      if (event.minimal) startRest(event);
    }
    if (event.type === "breakEnded") {
      bootstrap.sawBreak = true;
      endRest();
    }
    waker.wake();
  });
  await onTourEffect((payload) => {
    const next: TourPlay = {
      effect: payload.effect,
      platform: payload.platform,
      triggeredAt: Date.now(),
      startedAt: null,
      frames: 0,
      cue: null,
      lateLogged: false,
    };
    // Real reminders always take precedence over tour effects.
    if (rest || warning || nudge || prefersReducedMotion()) {
      void (async () => {
        info ??= await api.surfaceInfo().catch(() => null);
        tourCue(next, "skipped");
      })();
      return;
    }
    // One replacing another that is playing starts over; the cues are the new one's.
    tour = next;
    void play();
  });
  await onPing(() => void api.surfaceAlive().catch(() => {}));
  try {
    const phase = await api.currentPhase();
    if (phase?.phase === "warning" && !bootstrap.sawWarning) startWarning(phase);
    if (phase?.phase === "break" && phase.minimal && !bootstrap.sawBreak) startRest(phase);
  } catch (err) {
    // Still listening for what comes next, so say so below all the same.
    log.error(`could not ask what is running: ${err instanceof Error ? err.message : String(err)}`);
  }
  // Loaded and listening: a nudge that waited for this window plays now.
  await api.surfaceAlive();
  // The window is built a little before the reminder it is for (`surfaces::keep_light`): get the
  // shader ready now, so that reminder's first frames don't wait for it to compile, then shrink
  // the backing buffer until it actually shows.
  if (!running) {
    prepare();
    layer.sleep();
  }
}

void init().catch((err) => log.error(`nudge page init failed: ${errorMessage(err)}`));
