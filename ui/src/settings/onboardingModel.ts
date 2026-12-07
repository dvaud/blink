import type { Settings, Status } from "../lib/api";
import { describeHoursBegin } from "./workHours";

export type OnboardingStep = "blink" | "light" | "rhythm" | "ready";

export const STEPS: readonly OnboardingStep[] = ["blink", "light", "rhythm", "ready"];

export const STEP_META: Record<OnboardingStep, { label: string; short: string; nextLabel: string }> = {
  blink: { label: "Step 1 of 4", short: "Welcome", nextLabel: "See how it works" },
  light: { label: "Step 2 of 4", short: "The light", nextLabel: "Continue" },
  rhythm: { label: "Step 3 of 4", short: "Schedule", nextLabel: "Continue" },
  ready: { label: "Step 4 of 4", short: "Ready", nextLabel: "Start Blink" },
};

export function stepIndex(step: OnboardingStep): number {
  return STEPS.indexOf(step);
}

export function previousStep(step: OnboardingStep): OnboardingStep | null {
  const i = stepIndex(step);
  return i > 0 ? STEPS[i - 1] : null;
}

export function nextStep(step: OnboardingStep): OnboardingStep | null {
  const i = stepIndex(step);
  return i >= 0 && i + 1 < STEPS.length ? STEPS[i + 1] : null;
}

/** A pace the schedule page offers; any other intervals are the user's own ("Custom"). */
export type PaceId = "classic" | "spaced";

export interface Pace {
  id: PaceId;
  title: string;
  /** One line under the pace control while this pace is selected. The steppers show the numbers. */
  hint: string;
  /** Interval of each reminder, in seconds. */
  intervals: Record<IntervalKey, number>;
}

export const PACES: readonly Pace[] = [
  {
    id: "classic",
    title: "20-20-20",
    hint: "Every 20 minutes, rest your eyes on something far away.",
    intervals: { blink: 300, shortBreak: 1200, longBreak: 3600 },
  },
  {
    id: "spaced",
    title: "Spaced out",
    hint: "Fewer interruptions, for long stretches of focus.",
    intervals: { blink: 480, shortBreak: 1800, longBreak: 5400 },
  },
];

/** The line under the pace control while the intervals match no pace. */
export const CUSTOM_PACE_HINT = "Your own intervals. Change them below.";

const INTERVAL_KEYS: readonly IntervalKey[] = ["blink", "shortBreak", "longBreak"];

/**
 * `s` at `pace`: each reminder on, at the pace's interval. Durations and everything else (the
 * reminder style included) stay as they are; an interval never ends up shorter than its duration.
 */
export function applyPace(s: Settings, pace: PaceId): Settings {
  const { intervals } = PACES.find((p) => p.id === pace)!;
  const next = { ...s };
  for (const key of INTERVAL_KEYS) {
    const { durationSecs } = s[key];
    const intervalSecs = intervals[key] > durationSecs ? intervals[key] : (Math.floor(durationSecs / 60) + 1) * 60;
    next[key] = { ...s[key], enabled: true, intervalSecs };
  }
  return next;
}

/** The pace whose intervals `s` has (every reminder on), or `null`: the user's own ("Custom"). */
export function matchingPreset(s: Settings): PaceId | null {
  const pace = PACES.find((p) => INTERVAL_KEYS.every((key) => s[key].enabled && s[key].intervalSecs === p.intervals[key]));
  return pace?.id ?? null;
}

/** A length of time in words, for a sentence: "30 seconds", "1 minute", "5 minutes", "1 hour 30 minutes". */
export function spanInWords(secs: number): string {
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  if (secs < 60) return plural(Math.max(0, Math.round(secs)), "second");
  const total = Math.round(secs / 60);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return plural(m, "minute");
  return m === 0 ? plural(h, "hour") : `${plural(h, "hour")} ${plural(m, "minute")}`;
}

/** What the reminders are called in a sentence. */
const REMINDER_NAME: Record<IntervalKey, string> = { blink: "blink nudge", shortBreak: "eye break", longBreak: "long break" };

/**
 * When the first reminder comes, for the tour's last page. The tour holds the reminders and
 * their timers stand at zero meanwhile (`Hold::Tour`), so the first one comes one full interval
 * after the tour closes: the blink nudge's if it is on, otherwise the soonest break's. Paused or
 * outside the work hours, nothing comes by itself, and the line says so instead of a time.
 * `now`: for how long a pause still lasts; `locale`: how the time of day is written.
 */
export function firstReminderLine(s: Settings, status: Status, now: number, locale?: string): string {
  if (status.state === "paused") {
    return status.pausedUntil !== null
      ? `Blink is paused for another ${spanInWords((status.pausedUntil - now) / 1000)}. Reminders come back when the pause ends.`
      : "Blink is paused until you resume it.";
  }
  if (status.state === "offHours") {
    const begin = status.hoursBegin;
    if (!begin) return "You are outside your work hours, so reminders start when they begin.";
    return `You are outside your work hours, so reminders start ${begin.inDays > 1 ? "on " : ""}${describeHoursBegin(begin, locale)}.`;
  }
  if (s.blink.enabled) return `Your first blink nudge comes in ${spanInWords(s.blink.intervalSecs)}.`;
  const soonest = (["shortBreak", "longBreak"] as const)
    .filter((key) => s[key].enabled)
    .sort((a, b) => s[a].intervalSecs - s[b].intervalSecs)[0];
  if (!soonest) return "All reminders are off. You can turn them on in Settings.";
  return `Your first ${REMINDER_NAME[soonest]} comes in ${spanInWords(s[soonest].intervalSecs)}.`;
}

export type IntervalKey = "blink" | "shortBreak" | "longBreak";

export interface IntervalStepper {
  key: IntervalKey;
  label: string;
  accent: string;
  stepMins: number;
  minMins: number;
  maxMins: number;
}

export const INTERVAL_STEPPERS: readonly IntervalStepper[] = [
  { key: "blink", label: "Blink nudge", accent: "#2de5b5", stepMins: 1, minMins: 1, maxMins: 30 },
  { key: "shortBreak", label: "Eye break", accent: "#9b84ff", stepMins: 5, minMins: 5, maxMins: 90 },
  { key: "longBreak", label: "Long break", accent: "#f472d0", stepMins: 15, minMins: 15, maxMins: 180 },
];

/** Lowest valid interval (in minutes) for a reminder stepper, always strictly above its duration. */
export function stepperMinMins(s: Settings, key: IntervalKey): number {
  const spec = INTERVAL_STEPPERS.find((item) => item.key === key)!;
  return Math.max(spec.minMins, Math.floor(s[key].durationSecs / 60) + 1);
}

/** Adjusts one reminder's interval by `deltaMins`, clamped to its stepper bounds and enabling it. */
export function stepInterval(s: Settings, key: IntervalKey, deltaMins: number): Settings {
  const spec = INTERVAL_STEPPERS.find((item) => item.key === key)!;
  const minMins = stepperMinMins(s, key);
  const currentMins = Math.round(s[key].intervalSecs / 60);
  const nextMins = Math.min(spec.maxMins, Math.max(minMins, currentMins + deltaMins));
  return {
    ...s,
    [key]: {
      ...s[key],
      enabled: true,
      intervalSecs: nextMins * 60,
    },
  };
}
