// What each reminder looks like at a given moment: pure functions from elapsed time to the
// material's inputs and the state of the text layer. The pages feed them shared timestamps, so
// the windows on every monitor show the same frame. The choreography is the one in
// design/reminders.html; the timings are in design.ts.

import type { BreakKind } from "../lib/api";
import { LID, MINI, NUDGE_STRENGTH, TIME } from "./design";
import { OFF, type MaterialInputs } from "./material";
import { clamp01, easeInOutCubic, easeInOutSine, easeOutCubic, segment } from "./timeline";

/** One frame of the material. */
export interface Frame {
  u: MaterialInputs;
  /** Opacity of the whole canvas. With reduced motion the light is a still image that fades. */
  fade: number;
  /** Nothing drifts: the frame is drawn at a fixed time, and again only when `u` changes. */
  still: boolean;
}

export interface NudgeFrame extends Frame {
  /** Opacity of the word "Blink". */
  label: number;
}

/**
 * The blink nudge, `ms` after it starts: light comes up slowly on the screen edges, and the lid
 * dips like a blink while the lower lid rises to meet it. The whole image stays at `NUDGE_STRENGTH`. At the designed length it blinks
 * once. A shorter nudge plays faster; in a longer one the edge light holds and the lid blinks
 * again, as often as fits.
 */
export function nudgeFrame(ms: number, durationMs: number, reduced: boolean): NudgeFrame {
  const N = TIME.nudge;
  const R = TIME.reduced;
  const speed = Math.min(1, durationMs / N.total);
  if (reduced) {
    const fade = segment(ms, 0, R.fadeIn * speed) * (1 - segment(ms, durationMs - R.fadeOut * speed, durationMs));
    return { u: { ...OFF, edge: 1, lid: LID.blink, lower: LID.lower }, fade: fade * NUDGE_STRENGTH, still: true, label: fade };
  }
  const close = N.lidClose * speed;
  const dwell = N.lidDwell * speed;
  const blink = close + dwell + N.lidOpen * speed;
  const first = N.lidStart * speed;
  // The time for blinks: the whole nudge but its start and the end the design leaves after one.
  const room = durationMs - (N.total - N.lidClose - N.lidDwell - N.lidOpen) * speed;
  const count = Math.max(1, Math.floor(room / blink + 1e-6));
  const every = room / count;
  const index = Math.min(count - 1, Math.max(0, Math.floor((ms - first) / every)));
  const start = first + index * every;
  const lid =
    easeInOutSine(segment(ms, start, start + close)) *
    (1 - easeInOutSine(segment(ms, start + close + dwell, start + blink)));
  const edge =
    easeInOutCubic(segment(ms, 0, N.edgeIn * speed)) *
    (1 - easeInOutCubic(segment(ms, durationMs - N.edgeOut * speed, durationMs)));
  // The word fades in as the lid first comes down, and out as it opens for the last time.
  const closed = first + close;
  const lastOpens = first + (count - 1) * every + close + dwell;
  const label =
    easeInOutSine(segment(ms, closed - N.wordIn * speed, closed)) *
    (1 - easeInOutSine(segment(ms, lastOpens, lastOpens + N.wordOut * speed)));
  return { u: { ...OFF, edge, lid: LID.blink * lid, lower: LID.lower * lid }, fade: NUDGE_STRENGTH, still: false, label };
}

/** Where a warning is in time. */
export interface WarningTimes {
  /** Since the warning started. */
  ms: number;
  /** How long the warning runs if nothing ends it early. */
  lengthMs: number;
  /** When it ended, counted from its start; `null` while it runs. */
  endedMs: number | null;
  /** It ended because its break starts (and not because it was skipped, snoozed or withdrawn). */
  breakFollows: boolean;
}

const split = (w: WarningTimes) => ({
  /** The moment the warning shows: it freezes where it ended. */
  at: Math.max(0, w.endedMs === null ? w.ms : Math.min(w.ms, w.endedMs)),
  /** How long ago it ended. */
  since: w.endedMs === null ? 0 : Math.max(0, w.ms - w.endedMs),
  length: Math.max(1, w.lengthMs),
});

export interface WarningFrame extends Frame {
  /** The light has gone: nothing more to draw. */
  done: boolean;
}

/**
 * The warning's light, drawn under the pill on every monitor: light leaks from behind the pill
 * and grows as the countdown runs, and in the last seconds the screen edges light up. When the
 * break starts, both fade under the lid as it closes; otherwise they leave with the pill.
 */
