import { describe, expect, it } from "vitest";
import { LID, MINI, NUDGE_STRENGTH, TIME } from "./design";
import { BREAK_OUT_MS, breakFrame, miniBreakFrame, miniNudgeFrame, nudgeFrame, pillFrame, warningFrame, type WarningTimes } from "./frames";
import { OFF } from "./material";

const N = TIME.nudge;

describe("nudgeFrame", () => {
  it("starts and ends with nothing on screen", () => {
    for (const duration of [1000, N.total, 3000, 30_000]) {
      expect(nudgeFrame(0, duration, false)).toMatchObject({ u: OFF, label: 0 });
      expect(nudgeFrame(duration, duration, false)).toMatchObject({ u: OFF, label: 0 });
    }
  });

  it("comes up slowly: a third of the way into the fade-in, the light is still faint", () => {
    expect(nudgeFrame(N.edgeIn / 3, N.total, false).u.edge).toBeLessThan(0.2);
    expect(nudgeFrame(N.edgeIn / 3, N.total, false).u.lid).toBe(0);
    expect(nudgeFrame(N.edgeIn, N.total, false).u.edge).toBe(1);
  });

  it("nothing is sudden: the lid and the word take most of a second to arrive, at an even pace", () => {
    const at = (ms: number) => nudgeFrame(ms, N.total, false);
    const closing = [0.25, 0.5, 0.75].map((share) => at(N.lidStart + N.lidClose * share).u.lid / LID.blink);
    expect(closing[0]).toBeCloseTo(0.146);
    expect(closing[1]).toBeCloseTo(0.5);
    expect(closing[2]).toBeCloseTo(0.854);
    // The word is half there when the lid is most of the way down, and never jumps.
    const closed = N.lidStart + N.lidClose;
    expect(at(closed - N.wordIn).label).toBe(0);
    expect(at(closed - N.wordIn / 2).label).toBeCloseTo(0.5);
    for (let ms = 0; ms < N.total; ms += 16) {
      expect(Math.abs(at(ms + 16).label - at(ms).label)).toBeLessThan(0.05);
    }
  });

  it("at the designed length: the edges light up, the lid dips once and the word shows while it is down", () => {
    const closed = N.lidStart + N.lidClose;
    const down = nudgeFrame(closed + N.lidDwell / 2, N.total, false);
    expect(down.u.edge).toBe(1);
    expect(down.u.lid).toBeCloseTo(LID.blink);
    // The lower lid has come up to meet it, by less.
    expect(down.u.lower).toBeCloseTo(LID.lower);
    expect(LID.lower).toBeLessThan(LID.blink);
    expect(down.label).toBe(1);
    expect(down).toMatchObject({ fade: NUDGE_STRENGTH, still: false });
    // Open again before the edge light has gone: they leave together.
    const open = nudgeFrame(closed + N.lidDwell + N.lidOpen, N.total, false);
    expect(open.u.lid).toBeCloseTo(0);
    expect(open.u.edge).toBeGreaterThan(0.4);
    expect(open.label).toBeCloseTo(0);
  });

  it("a longer nudge holds the edge light and blinks again", () => {
    const dips = (duration: number) => {
      let count = 0;
      let wasDown = false;
      for (let ms = 0; ms <= duration; ms += 10) {
        const isDown = nudgeFrame(ms, duration, false).u.lid > LID.blink * 0.9;
        if (isDown && !wasDown) count += 1;
        wasDown = isDown;
      }
      return count;
    };
    expect(dips(N.total)).toBe(1);
    expect(dips(5000)).toBe(1);
    expect(dips(6000)).toBe(2);
    expect(dips(10_000)).toBe(4);
    // The edge light stays on between the blinks.
    expect(nudgeFrame(2500, 5000, false).u.edge).toBe(1);
  });

  it("a shorter nudge plays the same blink faster", () => {
    const half = N.total / 2;
    const down = nudgeFrame((N.lidStart + N.lidClose + N.lidDwell / 2) / 2, half, false);
    expect(down.u.lid).toBeCloseTo(LID.blink);
    expect(down.label).toBe(1);
  });

  it("with reduced motion: one still frame that fades in and out", () => {
    const frames = [100, 1200, N.total - 100].map((ms) => nudgeFrame(ms, N.total, true));
    for (const frame of frames) {
      expect(frame.still).toBe(true);
      expect(frame.u).toEqual({ ...OFF, edge: 1, lid: LID.blink, lower: LID.lower });
    }
    expect(frames.map((frame) => frame.label)).toEqual([0.2, 1, expect.closeTo(1 / 6)]);
    // The image is as quiet as the moving nudge; the word is not dimmed with it.
    expect(frames[1].fade).toBe(NUDGE_STRENGTH);
    expect(frames[0].fade).toBeCloseTo(0.2 * NUDGE_STRENGTH);
  });
});

