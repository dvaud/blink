import type { FullscreenReminders, Settings } from "../lib/api";

export type OnboardingStep = "blink" | "light" | "rhythm" | "ready";

export const STEPS: readonly OnboardingStep[] = ["blink", "light", "rhythm", "ready"];

export const STEP_META: Record<OnboardingStep, { label: string; short: string; nextLabel: string }> = {
  blink: { label: "Step 1 of 4", short: "Welcome", nextLabel: "See how it works" },
  light: { label: "Step 2 of 4", short: "The light", nextLabel: "Set your schedule" },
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

export type RhythmPresetId = "classic" | "gentle" | "minimal";

export interface RhythmPreset {
  id: RhythmPresetId;
  title: string;
  summary: string;
  detail: string;
  apply: (s: Settings) => Settings;
}

export const RHYTHM_PRESETS: readonly RhythmPreset[] = [
  {
    id: "classic",
    title: "20-20-20",
    summary: "5m · 20m · 60m",
    detail: "Short blinks, 20 s eye breaks, hourly rest.",
    apply: (s) => ({
      ...s,
      style: "full",
      blink: { enabled: true, intervalSecs: 300, durationSecs: 3 },
      shortBreak: { enabled: true, intervalSecs: 1200, durationSecs: 20 },
      longBreak: { enabled: true, intervalSecs: 3600, durationSecs: 300 },
    }),
  },
  {
    id: "gentle",
    title: "Spaced out",
    summary: "8m · 30m · 90m",
    detail: "Fewer interruptions during long stretches.",
    apply: (s) => ({
      ...s,
      style: "full",
      blink: { enabled: true, intervalSecs: 480, durationSecs: 3 },
      shortBreak: { enabled: true, intervalSecs: 1800, durationSecs: 20 },
      longBreak: { enabled: true, intervalSecs: 5400, durationSecs: 300 },
    }),
  },
  {
    id: "minimal",
    title: "Edge light only",
    summary: "Always minimised",
    detail: "Thin edge lines only; screens never close.",
    apply: (s) => ({
      ...s,
      style: "minimal",
      blink: { ...s.blink, enabled: true },
      shortBreak: { ...s.shortBreak, enabled: true },
      longBreak: { ...s.longBreak, enabled: true },
    }),
  },
];

/** Clear, action-oriented fullscreen choices and live per-choice explanations. */
export const FULLSCREEN_OPTIONS: readonly {
  value: FullscreenReminders;
  label: string;
  hint: string;
}[] = [
  {
    value: "never",
    label: "Never",
    hint: "Waits until you leave the film, game, or slides.",
  },
  {
    value: "minimal",
    label: "Minimised",
    hint: "Shows only a thin edge line over films, games, or slides.",
  },
  {
    value: "always",
    label: "Always",
    hint: "Plays full reminders even over fullscreen apps.",
  },
];

/** Which schedule preset matches `settings`, or `null` if customised. */
export function matchingPreset(s: Settings): RhythmPresetId | null {
  if (s.style === "minimal") return "minimal";
  if (
    s.blink.enabled &&
    s.blink.intervalSecs === 300 &&
    s.shortBreak.enabled &&
    s.shortBreak.intervalSecs === 1200 &&
    s.longBreak.enabled &&
    s.longBreak.intervalSecs === 3600
  ) {
    return "classic";
  }
  if (
    s.blink.enabled &&
    s.blink.intervalSecs === 480 &&
    s.shortBreak.enabled &&
    s.shortBreak.intervalSecs === 1800 &&
    s.longBreak.enabled &&
    s.longBreak.intervalSecs === 5400
  ) {
    return "gentle";
  }
  return null;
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
