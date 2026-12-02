// A full-window canvas of the material for long-lived overlay windows. It replaces the material
// (with a fresh canvas) when the GPU context was lost, which happens after sleep or a driver
// reset; a lost context would otherwise leave the overlay blank until the app restarts.
//
// A still frame (reduced motion) is drawn once and then only faded with the canvas's opacity.

import { log } from "../lib/log";
import type { Roles } from "./design";
import type { Frame } from "./frames";
import { createMaterial, OFF, type Material } from "./material";

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

/** The OS "reduce motion" setting: reminders then fade in and out as still images. */
export const prefersReducedMotion = () => reducedMotion.matches;

/** The light starts a little way into its drift, where it is already well spread. */
const TIME_OFFSET_SEC = 20;

export class MaterialLayer {
  private canvas: HTMLCanvasElement;
  private material: Material | null = null;
  private failed = false;
  /** The still frame that is on the canvas, if any. */
  private drawn: string | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    window.addEventListener("resize", () => {
      this.material?.resize(); // a new size clears the canvas
      this.drawn = null;
    });
  }

  /**
   * Gets ready to draw with `roles` and clears the canvas. Returns false when WebGL2 is not
   * available or the shader failed, so the page can fall back to CSS.
   */
  prepare(roles: Roles): boolean {
    if (this.material?.isLost()) {
      this.material.destroy();
      this.material = null;
      const fresh = this.canvas.cloneNode(false) as HTMLCanvasElement;
      this.canvas.replaceWith(fresh);
      this.canvas = fresh;
    }
    if (this.material) {
      this.material.setRoles(roles);
    } else if (!this.failed) {
      try {
        this.material = createMaterial(this.canvas, roles);
      } catch (err) {
        this.failed = true; // don't recompile (and log) on every reminder
        log.error(`material shader: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    this.material?.resize();
    this.material?.render(OFF, 0);
    this.drawn = null;
    this.canvas.style.opacity = "";
    return this.material !== null;
  }

  /** Draws `frame`; `elapsedMs` (since the reminder started) drives the drift of the light. */
  render(frame: Frame, elapsedMs: number): void {
    this.canvas.style.opacity = frame.fade >= 1 ? "" : String(frame.fade);
    if (!frame.still) {
      this.drawn = null;
      this.material?.render(frame.u, TIME_OFFSET_SEC + elapsedMs / 1000);
      return;
    }
    const key = JSON.stringify(frame.u);
    if (key !== this.drawn) {
      this.material?.render(frame.u, TIME_OFFSET_SEC);
      this.drawn = key;
    }
  }
}
