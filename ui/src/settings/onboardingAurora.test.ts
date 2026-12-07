import { describe, expect, it } from "vitest";
import { FIRST_PAGE_LIGHT, SKY_LIGHT, auroraLevels } from "./onboardingAurora";

describe("auroraLevels", () => {
  it("gives page 1 a steady, low band: the horizontal shape, under the buttons", () => {
    const page1 = auroraLevels(0, 0);
    expect(page1.shape).toBe(0);
    expect(page1.strength).toBe(FIRST_PAGE_LIGHT.strength);
    expect(page1.gas).toBe(FIRST_PAGE_LIGHT.gas);
    // Nothing above the ceiling, which lies below the hero's button group (it ends at about 0.65).
    expect(page1.ceiling).toBeGreaterThanOrEqual(0.66);
  });

  it("does not depend on time: the light drifts, it never grows", () => {
    // Its only inputs are the page and the style; nothing in it counts time.
    expect(auroraLevels.length).toBe(2);
    expect(auroraLevels(0, 0)).toEqual(auroraLevels(0, 0));
  });

  it("keeps page 1 calm: weaker than a full band, and no brighter in the minimal style", () => {
    expect(FIRST_PAGE_LIGHT.strength).toBeLessThan(0.75);
    expect(auroraLevels(0, 1)).toEqual(auroraLevels(0, 0));
  });

  it("rises into the faint diagonal sky on pages 2 to 4, with no ceiling", () => {
    const sky = auroraLevels(1, 0);
    expect(sky.shape).toBe(1);
    expect(sky.strength).toBe(SKY_LIGHT.strength);
    expect(sky.gas).toBe(SKY_LIGHT.gas);
    expect(sky.ceiling + FIRST_PAGE_LIGHT.ceilingSoft).toBeLessThan(0);
    expect(auroraLevels(1, 1).strength).toBeCloseTo(SKY_LIGHT.minimalStrength);
  });

  it("moves between the two smoothly while the page changes", () => {
    let last = auroraLevels(0, 0);
    for (let i = 1; i <= 20; i++) {
      const next = auroraLevels(i / 20, 0);
      expect(next.shape).toBeGreaterThan(last.shape);
      expect(next.ceiling).toBeLessThan(last.ceiling);
      last = next;
    }
  });
});
