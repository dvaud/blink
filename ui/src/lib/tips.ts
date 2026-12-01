// What the break screen suggests doing. Each break shows one tip, picked from the break's start
// time, so the windows on every monitor agree without talking to each other.

import type { BreakKind } from "./api";

export const TIPS: Record<BreakKind, readonly string[]> = {
  short: [
    "Look at something far away and let your eyes relax.",
    "Find the farthest point you can see, at least 6 metres away, and rest your eyes on it.",
    "Look out of a window and follow something in the distance.",
    "Close your eyes for a few breaths, then look into the distance.",
    "Blink slowly a few times, then let your gaze wander across the room.",
    "Drop your shoulders, unclench your jaw, and look into the distance.",
  ],
  long: [
    "Stand up, stretch, and get some water.",
    "Take a short walk, even if it's just around the room.",
    "Roll your shoulders, stretch your neck, and loosen your hands and wrists.",
    "Get some daylight or fresh air if you can.",
    "Refill your water and look out of a window on the way.",
  ],
};

/** The tip for a break of `kind` that started at `startedAt` (ms): the same for every window. */
export function tipFor(kind: BreakKind, startedAt: number): string {
  const tips = TIPS[kind];
  // Spread consecutive start times over the list (Knuth's multiplicative hash on the seconds).
  const hash = Math.imul(Math.floor(startedAt / 1000) | 0, 0x9e3779b1) >>> 0;
  return tips[hash % tips.length];
}
