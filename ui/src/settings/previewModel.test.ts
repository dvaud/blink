import { describe, expect, it } from "vitest";
import { LID, TIME } from "../effects/design";
import { previewAt, previewLoopMs, type PreviewKind, type PreviewStyle } from "./previewModel";

const KINDS: PreviewKind[] = ["nudge", "short", "long"];
const STYLES: PreviewStyle[] = ["full", "minimal"];
const LENGTH: Record<PreviewKind, number> = { nudge: 0, short: 20_000, long: 300_000 };

/** How much light a moment puts on the screen: 0 when the desktop is alone. */
const light = (kind: PreviewKind, style: PreviewStyle, ms: number, reduced = false) => {
  const { frame } = previewAt(kind, style, ms, LENGTH[kind], reduced);
  const { edge, lid, lower, leak, hair, spent } = frame.u;
  return (edge + lid + lower + leak + hair * (1 - spent)) * frame.fade;
};

describe("the onboarding's preview loop", () => {
  it("begins and ends with the desktop alone, so a pass joins the next without a jump", () => {
    for (const kind of KINDS) {
      for (const style of STYLES) {
        const loop = previewLoopMs(kind, style, LENGTH[kind]);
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
        const loop = previewLoopMs(kind, style, LENGTH[kind]);
        const most = Math.max(...Array.from({ length: 200 }, (_, i) => light(kind, style, (i / 200) * loop)));
        expect(most, `${kind} ${style}`).toBeGreaterThan(0.3);
      }
    }
  });

  it("never jumps from one frame to the next", () => {
    // The fastest thing in it is the lid lifting off a break: about 0.09 of its way in a frame.
    for (const kind of KINDS) {
      for (const style of STYLES) {
        const loop = previewLoopMs(kind, style, LENGTH[kind]);
        for (let ms = 0; ms + 16 < loop; ms += 16) {
          const step = Math.abs(light(kind, style, ms + 16) - light(kind, style, ms));
          expect(step, `${kind} ${style} at ${ms}`).toBeLessThan(0.12);
        }
      }
    }
  });

  it("plays the nudge once, at its designed length", () => {
    expect(previewLoopMs("nudge", "full", 0) - previewLoopMs("short", "full", 0)).toBeLessThan(0);
    const dips = Array.from({ length: 500 }, (_, i) => previewAt("nudge", "full", i * 10, 0, false).frame.u.lid);
    expect(Math.max(...dips)).toBeCloseTo(LID.blink, 2);
    // One dip: the lid goes down once and comes up once.
    const turns = dips.filter((lid, i) => i > 0 && lid > LID.blink / 2 !== dips[i - 1] > LID.blink / 2).length;
    expect(turns).toBe(2);
  });

  it("warns before a full break, and not before a minimal one", () => {
    const seen = (style: PreviewStyle) =>
      Array.from({ length: 100 }, (_, i) => previewAt("short", style, i * 50, 20_000, false).pill).filter((pill) => pill && pill.opacity > 0.5);
    expect(seen("full").map((pill) => pill!.secs)).toContain(3);
    expect(seen("full").map((pill) => pill!.secs)).toContain(1);
    expect(seen("minimal")).toHaveLength(0);
  });

  it("counts a break down from its length at the real pace", () => {
    const loop = previewLoopMs("short", "full", 20_000);
    const counts = Array.from({ length: Math.floor(loop / 100) }, (_, i) => previewAt("short", "full", i * 100, 20_000, false).column)
      .filter((column) => column && column.opacity > 0.9)
      .map((column) => column!.count);
    // The text is there from 1.5 s into the break.
    expect(counts[0]).toBe("0:19");
    expect(new Set(counts).size).toBeGreaterThan(5);
    expect(previewAt("long", "full", 0, 300_000, true).column?.count).toBe("5:00");
  });

  it("gives the long break one whole breath, and the eye break no cue", () => {
    const loop = previewLoopMs("long", "full", 300_000);
    const cues = Array.from({ length: Math.floor(loop / 100) }, (_, i) => previewAt("long", "full", i * 100, 300_000, false).column)
      .filter((column) => column && column.opacity > 0.9)
      .map((column) => column!.cue);
    expect(cues.filter((cue) => cue === "Breathe in").length * 100).toBeGreaterThan(TIME.breath.in * 0.6);
    expect(cues.filter((cue) => cue === "Breathe out").length * 100).toBeGreaterThan(TIME.breath.out * 0.9);
    expect(previewAt("short", "full", 6000, 20_000, false).column?.cue).toBeNull();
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
    expect(previewAt("long", "full", 0, 300_000, true).column?.cue).toBe("Breathe slowly");
    expect(previewAt("short", "full", 0, 20_000, true).pill).toBeNull();
  });

  it("shows a break shorter than its preview for no longer than it lasts", () => {
    expect(previewLoopMs("short", "full", 4000)).toBeLessThan(previewLoopMs("short", "full", 20_000));
    expect(previewAt("short", "full", 600 + 3000 + 3900, 4000, false).column?.count).toBe("0:01");
  });
});
