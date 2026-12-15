import { describe, expect, it } from "vitest";
import { formatDuration } from "../lib/api";
import type { Status } from "../lib/bindings";
import { NO_DEADLINES, deadlines, settle, untilNextSecond } from "./countdown";

const status = (over: Partial<Status>): Status => ({
  state: "working",
  heldBy: null,
  outlasted: null,
  pausedUntil: null,
  current: null,
  nextBreak: { kind: "short", inMs: 90_000 },
  nextBlinkInMs: 30_000,
  hoursBegin: null,
  minimisedBySnooze: false,
  ...over,
});

describe("untilNextSecond", () => {
  it("waits until the shown second changes", () => {
    expect(untilNextSecond(5000)).toBe(1000);
    expect(untilNextSecond(4500)).toBe(500);
    expect(untilNextSecond(4001)).toBe(1);
    expect(untilNextSecond(4000.5)).toBe(1);
  });

  it("lands where formatDuration shows the next second", () => {
    for (const left of [59_999, 60_000, 61_234, 3_600_001, 1]) {
      const after = left - untilNextSecond(left);
      expect(formatDuration(after)).not.toBe(formatDuration(left));
      expect(formatDuration(after + 0.5)).toBe(formatDuration(left));
    }
  });

  it("is 0 once the count has run out", () => {
    expect(untilNextSecond(0)).toBe(0);
    expect(untilNextSecond(-20)).toBe(0);
  });
});

describe("deadlines", () => {
  it("runs the active-time counts while the user works, and while reminders are held for a call", () => {
    for (const state of ["working", "busy"] as const) {
      expect(deadlines(status({ state }), 1000)).toEqual({ nextBreak: 91_000, nextBlink: 31_000, pausedUntil: null, current: null });
    }
    const away = deadlines(status({ state: "idle" }), 1000);
    expect(away.nextBreak).toBeNull();
    expect(away.nextBlink).toBeNull();
  });

  it("ends a pause and the phase in progress at their own moments", () => {
    const paused = deadlines(status({ state: "paused", pausedUntil: 50_000, nextBreak: null, nextBlinkInMs: null }), 1000);
    expect(paused.pausedUntil).toBe(50_000);
    const current: Status["current"] = { phase: "warning", kind: "short", startedAt: 0, endsAt: 12_000, strict: false, minimal: false };
    expect(deadlines(status({ state: "warning", current }), 1000).current).toBe(12_000);
  });
});

describe("settle", () => {
  const at = (nextBreak: number | null) => ({ ...NO_DEADLINES, nextBreak });

  it("keeps a deadline that a new read places less than a second away", () => {
    // Read at 0 with 90 s left, then 5 s later with 85.4 s left (the scheduler's last tick was
    // 400 ms before the read): the count would step from 1:25 back to 1:26.
    expect(formatDuration(90_000 - 5000)).toBe("1:25");
    expect(formatDuration(5000 + 85_400 - 5000)).toBe("1:26");
    expect(settle(at(90_000), at(5000 + 85_400), 5000).nextBreak).toBe(90_000);
    expect(settle(at(90_400), at(90_000), 5000).nextBreak).toBe(90_400);
  });

  it("takes a deadline that really moved, appeared or went", () => {
    expect(settle(at(90_400), at(95_000), 5000).nextBreak).toBe(95_000);
    expect(settle(at(90_400), at(80_000), 5000).nextBreak).toBe(80_000);
    expect(settle(NO_DEADLINES, at(90_000), 5000).nextBreak).toBe(90_000);
    expect(settle(at(90_000), NO_DEADLINES, 5000).nextBreak).toBeNull();
  });

  it("lets a deadline that has passed give way to the scheduler's", () => {
    // The count ran out here at 90 s; read at 90.6 s, the scheduler's tick is still 400 ms away.
    expect(settle(at(90_000), at(91_000), 90_600).nextBreak).toBe(91_000);
  });

  it("settles each count on its own", () => {
    const before = { nextBreak: 90_000, nextBlink: 30_000, pausedUntil: null, current: 12_000 };
    const after = { nextBreak: 90_300, nextBlink: 300_000, pausedUntil: null, current: 12_000 };
    expect(settle(before, after, 5000)).toEqual({ nextBreak: 90_000, nextBlink: 300_000, pausedUntil: null, current: 12_000 });
  });
});
