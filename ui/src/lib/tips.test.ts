import { describe, expect, it } from "vitest";
import { TIPS, tipFor } from "./tips";

describe("tipFor", () => {
  it("gives every window of one break the same tip", () => {
    const startedAt = 1_764_600_000_123;
    expect(tipFor("short", startedAt)).toBe(tipFor("short", startedAt));
  });

  it("picks from the list for the break's kind, for any start time", () => {
    for (const kind of ["short", "long"] as const) {
      for (const startedAt of [0, 999, 1_000, 1_764_600_000_000, Number.MAX_SAFE_INTEGER]) {
        expect(TIPS[kind]).toContain(tipFor(kind, startedAt));
      }
    }
  });

  it("varies between breaks and reaches every tip", () => {
    for (const kind of ["short", "long"] as const) {
      const seen = new Set<string>();
      // A break every 20 minutes, with the few seconds of jitter real start times have.
      for (let i = 0; i < 200; i++) seen.add(tipFor(kind, 1_764_600_000_000 + i * 1_203_417));
      expect(seen.size).toBe(TIPS[kind].length);
    }
  });
});
