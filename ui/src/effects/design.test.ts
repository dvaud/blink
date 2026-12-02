import { describe, expect, it } from "vitest";
import { ROLES, TOKENS, cssVariables, rgb } from "./design";

describe("design tokens", () => {
  it("converts hex colours for the shader", () => {
    expect(rgb("#ffffff")).toEqual([1, 1, 1]);
    expect(rgb(TOKENS.night)).toEqual([7 / 255, 13 / 255, 34 / 255]);
  });

  it("the long break rotates the three lights instead of adding colours", () => {
    const lights = (roles: (typeof ROLES)["short"]) => Object.values(roles).sort();
    expect(lights(ROLES.long)).toEqual(lights(ROLES.short));
    expect(ROLES.long.lead).not.toBe(ROLES.short.lead);
  });

  it("gives the text layer the colours of the reminder's roles", () => {
    const eye = cssVariables(ROLES.short);
    expect(eye["--night"]).toBe(TOKENS.night);
    expect(eye["--glass"]).toBe("rgb(7 13 34 / 0.9)");
    expect(eye["--lead"]).toBe("rgb(45 229 181)"); // teal
    expect(eye["--lead-glow"]).toBe("rgb(45 229 181 / 0.34)");
    expect(cssVariables(ROLES.long)["--lead"]).toBe("rgb(124 92 246)"); // violet
    // The line of light is a little brighter than the lights themselves.
    expect(eye["--lead-hi"]).toBe("rgb(91 235 197)");
  });
});
