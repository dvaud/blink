import { describe, expect, it } from "vitest";
import { LID, MINI, NUDGE_STRENGTH, SILK, TIME } from "./design";
import {
  BREAK_OUT_MS,
  CALM_BREAK_FRAME_MS,
  SAVING_FRAME_MS,
  LONG_OUT_MS,
  SHORT_OUT_MS,
  breakFrame,
  breakFrameIntervalMs,
  breakOpenMs,
  breakOutMs,
  miniBreakFrame,
  nightCover,
  miniNudgeFrame,
  nudgeFrame,
  pillFrame,
  restForCadence,
  silkGlintActive,
  silkLead,
  warningFrame,
  type WarningTimes,
} from "./frames";
import { OFF } from "./material";

const N = TIME.nudge;

describe("nudgeFrame", () => {
  it("starts and ends with nothing on screen", () => {
    for (const duration of [1000, N.total, 3000, 30_000]) {
      expect(nudgeFrame(0, duration, false)).toMatchObject({ u: OFF });
      expect(nudgeFrame(duration, duration, false)).toMatchObject({ u: OFF });
    }
  });

  it("comes up slowly: a third of the way into the fade-in, the light is still faint", () => {
    expect(nudgeFrame(N.edgeIn / 3, N.total, false).u.edge).toBeLessThan(0.2);
    expect(nudgeFrame(N.edgeIn / 3, N.total, false).u.lid).toBe(0);
    expect(nudgeFrame(N.edgeIn, N.total, false).u.edge).toBe(1);
  });

  it("nothing is sudden: the lid takes most of a second to arrive, at an even pace", () => {
    const at = (ms: number) => nudgeFrame(ms, N.total, false);
    const closing = [0.25, 0.5, 0.75].map((share) => at(N.lidStart + N.lidClose * share).u.lid / LID.blink);
    expect(closing[0]).toBeCloseTo(0.146);
    expect(closing[1]).toBeCloseTo(0.5);
    expect(closing[2]).toBeCloseTo(0.854);
    for (let ms = 0; ms < N.total; ms += 16) {
      expect(Math.abs(at(ms + 16).u.lid - at(ms).u.lid)).toBeLessThan(0.05);
    }
  });

  it("at the designed length: the edges light up, the lid dips once, and no word shows", () => {
    const closed = N.lidStart + N.lidClose;
    const down = nudgeFrame(closed + N.lidDwell / 2, N.total, false);
    expect(down.u.edge).toBe(1);
    expect(down.u.lid).toBeCloseTo(LID.blink);
    // The lower lid has come up to meet it, by less.
    expect(down.u.lower).toBeCloseTo(LID.lower);
    expect(LID.lower).toBeLessThan(LID.blink);
    expect(down).not.toHaveProperty("label");
    expect(down).toMatchObject({ fade: NUDGE_STRENGTH, still: false });
    // Open again before the edge light has gone: they leave together.
    const open = nudgeFrame(closed + N.lidDwell + N.lidOpen, N.total, false);
    expect(open.u.lid).toBeCloseTo(0);
    expect(open.u.edge).toBeGreaterThan(0.4);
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
  });

  it("with reduced motion: one still frame that fades in and out", () => {
    const frames = [100, 1200, N.total - 100].map((ms) => nudgeFrame(ms, N.total, true));
    for (const frame of frames) {
      expect(frame.still).toBe(true);
      expect(frame.u).toEqual({ ...OFF, edge: 1, lid: LID.blink, lower: LID.lower });
    }
    expect(frames[0]).not.toHaveProperty("label");
    // The image is as quiet as the moving nudge.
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
    const early = warningFrame(warning(1000), "short", false);
    const late = warningFrame(warning(6000), "short", false);
    expect(early.u.leak).toBeGreaterThan(0.2);
    expect(late.u.leak).toBeGreaterThan(early.u.leak);
    expect(early.u.edge).toBe(0);
    expect(late.u.edge).toBe(0);
    expect(late.done).toBe(false);
  });

  it("the screen edges light up over the last three seconds", () => {
    expect(warningFrame(warning(7000), "short", false).u.edge).toBe(0);
    expect(warningFrame(warning(8500), "short", false).u.edge).toBeCloseTo(0.45);
    expect(warningFrame(warning(10_000), "short", false).u).toMatchObject({ edge: 0.9, leak: 1 });
    // A warning shorter than that swells from its start.
    expect(warningFrame(warning(1000, { lengthMs: 2000 }), "short", false).u.edge).toBeCloseTo(0.45);
  });

  it("holds its last frame until the end arrives (the scheduler ticks twice a second)", () => {
    expect(warningFrame(warning(10_400), "short", false)).toMatchObject({ u: { edge: 0.9, leak: 1 }, done: false });
  });

  it("when the break starts, the light fades under the closing lid", () => {
    const at = (since: number) => warningFrame(warning(10_000 + since, { endedMs: 10_000, breakFollows: true }), "short", false);
    const [from, to] = TIME.breakIn.edgeOut;
    expect(at(from).u.edge).toBe(0.9);
    expect(at(TIME.breakIn.leakOut).u.leak).toBe(0);
    expect(at(to - 1).done).toBe(false);
    expect(at(to)).toMatchObject({ u: OFF, done: true });
  });

  it("started early, it fades from where it was", () => {
    const frame = warningFrame(warning(2000, { endedMs: 2000, breakFollows: true }), "short", false);
    expect(frame.u.edge).toBe(0);
    expect(frame.u.leak).toBeCloseTo(0.22 + 0.78 * 0.2);
  });

  it("skipped or snoozed, it leaves with the pill", () => {
    const at = (since: number) => warningFrame(warning(9000 + since, { endedMs: 9000 }), "short", false);
    expect(at(0).u.edge).toBeGreaterThan(0);
    expect(at(TIME.warning.pillOut / 2).u.leak).toBeCloseTo(at(0).u.leak / 2);
    expect(at(TIME.warning.pillOut)).toMatchObject({ u: OFF, done: true });
  });

  it("with reduced motion: a still light behind the pill that fades in and out", () => {
    const running = warningFrame(warning(5000), "short", true);
    expect(running).toMatchObject({ u: { ...OFF, leak: 0.6 }, fade: 1, still: true, done: false });
    expect(warningFrame(warning(250), "short", true).fade).toBe(0.5);
    const gone = warningFrame(warning(10_000 + TIME.reduced.fadeOut, { endedMs: 10_000, breakFollows: true }), "short", true);
    expect(gone).toMatchObject({ fade: 0, done: true });
  });
});

