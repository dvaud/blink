// What the onboarding's small screen shows at each moment: the three reminders played one after
// another (blink nudge, eye break, long break, and around again), from the same frame functions
// the real windows use (effects/frames.ts), so the preview can't drift from the reminders. Each
// pass is the desktop alone for a moment, the reminder from its first frame to its last, and the
// desktop alone again. Everything in a pass runs at its real pace; what is shortened is only how
// much of it there is, so the eye break's closed screen is on within about 6 s of landing on the
// page and a whole round takes under 25 s:
// - the warning before a full break is the one-second warning the app plays when the warning is
//   set to its shortest (it is 10 s by default);
// - a break is not played to its end: it leaves after a few seconds, as it does when it is
//   skipped (the long break once its cloth has arrived and settled, with its first glints running);
// - the minimal eye break, whose hairline runs out with the time, is a break of `MINI_LINE_MS`.
// With reduced motion nothing plays: the preview is one still picture of the reminder chosen.

import { TIME } from "../effects/design";
import {
  BREAK_OUT_MS,
  breakFrame,
  breakOutMs,
  miniBreakFrame,
  miniNudgeFrame,
  nudgeFrame,
  pillFrame,
  warningFrame,
  type Frame,
  type PillFrame,
} from "../effects/frames";
import { OFF } from "../effects/material";
import { formatDuration, type BreakKind } from "../lib/api";

export type PreviewKind = "nudge" | BreakKind;
export type PreviewStyle = "full" | "minimal";

/** The break screen's text column. */
export interface PreviewColumn {
  opacity: number;
  /** How far the column has drifted upward as it leaves (0..1; 0 under reduced motion). */
  drift: number;
  /** The countdown, as the break screen writes it. */
  count: string;
  /** The share of the break that is left: the length of the line of light. */
  left: number;
}

export interface PreviewMoment {
  /** The light. */
  frame: Frame;
  /** The warning pill, while it is on screen. */
  pill: PillFrame | null;
  /** The break's text, while the break screen is up. */
  column: PreviewColumn | null;
}

/** The order the reminders play in, and around again. */
export const SEQUENCE: readonly PreviewKind[] = ["nudge", "short", "long"];

/** The breaks' lengths, from the settings: where their countdowns start. */
export type PreviewLengths = Record<BreakKind, number>;

/** The desktop alone: before the reminder, and after it. */
const BEFORE_MS = 250;
const AFTER_MS = 250;
/**
 * The warning before a full break: the shortest one the app plays (the setting is in whole
 * seconds, from 1). Its pill slides in, counts its one second, and the lid closes.
 */
export const WARNING_MS = 1000;
/**
 * How long a break stays before it leaves: the eye break long enough to see its count and its line
 * of light run, the long break for its whole arrival (the aurora turning into silk, the count
 * coming in) and a moment of the settled cloth.
 */
const SHOWN_MS: Record<BreakKind, number> = {
  short: 5000,
  long: TIME.longIn.settled + 1700,
};
/**
 * The minimal eye break is its hairline running out, so it is played to the end, in this time:
 * with no count on screen, nothing says how long it took.
 */
const MINI_LINE_MS = 8000;
/** With reduced motion a break is one still picture: the break this long after it started. */
const STILL_MS = 1000;

const NOTHING: Frame = { u: OFF, fade: 0, still: true };
const EMPTY: PreviewMoment = { frame: NOTHING, pill: null, column: null };

const shown = (kind: BreakKind, lengthMs: number) => Math.min(SHOWN_MS[kind], lengthMs);

/** How long one pass of a reminder takes. `lengthMs`: the break's length, from the settings. */
export function previewPassMs(kind: PreviewKind, style: PreviewStyle, lengthMs: number): number {
  let reminder: number;
  if (kind === "nudge") reminder = TIME.nudge.total;
  else if (style === "minimal") reminder = kind === "short" ? MINI_LINE_MS : shown(kind, lengthMs) + BREAK_OUT_MS;
  else reminder = WARNING_MS + shown(kind, lengthMs) + breakOutMs(kind);
  return BEFORE_MS + reminder + AFTER_MS;
}

const passOf = (kind: PreviewKind, style: PreviewStyle, lengths: PreviewLengths) =>
  previewPassMs(kind, style, kind === "nudge" ? 0 : lengths[kind]);

