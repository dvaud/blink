import { describe, expect, it } from "vitest";
import type { DayStats, HistoryDay } from "../lib/api";
import { axisMax, count, fullDay, weekday, weekTotals } from "./weekStats";

const MIN = 60_000;
const HOUR = 60 * MIN;
const day = (date: string, stats: Partial<DayStats> = {}): HistoryDay => ({
  date,
  stats: { blinkNudges: 0, breaksCompleted: 0, breaksSkipped: 0, breaksSnoozed: 0, activeMs: 0, ...stats },
});

describe("axisMax", () => {
  it("picks the smallest round step that fits", () => {
    expect(axisMax(0)).toBe(10 * MIN);
    expect(axisMax(25 * MIN)).toBe(30 * MIN);
    expect(axisMax(HOUR)).toBe(HOUR);
    expect(axisMax(HOUR + 1)).toBe(2 * HOUR);
    expect(axisMax(7.5 * HOUR)).toBe(8 * HOUR);
  });

  it("never exceeds a day", () => {
    expect(axisMax(30 * HOUR)).toBe(24 * HOUR);
  });
});

describe("weekTotals", () => {
  it("adds the days up", () => {
    const totals = weekTotals([
      day("2026-11-30", { activeMs: 2 * HOUR, breaksCompleted: 5, breaksSkipped: 1, blinkNudges: 20 }),
      day("2026-12-01", { activeMs: HOUR, breaksCompleted: 2, breaksSnoozed: 3, blinkNudges: 9 }),
    ]);
    expect(totals).toEqual({ activeMs: 3 * HOUR, breaksCompleted: 7, breaksSkipped: 1, breaksSnoozed: 3, blinkNudges: 29 });
  });
});

describe("labels", () => {
  it("names days from their local date", () => {
    expect(weekday("2026-12-01")).toBe("Tue");
    expect(fullDay("2026-12-01")).toBe("Tuesday, December 1");
  });

  it("counts with the right plural", () => {
    expect(count(1, "break")).toBe("1 break");
    expect(count(0, "break")).toBe("0 breaks");
  });
});
