import { describe, expect, it } from "vitest";
import { nextLevel, zoomStep } from "./zoomSteps";

describe("nextLevel", () => {
  it("steps through the levels and stops at either end", () => {
    expect(nextLevel(1, "in")).toBe(1.1);
    expect(nextLevel(1.1, "out")).toBe(1);
    expect(nextLevel(1.6, "in")).toBe(1.6);
    expect(nextLevel(0.8, "out")).toBe(0.8);
  });

  it("goes back to 100% and starts from the nearest level when off the list", () => {
    expect(nextLevel(1.4, "reset")).toBe(1);
    expect(nextLevel(1.3, "in")).toBe(1.4);
  });
});

describe("zoomStep", () => {
  const key = (key: string, mods: { metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean } = {}) => ({ key, metaKey: false, ctrlKey: false, altKey: false, ...mods });

  it("reads ⌘ on a Mac and Ctrl elsewhere", () => {
    expect(zoomStep(key("=", { metaKey: true }), true)).toBe("in");
    expect(zoomStep(key("+", { metaKey: true }), true)).toBe("in");
    expect(zoomStep(key("-", { metaKey: true }), true)).toBe("out");
    expect(zoomStep(key("0", { metaKey: true }), true)).toBe("reset");
    expect(zoomStep(key("=", { ctrlKey: true }), true)).toBeNull();
    expect(zoomStep(key("=", { ctrlKey: true }), false)).toBe("in");
  });

  it("leaves other keys alone", () => {
    expect(zoomStep(key("="), true)).toBeNull();
    expect(zoomStep(key("=", { metaKey: true, altKey: true }), true)).toBeNull();
    expect(zoomStep(key("k", { metaKey: true }), true)).toBeNull();
  });
});
