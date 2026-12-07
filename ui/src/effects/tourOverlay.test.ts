import { describe, expect, it } from "vitest";
import {
  TOUR_DURATION_MS,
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
  const at = (p: number, platform = "macos") => tourEffectFrame("intro", p * D, platform, false);

  it("uses a 2100 ms unhurried duration for the desktop intro eyelids", () => {
    expect(TOUR_DURATION_MS.intro).toBe(2100);
  });

  it("pours the perimeter hairline around the screen over 0..0.30 and hands off cleanly", () => {
    const start = at(0);
    expect(start.done).toBe(false);
    expect(start.u.hair).toBe(1);
    expect(start.u.spent).toBe(1);
    expect(start.u.close).toBe(0);
    expect(start.u.aperture).toBe(0);

    const midPour = at(0.15);
    expect(midPour.u.spent).toBeLessThan(0.5);
    expect(midPour.u.spent).toBeGreaterThan(0);

    const poured = at(0.3);
    expect(poured.u.spent).toBeCloseTo(0);
    expect(poured.u.hair).toBeCloseTo(1);
    expect(poured.u.edge).toBeCloseTo(0.85);

    expect(at(0.45).u.hair).toBe(0);
  });

  it("closes the curved almond silk eyelids softly over 0.14..0.52", () => {
    expect(at(0.13).u.close).toBe(0);
    const mid = at(0.33);
    expect(mid.u.close).toBeCloseTo(0.5, 2);
    expect(mid.u.aperture).toBe(0);

    const closed = at(0.52);
    expect(closed.u.close).toBeCloseTo(1);
    expect(closed.u.aperture).toBe(0);
    expect(closed.u.deep).toBeCloseTo(0.88);
  });

  it("parts the almond portal open over 0.54..1.0 and finishes at duration", () => {
    expect(at(0.54).u.aperture).toBe(0);
    expect(at(0.77).u.aperture).toBeCloseTo(0.5, 2);
    expect(at(0.99).u.aperture).toBeGreaterThan(0.98);
    expect(at(0.99).u.edge).toBeLessThan(0.06);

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

  it("fades in the wide diagonal gaseous aurora (uMorph = 0) over 0.00..0.18", () => {
    expect(at(0).u.streamA).toBe(0);
    const early = at(0.09);
    expect(early.done).toBe(false);
    expect(early.u.morph).toBe(0);
    expect(early.u.travel).toBeCloseTo(0.42);
    expect(early.u.streamA).toBeCloseTo(0.47, 2);
    expect(early.u.impact).toBe(0);
    expect(early.u.raceA).toBe(0);

    const fullIn = at(0.18);
    expect(fullIn.u.streamA).toBeCloseTo(0.94);
  });

  it("contracts (uMorph 0 -> 1 over 0.14..0.48) ahead of travel (0.42 -> 1.10 over 0.12..0.60)", () => {
    expect(at(0.12).u.morph).toBe(0);
    expect(at(0.12).u.travel).toBeCloseTo(0.42);
    expect(at(0.14).u.morph).toBe(0);
    expect(at(0.14).u.travel).toBeGreaterThan(0.42);

    const midMorph = at(0.31);
    expect(midMorph.u.morph).toBeCloseTo(0.5, 2);
    expect(midMorph.u.travel).toBeGreaterThan(0.55);
    expect(midMorph.u.travel).toBeLessThan(0.7);

    // Contraction finishes at p = 0.48 while the braided ribbons are still traveling toward target.
    const morphed = at(0.48);
    expect(morphed.u.morph).toBeCloseTo(1);
    expect(morphed.u.travel).toBeGreaterThan(0.95);
    expect(morphed.u.travel).toBeLessThan(1.06);

    const landed = at(0.6);
    expect(landed.u.morph).toBeCloseTo(1);
    expect(landed.u.travel).toBeCloseTo(1.1);

    // Monotonic contraction and travel across the full window.
    let prevMorph = 0;
    let prevTravel = 0.42;
    for (let p = 0.12; p <= 0.6; p += 0.02) {
      const { u } = at(p);
      expect(u.morph).toBeGreaterThanOrEqual(prevMorph - 1e-9);
      expect(u.travel).toBeGreaterThanOrEqual(prevTravel - 1e-9);
      prevMorph = u.morph;
      prevTravel = u.travel;
    }
  });

  it("pulses a soft impact bloom right on target over 0.54..0.70", () => {
    expect(at(0.54).u.impact).toBe(0);
    expect(at(0.62).u.impact).toBeCloseTo(0.85, 2);
    expect(at(0.7).u.impact).toBeCloseTo(0);
    expect(at(0.75).u.impact).toBe(0);
  });

  it("launches the dual perimeter hairline race over 0.58..0.98 and ends cleanly", () => {
    expect(at(0.58).u.raceA).toBe(0);
    expect(at(0.58).u.raceP).toBe(0);

    const midRace = at(0.78);
    expect(midRace.u.raceA).toBeCloseTo(0.94, 2);
    expect(midRace.u.raceP).toBeGreaterThan(0.4);
    expect(midRace.u.raceP).toBeLessThan(0.8);
    expect(midRace.u.streamA).toBe(0);
    expect(midRace.u.impact).toBe(0);

    expect(at(0.96).u.raceP).toBeCloseTo(1.08);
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
    }
  });
});
