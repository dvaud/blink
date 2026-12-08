import { describe, expect, it } from "vitest";
import {
  TOUR_DURATION_MS,
  TOUR_LID,
  TOUR_OFF,
  TOUR_TARGETS,
  tourEffectFrame,
  tourTarget,
} from "./tourOverlay";

describe("tourTarget", () => {
  it("targets the top-right menu bar on macOS and the bottom-right tray on Windows and Linux", () => {
    expect(tourTarget("macos")).toEqual(TOUR_TARGETS.macos);
    expect(tourTarget("macos").y).toBeLessThan(0.5);

    expect(tourTarget("windows")).toEqual(TOUR_TARGETS.other);
    expect(tourTarget("windows").y).toBeGreaterThanOrEqual(0.5);

    expect(tourTarget("linux")).toEqual(TOUR_TARGETS.other);
  });
});

describe("tourEffectFrame — reduced motion", () => {
  it("finishes immediately for both intro and outro under prefers-reduced-motion", () => {
    for (const effect of ["intro", "outro"] as const) {
      for (const platform of ["macos", "windows", "linux"]) {
        const frame = tourEffectFrame(effect, 0, platform, true);
        expect(frame.done).toBe(true);
        const target = tourTarget(platform);
        expect(frame.u).toEqual({ ...TOUR_OFF, targetX: target.x, targetY: target.y });
      }
    }
  });
});

describe("tourEffectFrame — intro", () => {
  const D = TOUR_DURATION_MS.intro;
  const at = (ms: number, platform = "macos") => tourEffectFrame("intro", ms, platform, false);
  const { closeMs, closedMs, openMs, cueMarginMs } = TOUR_LID;

  it("pours the hairline round the screen first, handing over to the edge rim", () => {
    const start = at(0);
    expect(start.done).toBe(false);
    expect(start.u.hair).toBe(1);
    expect(start.u.spent).toBe(1);
    expect(start.u.close).toBe(0);
    expect(start.u.seal).toBe(0);

    expect(at(340).u.spent).toBeGreaterThan(0);
    expect(at(340).u.spent).toBeLessThan(0.5);
    expect(at(680).u.spent).toBeCloseTo(0);
    expect(at(680).u.edge).toBeCloseTo(0.85);
    expect(at(1000).u.hair).toBe(0);
  });

  it("closes the lids from closeMs to closedMs", () => {
    expect(at(closeMs).u.close).toBe(0);
    expect(at((closeMs + closedMs) / 2).u.close).toBeCloseTo(0.5, 2);
    expect(at(closedMs).u.close).toBe(1);
    // Not yet opaque while the lids are still well apart: the desktop shows between them.
    expect(at((closeMs + closedMs) / 2).u.seal).toBe(0);
  });

  it("is opaque from the moment the lids meet until they part, seam included", () => {
    for (let ms = closedMs; ms <= openMs; ms += 10) {
      const { u } = at(ms);
      expect(u.close, `at ${ms} ms`).toBe(1);
      expect(u.aperture, `at ${ms} ms`).toBe(0);
      expect(u.deep, `at ${ms} ms`).toBe(1);
      expect(u.seal, `at ${ms} ms`).toBe(1);
    }
  });

  it("holds the closed lids long enough to hide the swap", () => {
    expect(openMs - closedMs).toBeGreaterThanOrEqual(300);
  });

  it("puts the swap inside the hold: the cue at closedMs, the latest one still before the lids part", () => {
    // The overlay sends `closed` at closedMs, and no later than openMs - cueMarginMs.
    expect(closedMs).toBeGreaterThan(closeMs);
    expect(at(closedMs).u.seal).toBe(1);
    const latest = openMs - cueMarginMs;
    expect(latest).toBeGreaterThan(closedMs);
    expect(at(latest).u.seal).toBe(1);
    // What is left of the hold after the latest cue is the settings window's time to swap.
    expect(cueMarginMs).toBeGreaterThanOrEqual(100);
  });

  it("parts the lids after the hold and finishes at its duration", () => {
    expect(at(openMs + 75).u.seal).toBeGreaterThan(0);
    expect(at(openMs + 75).u.seal).toBeLessThan(1);
    expect(at(openMs + 150).u.seal).toBe(0);
    expect(at((openMs + D) / 2).u.aperture).toBeCloseTo(0.5, 2);
    expect(at(D - 20).u.aperture).toBeGreaterThan(0.98);
    expect(at(D - 20).u.edge).toBeLessThan(0.06);

    const end = tourEffectFrame("intro", D, "macos", false);
    expect(end.done).toBe(true);
    expect(end.u).toEqual({ ...TOUR_OFF, targetX: TOUR_TARGETS.macos.x, targetY: TOUR_TARGETS.macos.y });
  });

  it("never activates outro uniforms during intro", () => {
    for (let ms = 0; ms <= D; ms += 50) {
      const { u } = tourEffectFrame("intro", ms, "macos", false);
      expect(u.streamA).toBe(0);
      expect(u.impact).toBe(0);
      expect(u.raceA).toBe(0);
      expect(u.morph).toBe(0);
    }
  });
});