export function warningFrame(w: WarningTimes, reduced: boolean): WarningFrame {
  const W = TIME.warning;
  const I = TIME.breakIn;
  const R = TIME.reduced;
  const { at, since, length } = split(w);
  const ended = w.endedMs !== null;
  if (reduced) {
    const fade = segment(at, 0, R.fadeIn) * (1 - segment(since, 0, R.fadeOut));
    return { u: { ...OFF, leak: 0.6 }, fade, still: true, done: ended && since >= R.fadeOut };
  }
  const pillIn = easeOutCubic(segment(at, 0, W.pillIn));
  let leak = (0.22 + 0.78 * clamp01(at / length)) * pillIn;
  let edge = 0.9 * easeInOutCubic(segment(at, Math.max(0, length - W.edgesSwellLast), length));
  let done = false;
  if (ended && w.breakFollows) {
    edge *= 1 - segment(since, I.edgeOut[0], I.edgeOut[1]);
    leak *= 1 - segment(since, 0, I.leakOut);
    done = since >= I.edgeOut[1];
  } else if (ended) {
    const left = 1 - segment(since, 0, W.pillOut);
    edge *= left;
    leak *= left;
    done = since >= W.pillOut;
  }
  return { u: { ...OFF, edge, leak }, fade: 1, still: false, done };
}

export interface PillFrame {
  opacity: number;
  /** How far the pill still is from its place: 1 = just above it, 0 = there. */
  slide: number;
  /** The share of the warning that is left: the length of the line of light. */
  remaining: number;
  /** The seconds shown. Never 0: the pill keeps its last count as it fades. */
  secs: number;
  done: boolean;
}

/** The warning pill: it slides in, counts down, and fades when the warning ends. */
export function pillFrame(w: WarningTimes, reduced: boolean): PillFrame {
  const W = TIME.warning;
  const { at, since, length } = split(w);
  const left = 1 - segment(since, 0, W.pillOut);
  const appear = reduced ? segment(at, 0, TIME.reduced.fadeIn) : easeOutCubic(segment(at, 0, W.pillIn));
  return {
    opacity: appear * left,
    slide: reduced ? 0 : 1 - appear,
    remaining: 1 - clamp01(at / length),
    secs: Math.max(1, Math.ceil((length - at) / 1000)),
    done: w.endedMs !== null && since >= W.pillOut,
  };
}

/** Where a break is in time. */
export interface BreakTimes {
  /** Since the break started. */
  ms: number;
  lengthMs: number;
  /** Since the break began to leave (it ended, or was skipped or snoozed); `null` while it runs. */
  leavingMs: number | null;
}

export interface BreakFrame extends Frame {
  /** Opacity of the text column. */
  text: number;
  /** The share of the break that is left: the length of the line of light. */
  left: number;
  /** Long break: the ring is swelling (breathe in) rather than settling (breathe out). */
  inhale: boolean;
  /** The break has left the screen. */
  done: boolean;
}

/** The breath `ms` into a break: how full it is (0..1), and whether it is being drawn in. */
function breathAt(ms: number): { inhale: boolean; breath: number } {
  const B = TIME.breath;
  const beat = Math.max(0, ms - TIME.breakIn.ring) % (B.in + B.out);
  const inhale = beat < B.in;
  const breath = inhale
    ? 0.5 - 0.5 * Math.cos((Math.PI * beat) / B.in)
    : 0.5 + 0.5 * Math.cos((Math.PI * (beat - B.in)) / B.out);
  return { inhale, breath };
}

/** How long a break takes to leave the screen: the sky brightens, then the lid lifts. */
export const BREAK_OUT_MS = TIME.breakOut.brighten + TIME.breakOut.lift;

/**
 * A break: the lid closes into a night sky, the text appears, and at the end the sky brightens
 * for a beat and the lid lifts. The long break adds drifting blooms and a ring that swells and
 * settles at breathing pace.
 */
export function breakFrame(b: BreakTimes, kind: BreakKind, reduced: boolean): BreakFrame {
  const I = TIME.breakIn;
  const O = TIME.breakOut;
  const R = TIME.reduced;
  const ms = Math.max(0, b.ms);
  const out = Math.max(0, b.leavingMs ?? 0);
  const leaving = b.leavingMs !== null;
  const left = 1 - clamp01(ms / Math.max(1, b.lengthMs));
  const long = kind === "long";
  if (reduced) {
    const gone = 1 - segment(out, 0, R.fadeOut);
    return {
      u: { ...OFF, lid: LID.closed, deep: 1, bloom: long ? 1 : 0, breath: 0.5 },
      fade: segment(ms, 0, R.fadeIn) * gone,
      still: true,
      text: segment(ms, R.textIn[0], R.textIn[1]) * gone,
      left,
      inhale: true,
      done: leaving && out >= R.fadeOut,
    };
  }
  const { inhale, breath } = breathAt(ms);
  return {
    u: {
      ...OFF,
      lid: LID.closed * easeInOutCubic(segment(ms, 0, I.lid)) * (1 - easeInOutCubic(segment(out, O.brighten, BREAK_OUT_MS))),
      deep: segment(ms, I.sky[0], I.sky[1]),
      bloom: long ? easeInOutCubic(segment(ms, I.ring, I.ring + I.bloom)) * (1 - segment(out, 0, O.bloomOut)) : 0,
      breath,
      lift: segment(out, 0, O.brighten) * (1 - segment(out, O.dimFrom, BREAK_OUT_MS)),
    },
    fade: 1,
    still: false,
    text: segment(ms, I.text[0], I.text[1]) * (1 - segment(out, 0, O.textOut)),
    left,
    inhale,
    done: leaving && out >= BREAK_OUT_MS,
  };
}

