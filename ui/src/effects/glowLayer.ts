// A full-window glow canvas for long-lived overlay windows. It wraps a GlowMorph and replaces it
// (with a fresh canvas) when the GPU context was lost, which happens after sleep or a driver
// reset; a lost context would otherwise leave the overlay blank until the app restarts.
//
// With the OS "reduce motion" setting on, the glow doesn't grow or drift: it is drawn once as a
// still, full-cover image and the canvas fades in and out with the progress value.

import { log } from "../lib/log";
import { createGlowMorph, type GlowMorph, type GlowMorphOptions } from "./glowMorph";
import { stillFrame } from "./timeline";

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

export class GlowLayer {
  private canvas: HTMLCanvasElement;
  private morph: GlowMorph | null = null;
  private failed = false;
  /** With reduced motion, the progress of the still frame on the canvas (0 or 1), if any. */
  private still: number | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    window.addEventListener("resize", () => {
      this.morph?.resize(); // clears the canvas
      this.still = null;
    });
  }

  /**
   * Gets ready to draw with `options` and clears the canvas. Returns false when WebGL2 is not
   * available or the shader failed, so the page can fall back to CSS.
   */
  prepare(options: GlowMorphOptions): boolean {
    if (this.morph?.isLost()) {
      this.morph.destroy();
      this.morph = null;
      const fresh = this.canvas.cloneNode(false) as HTMLCanvasElement;
      this.canvas.replaceWith(fresh);
      this.canvas = fresh;
    }
    if (this.morph) {
      this.morph.update(options);
    } else if (!this.failed) {
      try {
        this.morph = createGlowMorph(this.canvas, options);
      } catch (err) {
        this.failed = true; // don't recompile (and log) on every nudge
        log.error(`glow shader: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    this.morph?.resize();
    this.morph?.render(0, 0);
    this.still = 0;
    this.canvas.style.opacity = "";
    return this.morph !== null;
  }

  render(progress: number, timeSec: number): void {
    if (!reducedMotion.matches) {
      this.canvas.style.opacity = "";
      this.still = null;
      this.morph?.render(progress, timeSec);
      return;
    }
    const { drawn, opacity } = stillFrame(progress);
    this.canvas.style.opacity = String(opacity);
    // The frame never changes, so only draw it when it appears or the canvas was cleared.
    if (drawn !== this.still) {
      this.morph?.render(drawn, 0);
      this.still = drawn;
    }
  }
}
