// What each reminder looks like at a given moment: pure functions from elapsed time to the
// material's inputs and the state of the text layer. The pages feed them shared timestamps, so
// the windows on every monitor show the same frame. The choreography is the one in
// design/reminders.html; the timings are in design.ts.

import type { BreakKind } from "../lib/api";
import { LID, MINI, NUDGE_STRENGTH, SILK, TIME } from "./design";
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

/**
 * The blink nudge, `ms` after it starts: light comes up slowly on the screen edges, and the lid
 * dips like a blink while the lower lid rises to meet it. No word: the light alone is the cue. The whole image stays at `NUDGE_STRENGTH`. At the designed length it blinks
 * once. A shorter nudge plays faster; in a longer one the edge light holds and the lid blinks
 * again, as often as fits.
 */
export function nudgeFrame(ms: number, durationMs: number, reduced: boolean): Frame {
  const N = TIME.nudge;
  const R = TIME.reduced;
  const speed = Math.min(1, durationMs / N.total);
  if (reduced) {
    const fade = segment(ms, 0, R.fadeIn * speed) * (1 - segment(ms, durationMs - R.fadeOut * speed, durationMs));
    return { u: { ...OFF, edge: 1, lid: LID.blink, lower: LID.lower }, fade: fade * NUDGE_STRENGTH, still: true };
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
  return { u: { ...OFF, edge, lid: LID.blink * lid, lower: LID.lower * lid }, fade: NUDGE_STRENGTH, still: false };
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
 * How much of a long break's aurora its warning shows `ms` into a countdown of `lengthMs`: the
 * curtains come up very faintly from soon after the pill, and reach `SILK.lead` of their light as
 * the break starts. The break's own glow carries on from wherever this had got to.
 */
export function silkLead(ms: number, lengthMs: number): number {
  const from = Math.min(TIME.warning.auroraFrom, lengthMs / 4);
  return SILK.lead * easeInOutCubic(segment(ms, from, Math.max(from + 1, lengthMs)));
}

/**
 * The warning's light, drawn under the pill on every monitor: light leaks from behind the pill
 * and grows as the countdown runs, and in the last seconds the screen edges light up. When the
 * break starts, both fade under the lid as it closes; otherwise they leave with the pill.
 * Before a long break the break's aurora is there too, faintly (`silkLead`): the same curtains
 * the break will draw, in the same places, so the break's window can take them over.
 */
export function warningFrame(w: WarningTimes, kind: BreakKind, reduced: boolean): WarningFrame {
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
  let pre = kind === "long" ? silkLead(at, length) : 0;
  let done = false;
  if (ended && w.breakFollows) {
    edge *= 1 - segment(since, I.edgeOut[0], I.edgeOut[1]);
    leak *= 1 - segment(since, 0, I.leakOut);
    // The break's window brings the same light up as this one lets it go (`breakFrame`).
    pre *= 1 - segment(since, 0, TIME.longIn.handover);
    done = since >= I.edgeOut[1];
  } else if (ended) {
    const left = 1 - segment(since, 0, W.pillOut);
    edge *= left;
    leak *= left;
    pre *= left;
    done = since >= W.pillOut;
  }
  // The aurora as it is before the break has begun (`age` 0). Its sway counts from the moment the
  // break is due, so a break that starts on time arrives as it does without a warning.
  const aurora = pre > 0 ? { lid: LID.closed, deep: 1, silk: 1, pre, sway: (w.ms - length) / 1000 } : null;
  return { u: { ...OFF, edge, leak, ...aurora }, fade: 1, still: false, done };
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
  /**
   * The warning this break came out of, if any: how long it had run when the break started
   * (`ms`; less than `lengthMs` after "Start now"). A long break's aurora carries on from what
   * that warning showed of it.
   */
  lead?: { ms: number; lengthMs: number } | null;
}

export interface BreakFrame extends Frame {
  /** Opacity of the text column. */
  text: number;
  /** How far the text column has drifted upward as it leaves (0..1; 0 under reduced motion). */
  textDrift: number;
  /** The share of the break that is left: the length of the line of light. */
  left: number;
  /** The break has left the screen. */
  done: boolean;
}

/** The long break's breath `ms` into a break: how far it has swelled (0..1) before it settles again. */
function breathAt(ms: number): number {
  const B = TIME.breath;
  const beat = Math.max(0, ms - TIME.breakIn.ring) % (B.in + B.out);
  return beat < B.in
    ? 0.5 - 0.5 * Math.cos((Math.PI * beat) / B.in)
    : 0.5 + 0.5 * Math.cos((Math.PI * (beat - B.in)) / B.out);
}

/** How long a minimal break takes to leave the screen: the hairline brightens, then fades out. */
export const BREAK_OUT_MS = TIME.breakOut.brighten + TIME.breakOut.lift;
/** How long the eye break's shimmer outro takes to leave the screen. */
export const SHORT_OUT_MS = Math.max(TIME.shortOut.night[1], TIME.shortOut.lights[1]);
/** How long the long break's aurora-exhale outro takes to leave the screen. */
export const LONG_OUT_MS = Math.max(TIME.longOut.night[1], TIME.longOut.lights[1]);

/** How long a full break of `kind` takes to leave the screen. */
export function breakOutMs(kind: BreakKind): number {
  return kind === "short" ? SHORT_OUT_MS : LONG_OUT_MS;
}

/** With reduced motion the long break's cloth is a still picture: the cloth this many seconds in, long settled. */
const STILL_SILK_AGE = 40;

/**
 * How long a break's screen is still the user's after it starts: its light is on the screen, but
 * keys and clicks go to their work, so a thought can be finished. Only the long break's slow
 * arrival leaves that room; it ends when the count comes in.
 */
export function breakOpenMs(kind: BreakKind, reduced: boolean): number {
  return kind === "long" && !reduced ? TIME.longIn.text[0] : 0;
}

/**
 * How much of the screen a break's night has taken (0..1), for a page that can't draw the light
 * and shows a plain night sky instead: the lid as it closes, or the long break's cloth as it
 * comes to cover the desktop.
 */
export function nightCover(u: MaterialInputs): number {
  const lid = Math.min(1, u.lid);
  if (u.silk > 0) return lid * easeInOutSine(segment(u.age * 1000, 900 * SILK.fade, 3600 * SILK.fade)) * (1 - u.clear);
  return lid * (1 - u.clear);
}

/**
 * Once a full break screen is calm (the eye break's lid has closed, the long break's silk has
 * settled), its light only drifts: it is drawn this often, every other frame at 60 Hz. This is
 * the slowest pace at which the drift, the glints and the line still move smoothly; the user saw
 * 15 and 10 fps there as stutter (1.4.1).
 */
export const CALM_BREAK_FRAME_MS = 30;

/**
 * With `Settings::powerSaving`, the light is drawn at most this often while it moves: about
 * 30 fps, which divides both 60 Hz and 120 Hz evenly.
 */
export const SAVING_FRAME_MS = 32;

/**
 * True while a glint runs along the settled silk's crests (about 10 s of every
 * `SILK.glintEvery`): with power saving, the calm long break is drawn more often then.
 */
export function silkGlintActive(ageSec: number): boolean {
  const firstGlint = 1.3 * SILK.fade + 1.7 * SILK.turn;
  if (ageSec < firstGlint) return false;
  return (ageSec - firstGlint) % SILK.glintEvery <= 10;
}

/** What decides how often a break screen is drawn, besides its kind and age. */
export interface BreakCadence {
  /** The break is leaving (its outro plays). */
  leaving: boolean;
  /** `prefers-reduced-motion`. */
  reduced: boolean;
  /** `Settings::powerSaving`. */
  saving: boolean;
}

/**
 * How far apart a full break screen's frames are drawn, in ms; 0 is every display frame.
 * Whatever moves by itself — the lid closing, the aurora turning into silk, the text coming in,
 * the outro — is drawn on every frame: capped at 30 fps, the eye break's fade-in visibly
 * stepped. Calm, `CALM_BREAK_FRAME_MS`. Power saving trades that smoothness for less work:
 * `SAVING_FRAME_MS` while it moves, then 15 fps for the eye break and 10 fps for the long break
 * (20 fps during a glint). Under reduced motion only the count and the line change once the
 * text is in, and a few frames a second do.
 */
export function breakFrameIntervalMs(kind: BreakKind, ms: number, { leaving, reduced, saving }: BreakCadence): number {
  const moving = saving ? SAVING_FRAME_MS : 0;
  if (leaving) return moving;
  if (reduced) return ms < TIME.reduced.textIn[1] ? moving : 250;
  const calmAfter = kind === "short" ? TIME.breakIn.calm : TIME.longIn.settled;
  if (ms <= calmAfter) return moving;
  if (!saving) return CALM_BREAK_FRAME_MS;
  if (kind === "short") return 66;
  return silkGlintActive(ms / 1000) ? 50 : 100;
}

/**
 * How long `animate` should rest before asking for the next frame, given the target `intervalMs`
 * (0: every frame) and how long ago the last frame was drawn. Returns `null` when it is time to
 * draw now.
 */
export function restForCadence(intervalMs: number, sinceDrawMs: number): number | null {
  if (sinceDrawMs < 0) return null;
  if (sinceDrawMs < intervalMs - 5) {
    return Math.max(1, intervalMs - sinceDrawMs - 4);
  }
  return null;
}

/** A break: the lid closes into a night sky (eye break) or an aurora turns into a sheet of dark
 * silk (`SILK`, long break), the text appears, and at the end both leave by the same verb — the
 * dark surface lets go (`clear`) while the aurora shimmers and dissolves (`dissipate`), and the
 * text eases out with a slight upward drift.
 */
export function breakFrame(b: BreakTimes, kind: BreakKind, reduced: boolean): BreakFrame {
  const I = TIME.breakIn;
  const R = TIME.reduced;
  const ms = Math.max(0, b.ms);
  const out = Math.max(0, b.leavingMs ?? 0);
  const leaving = b.leavingMs !== null;
  const left = 1 - clamp01(ms / Math.max(1, b.lengthMs));
  const long = kind === "long";
  if (reduced) {
    const gone = 1 - segment(out, 0, R.fadeOut);
    return {
      // The long break's cloth as it lies once it has settled.
      u: { ...OFF, lid: LID.closed, deep: 1, silk: long ? 1 : 0, age: long ? STILL_SILK_AGE : 0, breath: 0.5 },
      fade: segment(ms, 0, R.fadeIn) * gone,
      still: true,
      text: segment(ms, R.textIn[0], R.textIn[1]) * gone,
      textDrift: 0,
      left,
      done: leaving && out >= R.fadeOut,
    };
  }
  const text = long ? TIME.longIn.text : I.text;
  const breath = breathAt(ms);
  // What the warning showed of the aurora comes over from its window as that lets it go.
  const lead = long && b.lead ? b.lead : null;
  const pre = lead ? silkLead(lead.ms, lead.lengthMs) * segment(ms, 0, TIME.longIn.handover) : 0;
  // The curtains sway on the warning's clock, as its window drew them: counted from the moment
  // the break was due, which is now unless it was started early.
  const sway = lead ? (lead.ms - lead.lengthMs) / 1000 : 0;
  if (leaving) {
    const O = long ? TIME.longOut : TIME.shortOut;
    const total = long ? LONG_OUT_MS : SHORT_OUT_MS;
    const done = out >= total;
    const textOut = easeOutCubic(segment(out, 0, O.textOut));
    // Once the outro has finished, hand back an empty frame so the canvas clears cleanly.
    const u = done
      ? OFF
      : {
          ...OFF,
          lid: LID.closed * (long ? 1 : easeInOutCubic(segment(ms, 0, I.lid))),
          deep: long ? 1 : segment(ms, I.sky[0], I.sky[1]),
          silk: long ? 1 : 0,
          age: long ? ms / 1000 : 0,
          pre,
          sway,
          breath: long ? breath : 0,
          clear: easeInOutSine(segment(out, O.night[0], O.night[1])),
          dissipate: easeInOutSine(segment(out, O.lights[0], O.lights[1])),
        };
    return {
      u,
      fade: 1,
      still: false,
      text: segment(ms, text[0], text[1]) * (1 - textOut),
      textDrift: textOut,
      left,
      done,
    };
  }
  return {
    u: {
      ...OFF,
      // The long break's cloth arrives by itself: its lid is closed from the first frame.
      lid: LID.closed * (long ? 1 : easeInOutCubic(segment(ms, 0, I.lid))),
      deep: long ? 1 : segment(ms, I.sky[0], I.sky[1]),
      silk: long ? 1 : 0,
      age: long ? ms / 1000 : 0,
      pre,
      sway,
      breath,
    },
    fade: 1,
    still: false,
    text: segment(ms, text[0], text[1]),
    textDrift: 0,
    left,
    done: false,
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
 * the time, until the last of it goes at the top centre. A long break is the ring: the hairline
 * swells and settles slowly, and brightens for a beat before it goes.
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
  const breath = breathAt(ms);
  const lift = segment(out, 0, O.brighten) * (1 - segment(out, O.dimFrom, BREAK_OUT_MS));
  const strength = (MINI.strength + (1 - MINI.strength) * lift) * (1 - MINI.settle * (1 - breath));
  return { u: { ...OFF, hair: 1, breath, lift }, fade: strength * here, still: true, done: leaving && out >= BREAK_OUT_MS };
}
