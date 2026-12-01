import { describe, expect, it } from "vitest";
import { errorCode, errorMessage, formatDuration, formatSpan, isAppError, type AppError } from "./api";

describe("formatDuration", () => {
  it("shows m:ss below an hour and h:mm:ss above", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(65_000)).toBe("1:05");
    expect(formatDuration(3_600_000 + 5 * 60_000 + 7_000)).toBe("1:05:07");
  });

  it("rounds up so a countdown reaches 0:00 only at the end", () => {
    expect(formatDuration(100)).toBe("0:01");
    expect(formatDuration(-500)).toBe("0:00");
  });
});

describe("formatSpan", () => {
  it("reads to the minute, with hours from an hour up", () => {
    expect(formatSpan(0)).toBe("0 min");
    expect(formatSpan(45 * 60_000 + 20_000)).toBe("45 min");
    expect(formatSpan(2 * 3_600_000)).toBe("2 h");
    expect(formatSpan(3 * 3_600_000 + 12 * 60_000)).toBe("3 h 12 min");
    expect(formatSpan(59 * 60_000 + 40_000)).toBe("1 h");
  });
});

describe("errors", () => {
  const invalid: AppError = {
    code: "invalidSettings",
    message: "Some settings can't be used.",
    fields: [{ field: "snoozeSecs", message: "must be between 30 and 7200" }],
  };

  it("recognises command errors and their codes", () => {
    expect(isAppError(invalid)).toBe(true);
    expect(errorCode(invalid)).toBe("invalidSettings");
    expect(isAppError("boom")).toBe(false);
    expect(errorCode(new Error("boom"))).toBeNull();
  });

  it("turns anything thrown into a readable message", () => {
    expect(errorMessage(invalid)).toBe("Some settings can't be used. snoozeSecs: must be between 30 and 7200");
    expect(errorMessage("plain")).toBe("plain");
    expect(errorMessage(new Error("oops"))).toBe("oops");
    expect(errorMessage({ odd: 1 })).toBe('{"odd":1}');
  });
});