const warning = (ms: number, more: Partial<WarningTimes> = {}): WarningTimes => ({
  ms,
  lengthMs: 10_000,
  endedMs: null,
  breakFollows: false,
  ...more,
});

describe("warningFrame", () => {
  it("light leaks from behind the pill and grows with the countdown", () => {
    const early = warningFrame(warning(1000), false);
    const late = warningFrame(warning(6000), false);
    expect(early.u.leak).toBeGreaterThan(0.2);
    expect(late.u.leak).toBeGreaterThan(early.u.leak);
    expect(early.u.edge).toBe(0);
    expect(late.u.edge).toBe(0);
    expect(late.done).toBe(false);
  });

  it("the screen edges light up over the last three seconds", () => {
    expect(warningFrame(warning(7000), false).u.edge).toBe(0);
    expect(warningFrame(warning(8500), false).u.edge).toBeCloseTo(0.45);
    expect(warningFrame(warning(10_000), false).u).toMatchObject({ edge: 0.9, leak: 1 });
    // A warning shorter than that swells from its start.
    expect(warningFrame(warning(1000, { lengthMs: 2000 }), false).u.edge).toBeCloseTo(0.45);
  });

  it("holds its last frame until the end arrives (the scheduler ticks twice a second)", () => {
    expect(warningFrame(warning(10_400), false)).toMatchObject({ u: { edge: 0.9, leak: 1 }, done: false });
  });

  it("when the break starts, the light fades under the closing lid", () => {
    const at = (since: number) => warningFrame(warning(10_000 + since, { endedMs: 10_000, breakFollows: true }), false);
    const [from, to] = TIME.breakIn.edgeOut;
    expect(at(from).u.edge).toBe(0.9);
    expect(at(TIME.breakIn.leakOut).u.leak).toBe(0);
    expect(at(to - 1).done).toBe(false);
    expect(at(to)).toMatchObject({ u: OFF, done: true });
  });

  it("started early, it fades from where it was", () => {
    const frame = warningFrame(warning(2000, { endedMs: 2000, breakFollows: true }), false);
    expect(frame.u.edge).toBe(0);
    expect(frame.u.leak).toBeCloseTo(0.22 + 0.78 * 0.2);
  });

  it("skipped or snoozed, it leaves with the pill", () => {
    const at = (since: number) => warningFrame(warning(9000 + since, { endedMs: 9000 }), false);
    expect(at(0).u.edge).toBeGreaterThan(0);
    expect(at(TIME.warning.pillOut / 2).u.leak).toBeCloseTo(at(0).u.leak / 2);
    expect(at(TIME.warning.pillOut)).toMatchObject({ u: OFF, done: true });
  });

  it("with reduced motion: a still light behind the pill that fades in and out", () => {
    const running = warningFrame(warning(5000), true);
    expect(running).toMatchObject({ u: { ...OFF, leak: 0.6 }, fade: 1, still: true, done: false });
    expect(warningFrame(warning(250), true).fade).toBe(0.5);
    const gone = warningFrame(warning(10_000 + TIME.reduced.fadeOut, { endedMs: 10_000, breakFollows: true }), true);
    expect(gone).toMatchObject({ fade: 0, done: true });
  });
});

