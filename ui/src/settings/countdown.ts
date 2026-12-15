// The overview's counts of time left ("Eye break in 12:34") tick on in the settings window
// between two reads of the overview, which come every few seconds.

import type { Status } from "../lib/bindings";

/**
 * How long until a count shown with `formatDuration`, which rounds up to whole seconds, shows
 * another value: at 4.5 s left it shows 0:05 and turns to 0:04 in 0.5 s. 0 once it has run out.
 */
export function untilNextSecond(leftMs: number): number {
  if (leftMs <= 0) return 0;
  return ((Math.ceil(leftMs) - 1) % 1000) + 1;
}

/** When the counts of an overview read at `at` run out, on this window's clock (`Date.now()`). */
export interface Deadlines {
  /** The next break: null while the count stands still. */
  nextBreak: number | null;
  /** The next blink nudge: null while it stands still. */
  nextBlink: number | null;
  /** The end of a timed pause. */
  pausedUntil: number | null;
  /** The end of the warning or break in progress. */
  current: number | null;
}

/** No count runs. */
export const NO_DEADLINES: Deadlines = { nextBreak: null, nextBlink: null, pausedUntil: null, current: null };

/**
 * The time left to a break or a nudge is active time: it runs down while the user works
 * (`working`), and also while a call or a fullscreen app holds the reminders (`busy`: the
 * scheduler counts on, down to 0, and holds what is due), and stands still while they are away.
 * A pause and the warning or break in progress end at a moment in time, which the status gives
 * as such.
 */
export function deadlines(status: Status, at: number): Deadlines {
  const runs = status.state === "working" || status.state === "busy";
  return {
    nextBreak: runs && status.nextBreak ? at + status.nextBreak.inMs : null,
    nextBlink: runs && status.nextBlinkInMs !== null ? at + status.nextBlinkInMs : null,
    pausedUntil: status.pausedUntil,
    current: status.current?.endsAt ?? null,
  };
}

/**
 * Two reads place the same deadline up to half a second apart, as the scheduler counts in ticks of
 * 500 ms: a count placed anew on every read would now and then step back a second. So a deadline
 * that moved by less than this keeps its earlier place.
 */
export const SETTLE_MS = 1000;

/**
 * The deadlines of a read at `now` (`next`), keeping each earlier one that is within `SETTLE_MS`
 * of it and still to come. One that has passed gives way, so a count that ran out here before the
 * scheduler's own runs again until the scheduler says what comes next.
 */
export function settle(previous: Deadlines, next: Deadlines, now: number): Deadlines {
  const keep = (before: number | null, after: number | null) =>
    before !== null && after !== null && before > now && Math.abs(after - before) < SETTLE_MS ? before : after;
  return {
    nextBreak: keep(previous.nextBreak, next.nextBreak),
    nextBlink: keep(previous.nextBlink, next.nextBlink),
    pausedUntil: keep(previous.pausedUntil, next.pausedUntil),
    current: keep(previous.current, next.current),
  };
}