// ── the minimal reminders ──────────────────────────────────────────────────────────────────────
// A hairline of the edge light on the screen edges (`hair`) and nothing else: no word, no pill, no
// count. Each reminder does one thing with it, so they can't be mistaken for each other: its lids
// dip (nudge), it runs out with the time (eye break), it breathes (long break). Nothing drifts in
// a hairline, so every frame is a still: it is drawn again only as its inputs change.

/**
 * The minimal blink nudge, `ms` after it starts: the hairline comes up slowly on the screen
 * edges, its lids dip once and open again, and it goes as slowly. A shorter nudge plays faster;
 * in a longer one the hairline holds and the lids dip again, as often as fits.
 */
export function miniNudgeFrame(ms: number, durationMs: number, reduced: boolean): Frame {
  const M = TIME.mini;
  const R = TIME.reduced;
  const speed = Math.min(1, durationMs / TIME.nudge.total);
  if (reduced) {
    const fade = segment(ms, 0, R.fadeIn * speed) * (1 - segment(ms, durationMs - R.fadeOut * speed, durationMs));
    return { u: { ...OFF, hair: 1, squint: 1 }, fade: fade * MINI.strength, still: true };
  }
  const close = M.lidClose * speed;
  const dwell = M.lidDwell * speed;
  const dip = close + dwell + M.lidOpen * speed;
  // The designed nudge is one dip with a moment before and after it; a longer one has more dips.
  const margin = ((TIME.nudge.total - M.lidClose - M.lidDwell - M.lidOpen) / 2) * speed;
  const room = durationMs - 2 * margin;
  const count = Math.max(1, Math.floor(room / dip + 1e-6));
  const every = room / count;
  const index = Math.min(count - 1, Math.max(0, Math.floor((ms - margin) / every)));
  const start = margin + index * every + (every - dip) / 2;
  const squint =
    easeInOutSine(segment(ms, start, start + close)) *
    (1 - easeInOutSine(segment(ms, start + close + dwell, start + dip)));
  const rim =
    easeInOutSine(segment(ms, 0, M.in * speed)) *
    (1 - easeInOutSine(segment(ms, durationMs - M.out * speed, durationMs)));
  return { u: { ...OFF, hair: 1, squint }, fade: MINI.strength * rim, still: true };
}

export interface MiniBreakFrame extends Frame {
  /** The break has left the screen. */
  done: boolean;
}

/**
 * A minimal break. An eye break is the line of light and nothing else: the hairline runs out with
 * the time, until the last of it goes at the top centre. A long break is the ring to breathe
 * with: the hairline swells and settles, and brightens for a beat before it goes.
 */
export function miniBreakFrame(b: BreakTimes, kind: BreakKind, reduced: boolean): MiniBreakFrame {
  const O = TIME.breakOut;
  const M = TIME.mini;
  const R = TIME.reduced;
  const ms = Math.max(0, b.ms);
  const out = Math.max(0, b.leavingMs ?? 0);
  const leaving = b.leavingMs !== null;
  const long = kind === "long";
  if (reduced) {
    const fade = segment(ms, 0, R.fadeIn) * (1 - segment(out, 0, R.fadeOut));
    return {
      u: { ...OFF, hair: 1, breath: long ? 0.5 : 0 },
      fade: fade * MINI.strength,
      still: true,
      done: leaving && out >= R.fadeOut,
    };
  }
  const here = easeInOutSine(segment(ms, 0, M.in)) * (1 - easeInOutCubic(segment(out, long ? O.brighten : 0, BREAK_OUT_MS)));
  if (!long) {
    const spent = clamp01(ms / Math.max(1, b.lengthMs));
    // Run out, there is nothing left to take off the screen.
    return { u: { ...OFF, hair: 1, spent }, fade: MINI.strength * here, still: true, done: leaving && (spent >= 1 || out >= BREAK_OUT_MS) };
  }
  const { breath } = breathAt(ms);
  const lift = segment(out, 0, O.brighten) * (1 - segment(out, O.dimFrom, BREAK_OUT_MS));
  const strength = (MINI.strength + (1 - MINI.strength) * lift) * (1 - MINI.settle * (1 - breath));
  return { u: { ...OFF, hair: 1, breath, lift }, fade: strength * here, still: true, done: leaving && out >= BREAK_OUT_MS };
}
