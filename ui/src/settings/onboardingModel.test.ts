import { describe, expect, it } from "vitest";
import type { Settings } from "../lib/api";
import { RHYTHM_PRESETS, matchingPreset, nextStep, previousStep } from "./onboardingModel";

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

describe("rhythm presets", () => {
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
