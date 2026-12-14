import { describe, expect, it } from "vitest";
import type { Settings } from "../lib/api";
import {
  FULLSCREEN_OPTIONS,
  INTERVAL_STEPPERS,
  RHYTHM_PRESETS,
  matchingPreset,
  nextStep,
  previousStep,
  stepInterval,
  stepperMinMins,
} from "./onboardingModel";

const baseSettings: Settings = {
  version: 2,
  style: "full",
  blink: { enabled: true, intervalSecs: 300, durationSecs: 3 },
  shortBreak: { enabled: true, intervalSecs: 1200, durationSecs: 20 },
  longBreak: { enabled: true, intervalSecs: 3600, durationSecs: 300 },
  preBreakWarningSecs: 10,
  snoozeSecs: 300,
  minimiseOnSecondSnooze: true,
  strictMode: false,
  breakEndSound: true,
  powerSaving: false,
  breakEndChime: "kalimba",
  smartPause: { idleEnabled: true, idleThresholdSecs: 120, fullscreen: "minimal", callsEnabled: true },
  excludedApps: [],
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

  it("is intervals only: the reminder style is neither changed nor read", () => {
    const minimal: Settings = { ...baseSettings, style: "minimal" };
    for (const preset of RHYTHM_PRESETS) {
      const next = preset.apply(minimal);
      expect(next.style).toBe("minimal");
      expect(matchingPreset(next)).toBe(preset.id);
    }
  });

  it("returns null for customised intervals", () => {
    const custom = { ...baseSettings, shortBreak: { ...baseSettings.shortBreak, intervalSecs: 900 } };
    expect(matchingPreset(custom)).toBeNull();
  });
});

describe("fullscreen options", () => {
  it("names how reminders play for every fullscreen choice", () => {
    expect(FULLSCREEN_OPTIONS.map((o) => o.value)).toEqual(["never", "minimal", "always"]);
    expect(FULLSCREEN_OPTIONS.map((o) => o.label)).toEqual(["Off", "Minimised", "Full"]);
  });
});

describe("interval steppers", () => {
  it("defines steppers for blink, shortBreak, and longBreak with valid bounds", () => {
    expect(INTERVAL_STEPPERS.map((s) => s.key)).toEqual(["blink", "shortBreak", "longBreak"]);
    for (const stepper of INTERVAL_STEPPERS) {
      expect(stepper.stepMins).toBeGreaterThan(0);
      expect(stepper.minMins).toBeGreaterThan(0);
      expect(stepper.maxMins).toBeGreaterThan(stepper.minMins);
    }
  });

  it("increments and decrements intervals by deltaMins while keeping other fields intact", () => {
    const upBlink = stepInterval(baseSettings, "blink", 1);
    expect(upBlink.blink.intervalSecs).toBe(360);
    expect(upBlink.blink.durationSecs).toBe(baseSettings.blink.durationSecs);
    expect(upBlink.shortBreak).toEqual(baseSettings.shortBreak);
    expect(baseSettings.blink.intervalSecs).toBe(300);

    const downShort = stepInterval(baseSettings, "shortBreak", -5);
    expect(downShort.shortBreak.intervalSecs).toBe(900);

    const upLong = stepInterval(baseSettings, "longBreak", 15);
    expect(upLong.longBreak.intervalSecs).toBe(4500);
  });

  it("clamps each reminder to its min and max bounds", () => {
    for (const stepper of INTERVAL_STEPPERS) {
      const belowMin = stepInterval(baseSettings, stepper.key, -10_000);
      expect(belowMin[stepper.key].intervalSecs).toBe(stepper.minMins * 60);

      const aboveMax = stepInterval(baseSettings, stepper.key, 10_000);
      expect(aboveMax[stepper.key].intervalSecs).toBe(stepper.maxMins * 60);
    }
  });

  it("keeps stepped intervals strictly above custom reminder durations", () => {
    const customLong: Settings = {
      ...baseSettings,
      longBreak: { enabled: true, intervalSecs: 1800, durationSecs: 900 },
    };
    expect(stepperMinMins(customLong, "longBreak")).toBe(16);
    const floored = stepInterval(customLong, "longBreak", -15);
    expect(floored.longBreak.intervalSecs).toBe(16 * 60);
    expect(floored.longBreak.intervalSecs).toBeGreaterThan(customLong.longBreak.durationSecs);

    const longerCustom: Settings = {
      ...baseSettings,
      longBreak: { enabled: true, intervalSecs: 2400, durationSecs: 1200 },
    };
    expect(stepperMinMins(longerCustom, "longBreak")).toBe(21);
    const floored2 = stepInterval(longerCustom, "longBreak", -30);
    expect(floored2.longBreak.intervalSecs).toBe(21 * 60);
  });

  it("enables a disabled reminder and preserves style when stepping", () => {
    const disabledMinimal: Settings = {
      ...baseSettings,
      style: "minimal",
      shortBreak: { ...baseSettings.shortBreak, enabled: false, intervalSecs: 1200 },
    };
    const next = stepInterval(disabledMinimal, "shortBreak", 5);
    expect(next.shortBreak.enabled).toBe(true);
    expect(next.shortBreak.intervalSecs).toBe(1500);
    expect(next.style).toBe("minimal");
  });

  it("clears classic/gentle preset match on custom interval and re-matches classic when stepped back", () => {
    expect(matchingPreset(baseSettings)).toBe("classic");

    const nudged = stepInterval(baseSettings, "shortBreak", 5);
    expect(matchingPreset(nudged)).toBeNull();

    const restored = stepInterval(nudged, "shortBreak", -5);
    expect(matchingPreset(restored)).toBe("classic");

    const gentle = RHYTHM_PRESETS.find((p) => p.id === "gentle")!.apply(baseSettings);
    expect(matchingPreset(gentle)).toBe("gentle");
    expect(matchingPreset(stepInterval(gentle, "blink", -1))).toBeNull();
  });
});