describe("the long break's aurora during its warning", () => {
  const long = (ms: number, more: Partial<WarningTimes> = {}) => warningFrame(warning(ms, more), "long", false);

  it("comes up through the countdown, to a small share of its light", () => {
    expect(long(TIME.warning.auroraFrom).u).toMatchObject({ silk: 0, pre: 0 });
    const early = long(3000).u;
    const late = long(8000).u;
    expect(early).toMatchObject({ silk: 1, lid: LID.closed, deep: 1, age: 0 });
    expect(early.pre).toBeGreaterThan(0);
    expect(late.pre).toBeGreaterThan(early.pre);
    expect(long(10_000).u.pre).toBeCloseTo(SILK.lead);
    // The pill's light and the edges are as before any break.
    expect(late.leak).toBe(warningFrame(warning(8000), "short", false).u.leak);
    expect(warningFrame(warning(8000), "short", false).u).toMatchObject({ silk: 0, pre: 0 });
  });

  it("sways on the warning's clock, also after it ended", () => {
    // Counted from the moment the break is due: a break that starts on time sways as it always did.
    expect(long(4000).u.sway).toBe(-6);
    expect(long(10_300, { endedMs: 10_000, breakFollows: true }).u.sway).toBeCloseTo(0.3);
    expect(breakFrame({ ms: 300, lengthMs: 300_000, leavingMs: null, lead: { ms: 10_000, lengthMs: 10_000 } }, "long", false).u.sway).toBe(0);
  });

  it("when the break starts, its window takes the aurora over: the two shares add up to what was there", () => {
    const H = TIME.longIn.handover;
    for (const since of [0, H / 4, H / 2, H]) {
      const under = long(10_000 + since, { endedMs: 10_000, breakFollows: true }).u;
      const over = breakFrame({ ms: since, lengthMs: 300_000, leavingMs: null, lead: { ms: 10_000, lengthMs: 10_000 } }, "long", false).u;
      expect(under.pre + over.pre).toBeCloseTo(SILK.lead);
      // The same curtains in the same places: both count their sway from the warning's start.
      if (under.pre > 0) expect(over.age + over.sway).toBeCloseTo(under.sway);
    }
    expect(long(10_000 + H, { endedMs: 10_000, breakFollows: true }).u.silk).toBe(0);
  });

  it("started early, the break carries on from what the countdown had shown", () => {
    const shown = silkLead(4000, 10_000);
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThan(SILK.lead / 2);
    const H = TIME.longIn.handover;
    const over = breakFrame({ ms: H, lengthMs: 300_000, leavingMs: null, lead: { ms: 4000, lengthMs: 10_000 } }, "long", false).u;
    expect(over.pre).toBeCloseTo(shown);
    expect(over.sway).toBe(-6);
    expect(over.age + over.sway).toBeCloseTo((H - 6000) / 1000);
    expect(long(4000 + H / 2, { endedMs: 4000, breakFollows: true }).u.pre).toBeCloseTo(shown / 2);
  });

  it("skipped or snoozed, it leaves with the pill", () => {
    const at = (since: number) => long(9000 + since, { endedMs: 9000 });
    expect(at(TIME.warning.pillOut / 2).u.pre).toBeCloseTo(at(0).u.pre / 2);
    expect(at(TIME.warning.pillOut)).toMatchObject({ u: OFF, done: true });
  });

  it("a break without a warning, and an eye break, start as before", () => {
    expect(breakFrame({ ms: 300, lengthMs: 300_000, leavingMs: null }, "long", false).u).toMatchObject({ pre: 0, sway: 0 });
    expect(breakFrame({ ms: 300, lengthMs: 20_000, leavingMs: null, lead: { ms: 10_000, lengthMs: 10_000 } }, "short", false).u).toMatchObject({ pre: 0, sway: 0 });
  });

  it("a very short warning still brings it up", () => {
    expect(silkLead(0, 1000)).toBe(0);
    expect(silkLead(1000, 1000)).toBeCloseTo(SILK.lead);
    expect(warningFrame(warning(5000), "long", true).u).toMatchObject({ silk: 0, pre: 0 });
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
    expect(closed.u).toMatchObject({ lid: LID.closed, deep: 1, silk: 0, lift: 0 });
    expect(closed.text).toBe(1);
    expect(breakFrame(running(5000), "short", false).left).toBe(0.75);
  });

  it("the long break is a cloth that arrives by itself: no lid comes down, and its age runs", () => {
    expect(breakFrame(running(3000), "short", false).u).toMatchObject({ silk: 0, age: 0 });
    expect(breakFrame(running(0, 300_000), "long", false).u).toMatchObject({ lid: LID.closed, deep: 1, silk: 1, age: 0 });
    expect(breakFrame(running(3000, 300_000), "long", false).u).toMatchObject({ lid: LID.closed, silk: 1, age: 3 });
  });

  it("the long break's count comes in when its first seconds are over, and not before", () => {
    const [from, to] = TIME.longIn.text;
    expect(from).toBeGreaterThan(4000);
    expect(breakFrame(running(from, 300_000), "long", false).text).toBe(0);
    expect(breakFrame(running((from + to) / 2, 300_000), "long", false).text).toBeCloseTo(0.5);
    expect(breakFrame(running(to, 300_000), "long", false).text).toBe(1);
  });

  it("the long break's first seconds are the user's; an eye break and reduced motion leave none", () => {
    expect(breakOpenMs("long", false)).toBe(TIME.longIn.text[0]);
    expect(breakOpenMs("long", true)).toBe(0);
    expect(breakOpenMs("short", false)).toBe(0);
  });

  it("without the light, the night comes as the lid closes, and with the long break's cloth", () => {
    expect(nightCover(breakFrame(running(I.lid / 2), "short", false).u)).toBeCloseTo(LID.closed / 2);
    expect(nightCover(breakFrame(running(I.lid), "short", false).u)).toBe(1);
    const cloth = (ms: number) => nightCover(breakFrame(running(ms, 300_000), "long", false).u);
    expect(cloth(0)).toBe(0);
    expect(cloth(TIME.longIn.text[0])).toBeGreaterThan(0.3);
    expect(cloth(TIME.longIn.text[0])).toBeLessThan(0.8);
    expect(cloth(TIME.longIn.settled)).toBe(1);
    // Both full breaks leave with `clear` (the dark surface releases ahead of the aurora).
    expect(nightCover(breakFrame({ ms: 60_000, lengthMs: 60_000, leavingMs: TIME.longOut.night[1] }, "long", false).u)).toBe(0);
    expect(nightCover(breakFrame({ ms: 20_000, lengthMs: 20_000, leavingMs: TIME.shortOut.night[1] }, "short", false).u)).toBe(0);
  });

  it("the breath swells for 4 s and settles for 6 s", () => {
    const breath = (sinceRing: number) => breakFrame(running(I.ring + sinceRing, 300_000), "long", false).u.breath;
    expect(breath(0)).toBe(0);
    expect(breath(2000)).toBeCloseTo(0.5);
    expect(breath(4000)).toBeCloseTo(1);
    expect(breath(7000)).toBeCloseTo(0.5);
    expect(breath(10_000)).toBeCloseTo(0);
  });

  it("at the end of a long break the silk exhales while its aurora shimmers out", () => {
    const L = TIME.longOut;
    const leaving = (out: number) => breakFrame({ ms: 60_000 + out, lengthMs: 60_000, leavingMs: out }, "long", false);
    // At leavingMs 0 it matches the settled cloth seamlessly.
    expect(leaving(0)).toMatchObject({ u: { lid: LID.closed, deep: 1, silk: 1, clear: 0, dissipate: 0, lift: 0 }, text: 1, textDrift: 0, done: false });
    // The text eases out and drifts up; the cloth clears ahead of the aurora.
    expect(leaving(L.textOut)).toMatchObject({ text: 0, textDrift: 1 });
    const mid = leaving(700);
    expect(mid.u.clear).toBeGreaterThan(mid.u.dissipate);
    expect(mid.u.dissipate).toBeGreaterThan(0);
    expect(leaving(L.night[1]).u.clear).toBe(1);
    expect(leaving(L.night[1]).u.dissipate).toBeLessThan(1);
    expect(leaving(LONG_OUT_MS - 1).done).toBe(false);
    // Once finished, hands back OFF so the canvas clears cleanly.
    expect(leaving(LONG_OUT_MS)).toMatchObject({ u: OFF, text: 0, done: true });
    expect(breakOutMs("long")).toBe(LONG_OUT_MS);
  });

  it("at the end of an eye break the night clears while the aurora shimmers out upward", () => {
    const S = TIME.shortOut;
    const leaving = (out: number) => breakFrame({ ms: 20_000 + out, lengthMs: 20_000, leavingMs: out }, "short", false);
    // At leavingMs 0 it matches the closed break seamlessly.
    expect(leaving(0)).toMatchObject({ u: { lid: LID.closed, deep: 1, clear: 0, dissipate: 0, lift: 0 }, text: 1, textDrift: 0, done: false });
    // The text eases out and drifts up; the night clears ahead of the aurora.
    expect(leaving(S.textOut)).toMatchObject({ text: 0, textDrift: 1 });
    const mid = leaving(600);
    expect(mid.u.clear).toBeGreaterThan(mid.u.dissipate);
    expect(mid.u.dissipate).toBeGreaterThan(0);
    expect(leaving(S.night[1]).u.clear).toBe(1);
    expect(leaving(S.night[1]).u.dissipate).toBeLessThan(1);
    expect(leaving(SHORT_OUT_MS - 1).done).toBe(false);
    // Once finished, hands back OFF so the canvas clears cleanly.
    expect(leaving(SHORT_OUT_MS)).toMatchObject({ u: OFF, text: 0, done: true });
    expect(breakOutMs("short")).toBe(SHORT_OUT_MS);
  });

  it("left during its start, it lifts from where the lid was", () => {
    const frame = breakFrame({ ms: I.lid / 2, lengthMs: 20_000, leavingMs: 0 }, "short", false);
    expect(frame.u.lid).toBeCloseTo(LID.closed / 2);
  });

  it("with reduced motion: a still night sky that fades, and no breathing", () => {
    const frame = breakFrame(running(5000), "long", true);
    expect(frame).toMatchObject({ u: { lid: LID.closed, deep: 1, silk: 1, breath: 0.5, lift: 0, edge: 0 }, fade: 1, still: true, text: 1 });
    expect(frame.u.age).toBeGreaterThan(TIME.longIn.settled / 1000); // the cloth as it lies, not as it arrives
    expect(breakFrame(running(5000), "short", true).u).toMatchObject({ silk: 0, age: 0 });
    expect(breakFrame(running(250), "short", true).fade).toBe(0.5);
    const R = TIME.reduced;
    expect(breakFrame({ ms: 20_000, lengthMs: 20_000, leavingMs: R.fadeOut }, "short", true)).toMatchObject({ fade: 0, text: 0, done: true });
  });
});

