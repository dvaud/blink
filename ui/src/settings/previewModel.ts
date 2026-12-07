// What the onboarding's small screen shows at each moment: a reminder played in a loop, from the
// same frame functions the real windows use (effects/frames.ts), so the preview can't drift from
// the reminders. A loop is the desktop alone, the reminder from its first frame to its last, and
// the desktop alone again. Everything runs at its real pace. A break is not played to its end:
// it leaves after a few seconds, as it does when it is skipped.

import { TIME } from "../effects/design";
import {
  BREAK_OUT_MS,
  breakFrame,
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
  /** The countdown, as the break screen writes it. */
  count: string;
  /** The share of the break that is left: the length of the line of light. */
  left: number;
  /** The long break's cue under the buttons; `null` for an eye break. */
  cue: string | null;
}

export interface PreviewMoment {
  /** The light. */
  frame: Frame;
  /** The warning pill, while it is on screen. */
  pill: PillFrame | null;
  /** The break's text, while the break screen is up. */
  column: PreviewColumn | null;
}

/** The desktop alone: before the reminder, and after it. */
const BEFORE_MS = 600;
const AFTER_MS = 1400;
/** The warning before a break: its last seconds (it is longer in the app, and settable). */
const WARNING_MS = 3000;
/**
 * How long a break stays before it leaves: the eye break long enough to see its line of light
 * run, the long break for the ring's arrival and one whole breath.
 */
const SHOWN_MS: Record<BreakKind, number> = {
  short: 8000,
  long: TIME.breakIn.ring + TIME.breath.in + TIME.breath.out,
};
/**
 * The minimal eye break is its hairline running out, so it is played to the end, in this time:
 * with no count on screen, nothing says how long it took.
 */
const MINI_LINE_MS = 10_000;
/** With reduced motion a break is one still picture: the break this long after it started. */
const STILL_MS = 1000;

const NOTHING: Frame = { u: OFF, fade: 0, still: true };
const EMPTY: PreviewMoment = { frame: NOTHING, pill: null, column: null };

const shown = (kind: BreakKind, lengthMs: number) => Math.min(SHOWN_MS[kind], lengthMs);

/** How long one pass of the loop takes. `lengthMs`: the break's length, from the settings. */
export function previewLoopMs(kind: PreviewKind, style: PreviewStyle, lengthMs: number): number {
  let reminder: number;
  if (kind === "nudge") reminder = TIME.nudge.total;
  else if (style === "minimal") reminder = kind === "short" ? MINI_LINE_MS : shown(kind, lengthMs) + BREAK_OUT_MS;
  else reminder = WARNING_MS + shown(kind, lengthMs) + BREAK_OUT_MS;
  return BEFORE_MS + reminder + AFTER_MS;
}

/**
 * The preview `ms` into a pass of its loop. With `reduced` (the OS's "reduce motion") it is one
 * still picture of the reminder, whatever `ms` is.
 */
export function previewAt(kind: PreviewKind, style: PreviewStyle, ms: number, lengthMs: number, reduced: boolean): PreviewMoment {
  const minimal = style === "minimal";
  if (kind === "nudge") {
    const frame = minimal ? miniNudgeFrame : nudgeFrame;
    const t = reduced ? TIME.nudge.total / 2 : ms - BEFORE_MS;
    return t < 0 || t >= TIME.nudge.total ? EMPTY : { ...EMPTY, frame: frame(t, TIME.nudge.total, reduced) };
  }

  const cue = (inhale: boolean) => (kind === "short" ? null : reduced ? "Breathe slowly" : inhale ? "Breathe in" : "Breathe out");
  if (reduced) {
    const times = { ms: STILL_MS, lengthMs, leavingMs: null };
    if (minimal) return { ...EMPTY, frame: miniBreakFrame(times, kind, true) };
    const frame = breakFrame(times, kind, true);
    return { frame, pill: null, column: { opacity: frame.text, count: formatDuration(lengthMs), left: 1, cue: cue(true) } };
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
  const light = warningFrame(warning, false);
  const pill = pillFrame(warning, false);
  const b = t - WARNING_MS;
  if (b < 0) return { frame: light, pill, column: null };
  const frame = breakFrame({ ms: b, lengthMs, leavingMs: b >= stay ? b - stay : null }, kind, false);
  if (frame.done) return EMPTY;
  return {
    frame: { ...frame, u: { ...frame.u, edge: light.u.edge, leak: light.u.leak } },
    pill: pill.done ? null : pill,
    column: { opacity: frame.text, count: formatDuration(lengthMs - b), left: frame.left, cue: cue(frame.inhale) },
  };
}