/** How long a whole round of the three reminders takes. */
export function previewCycleMs(style: PreviewStyle, lengths: PreviewLengths): number {
  return SEQUENCE.reduce((sum, kind) => sum + passOf(kind, style, lengths), 0);
}

/** The reminder that plays after `kind`. */
export function nextInSequence(kind: PreviewKind): PreviewKind {
  return SEQUENCE[(SEQUENCE.indexOf(kind) + 1) % SEQUENCE.length];
}

/** Where the preview is in its sequence. */
export interface PreviewPlace {
  kind: PreviewKind;
  /** How far into this reminder's pass. */
  ms: number;
  /** How many passes came before this one since the sequence started: each starts afresh. */
  pass: number;
}

/**
 * Where the preview is `ms` after it started playing `from` from its start, the reminders then
 * following one another in `SEQUENCE` order.
 */
export function sequenceAt(from: PreviewKind, style: PreviewStyle, ms: number, lengths: PreviewLengths): PreviewPlace {
  const first = SEQUENCE.indexOf(from);
  const cycle = previewCycleMs(style, lengths);
  const t = Math.max(0, ms);
  let left = t % cycle;
  const rounds = Math.floor(t / cycle);
  for (let i = 0; i < SEQUENCE.length; i++) {
    const kind = SEQUENCE[(first + i) % SEQUENCE.length];
    const pass = passOf(kind, style, lengths);
    if (left < pass || i === SEQUENCE.length - 1) return { kind, ms: Math.min(left, pass - 1), pass: rounds * SEQUENCE.length + i };
    left -= pass;
  }
  return { kind: from, ms: 0, pass: 0 }; // unreachable: the loop returns on its last reminder
}

/**
 * The preview `ms` into a pass of a reminder. With `reduced` (the OS's "reduce motion") it is one
 * still picture of the reminder, whatever `ms` is.
 */
export function previewAt(kind: PreviewKind, style: PreviewStyle, ms: number, lengthMs: number, reduced: boolean): PreviewMoment {
  const minimal = style === "minimal";
  if (kind === "nudge") {
    const frame = minimal ? miniNudgeFrame : nudgeFrame;
    const t = reduced ? TIME.nudge.total / 2 : ms - BEFORE_MS;
    return t < 0 || t >= TIME.nudge.total ? EMPTY : { ...EMPTY, frame: frame(t, TIME.nudge.total, reduced) };
  }

  if (reduced) {
    const times = { ms: STILL_MS, lengthMs, leavingMs: null };
    if (minimal) return { ...EMPTY, frame: miniBreakFrame(times, kind, true) };
    const frame = breakFrame(times, kind, true);
    return { frame, pill: null, column: { opacity: frame.text, drift: 0, count: formatDuration(lengthMs), left: 1 } };
  }

  const t = ms - BEFORE_MS;
  if (t < 0) return EMPTY;
  const stay = shown(kind, lengthMs);
  if (minimal) {
    // An eye break's hairline has run out at the end of its time: nothing is left to take away.
    if (kind === "short") return t >= MINI_LINE_MS ? EMPTY : { ...EMPTY, frame: miniBreakFrame({ ms: t, lengthMs: MINI_LINE_MS, leavingMs: null }, kind, false) };
    const frame = miniBreakFrame({ ms: t, lengthMs, leavingMs: t >= stay ? t - stay : null }, kind, false);
    return frame.done ? EMPTY : { ...EMPTY, frame };
  }

  // The warning, then the break. In the app the warning's light is drawn by another window, under
  // the break's; here one canvas draws both.
  const warning = { ms: t, lengthMs: WARNING_MS, endedMs: t >= WARNING_MS ? WARNING_MS : null, breakFollows: true };
  const light = warningFrame(warning, kind, false);
  const pill = pillFrame(warning, false);
  const b = t - WARNING_MS;
  if (b < 0) return { frame: light, pill, column: null };
  const frame = breakFrame({ ms: b, lengthMs, leavingMs: b >= stay ? b - stay : null, lead: { ms: WARNING_MS, lengthMs: WARNING_MS } }, kind, false);
  if (frame.done) return EMPTY;
  return {
    // The two windows' shares of the long break's early aurora add up, as their pictures do.
    frame: { ...frame, u: { ...frame.u, edge: light.u.edge, leak: light.u.leak, pre: frame.u.pre + light.u.pre } },
    pill: pill.done ? null : pill,
    column: { opacity: frame.text, drift: frame.textDrift, count: formatDuration(lengthMs - b), left: frame.left },
  };
}
