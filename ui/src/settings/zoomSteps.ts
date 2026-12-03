// The zoom levels and keys of the settings window (see zoom.ts), apart from the window calls so
// they can be tested.

export type ZoomStep = "in" | "out" | "reset";

/** The levels, as in a browser but fewer: each step is visible, none is a jump. */
export const LEVELS = [0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.6];
/** The level after a step: the next one up or down, or 100%. Unknown levels go to the nearest. */
export function nextLevel(level: number, step: ZoomStep): number {
  if (step === "reset") return 1;
  const nearest = LEVELS.reduce((best, l, i) => (Math.abs(l - level) < Math.abs(LEVELS[best] - level) ? i : best), 0);
  const index = Math.min(Math.max(nearest + (step === "in" ? 1 : -1), 0), LEVELS.length - 1);
  return LEVELS[index];
}

/** The key for a zoom step, if the event is one: ⌘ (or Ctrl) with +, =, − or 0. */
export function zoomStep(e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey">, mac: boolean): ZoomStep | null {
  if (!(mac ? e.metaKey : e.ctrlKey) || e.altKey) return null;
  if (e.key === "=" || e.key === "+") return "in";
  if (e.key === "-" || e.key === "_") return "out";
  if (e.key === "0") return "reset";
  return null;
}
