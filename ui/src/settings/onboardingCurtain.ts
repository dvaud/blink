// Pure frame math for the onboarding's WebGL2 light:
// 1. The persistent eyelid curtain that opens the tour, bridges Act I -> Act II (close -> swap ->
//    open), and closes the outro.
// 2. Act I's living background light, which breathes continuously and performs periodic translucent
//    eyelid blinks in sync with the hero eye emblem.

import { LID } from "../effects/design";
import type { Frame } from "../effects/frames";
import { OFF } from "../effects/material";
import { clamp01, easeInOutCubic, easeInOutSine, segment } from "../effects/timeline";

/** Durations (ms) of the eyelid curtain's phases. */
export const CURTAIN_TIME = {
  /** Closing the lid from open to full night sky. */
  close: 420,
  /** Brief beat at full closure so the step swap is completely hidden behind the night sky. */
  hold: 70,
  /** Lifting the lid from full night sky back to clear, with a brief brightening beat. */
  open: 640,
  /** The brightening beat at the start of a lift (mirrors a break ending). */
  brighten: 180,
  /** `reveal`: how long the lids stay closed over Settings before they lift (the user asked for a beat here). */
  settle: 450,
} as const;

export const BLINK_TRANSITION_MS = CURTAIN_TIME.close + CURTAIN_TIME.hold + CURTAIN_TIME.open;

export type CurtainMode = "opening" | "closing" | "blink" | "reveal";

export interface CurtainState {
  frame: Frame;
  /** True once the curtain has reached full closure and the content underneath can safely swap. */
  pastApex: boolean;
  /** True once the curtain has finished its animation. */
  done: boolean;
}

const CLEAR: Frame = { u: OFF, fade: 0, still: true };

/**
 * Computes one frame of the persistent onboarding curtain `ms` after `mode` started.
 * Under `reduced` (OS "reduce motion") every curtain completes immediately with no moving lid.
 */
export function curtainFrame(mode: CurtainMode, ms: number, reduced: boolean): CurtainState {
  if (reduced) {
    return { frame: CLEAR, pastApex: true, done: true };
  }
  const t = Math.max(0, ms);
  const { close, hold, open, brighten, settle } = CURTAIN_TIME;

  // Leaving the tour for Settings: the lids rest closed for a beat, then lift.
  if (mode === "reveal") {
    return curtainFrame("opening", Math.max(0, t - settle), false);
  }

  if (mode === "opening") {
    if (t >= open) return { frame: CLEAR, pastApex: true, done: true };
    const liftP = easeInOutCubic(segment(t, brighten * 0.45, open));
    const lid = LID.closed * (1 - liftP);
    const lift = segment(t, 0, brighten) * (1 - segment(t, brighten, open * 0.72));
    const edge = 0.55 * (1 - liftP);
    return {
      frame: {
        u: { ...OFF, lid, deep: 1, lift, edge },
        fade: 1,
        still: false,
      },
      pastApex: true,
      done: false,
    };
  }

  if (mode === "closing") {
    const p = clamp01(t / close);
    const ease = easeInOutCubic(p);
    const lid = 0.06 + (LID.closed - 0.06) * ease;
    const lower = 0.16 * Math.sin(p * Math.PI);
    const deep = clamp01(ease * 1.18);
    const edge = 0.78 * (1 - 0.35 * ease);
    return {
      frame: {
        u: { ...OFF, lid, lower, deep, edge },
        fade: 1,
        still: false,
      },
      pastApex: t >= close,
      done: t >= close,
    };
  }

  // Full eyelid blink transition: close -> brief night-sky hold -> lift back open.
  if (t < close) {
    const c = curtainFrame("closing", t, false);
    return { ...c, pastApex: false, done: false };
  }
  if (t < close + hold) {
    return {
      frame: {
        u: { ...OFF, lid: LID.closed, deep: 1, edge: 0.45 },
        fade: 1,
        still: false,
      },
      pastApex: true,
      done: false,
    };
  }
  return curtainFrame("opening", t - close - hold, false);
}

/** Timing (ms) of Act I's living translucent double-lid blink. */
export const HERO_BLINK = {
  /** Period between automatic soft blinks on Act I. */
  every: 4600,
  /** Delay before the first automatic blink after Act I opens. */
  firstAt: 1300,
  close: 520,
  dwell: 110,
  open: 640,
  total: 1270,
} as const;

/**
 * How closed the hero eye is (`0` = open, `1` = closed) `blinkMs` into a hero blink, or `0`
 * when no blink is running (`blinkMs === null`). Drives both the WebGL2 lids and the SVG eye.
 */
export function heroBlinkDip(blinkMs: number | null): number {
  if (blinkMs === null || blinkMs < 0 || blinkMs >= HERO_BLINK.total) return 0;
  const { close, dwell, total } = HERO_BLINK;
  return easeInOutSine(segment(blinkMs, 0, close)) * (1 - easeInOutSine(segment(blinkMs, close + dwell, total)));
}

/**
 * One frame of Act I's living background light: breathing silk edges, translucent arched lids,
 * periodic double-lid blinks, and subtle hover swell when the user interacts with the hero.
 */
export function heroLightFrame(elapsedMs: number, blinkMs: number | null, hoverBoost: number, reduced: boolean): Frame {
  const boost = clamp01(hoverBoost);
  if (reduced) {
    return {
      u: { ...OFF, edge: 0.72, lid: 0.115, lower: 0.06, deep: 0 },
      fade: 1,
      still: true,
    };
  }
  const t = Math.max(0, elapsedMs) / 1000;
  const breath = 0.5 + 0.5 * Math.sin(t * 0.95);
  const dip = heroBlinkDip(blinkMs);

  const edge = clamp01(0.64 + 0.14 * breath + 0.18 * boost + 0.22 * dip);
  const lid = 0.09 + 0.028 * breath + 0.025 * boost + 0.16 * dip;
  const lower = 0.048 + 0.016 * breath + 0.015 * boost + 0.095 * dip;

  return {
    u: { ...OFF, edge, lid, lower, deep: 0 },
    fade: 1,
    still: false,
  };
}
