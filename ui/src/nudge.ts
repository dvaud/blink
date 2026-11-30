// Blink nudge overlay: one hidden, click-through window per monitor, created at startup so the
// nudge never has to wait for a window. It shows itself, plays, and hides again.

import "./styles/overlay.css";
import { createGlowMorph, type GlowMorph } from "./effects/glowMorph";
import { BLINK_COLORS } from "./effects/palettes";
import { animate, blinkKeyframes } from "./effects/timeline";
import { api, onBlinkEvent } from "./lib/api";

const canvas = document.querySelector<HTMLCanvasElement>("#glow")!;
const label = document.querySelector<HTMLElement>("#label")!;
let morph: GlowMorph | null = null;
let playing = 0;

async function play(startedAt: number, durationMs: number) {
  const token = ++playing;
  const info = await api.surfaceInfo();
  if (!info || token !== playing) return;

  const options = {
    rect: info.rect,
    origin: info.origin,
    reach: info.reach,
    colors: BLINK_COLORS,
    intensity: 0.4,
    resolutionScale: 0.5,
  };
  if (morph) morph.update(options);
  else morph = createGlowMorph(canvas, options);
  document.body.classList.toggle("no-webgl", !morph);
  morph?.resize();
  morph?.render(0, 0);
  await api.showSurface(false);

  await animate((now) => {
    if (token !== playing) return false;
    const elapsed = now - startedAt;
    const t = elapsed / durationMs;
    const { progress, label: labelOpacity } = blinkKeyframes(t);
    morph?.render(t >= 1 ? 0 : progress, elapsed / 1000);
    label.style.opacity = String(labelOpacity);
    document.body.style.setProperty("--progress", String(progress));
    return t < 1;
  });

  if (token === playing) await api.hideSurface();
}

window.addEventListener("resize", () => morph?.resize());
void onBlinkEvent((event) => {
  if (event.type === "blinkNudge") void play(event.startedAt, event.durationMs);
});
