// Time-based easing and keyframes. Every window computes its animation from the same shared start
// time (set by the Rust core), so overlays on different monitors stay in step without talking to
// each other.

export const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
export const easeOutCubic = (t: number) => 1 - (1 - clamp01(t)) ** 3;
export const easeInOutCubic = (t: number) => {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2;
};

/** Maps `t` from the `[from, to]` window onto 0..1. */
export const segment = (t: number, from: number, to: number) => clamp01((t - from) / (to - from));

/** The blink nudge: grow to cover the screen, hold while the label shows, recede. */
export function blinkKeyframes(t: number): { progress: number; label: number } {
  const grow = easeInOutCubic(segment(t, 0, 0.42));
  const recede = easeInOutCubic(segment(t, 0.72, 1));
  const labelIn = easeOutCubic(segment(t, 0.3, 0.45));
  const labelOut = easeInOutCubic(segment(t, 0.62, 0.74));
  return { progress: grow * (1 - recede), label: labelIn * (1 - labelOut) };
}

/**
 * With reduced motion, a glow at `progress` is the full-cover frame (drawn at progress 1, or not
 * at all at 0) shown at `opacity`: it fades in and out instead of growing and receding.
 */
export function stillFrame(progress: number): { drawn: 0 | 1; opacity: number } {
  const opacity = clamp01(progress);
  return { drawn: opacity > 0 ? 1 : 0, opacity };
}

/** Runs `frame` on every animation frame until it returns false. Nothing runs while idle. */
export function animate(frame: (now: number) => boolean): Promise<void> {
  return new Promise((resolve) => {
    const step = () => {
      if (frame(Date.now())) requestAnimationFrame(step);
      else resolve();
    };
    requestAnimationFrame(step);
  });
}
