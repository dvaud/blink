import { describe, expect, it } from "vitest";
import { crossesMidnight, describeHoursBegin, formatTime, minutesToTime, timeToMinutes, toggleDay } from "./workHours";

describe("work hours in the settings window", () => {
  it("keeps the days in week order, each once", () => {
    expect(toggleDay(["mon", "tue", "wed", "thu", "fri"], "wed")).toEqual(["mon", "tue", "thu", "fri"]);
    expect(toggleDay(["fri", "mon"], "sun")).toEqual(["mon", "fri", "sun"]);
    expect(toggleDay(["mon"], "mon")).toEqual([]);
  });

  it("reads and writes the time fields' values", () => {
    expect(minutesToTime(540)).toBe("09:00");
    expect(minutesToTime(0)).toBe("00:00");
    expect(minutesToTime(23 * 60 + 59)).toBe("23:59");
    expect(timeToMinutes("09:00")).toBe(540);
    expect(timeToMinutes("22:30")).toBe(1350);
    // Some engines add seconds to a time field's value.
    expect(timeToMinutes("06:15:00")).toBe(375);
    // Emptied or half-typed: put back, not saved.
    expect(timeToMinutes("")).toBeNull();
    expect(timeToMinutes("24:00")).toBeNull();
    expect(timeToMinutes("9")).toBeNull();
  });

  it("knows hours that run past midnight", () => {
    const hours = { enabled: true, days: ["mon" as const], startMinute: 22 * 60, endMinute: 6 * 60 };
    expect(crossesMidnight(hours)).toBe(true);
    expect(crossesMidnight({ ...hours, startMinute: 540, endMinute: 1080 })).toBe(false);
  });

  it("says when reminders are back in the user's own time format", () => {
    expect(formatTime(540, "en-US")).toBe("9:00 AM");
    expect(formatTime(540, "en-GB")).toBe("09:00");
    expect(describeHoursBegin({ day: "mon", minute: 540, inDays: 0 }, "en-GB")).toBe("at 09:00");
    expect(describeHoursBegin({ day: "tue", minute: 540, inDays: 1 }, "en-GB")).toBe("tomorrow at 09:00");
    expect(describeHoursBegin({ day: "mon", minute: 1350, inDays: 3 }, "en-US")).toBe("Mon 10:30 PM");
  });
});