describe("miniNudgeFrame", () => {
  const M = TIME.mini;
  const dip = M.lidClose + M.lidDwell + M.lidOpen;
  /** When the lids of a nudge of the designed length start to dip. */
  const start = (N.total - dip) / 2;
  const at = (ms: number, duration: number = N.total) => miniNudgeFrame(ms, duration, false);
  /** How often the lids close in a nudge of `duration`. */
  const dips = (duration: number) => {
    let count = 0;
    for (let ms = 0, wasShut = false; ms <= duration; ms += 5) {
      const isShut = at(ms, duration).u.squint > 0.9;
      if (isShut && !wasShut) count += 1;
      wasShut = isShut;
    }
    return count;
  };

  it("is the hairline and its lids: no edge light, no lid over the screen, no word", () => {
    for (let ms = 0; ms <= N.total; ms += 50) {
      const frame = at(ms);
      expect(frame.u).toEqual({ ...OFF, hair: 1, squint: frame.u.squint });
      expect(frame.still).toBe(true);
      expect(frame).not.toHaveProperty("label");
    }
  });

  it("starts and ends with nothing on screen, and is never stronger than the nudge", () => {
    for (const duration of [1000, N.total, 12_000]) {
      expect(at(0, duration).fade).toBe(0);
      expect(at(duration, duration).fade).toBeCloseTo(0);
      for (let ms = 0; ms <= duration; ms += 25) expect(at(ms, duration).fade).toBeLessThanOrEqual(MINI.strength + 1e-9);
    }
    expect(at(N.total / 2).fade).toBeCloseTo(MINI.strength);
  });

  it("arrives and leaves slowly: more slowly than the full nudge, and never with a jump", () => {
    expect(M.in).toBeGreaterThan(N.edgeIn);
    expect(M.out).toBeGreaterThan(N.edgeOut);
    expect(at(M.in / 3).fade).toBeLessThan(0.3 * MINI.strength);
    for (let ms = 0; ms < N.total; ms += 16) {
      expect(Math.abs(at(ms + 16).fade - at(ms).fade)).toBeLessThan(0.02);
      expect(Math.abs(at(ms + 16).u.squint - at(ms).u.squint)).toBeLessThan(0.03);
    }
  });

  it("the lids dip once, in the middle of the nudge", () => {
    expect(at(start).u.squint).toBe(0);
    expect(at(start + M.lidClose / 2).u.squint).toBeCloseTo(0.5);
    expect(at(start + M.lidClose + M.lidDwell / 2).u.squint).toBe(1);
    expect(at(start + dip).u.squint).toBeCloseTo(0);
    expect(dips(N.total)).toBe(1);
  });

  it("a shorter nudge plays faster and still dips once; a longer one dips again", () => {
    expect(dips(1000)).toBe(1);
    expect(dips(6000)).toBe(2);
    expect(dips(12_000)).toBe(4);
    // As in the designed nudge, the last dip opens while the hairline leaves, and is open at the end.
    expect(at(12_000, 12_000).u.squint).toBeCloseTo(0, 1);
  });

  it("with reduced motion it is a still image that fades: the lids closed, never moving", () => {
    const mid = miniNudgeFrame(N.total / 2, N.total, true);
    expect(mid).toMatchObject({ u: { ...OFF, hair: 1, squint: 1 }, still: true });
    expect(mid.fade).toBeCloseTo(MINI.strength);
    for (let ms = 0; ms <= N.total; ms += 100) expect(miniNudgeFrame(ms, N.total, true).u.squint).toBe(1);
    expect(miniNudgeFrame(0, N.total, true).fade).toBe(0);
    expect(miniNudgeFrame(N.total, N.total, true).fade).toBe(0);
  });
});

