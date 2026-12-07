import { formatSpan, type FullscreenReminders, type Settings } from "../lib/api";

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
  badge?: string;
  summary: string;
  detail: string;
  apply: (s: Settings) => Settings;
}

export const RHYTHM_PRESETS: readonly RhythmPreset[] = [
  {
    id: "classic",
    title: "20-20-20",
    badge: "Default",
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

export interface TimelineTick {
  /** Position along the 60-minute visual strip, in `0..1`. */
  at: number;
  kind: "blink" | "short" | "long";
  minute: number;
}

export interface HourTimeline {
  ticks: TimelineTick[];
  minimal: boolean;
  /** Plain-English summary of the active schedule. */
  summary: string;
}

const WINDOW_MINS = 60;

/**
 * Builds the 60-minute visual cadence preview for Step 3 directly from the active settings.
 * A break suppresses a blink tick that falls at the exact same minute.
 */
export function hourTimeline(s: Settings): HourTimeline {
  const ticks: TimelineTick[] = [];
  const occupied = new Set<number>();

  if (s.longBreak.enabled && s.longBreak.intervalSecs > 0) {
    const step = s.longBreak.intervalSecs / 60;
    for (let m = step; m <= WINDOW_MINS + 1e-6; m += step) {
      const minute = Math.round(m);
      occupied.add(minute);
      ticks.push({ at: Math.min(1, m / WINDOW_MINS), kind: "long", minute });
    }
  }

  if (s.shortBreak.enabled && s.shortBreak.intervalSecs > 0) {
    const step = s.shortBreak.intervalSecs / 60;
    for (let m = step; m <= WINDOW_MINS + 1e-6; m += step) {
      const minute = Math.round(m);
      if (occupied.has(minute)) continue;
      occupied.add(minute);
      ticks.push({ at: Math.min(1, m / WINDOW_MINS), kind: "short", minute });
    }
  }

  if (s.blink.enabled && s.blink.intervalSecs > 0) {
    const step = s.blink.intervalSecs / 60;
    for (let m = step; m <= WINDOW_MINS + 1e-6; m += step) {
      const minute = Math.round(m);
      if (occupied.has(minute)) continue;
      ticks.push({ at: Math.min(1, m / WINDOW_MINS), kind: "blink", minute });
    }
  }

  ticks.sort((a, b) => a.at - b.at);

  const parts: string[] = [];
  if (s.blink.enabled) parts.push(`Blink ${formatSpan(s.blink.intervalSecs * 1000)}`);
  if (s.shortBreak.enabled) parts.push(`Eye break ${formatSpan(s.shortBreak.intervalSecs * 1000)}`);
  if (s.longBreak.enabled) parts.push(`Long break ${formatSpan(s.longBreak.intervalSecs * 1000)}`);

  return {
    ticks,
    minimal: s.style === "minimal",
    summary: parts.length > 0 ? parts.join(" · ") : "All reminders paused",
  };
}
