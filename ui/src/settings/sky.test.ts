import { describe, expect, it } from "vitest";
import { SKY_LIGHTS, SKY_STEP_MS, skyOffset, skyTransform } from "./sky";

const light = SKY_LIGHTS[0];

describe("skyOffset", () => {
  it("starts at the light's first end and reaches the other after one period", () => {
    expect(skyOffset(light, 0)).toEqual([...light.from]);
    expect(skyOffset(light, light.periodS * 1000)).toEqual([...light.to]);
  });

  it("comes back the same way, so the drift goes there and back", () => {
    const period = light.periodS * 1000;
    expect(skyOffset(light, 2 * period)).toEqual([...light.from]);
    expect(skyOffset(light, period * 0.3)).toEqual(skyOffset(light, period * 1.7));
  });

  it("moves only in steps of about two seconds", () => {
    const step = (light.periodS * 1000) / light.steps;
    expect(skyOffset(light, step * 0.99)).toEqual([...light.from]);
    expect(skyOffset(light, step * 1.01)).not.toEqual([...light.from]);
    for (const each of SKY_LIGHTS) {
      expect(Math.abs((each.periodS * 1000) / each.steps - SKY_STEP_MS)).toBeLessThan(25);
    }
  });

  it("never leaves the range between its two ends", () => {
    for (const each of SKY_LIGHTS) {
      const [lowX, highX] = [Math.min(each.from[0], each.to[0]), Math.max(each.from[0], each.to[0])];
      for (let ms = 0; ms < each.periodS * 4000; ms += 977) {
        const [x] = skyOffset(each, ms);
        expect(x).toBeGreaterThanOrEqual(lowX);
        expect(x).toBeLessThanOrEqual(highX);
      }
    }
  });
});

describe("skyTransform", () => {
  it("writes a translate in percent of the light's size", () => {
    expect(skyTransform(light, 0)).toBe("translate(-5%, 5%)");
  });
});
