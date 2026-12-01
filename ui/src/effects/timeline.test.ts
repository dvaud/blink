import { describe, expect, it } from "vitest";
import { blinkKeyframes, clamp01, easeInOutCubic, easeOutCubic, segment, stillFrame } from "./timeline";

describe("easing", () => {
  it("starts at 0, ends at 1 and clamps outside", () => {
    for (const ease of [clamp01, easeOutCubic, easeInOutCubic]) {
      expect(ease(0)).toBe(0);
      expect(ease(1)).toBe(1);
      expect(ease(-2)).toBe(0);
      expect(ease(3)).toBe(1);
    }
    expect(easeInOutCubic(0.5)).toBeCloseTo(0.5);
  });

  it("maps a time window onto 0..1", () => {
    expect(segment(1500, 1000, 2000)).toBe(0.5);
    expect(segment(500, 1000, 2000)).toBe(0);
    expect(segment(2500, 1000, 2000)).toBe(1);
  });
});

describe("blinkKeyframes", () => {
  it("grows, holds while the label shows, and recedes to nothing", () => {
    expect(blinkKeyframes(0)).toEqual({ progress: 0, label: 0 });
    const hold = blinkKeyframes(0.55);
    expect(hold.progress).toBe(1);
    expect(hold.label).toBe(1);
    expect(blinkKeyframes(1)).toEqual({ progress: 0, label: 0 });
  });

  it("is quiet before the start and after the end", () => {
    expect(blinkKeyframes(-0.5).progress).toBe(0);
    expect(blinkKeyframes(1.5).progress).toBe(0);
  });
});

describe("stillFrame (reduced motion)", () => {
  it("draws nothing at 0 and the full frame otherwise, faded by progress", () => {
    expect(stillFrame(0)).toEqual({ drawn: 0, opacity: 0 });
    expect(stillFrame(-0.2)).toEqual({ drawn: 0, opacity: 0 });
    expect(stillFrame(0.25)).toEqual({ drawn: 1, opacity: 0.25 });
    expect(stillFrame(1)).toEqual({ drawn: 1, opacity: 1 });
    expect(stillFrame(1.4)).toEqual({ drawn: 1, opacity: 1 });
  });
});
