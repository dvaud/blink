import { describe, expect, it } from "vitest";
import { stepped } from "./stepping";

describe("stepped", () => {
  it("moves by one step from a number on a step", () => {
    expect(stepped(20, 1, 1, 1)).toBe(21);
    expect(stepped(20, 1, -1, 1)).toBe(19);
    expect(stepped(60, 5, 1, 5)).toBe(65);
    expect(stepped(60, 5, -1, 5)).toBe(55);
  });

  it("goes to the next whole step from a number between two", () => {
    expect(stepped(7, 5, 1, 5)).toBe(10);
    expect(stepped(7, 5, -1, 5)).toBe(5);
    expect(stepped(2.5, 1, 1, 1)).toBe(3);
    expect(stepped(2.5, 1, -1, 1)).toBe(2);
  });

  it("stops at the lowest number going down", () => {
    expect(stepped(5, 5, -1, 5)).toBe(5);
    expect(stepped(1, 1, -1, 1)).toBe(1);
    expect(stepped(5, 5, -1, 0)).toBe(0);
    expect(stepped(0, 5, -1, 0)).toBe(0);
  });

  it("leaves a number typed below the lowest one alone going down, and steps up from it", () => {
    expect(stepped(0.5, 1, -1, 1)).toBe(0.5);
    expect(stepped(0.5, 1, 1, 1)).toBe(1);
  });

  it("takes a number a rounding error away from a step as on it", () => {
    expect(stepped(0.1 + 0.2, 0.1, 1, 0)).toBe(0.4);
    expect(stepped(0.3, 0.1, -1, 0)).toBe(0.2);
  });
});