describe("miniBreakFrame", () => {
  const M = TIME.mini;
  const I = TIME.breakIn;
  const O = TIME.breakOut;
  const running = (ms: number, lengthMs = 20_000) => ({ ms, lengthMs, leavingMs: null });
  const leaving = (out: number, lengthMs = 20_000) => ({ ms: lengthMs + out, lengthMs, leavingMs: out });

  it("never closes the screen, and each break does one thing: no lids in either", () => {
    for (const kind of ["short", "long"] as const) {
      for (let ms = 0; ms <= 20_000; ms += 250) {
        const { u, still } = miniBreakFrame(running(ms, kind === "long" ? 300_000 : 20_000), kind, false);
        expect(u).toMatchObject({ edge: 0, lid: 0, lower: 0, deep: 0, leak: 0, silk: 0, hair: 1, squint: 0 });
        expect(still).toBe(true);
        if (kind === "short") expect(u.breath).toBe(0);
        else expect(u.spent).toBe(0);
      }
    }
  });

  it("an eye break is the line of light: the hairline runs out evenly with the time", () => {
    expect(miniBreakFrame(running(0), "short", false)).toMatchObject({ u: { spent: 0 }, fade: 0, done: false });
    const arrived = miniBreakFrame(running(M.in), "short", false);
    expect(arrived.fade).toBeCloseTo(MINI.strength);
    expect(arrived.u.spent).toBeCloseTo(M.in / 20_000);
    expect(miniBreakFrame(running(5000), "short", false).u.spent).toBe(0.25);
    expect(miniBreakFrame(running(15_000), "short", false).u.spent).toBe(0.75);
    expect(miniBreakFrame(running(20_000), "short", false)).toMatchObject({ u: { spent: 1 }, done: false });
  });

  it("an eye break that ran out is done as soon as it ends: nothing is left to take away", () => {
    expect(miniBreakFrame(leaving(0), "short", false)).toMatchObject({ u: { spent: 1 }, done: true });
  });

  it("a skipped eye break fades where it is", () => {
    const skipped = (out: number) => miniBreakFrame({ ms: 6000 + out, lengthMs: 20_000, leavingMs: out }, "short", false);
    expect(skipped(0).fade).toBeCloseTo(MINI.strength);
    expect(skipped(0).done).toBe(false);
    expect(skipped(BREAK_OUT_MS / 2).fade).toBeCloseTo(MINI.strength / 2);
    expect(skipped(BREAK_OUT_MS)).toMatchObject({ fade: 0, done: true });
  });

  it("a long break is the ring to breathe with: the hairline swells for 4 s and settles for 6 s", () => {
    const breath = (sinceRing: number) => miniBreakFrame(running(I.ring + sinceRing, 300_000), "long", false);
    expect(breath(10_000).u.breath).toBeCloseTo(0);
    expect(breath(12_000).u.breath).toBeCloseTo(0.5);
    expect(breath(14_000).u.breath).toBeCloseTo(1);
    expect(breath(17_000).u.breath).toBeCloseTo(0.5);
    expect(breath(14_000).fade).toBeCloseTo(MINI.strength);
    expect(breath(20_000).fade).toBeCloseTo(MINI.strength * (1 - MINI.settle));
    // It does not run out: five minutes of a moving end would be five minutes of motion.
    expect(breath(150_000).u.spent).toBe(0);
  });

  it("at its end a long break brightens for a beat, and is gone", () => {
    const at = (out: number) => miniBreakFrame({ ms: I.ring + 294_000 + out, lengthMs: 300_000, leavingMs: out }, "long", false);
    // The breath goes on underneath (the frame's clock runs on while it leaves), near its peak here.
    const bright = at(O.brighten);
    expect(bright).toMatchObject({ u: { lift: 1 }, done: false });
    expect(bright.fade).toBeGreaterThan(0.98);
    expect(bright.fade).toBeGreaterThan(at(0).fade);
    expect(at(BREAK_OUT_MS)).toMatchObject({ fade: 0, done: true });
  });

  it("with reduced motion it is a still hairline that fades in and out", () => {
    const R = TIME.reduced;
    const short = miniBreakFrame(running(5000), "short", true);
    expect(short).toMatchObject({ u: { ...OFF, hair: 1 }, still: true, done: false });
    expect(short.fade).toBeCloseTo(MINI.strength);
    for (const ms of [5000, 9000, 13_000]) {
      expect(miniBreakFrame(running(ms, 300_000), "long", true).u).toEqual({ ...OFF, hair: 1, breath: 0.5 });
    }
    expect(miniBreakFrame(running(0), "short", true).fade).toBe(0);
    expect(miniBreakFrame(leaving(R.fadeOut), "short", true)).toMatchObject({ fade: 0, done: true });
  });
});

