import { describe, expect, it } from "vitest";
import { quantize, styleWriter } from "./styleWriter";

/** A stand-in element that counts the writes to its inline style. */
function element() {
  const writes: [string, string][] = [];
  const style = { setProperty: (property: string, value: string) => void writes.push([property, value]) };
  return { el: { style } as unknown as ElementCSSInlineStyle, writes };
}

describe("styleWriter", () => {
  it("writes a style once until its value changes", () => {
    const { el, writes } = element();
    const set = styleWriter(el);
    set("opacity", "1");
    set("opacity", "1");
    set("--light", "1");
    set("opacity", "0.5");
    set("opacity", "0.5");
    expect(writes).toEqual([
      ["opacity", "1"],
      ["--light", "1"],
      ["opacity", "0.5"],
    ]);
  });

  it("keeps each element's values apart", () => {
    const a = element();
    const b = element();
    styleWriter(a.el)("opacity", "1");
    styleWriter(b.el)("opacity", "1");
    expect(a.writes).toHaveLength(1);
    expect(b.writes).toHaveLength(1);
  });
});

describe("quantize", () => {
  it("rounds to the nearest step and keeps the ends", () => {
    expect(quantize(0, 400)).toBe(0);
    expect(quantize(1, 400)).toBe(1);
    expect(quantize(0.50124, 400)).toBe(0.5);
    expect(quantize(0.50126, 400)).toBe(0.5025);
  });

  it("moves a line of a few hundred pixels at most a quarter pixel from where it should be", () => {
    const steps = 900 * 4;
    for (let i = 0; i <= 1000; i++) {
      const value = i / 1000;
      expect(Math.abs(quantize(value, steps) - value) * 900).toBeLessThanOrEqual(0.125 + 1e-9);
    }
  });

  it("leaves the value alone when the line's length is unknown", () => {
    expect(quantize(0.123, 0)).toBe(0.123);
    expect(quantize(0.123, Number.NaN)).toBe(0.123);
  });
});
