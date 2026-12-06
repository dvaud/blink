import { describe, expect, it } from "vitest";
import type { DayStats, HistoryDay } from "../lib/api";
import { axisMax, count, fullDay, maxWeeksBack, weekday, weekTitle, weekTotals } from "./weekStats";

const MIN = 60_000;
const HOUR = 60 * MIN;
const day = (date: string, stats: Partial<DayStats> = {}): HistoryDay => ({
  date,
  stats: { blinkNudges: 0, breaksCompleted: 0, breaksWorkedThrough: 0, breaksSkipped: 0, breaksSnoozed: 0, activeMs: 0, ...stats },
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
      day("2026-11-30", { activeMs: 2 * HOUR, breaksCompleted: 5, breaksWorkedThrough: 2, breaksSkipped: 1, blinkNudges: 20 }),
      day("2026-12-01", { activeMs: HOUR, breaksCompleted: 2, breaksWorkedThrough: 1, breaksSnoozed: 3, blinkNudges: 9 }),
    ]);
    expect(totals).toEqual({ activeMs: 3 * HOUR, breaksCompleted: 7, breaksWorkedThrough: 3, breaksSkipped: 1, breaksSnoozed: 3, blinkNudges: 29 });
  });
});

/** Seven days ending on `last` (`YYYY-MM-DD`, in December 2026 or late November). */
const week = (first: string, last: string) => [day(first), ...Array.from({ length: 5 }, () => day("2026-12-02")), day(last)];

describe("weekTitle", () => {
  it("calls the latest week the last 7 days", () => {
    expect(weekTitle(week("2026-11-30", "2026-12-06"), 0, 2026)).toBe("Last 7 days");
  });

  it("gives an earlier week's range", () => {
    expect(weekTitle(week("2026-11-23", "2026-11-29"), 1, 2026)).toBe("November 23 – 29");
    expect(weekTitle(week("2026-11-27", "2026-12-03"), 1, 2026)).toBe("November 27 – December 3");
  });

  it("names the year of a week from another year", () => {
    expect(weekTitle(week("2025-12-29", "2026-01-04"), 9, 2026)).toBe("December 29, 2025 – January 4, 2026");
    expect(weekTitle(week("2025-12-22", "2025-12-28"), 10, 2026)).toBe("December 22 – 28, 2025");
  });
});

describe("maxWeeksBack", () => {
  const latest = week("2026-11-30", "2026-12-06");

  it("reaches the week that holds the oldest day on record", () => {
    expect(maxWeeksBack("2026-11-29", latest)).toBe(1);
    expect(maxWeeksBack("2026-11-23", latest)).toBe(1);
    expect(maxWeeksBack("2026-11-22", latest)).toBe(2);
    // A year and more: the week 56 weeks back starts on November 3, 2025.
    expect(maxWeeksBack("2025-11-03", latest)).toBe(56);
    expect(maxWeeksBack("2025-11-02", latest)).toBe(57);
  });

  it("counts calendar days across a change of daylight saving time", () => {
    // Europe and the US change their clocks in late March and late October.
    expect(maxWeeksBack("2026-03-23", week("2026-03-30", "2026-04-05"))).toBe(1);
    expect(maxWeeksBack("2026-10-19", week("2026-10-26", "2026-11-01"))).toBe(1);
    expect(maxWeeksBack("2026-10-18", week("2026-10-26", "2026-11-01"))).toBe(2);
  });

  it("stays at the last 7 days when nothing older is on record", () => {
    expect(maxWeeksBack("2026-11-30", latest)).toBe(0);
    expect(maxWeeksBack("2026-12-04", latest)).toBe(0);
    expect(maxWeeksBack(null, latest)).toBe(0);
    expect(maxWeeksBack("2026-11-01", [])).toBe(0);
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
