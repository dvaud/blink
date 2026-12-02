import { describe, expect, it } from "vitest";
import { armsPath, eyePath } from "./chip";
import { MINI } from "./design";

/** The numbers in an SVG path. */
const numbers = (path: string) => path.match(/-?\d+(\.\d+)?/g)!.map(Number);

describe("eyePath", () => {
  /** The heights of the upper and the lower lid's control points, in the 32 x 18 box. */
  const lids = (closed: number) => {
    const n = numbers(eyePath(closed));
    return { upper: n[3], lower: n[7] };
  };

  it("runs from corner to corner and back, whatever the eye does", () => {
    for (const closed of [0, 0.3, 1]) {
      const n = numbers(eyePath(closed));
      expect(n.slice(0, 2)).toEqual([2, 9]);
      expect(n.slice(4, 6)).toEqual([30, 9]);
      expect(n.slice(8, 10)).toEqual([2, 9]);
    }
  });

  it("open, the upper lid arches up and the lower one down", () => {
    const { upper, lower } = lids(0);
    expect(upper).toBeLessThan(9);
    expect(lower).toBeGreaterThan(9);
  });

  it("shut, the lids meet in one curve below the corners", () => {
    const { upper, lower } = lids(1);
    expect(upper).toBeCloseTo(lower);
    expect(upper).toBeGreaterThan(9);
  });

  it("the upper lid does the closing: the opening only narrows", () => {
    let last = Infinity;
    for (let closed = 0; closed <= 1; closed += 0.1) {
      const { upper, lower } = lids(closed);
      expect(lower - upper).toBeLessThan(last);
      last = lower - upper;
    }
    expect(lids(0).lower - lids(1).lower).toBeLessThan(lids(1).upper - lids(0).upper);
  });
});

describe("armsPath", () => {
  const hands = (raised: number) => {
    const [leftX, leftY, shoulderX, shoulderY, rightX, rightY] = numbers(armsPath(raised));
    return { leftX, leftY, shoulderX, shoulderY, rightX, rightY };
  };

  it("hang below the shoulders between breaths and are raised above them at a full breath", () => {
    expect(MINI.arms.rest).toBeLessThan(0);
    expect(MINI.arms.up).toBeGreaterThan(0);
    expect(hands(0).leftY).toBeGreaterThan(hands(0).shoulderY);
    expect(hands(1).leftY).toBeLessThan(hands(1).shoulderY);
  });

  it("are the same on both sides and stay inside the figure's box", () => {
    for (const raised of [0, 0.25, 0.5, 0.75, 1]) {
      const h = hands(raised);
      expect(h.shoulderX).toBe(10);
      expect(h.leftY).toBe(h.rightY);
      expect(10 - h.leftX).toBeCloseTo(h.rightX - 10);
      expect(h.leftX).toBeGreaterThanOrEqual(0);
      expect(h.rightX).toBeLessThanOrEqual(20);
      expect(h.leftY).toBeGreaterThanOrEqual(0);
      expect(h.leftY).toBeLessThanOrEqual(18);
    }
  });
});