describe("tourEffectFrame — outro", () => {
  const D = TOUR_DURATION_MS.outro;
  const at = (p: number, platform = "macos") => tourEffectFrame("outro", p * D, platform, false);

  it("embeds the platform-specific tray target coordinates in every frame", () => {
    const mac = at(0.5, "macos");
    expect(mac.u.targetX).toBe(0.822);
    expect(mac.u.targetY).toBe(0.026);

    const win = at(0.5, "windows");
    expect(win.u.targetX).toBe(0.88);
    expect(win.u.targetY).toBe(0.974);
  });

  it("fades in the wide diagonal gaseous aurora (uMorph = 0) over 0.10..0.26, after a lead-in", () => {
    expect(at(0).u.streamA).toBe(0);
    expect(at(0.1).u.streamA).toBe(0);
    const early = at(0.18);
    expect(early.done).toBe(false);
    expect(early.u.morph).toBe(0);
    expect(early.u.travel).toBeCloseTo(0.42);
    expect(early.u.streamA).toBeCloseTo(0.47, 2);
    expect(early.u.impact).toBe(0);
    expect(early.u.raceA).toBe(0);

    const fullIn = at(0.26);
    expect(fullIn.u.streamA).toBeCloseTo(0.94);
  });

  it("contracts (uMorph 0 -> 1 over 0.22..0.54) ahead of travel (0.42 -> 1.10 over 0.20..0.64)", () => {
    expect(at(0.2).u.morph).toBe(0);
    expect(at(0.2).u.travel).toBeCloseTo(0.42);
    expect(at(0.22).u.morph).toBe(0);
    expect(at(0.22).u.travel).toBeGreaterThan(0.42);

    const midMorph = at(0.38);
    expect(midMorph.u.morph).toBeCloseTo(0.5, 2);
    expect(midMorph.u.travel).toBeGreaterThan(0.55);
    expect(midMorph.u.travel).toBeLessThan(0.7);

    // Contraction finishes at p = 0.54 while the braided ribbons are still traveling toward target.
    const morphed = at(0.54);
    expect(morphed.u.morph).toBeCloseTo(1);
    expect(morphed.u.travel).toBeGreaterThan(0.95);
    expect(morphed.u.travel).toBeLessThan(1.06);

    const landed = at(0.64);
    expect(landed.u.morph).toBeCloseTo(1);
    expect(landed.u.travel).toBeCloseTo(1.1);

    // Monotonic contraction and travel across the full window.
    let prevMorph = 0;
    let prevTravel = 0.42;
    for (let p = 0.2; p <= 0.64; p += 0.02) {
      const { u } = at(p);
      expect(u.morph).toBeGreaterThanOrEqual(prevMorph - 1e-9);
      expect(u.travel).toBeGreaterThanOrEqual(prevTravel - 1e-9);
      prevMorph = u.morph;
      prevTravel = u.travel;
    }
  });

  it("pulses a soft impact bloom right on target over 0.56..0.72", () => {
    expect(at(0.56).u.impact).toBe(0);
    expect(at(0.64).u.impact).toBeCloseTo(0.85, 2);
    expect(at(0.72).u.impact).toBeCloseTo(0);
    expect(at(0.77).u.impact).toBe(0);
  });

  it("launches the dual perimeter hairline race over 0.58..0.98 and ends cleanly", () => {
    expect(at(0.58).u.raceA).toBe(0);
    expect(at(0.6).u.raceP).toBe(0);

    const midRace = at(0.78);
    expect(midRace.u.raceA).toBeCloseTo(0.94, 2);
    expect(midRace.u.raceP).toBeGreaterThan(0.4);
    expect(midRace.u.raceP).toBeLessThan(0.8);
    expect(midRace.u.streamA).toBe(0);
    expect(midRace.u.impact).toBe(0);

    expect(at(0.95).u.raceP).toBeCloseTo(1.08);
    expect(at(0.98).u.raceA).toBeCloseTo(0);

    const end = tourEffectFrame("outro", D, "windows", false);
    expect(end.done).toBe(true);
    expect(end.u).toEqual({
      ...TOUR_OFF,
      targetX: TOUR_TARGETS.other.x,
      targetY: TOUR_TARGETS.other.y,
    });
  });

  it("never activates intro uniforms during outro", () => {
    for (let ms = 0; ms <= D; ms += 100) {
      const { u } = tourEffectFrame("outro", ms, "windows", false);
      expect(u.edge).toBe(0);
      expect(u.hair).toBe(0);
      expect(u.close).toBe(0);
      expect(u.aperture).toBe(0);
      expect(u.deep).toBe(0);
      expect(u.seal).toBe(0);
    }
  });
});
