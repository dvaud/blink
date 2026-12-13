import { describe, expect, it } from "vitest";
import { LID, TIME } from "../effects/design";
import type { MaterialInputs } from "../effects/material";
import {
  SEQUENCE,
  WARNING_MS,
  nextInSequence,
  previewAt,
  previewCycleMs,
  previewPassMs,
  sequenceAt,
  type PreviewKind,
  type PreviewLengths,
  type PreviewStyle,
} from "./previewModel";

const KINDS: PreviewKind[] = ["nudge", "short", "long"];
const STYLES: PreviewStyle[] = ["full", "minimal"];
const LENGTH: Record<PreviewKind, number> = { nudge: 0, short: 20_000, long: 300_000 };

/**
 * How much of the screen a lid has taken. The long break's cloth has its lid closed from the first
 * frame and comes up by itself with its age: about three seconds until it is plainly there. The
 * eye break's shimmer outro keeps its lid closed while the night clears and the aurora dissipates.
 */
const lidOf = (u: MaterialInputs) => {
  const active = 1 - Math.min(u.clear, u.dissipate);
  return (u.silk > 0 ? u.lid * Math.min(1, u.age / 3) : u.lid) * active;
};

/** How much light a moment puts on the screen: 0 when the desktop is alone. */
const light = (kind: PreviewKind, style: PreviewStyle, ms: number, reduced = false) => {
  const { frame } = previewAt(kind, style, ms, LENGTH[kind], reduced);
  const { edge, lower, leak, hair, spent } = frame.u;
  return (edge + lidOf(frame.u) + lower + leak + hair * (1 - spent)) * frame.fade;
};

