import { describe, expect, it } from "vitest";
import {
  STALLED_FRAME_MS,
  Waker,
  animate,
  clamp01,
  easeInOutCubic,
  easeInOutSine,
  easeOutCubic,
  easeOutQuart,
  segment,
  type FrameClock,
} from "./timeline";

/** A clock the test moves by hand: `frame()` delivers an animation frame, `pass(ms)` lets time go by. */
function fakeClock() {
  let now = 0;
  let nextId = 1;
  const frames = new Map<number, () => void>();
  const timers = new Map<number, { at: number; run: () => void }>();
  const clock: FrameClock = {
    now: () => now,
    requestFrame: (run) => (frames.set(nextId, run), nextId++),
    cancelFrame: (id) => void frames.delete(id),
    setTimer: (run, ms) => (timers.set(nextId, { at: now + ms, run }), nextId++),
    clearTimer: (id) => void timers.delete(id),
  };
  return {
    clock,
    /** Delivers the pending animation frame, 16 ms later. */
    frame() {
      now += 16;
      const pending = [...frames.entries()];
      frames.clear();
      for (const [, run] of pending) run();
    },
    /** Lets `ms` go by without animation frames; timers that come due run. */
    pass(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].run();
      }
      now = end;
    },
    waiting: () => frames.size + timers.size,
  };
}

describe("animate", () => {
  it("runs on animation frames until the frame function says it is done", async () => {
    const t = fakeClock();
    const seen: number[] = [];
    const done = animate((now) => seen.push(now) < 3, t.clock);
    t.frame();
    t.frame();
    t.frame();
    await done;
    expect(seen).toEqual([16, 32, 48]);
    // Nothing is left behind: no frame requested, no timer running.
    expect(t.waiting()).toBe(0);
  });

  it("still ends when no animation frame comes: a timer runs the frames instead", async () => {
    const t = fakeClock();
    const seen: number[] = [];
    // A three second reminder in a window that is not on screen.
    const done = animate((now) => (seen.push(now), now < 3000), t.clock);
    t.pass(10_000);
    await done;
    expect(seen).toEqual([1, 2, 3].map((n) => n * STALLED_FRAME_MS));
    expect(t.waiting()).toBe(0);
  });

  it("does not run a frame twice when a frame and the timer are both pending", async () => {
    const t = fakeClock();
    let frames = 0;
    const done = animate(() => ++frames < 100, t.clock);
    for (let i = 0; i < 99; i++) t.frame();
    t.pass(5 * STALLED_FRAME_MS);
    t.frame();
    await done;
    // 99 animation frames, then one frame by the timer; the frame after it was the last.
    expect(frames).toBe(100);
  });

  it("asks for no frames while the frame function rests, then goes on", async () => {
    const t = fakeClock();
    const seen: number[] = [];
    // Draws, then rests 22 ms after each draw: as a break does once its lid has closed.
    const done = animate((now) => {
      seen.push(now);
      return seen.length < 3 ? 22 : false;
    }, t.clock);
    t.frame();
    expect(seen).toEqual([16]);
    // Resting: a frame delivered now would run nothing.
    t.frame();
    expect(seen).toEqual([16]);
    t.pass(22);
    t.frame();
    expect(seen).toEqual([16, 70]);
    t.pass(22);
    t.frame();
    await done;
    expect(seen).toEqual([16, 70, 108]);
    expect(t.waiting()).toBe(0);
  });

  it("still ends when no animation frame comes after a rest", async () => {
    const t = fakeClock();
    let frames = 0;
    const done = animate(() => (++frames < 3 ? 22 : false), t.clock);
    t.pass(10_000);
    await done;
    expect(frames).toBe(3);
    expect(t.waiting()).toBe(0);
  });

  it("asks for the next frame at once when woken during a rest", async () => {
    const t = fakeClock();
    const waker = new Waker();
    const seen: number[] = [];
    const done = animate(
      (now) => {
        seen.push(now);
        return seen.length < 2 ? 40 : false;
      },
      t.clock,
      waker,
    );
    t.frame();
    expect(seen).toEqual([16]);
    t.pass(10);
    waker.wake();
    t.frame();
    await done;
    expect(seen).toEqual([16, 42]);
    expect(t.waiting()).toBe(0);
    // Woken when nothing rests: nothing happens.
    waker.wake();
    expect(t.waiting()).toBe(0);
  });

  it("takes a rest of zero, or no number, as the next frame", async () => {
    const t = fakeClock();
    const results: (number | boolean)[] = [0, Number.NaN, true, false];
    let i = 0;
    const done = animate(() => results[i++], t.clock);
    t.frame();
    t.frame();
    t.frame();
    t.frame();
    await done;
    expect(i).toBe(4);
  });

  it("rejects when the frame function throws, instead of never ending", async () => {
    const t = fakeClock();
    const done = animate(() => {
      throw new Error("boom");
    }, t.clock);
    t.frame();
    await expect(done).rejects.toThrow("boom");
    expect(t.waiting()).toBe(0);
  });
});

describe("easing", () => {
  it("starts at 0, ends at 1 and clamps outside", () => {
    for (const ease of [clamp01, easeOutCubic, easeOutQuart, easeInOutCubic, easeInOutSine]) {
      expect(ease(0)).toBe(0);
      expect(ease(1)).toBe(1);
      expect(ease(-2)).toBe(0);
      expect(ease(3)).toBe(1);
    }
    expect(easeInOutCubic(0.5)).toBeCloseTo(0.5);
    expect(easeInOutSine(0.5)).toBeCloseTo(0.5);
  });

  it("maps a time window onto 0..1", () => {
    expect(segment(1500, 1000, 2000)).toBe(0.5);
    expect(segment(500, 1000, 2000)).toBe(0);
    expect(segment(2500, 1000, 2000)).toBe(1);
  });
});