describe("pillFrame", () => {
  it("slides in, counts down and never shows 0", () => {
    expect(pillFrame(warning(0), false)).toMatchObject({ opacity: 0, slide: 1, remaining: 1, secs: 10 });
    expect(pillFrame(warning(TIME.warning.pillIn), false)).toMatchObject({ opacity: 1, slide: 0 });
    expect(pillFrame(warning(2500), false)).toMatchObject({ remaining: 0.75, secs: 8 });
    expect(pillFrame(warning(10_300), false)).toMatchObject({ opacity: 1, remaining: 0, secs: 1, done: false });
  });

  it("fades where it is once the warning has ended", () => {
    const half = pillFrame(warning(4000 + TIME.warning.pillOut / 2, { endedMs: 4000 }), false);
    expect(half).toMatchObject({ opacity: 0.5, slide: 0, remaining: 0.6, secs: 6, done: false });
    expect(pillFrame(warning(4000 + TIME.warning.pillOut, { endedMs: 4000 }), false)).toMatchObject({ opacity: 0, done: true });
  });

  it("with reduced motion it fades in without sliding", () => {
    expect(pillFrame(warning(250), true)).toMatchObject({ opacity: 0.5, slide: 0 });
  });
});

describe("breakFrame", () => {
  const I = TIME.breakIn;
  const running = (ms: number, lengthMs = 20_000) => ({ ms, lengthMs, leavingMs: null });

  it("the lid closes into a night sky and the text appears", () => {
    expect(breakFrame(running(0), "short", false)).toMatchObject({ u: OFF, text: 0, left: 1, done: false });
    const closed = breakFrame(running(I.lid), "short", false);
    expect(closed.u).toMatchObject({ lid: LID.closed, deep: 1, bloom: 0, lift: 0 });
    expect(closed.text).toBe(1);
    expect(breakFrame(running(5000), "short", false).left).toBe(0.75);
  });

  it("only the long break has blooms and a ring", () => {
    const at = I.ring + I.bloom;
    expect(breakFrame(running(at), "short", false).u.bloom).toBe(0);
    expect(breakFrame(running(at), "long", false).u.bloom).toBe(1);
  });

  it("the ring breathes in for 4 s and out for 6 s", () => {
    const breath = (sinceRing: number) => breakFrame(running(I.ring + sinceRing, 300_000), "long", false);
    expect(breath(0)).toMatchObject({ u: { breath: 0 }, inhale: true });
    expect(breath(2000).u.breath).toBeCloseTo(0.5);
    expect(breath(4000).u.breath).toBeCloseTo(1);
    expect(breath(4000).inhale).toBe(false);
    expect(breath(7000).u.breath).toBeCloseTo(0.5);
    expect(breath(10_000)).toMatchObject({ inhale: true });
    expect(breath(10_000).u.breath).toBeCloseTo(0);
  });

  it("at the end the sky brightens for a beat, then the lid lifts", () => {
    const O = TIME.breakOut;
    const leaving = (out: number) => breakFrame({ ms: 20_000 + out, lengthMs: 20_000, leavingMs: out }, "long", false);
    expect(leaving(O.brighten).u).toMatchObject({ lid: LID.closed, lift: 1, bloom: 0 });
    expect(leaving(O.textOut).text).toBe(0);
    expect(leaving(BREAK_OUT_MS - 1).done).toBe(false);
    expect(leaving(BREAK_OUT_MS)).toMatchObject({ u: { lid: 0, lift: 0 }, done: true });
  });

  it("left during its start, it lifts from where the lid was", () => {
    const frame = breakFrame({ ms: I.lid / 2, lengthMs: 20_000, leavingMs: 0 }, "short", false);
    expect(frame.u.lid).toBeCloseTo(LID.closed / 2);
  });

  it("with reduced motion: a still night sky that fades, and no breathing", () => {
    const frame = breakFrame(running(5000), "long", true);
    expect(frame).toMatchObject({ u: { ...OFF, lid: LID.closed, deep: 1, bloom: 1, breath: 0.5 }, fade: 1, still: true, text: 1 });
    expect(breakFrame(running(250), "short", true).fade).toBe(0.5);
    const R = TIME.reduced;
    expect(breakFrame({ ms: 20_000, lengthMs: 20_000, leavingMs: R.fadeOut }, "short", true)).toMatchObject({ fade: 0, text: 0, done: true });
  });
});

