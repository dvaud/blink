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

/**
 * A page gets no animation frames while its window is not on screen (the display is asleep, the
 * window is covered or was never shown). An animation must still come to its end then: a
 * reminder that waits for its next frame would otherwise play whenever the window is seen
 * again, minutes late, and block every reminder after it until then. So a frame that takes this
 * long is run by a timer instead.
 */
export const STALLED_FRAME_MS = 1000;

/** What `animate` needs from the page; tests pass their own. */
export interface FrameClock {
  now(): number;
  requestFrame(run: () => void): number;
  cancelFrame(id: number): void;
  setTimer(run: () => void, ms: number): number;
  clearTimer(id: number): void;
}

const pageClock = (): FrameClock => ({
  now: () => Date.now(),
  requestFrame: (run) => requestAnimationFrame(run),
  cancelFrame: (id) => cancelAnimationFrame(id),
  setTimer: (run, ms) => window.setTimeout(run, ms),
  clearTimer: (id) => window.clearTimeout(id),
});

/**
 * Cuts a rest of `animate` short: when something changes what the frame function draws (a break
 * ends, a reminder comes) while it rests, the next frame is asked for now, not when the rest ends.
 */
export class Waker {
  private run: (() => void) | null = null;

  /** Asks for the next frame now if the animation rests; does nothing otherwise. */
  wake(): void {
    const run = this.run;
    this.run = null;
    run?.();
  }

  /** @internal What `wake` runs while an animation rests (null while it doesn't). */
  onWake(run: (() => void) | null): void {
    this.run = run;
  }
}

/**
 * Runs `frame` on every animation frame until it returns false; nothing runs while idle. Frames
 * that don't come are run by a timer (`STALLED_FRAME_MS`), so it always ends. Rejects if `frame`
 * throws.
 *
 * `frame` may return a number instead of true: nothing changes on screen for that many
 * milliseconds, so no frame is asked for until then (or until `waker` wakes it). A frame that
 * draws nothing still costs something: on macOS each one wakes the page, and the compositor in
 * the app's own process.
 */
export function animate(
  frame: (now: number) => boolean | number,
  clock: FrameClock = pageClock(),
  waker?: Waker,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let requested = 0;
    let timer = 0;
    /** Asks for the next frame, and for the timer that runs it if no frame comes. */
    const next = () => {
      waker?.onWake(null);
      clock.clearTimer(timer);
      requested = clock.requestFrame(step);
      timer = clock.setTimer(step, STALLED_FRAME_MS);
    };
    const step = () => {
      clock.cancelFrame(requested);
      clock.clearTimer(timer);
      let more: boolean | number;
      try {
        more = frame(clock.now());
      } catch (err) {
        reject(err);
        return;
      }
      if (more === false) {
        resolve();
        return;
      }
      if (typeof more === "number" && more > 0) {
        timer = clock.setTimer(next, more);
        waker?.onWake(next);
        return;
      }
      next();
    };
    next();
  });
}
