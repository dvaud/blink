// When the welcome tour's first page may appear. The desktop closes its eyes and opens them on the
// tour: the settings window keeps what it shows (Settings on a replay, the tour's plain night on
// the first run) until the light overlay says its lids are closed (`TourCue` "closed"), and swaps
// under them. Whenever that can't happen (no overlay answered, a reminder took the overlay over,
// reduced motion, a cue that comes too late or never) the tour simply fades in, and nothing waits
// for ever. Pure, so the timing is tested (`tourOpening.test.ts`).

import { TOUR_LID } from "../effects/tourOverlay";

export const OPENING = {
  /**
   * How long to wait for the effect's first frame. The shell waits up to 1.5 s for an overlay
   * that is still loading (`TOUR_OVERLAY_WAIT`), and says `skipped` when it gives up; this covers
   * a cue that is lost on the way.
   */
  startPatienceMs: 2500,
  /** How late after its due time the `closed` cue may still come. */
  closePatienceMs: 400,
  /** The plain fade the tour appears with when it doesn't appear under the lids. */
  fadeMs: 220,
} as const;

/** What the settings window has heard, in its own clock (`performance.now()`). */
export interface OpeningSignals {
  /** When the tour asked for the effect. */
  requestedAt: number;
  /** When `started` came: the effect's first frame was on screen. */
  startedAt: number | null;
  /** When `closed` came: the lids are closed over the desktop. */
  closedAt: number | null;
  /** `skipped` came: the lids won't close. */
  skipped: boolean;
  /** The OS asks for reduced motion: no lids are played. */
  reduced: boolean;
}

/** `wait`: keep what is shown; `underLid`: swap now, at once; `fade`: show the tour with a plain fade. */
export type OpeningReveal = "wait" | "underLid" | "fade";

/** When the `closed` cue is due, at the latest, and still early enough to swap under the lids. */
function closeDeadline(s: OpeningSignals): number {
  return s.startedAt === null ? s.requestedAt + OPENING.startPatienceMs : s.startedAt + TOUR_LID.closedMs + OPENING.closePatienceMs;
}

export function openingReveal(s: OpeningSignals, now: number): OpeningReveal {
  if (s.reduced || s.skipped) return "fade";
  if (s.closedAt !== null) {
    // A cue that took so long that the lids may be parting already: they'd open on the old page.
    const late = s.startedAt !== null && s.closedAt - s.startedAt > TOUR_LID.openMs - TOUR_LID.cueMarginMs;
    return late ? "fade" : "underLid";
  }
  return now >= closeDeadline(s) ? "fade" : "wait";
}

/** How long until `openingReveal` can change without a cue (`wait` only). */
export function openingRecheckMs(s: OpeningSignals, now: number): number {
  return Math.max(0, closeDeadline(s) - now);
}

/** Why the tour fell back to a fade, for Blink.log. */
export function openingFallbackReason(s: OpeningSignals): string {
  if (s.reduced) return "reduced motion";
  if (s.skipped) return "the desktop effect was skipped";
  if (s.closedAt !== null) return "the lids' cue came too late";
  if (s.startedAt === null) return "the desktop effect did not start in time";
  return "the lids did not say they were closed in time";
}
