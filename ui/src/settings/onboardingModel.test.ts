import { describe, expect, it } from "vitest";
import type { Settings } from "../lib/api";
import { FULLSCREEN_OPTIONS, RHYTHM_PRESETS, hourTimeline, matchingPreset, nextStep, previousStep } from "./onboardingModel";

const baseSettings: Settings = {
  version: 2,
  style: "full",
  blink: { enabled: true, intervalSecs: 300, durationSecs: 3 },
  shortBreak: { enabled: true, intervalSecs: 1200, durationSecs: 20 },
  longBreak: { enabled: true, intervalSecs: 3600, durationSecs: 300 },
  preBreakWarningSecs: 10,
  snoozeSecs: 300,
  strictMode: false,
  breakEndSound: true,
  breakEndChime: "kalimba",
  smartPause: { idleEnabled: true, idleThresholdSecs: 120, fullscreen: "minimal", callsEnabled: true },
  workHours: { enabled: false, days: ["mon", "tue", "wed", "thu", "fri"], startMinute: 540, endMinute: 1080 },
  launchAtLogin: false,
  shortcuts: {
    takeBreak: "CmdOrCtrl+Alt+Shift+B",
    togglePause: "CmdOrCtrl+Alt+Shift+P",
    skipBreak: "CmdOrCtrl+Alt+Shift+S",
    snoozeBreak: "CmdOrCtrl+Alt+Shift+N",
  },
  autoUpdate: true,
  menuBarIcon: true,
  menuBarTimer: true,
};

describe("onboarding step navigation", () => {
  it("steps forward and back across all four acts", () => {
    expect(previousStep("blink")).toBeNull();
    expect(nextStep("blink")).toBe("light");
    expect(nextStep("light")).toBe("rhythm");
    expect(nextStep("rhythm")).toBe("ready");
    expect(nextStep("ready")).toBeNull();
    expect(previousStep("ready")).toBe("rhythm");
  });
});

describe("schedule presets", () => {
  it("matches each preset after applying it", () => {
    for (const preset of RHYTHM_PRESETS) {
      const next = preset.apply(baseSettings);
      expect(matchingPreset(next)).toBe(preset.id);
    }
  });

  it("returns null for customised intervals", () => {
    const custom = { ...baseSettings, shortBreak: { ...baseSettings.shortBreak, intervalSecs: 900 } };
    expect(matchingPreset(custom)).toBeNull();
  });
});

describe("hourTimeline", () => {
  it("places blinks, eye breaks, and the hourly long break without duplicates", () => {
    const tl = hourTimeline(baseSettings);
    expect(tl.minimal).toBe(false);
    expect(tl.ticks.filter((t) => t.kind === "long").map((t) => t.minute)).toEqual([60]);
    expect(tl.ticks.filter((t) => t.kind === "short").map((t) => t.minute)).toEqual([20, 40]);
    // 5, 10, 15, 25, 30, 35, 45, 50, 55 (20, 40, 60 taken by breaks)
    expect(tl.ticks.filter((t) => t.kind === "blink")).toHaveLength(9);
  });

  it("adapts to spaced-out and minimal presets", () => {
    const gentle = hourTimeline(RHYTHM_PRESETS.find((p) => p.id === "gentle")!.apply(baseSettings));
    expect(gentle.ticks.filter((t) => t.kind === "short").map((t) => t.minute)).toEqual([30, 60]);
    expect(gentle.ticks.filter((t) => t.kind === "long")).toHaveLength(0);

    const minimal = hourTimeline(RHYTHM_PRESETS.find((p) => p.id === "minimal")!.apply(baseSettings));
    expect(minimal.minimal).toBe(true);
  });

  it("provides a plain-English hint for every fullscreen option", () => {
    expect(FULLSCREEN_OPTIONS.map((o) => o.value)).toEqual(["never", "minimal", "always"]);
    for (const opt of FULLSCREEN_OPTIONS) {
      expect(opt.hint.length).toBeGreaterThan(10);
    }
  });
});
