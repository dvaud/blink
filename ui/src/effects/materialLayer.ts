// A canvas of the material for long-lived overlay windows, and for the onboarding's preview of
// them. It replaces the material (with a fresh canvas) when the GPU context was lost, which
// happens after sleep or a driver reset; a lost context would otherwise leave the overlay blank
// until the app restarts.
//
// A still frame (reduced motion, and the hairline of the minimal reminders) is not drawn every
// frame: it is faded with the canvas's opacity, and drawn again only now and then.

import { log } from "../lib/log";
import type { Roles } from "./design";
import type { Frame } from "./frames";
import { createMaterial, MAX_PIXELS, OFF, RESOLUTION, type Material } from "./material";

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

/** The OS "reduce motion" setting: reminders then fade in and out as still images. */
export const prefersReducedMotion = () => reducedMotion.matches;

/** The light starts a little way into its drift, where it is already well spread. */
const TIME_OFFSET_SEC = 20;

/**
 * A still frame is drawn again this often. A web view may drop what was drawn while its window
 * was hidden (WebKitGTK does: the first frame is drawn before the window is shown), and a still
 * frame that is never drawn again would then stay blank for as long as the reminder lasts.
 */
const STILL_REDRAW_MS = 250;

export class MaterialLayer {
  private canvas: HTMLCanvasElement;
  private material: Material | null = null;
  private failed = false;
  private sleeping = false;
  private contextLost = false;
  private lastRoles: Roles | null = null;
  private readonly resolution: number;
  private readonly maxPixels: number;
  /** The still frame that is on the canvas, if any, and when it was drawn. */
  private drawn: string | null = null;
  private drawnAt = 0;

  private readonly onResize = () => {
    if (this.sleeping) return;
    this.material?.resize(); // a new size clears the canvas
    this.drawn = null;
  };

  private readonly onContextLost = (e: Event) => {
    e.preventDefault();
    this.contextLost = true;
    this.drawn = null;
    log.warn("material WebGL context lost");
  };

  private readonly onContextRestored = () => {
    this.contextLost = false;
    this.failed = false;
    this.drawn = null;
    this.material = null;
    if (this.lastRoles && !this.sleeping) {
      const mat = this.initMaterial(this.lastRoles);
      mat?.resize();
      mat?.render(OFF, 0);
    }
    log.info("material WebGL context restored");
  };

  /** `resolution`, `maxPixels`: see `createMaterial`. */
  constructor(canvas: HTMLCanvasElement, resolution = RESOLUTION, maxPixels = MAX_PIXELS) {
    this.canvas = canvas;
    this.resolution = resolution;
    this.maxPixels = maxPixels;
    this.attachCanvasListeners(this.canvas);
    window.addEventListener("resize", this.onResize);
  }

  private attachCanvasListeners(canvas: HTMLCanvasElement): void {
    canvas.addEventListener("webglcontextlost", this.onContextLost);
    canvas.addEventListener("webglcontextrestored", this.onContextRestored);
  }

  private detachCanvasListeners(canvas: HTMLCanvasElement): void {
    canvas.removeEventListener("webglcontextlost", this.onContextLost);
    canvas.removeEventListener("webglcontextrestored", this.onContextRestored);
  }

  private initMaterial(roles: Roles): Material | null {
    try {
      this.material = createMaterial(this.canvas, roles, this.resolution, this.maxPixels);
    } catch (err) {
      if (!this.contextLost) this.failed = true; // don't recompile (and log) on every reminder
      log.error(`material shader: ${err instanceof Error ? err.message : String(err)}`);
    }
    return this.material;
  }

  /**
   * Shrinks the drawing buffer to 1×1 while the window is hidden, releasing the full-screen GPU
   * framebuffer without giving up the compiled shader or WebGL context. The next `prepare()`
   * resizes it back before drawing.
   */
  sleep(): void {
    this.sleeping = true;
    if (this.canvas.width !== 1 || this.canvas.height !== 1) {
      this.canvas.width = 1;
      this.canvas.height = 1;
    }
    this.drawn = null;
  }

  /**
   * Gives the GPU context back. For a layer that goes before its page does (the preview): a page
   * may hold only so many contexts, and a canvas whose context was given back can't get another,
   * so the canvas goes with the layer.
   */
  destroy(): void {
    window.removeEventListener("resize", this.onResize);
    this.detachCanvasListeners(this.canvas);
    this.material?.destroy();
    this.material = null;
    this.canvas.remove();
  }

  /**
   * Gets ready to draw with `roles` and clears the canvas. Returns false when WebGL2 is not
   * available or the shader failed, so the page can fall back to CSS.
   */
  prepare(roles: Roles): boolean {
    this.sleeping = false;
    this.lastRoles = roles;
    if (this.contextLost || this.material?.isLost()) {
      this.material?.destroy();
      this.material = null;
      this.detachCanvasListeners(this.canvas);
      const fresh = this.canvas.cloneNode(false) as HTMLCanvasElement;
      this.canvas.replaceWith(fresh);
      this.canvas = fresh;
      this.attachCanvasListeners(this.canvas);
      this.contextLost = false;
      this.failed = false;
    }
    if (this.material) {
      this.material.setRoles(roles);
    } else if (!this.failed) {
      this.initMaterial(roles);
    }
    this.material?.resize();
    this.material?.render(OFF, 0);
    this.drawn = null;
    this.canvas.style.opacity = "";
    return this.material !== null;
  }

  /**
   * Draws `frame`; `elapsedMs` (since the reminder started) drives the drift of the light.
   * Returns false when nothing can be drawn (no WebGL2, or the GPU context was lost while the
   * reminder plays), so the page can show its CSS fallback for the rest of it.
   */
  render(frame: Frame, elapsedMs: number): boolean {
    this.sleeping = false;
    if (this.contextLost || !this.material || this.material.isLost()) return false;
    this.canvas.style.opacity = frame.fade >= 1 ? "" : String(frame.fade);
    if (!frame.still) {
      this.drawn = null;
      this.material.render(frame.u, TIME_OFFSET_SEC + elapsedMs / 1000);
      return true;
    }
    const key = JSON.stringify(frame.u);
    const now = performance.now();
    if (key !== this.drawn || now - this.drawnAt >= STILL_REDRAW_MS) {
      this.material.render(frame.u, TIME_OFFSET_SEC);
      this.drawn = key;
      this.drawnAt = now;
    }
    return true;
  }
}
