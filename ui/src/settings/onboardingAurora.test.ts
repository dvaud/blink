import { describe, expect, it } from "vitest";
import { AWAKENING_TIMING, awakeningParams, organicCreep } from "./onboardingAurora";

describe("organicCreep", () => {
  it("starts at 0, ends at 1, and clamps out-of-range inputs", () => {
    expect(organicCreep(-0.5)).toBe(0);
    expect(organicCreep(0)).toBe(0);
    expect(organicCreep(1)).toBe(1);
    expect(organicCreep(1.5)).toBe(1);
  });

  it("is monotonically non-decreasing across 0..1", () => {
    let prev = 0;
    for (let i = 1; i <= 1000; i++) {
      const next = organicCreep(i / 1000);
      expect(next).toBeGreaterThanOrEqual(prev);
      expect(next).toBeLessThanOrEqual(1);
      prev = next;
    }
  });

  it("is non-linear with a slow hesitant start and warm organic swell", () => {
    // Hesitant departure near t = 0
    expect(organicCreep(0.05)).toBeLessThan(0.05);
    // Swells ahead of linear through the middle
    expect(organicCreep(0.5)).toBeGreaterThan(0.6);
    // Ultra-long soft landing near the top
    expect(organicCreep(0.8)).toBeGreaterThan(0.95);
  });
});

describe("awakeningParams", () => {
  it("waits for the brief intro lead-in before sweeping the silk veil downward", () => {
    for (const ms of [0, 150, AWAKENING_TIMING.veilDelayMs]) {
      const frame = awakeningParams(ms, false);
      expect(frame.curtainP, `at ${ms}ms`).toBe(0);
      expect(frame.curtainA, `at ${ms}ms`).toBe(0);
      expect(frame.auroraA, `at ${ms}ms`).toBe(0);
    }
  });

  it("keeps auroraA strictly 0 while the silk curtain falls (no early double-band pop-in)", () => {
    for (const ms of [0, 320, 600, 1100, AWAKENING_TIMING.handoffStartMs]) {
      const frame = awakeningParams(ms, false);
      expect(frame.auroraA, `at ${ms}ms`).toBe(0);
    }
    // Falling silk curtain is active mid-sweep and reaches near bottom lip right at handoff
    const mid = awakeningParams(AWAKENING_TIMING.veilDelayMs + 650, false);
    expect(mid.curtainA).toBeGreaterThan(0.8);
    expect(mid.curtainP).toBeGreaterThan(0.3);
    expect(mid.curtainP).toBeLessThan(0.7);

    const handoffStart = awakeningParams(AWAKENING_TIMING.handoffStartMs, false);
    expect(handoffStart.curtainP).toBeGreaterThan(0.95);
    expect(handoffStart.auroraA).toBe(0);
  });

  it("hands off seamlessly from falling veil to horizontal 60%-liquid pool during 1440..1700ms", () => {
    const midHandoff = awakeningParams(
      (AWAKENING_TIMING.handoffStartMs + AWAKENING_TIMING.handoffEndMs) / 2,
      false,
    );
    expect(midHandoff.curtainA).toBeGreaterThan(0.2);
    expect(midHandoff.auroraA).toBeCloseTo(0.5, 2);
    expect(midHandoff.shape).toBe(0);
    expect(midHandoff.gas).toBeCloseTo(0.4, 5);

    const landed = awakeningParams(AWAKENING_TIMING.handoffEndMs, false);
    expect(landed.curtainA).toBe(0);
    expect(landed.auroraA).toBe(1);
    expect(landed.shape).toBe(0);
    expect(landed.gas).toBeCloseTo(0.4, 5);
  });

  it("creeps organically over 10 full seconds from shape 0 -> 1 and gas 0.40 -> 0.60", () => {
    expect(AWAKENING_TIMING.meltDurationMs).toBe(10_000);

    const beforeMelt = awakeningParams(AWAKENING_TIMING.meltStartMs, false);
    expect(beforeMelt.shape).toBe(0);
    expect(beforeMelt.gas).toBeCloseTo(0.4, 5);

    const midMelt = awakeningParams(AWAKENING_TIMING.meltStartMs + 5000, false);
    expect(midMelt.shape).toBeCloseTo(organicCreep(0.5), 5);
    expect(midMelt.gas).toBeGreaterThan(0.5);
    expect(midMelt.gas).toBeLessThan(0.6);

    const settled = awakeningParams(AWAKENING_TIMING.meltStartMs + AWAKENING_TIMING.meltDurationMs, false);
    expect(settled.curtainA).toBe(0);
    expect(settled.auroraA).toBe(1);
    expect(settled.shape).toBe(1);
    expect(settled.gas).toBeCloseTo(0.6, 5);

    const later = awakeningParams(AWAKENING_TIMING.meltStartMs + AWAKENING_TIMING.meltDurationMs + 5000, false);
    expect(later.shape).toBe(1);
    expect(later.gas).toBeCloseTo(0.6, 5);
  });

  it("defaults to the usual lead-in, for a tour that fades in", () => {
    for (const ms of [0, 500, 1500, 4000, 13_000]) {
      expect(awakeningParams(ms, false, AWAKENING_TIMING.veilDelayMs)).toEqual(awakeningParams(ms, false));
    }
  });

  it("drops the veil at once when revealed under the closed lids, the whole sequence moving with it", () => {
    const lead = AWAKENING_TIMING.veilDelayMs;
    for (const ms of [0, 100, 650, 1200, 1400, 5000, 12_000]) {
      expect(awakeningParams(ms, false, 0), `at ${ms}ms`).toEqual(awakeningParams(ms + lead, false));
    }
    // It starts falling straight away, and the pool lands that much earlier.
    expect(awakeningParams(200, false, 0).curtainA).toBeGreaterThan(0.5);
    expect(awakeningParams(200, false).curtainA).toBe(0);
    expect(awakeningParams(AWAKENING_TIMING.handoffEndMs - lead, false, 0).auroraA).toBe(1);
  });

  it("is settled at once under reduced motion, whatever the delay", () => {
    expect(awakeningParams(0, true, 0)).toEqual(awakeningParams(0, true));
    expect(awakeningParams(0, true, 0).shape).toBe(1);
  });

  it("immediately returns the settled diagonal logo aurora under reduced motion", () => {
    for (const ms of [0, 500, 1200, 5000, 20_000]) {
      const frame = awakeningParams(ms, true);
      expect(frame.curtainA).toBe(0);
      expect(frame.auroraA).toBe(1);
      expect(frame.shape).toBe(1);
      expect(frame.gas).toBeCloseTo(0.6, 5);
    }
  });
});
