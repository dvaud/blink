import { describe, expect, it } from "vitest";
import type { Settings, Status } from "../lib/api";
import {
  INTERVAL_STEPPERS,
  PACES,
  STEP_META,
  applyPace,
  firstReminderLine,
  matchingPreset,
  spanInWords,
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

describe("pace", () => {
  it("matches each pace after applying it", () => {
    for (const pace of PACES) {
      expect(matchingPreset(applyPace(baseSettings, pace.id))).toBe(pace.id);
    }
  });

  it("returns null (custom) for intervals that match no pace", () => {
    const custom = { ...baseSettings, shortBreak: { ...baseSettings.shortBreak, intervalSecs: 900 } };
    expect(matchingPreset(custom)).toBeNull();
  });

  it("returns null when a reminder of a pace's intervals is off", () => {
    const off = { ...baseSettings, longBreak: { ...baseSettings.longBreak, enabled: false } };
    expect(matchingPreset(off)).toBeNull();
    expect(matchingPreset(applyPace(off, "classic"))).toBe("classic");
  });

  it("neither reads nor sets the reminder style", () => {
    const minimal: Settings = { ...baseSettings, style: "minimal" };
    expect(matchingPreset(minimal)).toBe("classic");
    for (const pace of PACES) expect(applyPace(minimal, pace.id).style).toBe("minimal");
  });

  it("sets only the intervals and turns the reminders on, keeping durations", () => {
    const own: Settings = { ...baseSettings, shortBreak: { enabled: false, intervalSecs: 900, durationSecs: 40 } };
    const spaced = applyPace(own, "spaced");
    expect(spaced.blink).toEqual({ enabled: true, intervalSecs: 480, durationSecs: 3 });
    expect(spaced.shortBreak).toEqual({ enabled: true, intervalSecs: 1800, durationSecs: 40 });
    expect(spaced.longBreak).toEqual({ enabled: true, intervalSecs: 5400, durationSecs: 300 });
    expect(spaced.smartPause).toBe(own.smartPause);
  });

  it("keeps an interval longer than a long custom duration", () => {
    const long: Settings = { ...baseSettings, longBreak: { enabled: true, intervalSecs: 7200, durationSecs: 3600 } };
    expect(applyPace(long, "classic").longBreak.intervalSecs).toBe(3660);
  });

  it("offers no style among the paces", () => {
    expect(PACES.map((p) => p.title)).toEqual(["20-20-20", "Spaced out"]);
  });
});

describe("footer", () => {
  it("reads Continue on the pages before the last, so the button keeps its width", () => {
    expect(STEP_META.light.nextLabel).toBe("Continue");
    expect(STEP_META.rhythm.nextLabel).toBe("Continue");
  });
});

describe("first reminder line", () => {
  const touring: Status = {
    state: "busy",
    heldBy: "tour",
    outlasted: null,
    pausedUntil: null,
    current: null,
    nextBreak: { kind: "short", inMs: 1_200_000 },
    nextBlinkInMs: 300_000,
    hoursBegin: null,
  };
  const now = 1_000_000;

  it("names the blink nudge's interval when the nudge is on", () => {
    expect(firstReminderLine(baseSettings, touring, now)).toBe("Your first blink nudge comes in 5 minutes.");
    const slow = { ...baseSettings, blink: { ...baseSettings.blink, intervalSecs: 60 } };
    expect(firstReminderLine(slow, touring, now)).toBe("Your first blink nudge comes in 1 minute.");
  });

  it("names the soonest break when the nudge is off", () => {
    const noBlink = { ...baseSettings, blink: { ...baseSettings.blink, enabled: false } };
    expect(firstReminderLine(noBlink, touring, now)).toBe("Your first eye break comes in 20 minutes.");
    const onlyLong = { ...noBlink, shortBreak: { ...noBlink.shortBreak, enabled: false }, longBreak: { ...noBlink.longBreak, intervalSecs: 5400 } };
    expect(firstReminderLine(onlyLong, touring, now)).toBe("Your first long break comes in 1 hour 30 minutes.");
  });

  it("says when every reminder is off", () => {
    const off = (r: Settings["blink"]) => ({ ...r, enabled: false });
    const none = { ...baseSettings, blink: off(baseSettings.blink), shortBreak: off(baseSettings.shortBreak), longBreak: off(baseSettings.longBreak) };
    expect(firstReminderLine(none, touring, now)).toBe("All reminders are off. You can turn them on in Settings.");
  });

  it("promises no time while paused", () => {
    const paused: Status = { ...touring, state: "paused", heldBy: null, pausedUntil: now + 25 * 60_000 };
    expect(firstReminderLine(baseSettings, paused, now)).toBe("Blink is paused for another 25 minutes. Reminders come back when the pause ends.");
    expect(firstReminderLine(baseSettings, { ...paused, pausedUntil: null }, now)).toBe("Blink is paused until you resume it.");
  });

  it("says when the work hours begin while outside them", () => {
    const off: Status = { ...touring, state: "offHours", heldBy: "offHours", nextBreak: null, nextBlinkInMs: null };
    expect(firstReminderLine(baseSettings, { ...off, hoursBegin: { day: "mon", minute: 540, inDays: 0 } }, now, "en-GB")).toBe(
      "You are outside your work hours, so reminders start at 09:00.",
    );
    expect(firstReminderLine(baseSettings, { ...off, hoursBegin: { day: "tue", minute: 540, inDays: 1 } }, now, "en-GB")).toBe(
      "You are outside your work hours, so reminders start tomorrow at 09:00.",
    );
    expect(firstReminderLine(baseSettings, { ...off, hoursBegin: { day: "mon", minute: 540, inDays: 3 } }, now, "en-GB")).toBe(
      "You are outside your work hours, so reminders start on Mon 09:00.",
    );
    expect(firstReminderLine(baseSettings, off, now)).toBe("You are outside your work hours, so reminders start when they begin.");
  });

  it("writes spans in words", () => {
    expect(spanInWords(30)).toBe("30 seconds");
    expect(spanInWords(60)).toBe("1 minute");
    expect(spanInWords(3600)).toBe("1 hour");
    expect(spanInWords(7200)).toBe("2 hours");
    expect(spanInWords(3660)).toBe("1 hour 1 minute");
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

  it("clears the pace on a custom interval and matches it again when stepped back", () => {
    expect(matchingPreset(baseSettings)).toBe("classic");

    const nudged = stepInterval(baseSettings, "shortBreak", 5);
    expect(matchingPreset(nudged)).toBeNull();

    const restored = stepInterval(nudged, "shortBreak", -5);
    expect(matchingPreset(restored)).toBe("classic");

    const spaced = applyPace(baseSettings, "spaced");
    expect(matchingPreset(spaced)).toBe("spaced");
    expect(matchingPreset(stepInterval(spaced, "blink", -1))).toBeNull();
  });
});
