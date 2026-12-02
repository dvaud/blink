// Time-based easing and keyframes. Every window computes its animation from the same shared start
// time (set by the Rust core), so overlays on different monitors stay in step without talking to
// each other.

export const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
export const easeOutCubic = (t: number) => 1 - (1 - clamp01(t)) ** 3;
export const easeOutQuart = (t: number) => 1 - (1 - clamp01(t)) ** 4;
/** The gentlest of these: it never moves much faster than a steady pace would. */
export const easeInOutSine = (t: number) => 0.5 - 0.5 * Math.cos(Math.PI * clamp01(t));
export const easeInOutCubic = (t: number) => {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2;
};

/** Maps `t` from the `[from, to]` window onto 0..1. */
export const segment = (t: number, from: number, to: number) => clamp01((t - from) / (to - from));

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
