import { describe, expect, it } from "vitest";
import { ago, describeUpdate } from "./update";

const NOW = 1_800_000_000_000;
const MIN = 60_000;

describe("describeUpdate", () => {
  it("offers a check when nothing is pending", () => {
    expect(describeUpdate({ state: "idle" }, NOW).action).toBe("check");
    expect(describeUpdate({ state: "upToDate", checkedAt: NOW - 5 * MIN }, NOW)).toEqual({
      text: "Up to date (checked 5 min ago).",
      action: "check",
    });
    expect(describeUpdate({ state: "failed", message: "offline", checkedAt: NOW }, NOW)).toEqual({
      text: "Updating failed (just now): offline",
      action: "check",
    });
  });

  it("offers nothing while busy or in builds that don't update", () => {
    expect(describeUpdate({ state: "checking" }, NOW).action).toBeNull();
    expect(describeUpdate({ state: "unavailable" }, NOW).action).toBeNull();
    expect(describeUpdate({ state: "downloading", version: "0.2.0", percent: 40 }, NOW)).toEqual({
      text: "Downloading Blink 0.2.0 (40%)…",
      action: null,
    });
    expect(describeUpdate({ state: "downloading", version: "0.2.0", percent: null }, NOW).text).toBe(
      "Downloading Blink 0.2.0…",
    );
  });

  it("offers a restart once the download is ready", () => {
    expect(describeUpdate({ state: "ready", version: "0.2.0", notes: null }, NOW)).toEqual({
      text: "Blink 0.2.0 is ready. It installs when Blink restarts.",
      action: "install",
    });
  });
});

describe("ago", () => {
  it("rounds to the minute", () => {
    expect(ago(30_000)).toBe("just now");
    expect(ago(2 * 60 * MIN + 3 * MIN)).toBe("2 h 3 min ago");
  });
});
