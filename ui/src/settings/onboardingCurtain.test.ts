import { describe, expect, it } from "vitest";
import { LID } from "../effects/design";
import { BLINK_TRANSITION_MS, CURTAIN_TIME, HERO_BLINK, curtainFrame, heroBlinkDip, heroLightFrame } from "./onboardingCurtain";

describe("curtainFrame", () => {
  it("opens from a full night-sky lid down to clear", () => {
    const start = curtainFrame("opening", 0, false);
    expect(start.done).toBe(false);
    expect(start.frame.u.lid).toBeCloseTo(LID.closed, 3);
    expect(start.frame.u.deep).toBe(1);

    const mid = curtainFrame("opening", CURTAIN_TIME.open / 2, false);
    expect(mid.done).toBe(false);
    expect(mid.frame.u.lid).toBeGreaterThan(0);
    expect(mid.frame.u.lid).toBeLessThan(LID.closed);

    const end = curtainFrame("opening", CURTAIN_TIME.open, false);
    expect(end.done).toBe(true);
    expect(end.frame.fade).toBe(0);
  });

  it("rests closed for a beat before lifting over Settings", () => {
    for (const ms of [0, CURTAIN_TIME.settle / 2, CURTAIN_TIME.settle]) {
      const held = curtainFrame("reveal", ms, false);
      expect(held.done, `at ${ms} ms`).toBe(false);
      expect(held.frame.u.lid, `at ${ms} ms`).toBeCloseTo(LID.closed, 3);
      expect(held.frame.u.deep, `at ${ms} ms`).toBe(1);
    }
    const mid = curtainFrame("reveal", CURTAIN_TIME.settle + CURTAIN_TIME.open / 2, false);
    expect(mid.frame.u.lid).toBeGreaterThan(0);
    expect(mid.frame.u.lid).toBeLessThan(LID.closed);
    expect(curtainFrame("reveal", CURTAIN_TIME.settle + CURTAIN_TIME.open, false).done).toBe(true);
  });

  it("closes smoothly to full night sky", () => {
    const start = curtainFrame("closing", 0, false);
    expect(start.done).toBe(false);
    expect(start.frame.u.lid).toBeLessThan(0.2);

    const mid = curtainFrame("closing", CURTAIN_TIME.close / 2, false);
    expect(mid.frame.u.lower).toBeGreaterThan(0.1);

    const end = curtainFrame("closing", CURTAIN_TIME.close, false);
    expect(end.done).toBe(true);
    expect(end.pastApex).toBe(true);
    expect(end.frame.u.lid).toBeCloseTo(LID.closed, 3);
    expect(end.frame.u.deep).toBe(1);
  });

  it("bridges Act I -> Act II with close, hold at apex, and lift back open", () => {
    const closing = curtainFrame("blink", CURTAIN_TIME.close / 2, false);
    expect(closing.pastApex).toBe(false);
    expect(closing.done).toBe(false);

    const apex = curtainFrame("blink", CURTAIN_TIME.close + 10, false);
    expect(apex.pastApex).toBe(true);
    expect(apex.done).toBe(false);
    expect(apex.frame.u.lid).toBeCloseTo(LID.closed, 3);
    expect(apex.frame.u.deep).toBe(1);

    const lifting = curtainFrame("blink", CURTAIN_TIME.close + CURTAIN_TIME.hold + CURTAIN_TIME.open / 2, false);
    expect(lifting.pastApex).toBe(true);
    expect(lifting.done).toBe(false);
    expect(lifting.frame.u.lid).toBeGreaterThan(0);
    expect(lifting.frame.u.lid).toBeLessThan(LID.closed);

    const finished = curtainFrame("blink", BLINK_TRANSITION_MS, false);
    expect(finished.pastApex).toBe(true);
    expect(finished.done).toBe(true);
  });

  it("completes immediately under reduced motion", () => {
    for (const mode of ["opening", "closing", "blink"] as const) {
      const state = curtainFrame(mode, 0, true);
      expect(state.done).toBe(true);
      expect(state.pastApex).toBe(true);
      expect(state.frame.still).toBe(true);
    }
  });
});

describe("heroLightFrame", () => {
  it("dips translucent lids during a blink and stays translucent (deep = 0)", () => {
    const resting = heroLightFrame(0, null, 0, false);
    const peak = heroLightFrame(0, HERO_BLINK.close + HERO_BLINK.dwell / 2, 0, false);
    expect(heroBlinkDip(HERO_BLINK.close + HERO_BLINK.dwell / 2)).toBeCloseTo(1, 3);
    expect(peak.u.lid).toBeGreaterThan(resting.u.lid + 0.12);
    expect(peak.u.lower).toBeGreaterThan(resting.u.lower + 0.07);
    expect(peak.u.deep).toBe(0);
  });

  it("swells edges subtly on hover", () => {
    const calm = heroLightFrame(500, null, 0, false);
    const hovered = heroLightFrame(500, null, 1, false);
    expect(hovered.u.edge).toBeGreaterThan(calm.u.edge);
  });

  it("returns a still frame under reduced motion", () => {
    const still = heroLightFrame(1234, 400, 1, true);
    expect(still.still).toBe(true);
    expect(still.u.deep).toBe(0);
  });
});