describe("miniNudgeFrame", () => {
  const M = TIME.mini;
  const one = M.blink.close + M.blink.dwell + M.blink.open;
  const pair = 2 * one + M.between;
  /** When the first blink of a nudge of the designed length starts. */
  const first = M.chipIn + (N.total - M.chipIn - M.chipOut - pair) / 2;
  const at = (ms: number, duration: number = N.total) => miniNudgeFrame(ms, duration, false);

  it("is a hairline and a chip: no edge light, no lid, nothing that covers the screen", () => {
    for (let ms = 0; ms <= N.total; ms += 50) {
      expect(at(ms)).toMatchObject({ u: { ...OFF, hair: 1 }, still: true });
    }
  });

  it("starts and ends with nothing on screen, and is never stronger than the nudge", () => {
    for (const duration of [1000, N.total, 12_000]) {
      expect(at(0, duration)).toMatchObject({ fade: 0, chip: 0 });
      expect(at(duration, duration)).toMatchObject({ fade: 0, chip: 0 });
      for (let ms = 0; ms <= duration; ms += 25) expect(at(ms, duration).fade).toBeLessThanOrEqual(MINI.strength);
    }
    expect(at(N.total / 2).fade).toBeCloseTo(MINI.strength);
  });

  it("the small eye blinks twice while the chip is fully there", () => {
    expect(at(first).glyph).toBe(0);
    const shut = at(first + M.blink.close + M.blink.dwell / 2);
    expect(shut).toMatchObject({ glyph: 1, chip: 1 });
    expect(at(first + one + M.between / 2).glyph).toBe(0);
    expect(at(first + one + M.between + M.blink.close + M.blink.dwell / 2).glyph).toBe(1);
    expect(at(first + pair).glyph).toBe(0);
    // Twice, and no more.
    let blinks = 0;
    for (let ms = 0, wasShut = false; ms <= N.total; ms += 10) {
      const isShut = at(ms).glyph > 0.9;
      if (isShut && !wasShut) blinks += 1;
      wasShut = isShut;
    }
    expect(blinks).toBe(2);
  });

  it("a shorter nudge plays faster and still blinks twice; a longer one blinks twice again", () => {
    const count = (duration: number) => {
      let blinks = 0;
      for (let ms = 0, wasShut = false; ms <= duration; ms += 5) {
        const isShut = at(ms, duration).glyph > 0.9;
        if (isShut && !wasShut) blinks += 1;
        wasShut = isShut;
      }
      return blinks;
    };
    expect(count(1000)).toBe(2);
    expect(count(6000)).toBe(4);
    expect(count(12_000)).toBeGreaterThanOrEqual(6);
  });

  it("with reduced motion it is a still chip that fades: the eye half closed, never blinking", () => {
    const mid = miniNudgeFrame(N.total / 2, N.total, true);
    expect(mid).toMatchObject({ u: { ...OFF, hair: 1 }, still: true, chip: 1, glyph: MINI.still });
    expect(mid.fade).toBeCloseTo(MINI.strength);
    for (let ms = 0; ms <= N.total; ms += 100) expect(miniNudgeFrame(ms, N.total, true).glyph).toBe(MINI.still);
    expect(miniNudgeFrame(0, N.total, true)).toMatchObject({ fade: 0, chip: 0 });
    expect(miniNudgeFrame(N.total, N.total, true)).toMatchObject({ fade: 0, chip: 0 });
  });
});

