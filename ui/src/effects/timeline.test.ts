import { describe, expect, it } from "vitest";
import { clamp01, easeInOutCubic, easeInOutSine, easeOutCubic, easeOutQuart, segment } from "./timeline";

describe("easing", () => {
  it("starts at 0, ends at 1 and clamps outside", () => {
    for (const ease of [clamp01, easeOutCubic, easeOutQuart, easeInOutCubic, easeInOutSine]) {
      expect(ease(0)).toBe(0);
      expect(ease(1)).toBe(1);
      expect(ease(-2)).toBe(0);
      expect(ease(3)).toBe(1);
    }
    expect(easeInOutCubic(0.5)).toBeCloseTo(0.5);
    expect(easeInOutSine(0.5)).toBeCloseTo(0.5);
  });

  it("maps a time window onto 0..1", () => {
    expect(segment(1500, 1000, 2000)).toBe(0.5);
    expect(segment(500, 1000, 2000)).toBe(0);
    expect(segment(2500, 1000, 2000)).toBe(1);
  });
});
