import type { Settings } from "../lib/api";

export type OnboardingStep = "blink" | "light" | "rhythm" | "ready";

export const STEPS: readonly OnboardingStep[] = ["blink", "light", "rhythm", "ready"];

export const STEP_META: Record<OnboardingStep, { label: string; short: string; nextLabel: string }> = {
  blink: { label: "Step 1 of 4", short: "Welcome", nextLabel: "See how it works" },
  light: { label: "Step 2 of 4", short: "The light", nextLabel: "Shape your rhythm" },
  rhythm: { label: "Step 3 of 4", short: "Your rhythm", nextLabel: "Finish setup" },
  ready: { label: "Step 4 of 4", short: "Ready", nextLabel: "Open Settings" },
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
    title: "Classic 20-20-20",
    badge: "Default",
    summary: "5m blink · 20m eye · 60m long",
    detail: "Balanced cadence for everyday screen work.",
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
    title: "Light touch",
    summary: "8m blink · 30m eye · 90m long",
    detail: "More room between breaks for deep focus.",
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
    summary: "Always minimised hairline",
    detail: "Thin edge glow for every reminder; never covers your screen.",
    apply: (s) => ({
      ...s,
      style: "minimal",
      blink: { ...s.blink, enabled: true },
      shortBreak: { ...s.shortBreak, enabled: true },
      longBreak: { ...s.longBreak, enabled: true },
    }),
  },
];

/** Which rhythm preset matches `settings`, or `null` if customised. */
export function matchingPreset(s: Settings): RhythmPresetId | null {
  if (s.style === "minimal") return "minimal";
  if (s.blink.enabled && s.blink.intervalSecs === 300 && s.shortBreak.enabled && s.shortBreak.intervalSecs === 1200 && s.longBreak.enabled && s.longBreak.intervalSecs === 3600) {
    return "classic";
  }
  if (s.blink.enabled && s.blink.intervalSecs === 480 && s.shortBreak.enabled && s.shortBreak.intervalSecs === 1800 && s.longBreak.enabled && s.longBreak.intervalSecs === 5400) {
    return "gentle";
  }
  return null;
}