describe("miniBreakFrame", () => {
  const I = TIME.breakIn;
  const running = (ms: number, lengthMs = 20_000) => ({ ms, lengthMs, leavingMs: null });
  const leaving = (out: number, lengthMs = 20_000) => ({ ms: lengthMs + out, lengthMs, leavingMs: out });

  it("never closes the screen: only the hairline is drawn, as a still image", () => {
    for (const kind of ["short", "long"] as const) {
      for (let ms = 0; ms <= 20_000; ms += 250) {
        const { u, still } = miniBreakFrame(running(ms), kind, false);
        expect(u).toEqual({ ...OFF, hair: 1 });
        expect(still).toBe(true);
      }
    }
  });

  it("the eye closes as the lid would, and the line of light runs out with the time", () => {
    expect(miniBreakFrame(running(0), "short", false)).toMatchObject({ fade: 0, chip: 0, glyph: 0, left: 1, done: false });
    const closed = miniBreakFrame(running(I.lid), "short", false);
    expect(closed).toMatchObject({ chip: 1, glyph: 1 });
    expect(closed.fade).toBeCloseTo(MINI.strength);
    expect(miniBreakFrame(running(5000), "short", false).left).toBe(0.75);
    expect(miniBreakFrame(running(15_000), "short", false).glyph).toBe(1);
  });

  it("in a long break the figure raises its arms as the breath comes in, and the hairline swells with it", () => {
    const breath = (sinceRing: number) => miniBreakFrame(running(I.ring + sinceRing, 300_000), "long", false);
    expect(breath(10_000).glyph).toBeCloseTo(0);
    expect(breath(12_000).glyph).toBeCloseTo(0.5);
    expect(breath(14_000).glyph).toBeCloseTo(1);
    expect(breath(17_000).glyph).toBeCloseTo(0.5);
    expect(breath(14_000).fade).toBeCloseTo(MINI.strength);
    expect(breath(20_000).fade).toBeCloseTo(MINI.strength * (1 - MINI.settle));
  });

  it("at the end the hairline brightens for a beat, the eye opens, and it is gone", () => {
    const O = TIME.breakOut;
    const bright = miniBreakFrame(leaving(O.brighten), "short", false);
    expect(bright).toMatchObject({ u: { lift: 1 }, fade: 1, glyph: 1, chip: 1, done: false });
    const opening = miniBreakFrame(leaving((O.brighten + BREAK_OUT_MS) / 2), "short", false);
    expect(opening.glyph).toBeCloseTo(0.5);
    expect(miniBreakFrame(leaving(BREAK_OUT_MS), "short", false)).toMatchObject({ fade: 0, chip: 0, glyph: 0, done: true });
  });

  it("a skipped break leaves the same way, from wherever it was", () => {
    const skipped = (out: number) => miniBreakFrame({ ms: 6000 + out, lengthMs: 20_000, leavingMs: out }, "short", false);
    expect(skipped(0)).toMatchObject({ chip: 1, glyph: 1, done: false });
    expect(skipped(BREAK_OUT_MS)).toMatchObject({ fade: 0, chip: 0, done: true });
  });

  it("with reduced motion it is a still chip that fades in and out", () => {
    const R = TIME.reduced;
    const short = miniBreakFrame(running(5000), "short", true);
    expect(short).toMatchObject({ u: { ...OFF, hair: 1 }, still: true, chip: 1, glyph: 1, left: 0.75, done: false });
    expect(short.fade).toBeCloseTo(MINI.strength);
    for (const ms of [5000, 9000, 13_000]) expect(miniBreakFrame(running(ms, 300_000), "long", true).glyph).toBe(0.5);
    expect(miniBreakFrame(running(0), "short", true)).toMatchObject({ fade: 0, chip: 0 });
    expect(miniBreakFrame(leaving(R.fadeOut), "short", true)).toMatchObject({ fade: 0, chip: 0, done: true });
  });
});
