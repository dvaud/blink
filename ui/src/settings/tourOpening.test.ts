import { describe, expect, it } from "vitest";
import { TOUR_LID } from "../effects/tourOverlay";
import { OPENING, openingFallbackReason, openingRecheckMs, openingReveal, type OpeningSignals } from "./tourOpening";

const asked = (patch: Partial<OpeningSignals> = {}): OpeningSignals => ({
  requestedAt: 1000,
  startedAt: null,
  closedAt: null,
  skipped: false,
  reduced: false,
  ...patch,
});

describe("openingReveal", () => {
  it("keeps what is shown until the lids say they are closed, then swaps at once", () => {
    const s = asked({ startedAt: 1300 });
    expect(openingReveal(s, 1300)).toBe("wait");
    expect(openingReveal(s, 1300 + TOUR_LID.closedMs - 1)).toBe("wait");
    // The cue arrives a little after the lids met (its trip through the shell).
    expect(openingReveal({ ...s, closedAt: 1300 + TOUR_LID.closedMs + 30 }, 1300 + TOUR_LID.closedMs + 30)).toBe("underLid");
  });

  it("swaps on a closed cue even when the started cue was lost", () => {
    expect(openingReveal(asked({ closedAt: 2200 }), 2200)).toBe("underLid");
  });

  it("fades at once under reduced motion or when the effect was skipped", () => {
    expect(openingReveal(asked({ reduced: true }), 1000)).toBe("fade");
    expect(openingReveal(asked({ skipped: true }), 1001)).toBe("fade");
    // Skipped after it started (a reminder took the overlay over): no waiting for the lids.
    expect(openingReveal(asked({ startedAt: 1200, skipped: true }), 1300)).toBe("fade");
  });

  it("fades when the effect never starts", () => {
    expect(openingReveal(asked(), 1000 + OPENING.startPatienceMs - 1)).toBe("wait");
    expect(openingReveal(asked(), 1000 + OPENING.startPatienceMs)).toBe("fade");
  });

  it("fades when the lids started but never said they closed", () => {
    const s = asked({ startedAt: 1400 });
    const due = 1400 + TOUR_LID.closedMs + OPENING.closePatienceMs;
    expect(openingReveal(s, due - 1)).toBe("wait");
    expect(openingReveal(s, due)).toBe("fade");
  });

  it("fades when the closed cue comes so late that the lids may be parting", () => {
    const s = asked({ startedAt: 1000 });
    expect(openingReveal({ ...s, closedAt: 1000 + TOUR_LID.openMs - TOUR_LID.cueMarginMs }, 2400)).toBe("underLid");
    expect(openingReveal({ ...s, closedAt: 1000 + TOUR_LID.openMs }, 2500)).toBe("fade");
  });

  it("never waits longer than the start patience plus one effect's closing", () => {
    // Worst case: started just before the start patience ran out.
    const s = asked({ startedAt: 1000 + OPENING.startPatienceMs - 1 });
    const end = s.startedAt! + TOUR_LID.closedMs + OPENING.closePatienceMs;
    expect(openingReveal(s, end)).toBe("fade");
    expect(end - s.requestedAt).toBeLessThan(5000);
  });
});

describe("openingRecheckMs", () => {
  it("says when the decision falls due without a cue", () => {
    expect(openingRecheckMs(asked(), 1000)).toBe(OPENING.startPatienceMs);
    const started = asked({ startedAt: 1200 });
    expect(openingRecheckMs(started, 1200)).toBe(TOUR_LID.closedMs + OPENING.closePatienceMs);
    // Re-checking at the due time decides.
    const now = 1200 + openingRecheckMs(started, 1200);
    expect(openingReveal(started, now)).toBe("fade");
  });
});

describe("openingFallbackReason", () => {
  it("names why the tour faded in", () => {
    expect(openingFallbackReason(asked({ reduced: true }))).toMatch(/reduced motion/);
    expect(openingFallbackReason(asked({ skipped: true }))).toMatch(/skipped/);
    expect(openingFallbackReason(asked())).toMatch(/did not start/);
    expect(openingFallbackReason(asked({ startedAt: 1 }))).toMatch(/closed/);
  });
});