describe("one pass of a reminder in the onboarding's preview", () => {
  it("begins and ends with the desktop alone, so a pass joins the next without a jump", () => {
    for (const kind of KINDS) {
      for (const style of STYLES) {
        const loop = previewPassMs(kind, style, LENGTH[kind]);
        for (const ms of [0, 16, loop - 16, loop - 1]) {
          const moment = previewAt(kind, style, ms, LENGTH[kind], false);
          expect(light(kind, style, ms), `${kind} ${style} at ${ms}`).toBeLessThan(0.02);
          expect(moment.pill?.opacity ?? 0).toBeLessThan(0.05);
          expect(moment.column?.opacity ?? 0).toBe(0);
        }
      }
    }
  });

  it("shows every reminder in every style", () => {
    for (const kind of KINDS) {
      for (const style of STYLES) {
        const loop = previewPassMs(kind, style, LENGTH[kind]);
        const most = Math.max(...Array.from({ length: 200 }, (_, i) => light(kind, style, (i / 200) * loop)));
        expect(most, `${kind} ${style}`).toBeGreaterThan(0.3);
      }
    }
  });

  it("never jumps from one frame to the next", () => {
    // The fastest thing in it is the lid lifting off a break: about 0.09 of its way in a frame.
    for (const kind of KINDS) {
      for (const style of STYLES) {
        const loop = previewPassMs(kind, style, LENGTH[kind]);
        for (let ms = 0; ms + 16 < loop; ms += 16) {
          const step = Math.abs(light(kind, style, ms + 16) - light(kind, style, ms));
          expect(step, `${kind} ${style} at ${ms}`).toBeLessThan(0.12);
        }
      }
    }
  });

  it("plays the nudge once, at its designed length", () => {
    // The whole nudge, with a moment of the desktop alone around it.
    expect(previewPassMs("nudge", "full", 0)).toBeGreaterThan(TIME.nudge.total);
    expect(previewPassMs("nudge", "full", 0)).toBeLessThan(TIME.nudge.total + 1000);
    const dips = Array.from({ length: 500 }, (_, i) => previewAt("nudge", "full", i * 10, 0, false).frame.u.lid);
    expect(Math.max(...dips)).toBeCloseTo(LID.blink, 2);
    // One dip: the lid goes down once and comes up once.
    const turns = dips.filter((lid, i) => i > 0 && lid > LID.blink / 2 !== dips[i - 1] > LID.blink / 2).length;
    expect(turns).toBe(2);
  });

  it("warns before a full break, and not before a minimal one", () => {
    const seen = (style: PreviewStyle) =>
      Array.from({ length: 100 }, (_, i) => previewAt("short", style, i * 50, 20_000, false).pill).filter((pill) => pill && pill.opacity > 0.5);
    // The app's shortest warning: one second, counted on the pill.
    expect(seen("full").length * 50).toBeGreaterThan(WARNING_MS / 2);
    expect(new Set(seen("full").map((pill) => pill!.secs))).toEqual(new Set([1]));
    expect(seen("minimal")).toHaveLength(0);
  });

  it("counts a break down from its length at the real pace", () => {
    const loop = previewPassMs("short", "full", 20_000);
    const counts = Array.from({ length: Math.floor(loop / 100) }, (_, i) => previewAt("short", "full", i * 100, 20_000, false).column)
      .filter((column) => column && column.opacity > 0.9)
      .map((column) => column!.count);
    // The text is there from 1.5 s into the break.
    expect(counts[0]).toBe("0:19");
    expect(new Set(counts).size).toBeGreaterThan(3);
    expect(previewAt("long", "full", 0, 300_000, true).column?.count).toBe("5:00");
  });

  it("shows the long break's cloth arrive and settle, with its count, before it leaves", () => {
    const loop = previewPassMs("long", "full", 300_000);
    const running = Array.from({ length: Math.floor(loop / 100) }, (_, i) => previewAt("long", "full", i * 100, 300_000, false))
      .filter((moment) => moment.frame.u.silk > 0 && moment.frame.u.lid === LID.closed);
    // At its real pace, from its first second to the settled cloth.
    expect(running[0].frame.u.age).toBeLessThan(0.2);
    expect(Math.max(...running.map((moment) => moment.frame.u.age)) * 1000).toBeGreaterThan(TIME.longIn.settled + 1000);
    // The count is on the screen for a while before the cloth leaves.
    const counted = running.filter((moment) => (moment.column?.opacity ?? 0) > 0.9);
    expect(counted.length * 100).toBeGreaterThan(2000);
    expect(counted[0].column?.count).toBe("4:54");
  });

  it("shows nothing in a break's column but the count and the line", () => {
    for (const kind of ["short", "long"] as const) {
      for (const reduced of [false, true]) {
        const column = previewAt(kind, "full", 6000, LENGTH[kind], reduced).column;
        expect(Object.keys(column!).sort(), `${kind} ${reduced}`).toEqual(["count", "drift", "left", "opacity"]);
      }
    }
  });

  it("is one still picture with reduced motion", () => {
    for (const kind of KINDS) {
      for (const style of STYLES) {
        const at = (ms: number) => previewAt(kind, style, ms, LENGTH[kind], true);
        expect(at(0), `${kind} ${style}`).toEqual(at(7000));
        expect(at(0).frame.still).toBe(true);
        expect(light(kind, style, 0, true), `${kind} ${style}`).toBeGreaterThan(0.3);
      }
    }
    expect(previewAt("short", "full", 0, 20_000, true).pill).toBeNull();
  });

  it("shows a break shorter than its preview for no longer than it lasts", () => {
    expect(previewPassMs("short", "full", 4000)).toBeLessThan(previewPassMs("short", "full", 20_000));
    expect(previewAt("short", "full", 250 + WARNING_MS + 3900, 4000, false).column?.count).toBe("0:01");
  });
});

const LENGTHS: PreviewLengths = { short: 20_000, long: 300_000 };
const lid = (from: PreviewKind, style: PreviewStyle, ms: number) => {
  const place = sequenceAt(from, style, ms, LENGTHS);
  const at = previewAt(place.kind, style, place.ms, place.kind === "nudge" ? 0 : LENGTHS[place.kind], false);
  return { place, lid: at.frame.u.lid * at.frame.fade };
};
/** The first moment, in steps of 10 ms, at which `test` holds. */
const firstMs = (test: (ms: number) => boolean, until = 30_000) => {
  for (let ms = 0; ms < until; ms += 10) if (test(ms)) return ms;
  return Infinity;
};