describe("break cadence", () => {
  const at = (leaving = false, reduced = false, saving = false) => ({ leaving, reduced, saving });

  it("draws every frame while something moves, and every other one once calm", () => {
    expect(breakFrameIntervalMs("short", 0, at())).toBe(0);
    expect(breakFrameIntervalMs("short", TIME.breakIn.calm, at())).toBe(0);
    expect(breakFrameIntervalMs("short", TIME.breakIn.calm + 100, at())).toBe(CALM_BREAK_FRAME_MS);
    expect(breakFrameIntervalMs("short", TIME.breakIn.calm + 100, at(true))).toBe(0);

    expect(breakFrameIntervalMs("long", 0, at())).toBe(0);
    expect(breakFrameIntervalMs("long", TIME.longIn.settled, at())).toBe(0);
    expect(breakFrameIntervalMs("long", 30_000, at())).toBe(CALM_BREAK_FRAME_MS);
    expect(breakFrameIntervalMs("long", 68_000, at())).toBe(CALM_BREAK_FRAME_MS);
    expect(breakFrameIntervalMs("long", 30_000, at(true))).toBe(0);
    // Smooth: no calm frame is further apart than every other frame at 60 Hz.
    expect(CALM_BREAK_FRAME_MS).toBeLessThanOrEqual(34);
  });

  it("caps movement at ~30 fps and slows down once calm when saving power", () => {
    const saving = at(false, false, true);
    expect(breakFrameIntervalMs("short", 0, saving)).toBe(SAVING_FRAME_MS);
    expect(breakFrameIntervalMs("short", TIME.breakIn.calm + 100, saving)).toBe(66);
    expect(breakFrameIntervalMs("short", TIME.breakIn.calm + 100, at(true, false, true))).toBe(SAVING_FRAME_MS);

    expect(breakFrameIntervalMs("long", TIME.longIn.settled, saving)).toBe(SAVING_FRAME_MS);
    // Settled silk: 10 fps between glints, 20 fps during one.
    expect(breakFrameIntervalMs("long", 30_000, saving)).toBe(100);
    expect(breakFrameIntervalMs("long", 68_000, saving)).toBe(50);
  });

  it("drops to 4 fps during a reduced-motion break once the text is in", () => {
    expect(breakFrameIntervalMs("long", 100, at(false, true))).toBe(0);
    expect(breakFrameIntervalMs("long", 10_000, at(false, true))).toBe(250);
    expect(breakFrameIntervalMs("long", 10_000, at(true, true))).toBe(0);
    expect(breakFrameIntervalMs("long", 10_000, at(false, true, true))).toBe(250);
  });

  it("detects the glints running along the settled silk", () => {
    const firstGlint = 1.3 * SILK.fade + 1.7 * SILK.turn;
    expect(silkGlintActive(0)).toBe(false);
    expect(silkGlintActive(firstGlint + 1)).toBe(true);
    expect(silkGlintActive(firstGlint + 25)).toBe(false);
    expect(silkGlintActive(firstGlint + SILK.glintEvery + 2)).toBe(true);
    expect(silkGlintActive(firstGlint + SILK.glintEvery + 15)).toBe(false);
  });

  it("sleeps the remaining time when woken early and draws when close enough", () => {
    expect(restForCadence(100, 20)).toBe(76);
    expect(restForCadence(100, 94)).toBe(2);
    expect(restForCadence(100, 95)).toBeNull();
    expect(restForCadence(100, 110)).toBeNull();
    expect(restForCadence(0, 0)).toBeNull();
  });

  it("draws immediately when the wall clock steps backward instead of freezing", () => {
    expect(restForCadence(100, -1)).toBeNull();
    expect(restForCadence(100, -5000)).toBeNull();
    expect(restForCadence(CALM_BREAK_FRAME_MS, -60_000)).toBeNull();
  });
});
