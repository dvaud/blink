// The chip of the minimal reminders: a small piece of the design's glass at the top of the
// screen, where the word and the pill sit. It holds the lid drawn small as an eye (it blinks for
// a nudge and closes for an eye break) or a small figure that raises its arms as the breath
// comes in (long break), and for a break the count over the line of light. The shapes are the
// ones in design/reminders.html; what they show at a moment comes from the frame functions.

import { formatDuration } from "../lib/api";
import { MINI } from "./design";
import { segment } from "./timeline";

/** What the chip shows at one moment. */
export interface ChipState {
  /** Which reminder: a blink nudge shows only the eye; a break adds the count and the line. */
  kind: "blink" | "short" | "long";
  opacity: number;
  /** How far the eye is closed, or (long break) the figure's arms are raised: 0..1. */
  glyph: number;
  /** Breaks: the time left, and the share of the break it is. */
  remainingMs?: number;
  left?: number;
}

/**
 * The outline of the small eye, `closed` of the way shut, in its 32 × 18 box: the two lids from
 * corner to corner. Open, the upper lid arches up and the lower one down; shut, they meet in one
 * curve below the corners, like a closed eye.
 */
export function eyePath(closed: number): string {
  const upper = 9 + 2 * (-6.5 + 10.1 * closed);
  const lower = 9 + 2 * (5.2 - 1.6 * closed);
  return `M2 9Q16 ${upper.toFixed(2)} 30 9Q16 ${lower.toFixed(2)} 2 9Z`;
}

/** The small figure's arms, `raised` of the way up, in its 20 × 18 box: hand, shoulders, hand. */
export function armsPath(raised: number): string {
  const angle = ((MINI.arms.rest + (MINI.arms.up - MINI.arms.rest) * raised) * Math.PI) / 180;
  const x = 5.8 * Math.cos(angle);
  const y = 7.9 - 5.8 * Math.sin(angle);
  return `M${(10 - x).toFixed(2)} ${y.toFixed(2)}L10 7.9L${(10 + x).toFixed(2)} ${y.toFixed(2)}`;
}

export class Chip {
  private readonly parts;
  private shown = false;

  constructor(private readonly root: HTMLElement) {
    const find = <T extends Element>(selector: string) => root.querySelector<T>(selector)!;
    this.parts = {
      lids: find<SVGPathElement>(".lids"),
      opening: find<SVGPathElement>("clipPath path"),
      iris: find<SVGElement>(".iris"),
      lashes: find<SVGElement>(".lashes"),
      arms: find<SVGPathElement>(".arms"),
      count: find<HTMLElement>(".count"),
      line: find<HTMLElement>(".line i"),
    };
  }

  /** Draws `state`; `null` hides the chip. */
  render(state: ChipState | null): void {
    if (!state || state.opacity <= 0) {
      if (this.shown) this.root.style.opacity = "0";
      this.shown = false;
      return;
    }
    this.shown = true;
    const { root, parts } = this;
    root.style.opacity = String(state.opacity);
    if (root.dataset.kind !== state.kind) root.dataset.kind = state.kind;
    if (state.kind === "long") {
      parts.arms.setAttribute("d", armsPath(state.glyph));
    } else {
      const lens = eyePath(state.glyph);
      parts.lids.setAttribute("d", lens);
      parts.opening.setAttribute("d", lens);
      // The iris goes as the lids meet, and the lashes come once they have.
      parts.iris.style.opacity = String(1 - segment(state.glyph, 0.55, 0.95));
      parts.lashes.style.opacity = String(segment(state.glyph, 0.7, 1));
    }
    if (state.kind !== "blink") {
      const count = formatDuration(state.remainingMs ?? 0);
      if (parts.count.textContent !== count) parts.count.textContent = count;
      parts.line.style.transform = `scaleX(${state.left ?? 0})`;
    }
  }
}