describe("the onboarding preview's sequence", () => {
  it("plays the nudge, the eye break and the long break, and around again", () => {
    expect(SEQUENCE).toEqual(["nudge", "short", "long"]);
    expect(nextInSequence("long")).toBe("nudge");
    for (const style of STYLES) {
      const kinds: PreviewKind[] = [];
      const cycle = previewCycleMs(style, LENGTHS);
      for (let ms = 0; ms < 2 * cycle; ms += 50) {
        const { kind } = sequenceAt("nudge", style, ms, LENGTHS);
        if (kinds[kinds.length - 1] !== kind) kinds.push(kind);
      }
      expect(kinds, style).toEqual(["nudge", "short", "long", "nudge", "short", "long"]);
    }
  });

  it("starts a jump with the reminder picked, from its start, and goes on from there", () => {
    for (const style of STYLES) {
      expect(sequenceAt("long", style, 0, LENGTHS)).toEqual({ kind: "long", ms: 0, pass: 0 });
      const long = previewPassMs("long", style, LENGTHS.long);
      expect(sequenceAt("long", style, long, LENGTHS)).toEqual({ kind: "nudge", ms: 0, pass: 1 });
      expect(sequenceAt("long", style, long + previewPassMs("nudge", style, 0), LENGTHS).kind).toBe("short");
    }
  });

  it("counts every pass, so each one starts afresh", () => {
    const passes = new Set<number>();
    const cycle = previewCycleMs("full", LENGTHS);
    for (let ms = 0; ms < 3 * cycle; ms += 100) passes.add(sequenceAt("short", "full", ms, LENGTHS).pass);
    expect([...passes]).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("never jumps from one frame to the next, from one reminder to the next either", () => {
    for (const style of STYLES) {
      const cycle = previewCycleMs(style, LENGTHS);
      const at = (ms: number) => {
        const { kind, ms: t } = sequenceAt("nudge", style, ms, LENGTHS);
        const { frame } = previewAt(kind, style, t, kind === "nudge" ? 0 : LENGTHS[kind], false);
        const { edge, lower, leak, hair, spent } = frame.u;
        return (edge + lidOf(frame.u) + lower + leak + hair * (1 - spent)) * frame.fade;
      };
      for (let ms = 0; ms < cycle + 1000; ms += 16) {
        expect(Math.abs(at(ms + 16) - at(ms)), `${style} at ${ms}`).toBeLessThan(0.12);
      }
    }
  });

  it("closes the screen for the eye break within about 6 s of landing on the page", () => {
    const closed = firstMs((ms) => {
      const { place, lid: l } = lid("nudge", "full", ms);
      return place.kind === "short" && l >= LID.closed * 0.95;
    });
    expect(closed).toBeLessThanOrEqual(6000);
  });

  it("starts closing the lid within 1.5 s of a break being picked", () => {
    for (const kind of ["short", "long"] as const) {
      const starts = firstMs((ms) => lid(kind, "full", ms).lid > 0.01);
      expect(starts, kind).toBeLessThanOrEqual(1500);
      // And the warning came first.
      const warned = firstMs((ms) => (previewAt(kind, "full", ms, LENGTHS[kind], false).pill?.opacity ?? 0) > 0.5);
      expect(warned, kind).toBeLessThan(starts);
    }
  });

  it("takes no more than 25 s for a whole round, in either style, with breaks of any length", () => {
    for (const style of STYLES) {
      expect(previewCycleMs(style, LENGTHS), style).toBeLessThanOrEqual(25_000);
      expect(previewCycleMs(style, { short: 3_600_000, long: 3_600_000 }), style).toBeLessThanOrEqual(25_000);
    }
  });
});
