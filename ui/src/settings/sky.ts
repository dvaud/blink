// The settings window's sky (`.sky` in settings.css): three faint lights, each drifting a little and
// back in about two minutes, in steps of about 2 s (~2 px on a 500 px radial gradient), so it reads
// as still at a glance.
//
// A timer moves them, not a CSS animation. WebKit on macOS doesn't hand an animation with a
// `steps()` timing function to the compositor, so the web process and the app's own process wake
// for it on their own: 0.8 % of a core against 0.4 % for this timer (Safari on an M4, 2026-12-14).
// A smooth CSS animation would be worse: the compositor redraws it on every frame in macOS's
// WindowServer, 25 % of a core that Blink's own processes don't show. Here the page sleeps between
// two steps, and a step only moves three layers (`will-change: transform`), which repaints nothing.

import { styleWriter } from "../effects/styleWriter";

/** One light: how long it takes to drift one way, in how many steps, and between which offsets. */
export interface SkyLight {
  /** Seconds from one end of the drift to the other. */
  periodS: number;
  /** Steps on the way, so a step comes about every `periodS / steps` seconds. */
  steps: number;
  /** Offset at each end, in percent of the light's own size (`translate`). */
  from: readonly [number, number];
  to: readonly [number, number];
}

/** The three lights, in the order of the `<i>` elements in `.sky`. */
export const SKY_LIGHTS: readonly SkyLight[] = [
  { periodS: 109, steps: 55, from: [-5, 5], to: [15, -7] },
  { periodS: 139, steps: 70, from: [9, 3], to: [-15, -9] },
  { periodS: 89, steps: 45, from: [7, -5], to: [-11, 9] },
];

/** How often the lights move (every light's step is within a few ms of it). */
export const SKY_STEP_MS = 2000;

/** Where `light` stands after `elapsedMs` of drifting: there and back again, in its steps. */
export function skyOffset(light: SkyLight, elapsedMs: number): [number, number] {
  const leg = Math.max(0, elapsedMs) / 1000 / light.periodS;
  const phase = leg % 2;
  const travelled = phase <= 1 ? phase : 2 - phase;
  const stepped = Math.min(light.steps, Math.floor(travelled * light.steps + 1e-9)) / light.steps;
  return [
    light.from[0] + (light.to[0] - light.from[0]) * stepped,
    light.from[1] + (light.to[1] - light.from[1]) * stepped,
  ];
}

/** The `transform` that puts `light` where it stands after `elapsedMs`. */
export function skyTransform(light: SkyLight, elapsedMs: number): string {
  const [x, y] = skyOffset(light, elapsedMs);
  return `translate(${round(x)}%, ${round(y)}%)`;
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Moves the lights in `sky` until the returned function is called. The drift stands still while
 * the window can't be seen (it goes on from where it was), and under "reduce motion" the lights
 * stand still where the stylesheet puts them.
 */
export function startSky(sky: HTMLElement): () => void {
  const lights = Array.from(sky.querySelectorAll<HTMLElement>(":scope > i"))
    .slice(0, SKY_LIGHTS.length)
    .map((element, index) => ({ light: SKY_LIGHTS[index], write: styleWriter(element) }));
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  /** Drift time before the current visible stretch. */
  let banked = 0;
  /** When the current visible stretch began; `null` while hidden. */
  let since: number | null = null;
  let timer: number | undefined;

  const elapsed = () => banked + (since === null ? 0 : performance.now() - since);
  const draw = () => {
    const at = elapsed();
    for (const { light, write } of lights) write("transform", reduce.matches ? "none" : skyTransform(light, at));
  };
  const schedule = () => {
    window.clearTimeout(timer);
    timer = undefined;
    if (since === null || reduce.matches) return;
    // To the next whole step, so the lights move together and the page sleeps in between.
    const wait = SKY_STEP_MS - (elapsed() % SKY_STEP_MS);
    timer = window.setTimeout(() => {
      draw();
      schedule();
    }, wait);
  };
  const onVisibility = () => {
    if (document.hidden) {
      if (since !== null) banked += performance.now() - since;
      since = null;
    } else if (since === null) {
      since = performance.now();
    }
    draw();
    schedule();
  };
  const onMotion = () => {
    draw();
    schedule();
  };

  onVisibility();
  document.addEventListener("visibilitychange", onVisibility);
  reduce.addEventListener("change", onMotion);
  return () => {
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisibility);
    reduce.removeEventListener("change", onMotion);
  };
}
