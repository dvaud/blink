// Blink nudge overlay: one hidden, click-through window per monitor, created at startup so the
// nudge never has to wait for a window. It shows itself, plays, and hides again.

import { log } from "./lib/log";
import "./styles/overlay.css";
import { GlowLayer } from "./effects/glowLayer";
import { BLINK_COLORS } from "./effects/palettes";
import { animate, blinkKeyframes } from "./effects/timeline";
import { api, onBlinkEvent } from "./lib/api";

const glow = new GlowLayer(document.querySelector<HTMLCanvasElement>("#glow")!);
const label = document.querySelector<HTMLElement>("#label")!;
let playing = 0;

async function play(startedAt: number, durationMs: number) {
  const token = ++playing;
  const info = await api.surfaceInfo();
  if (token !== playing) return;
  if (!info) {
    log.warn("no surface info for this window; skipping the nudge");
    return;
  }

  const webgl = glow.prepare({
    rect: info.rect,
    origin: info.origin,
    reach: info.reach,
    colors: BLINK_COLORS,
    intensity: 0.4,
    resolutionScale: 0.5,
  });
  document.body.classList.toggle("no-webgl", !webgl);
  await api.showSurface(false);

  await animate((now) => {
    if (token !== playing) return false;
    const elapsed = now - startedAt;
    const t = elapsed / durationMs;
    const { progress, label: labelOpacity } = blinkKeyframes(t);
    glow.render(t >= 1 ? 0 : progress, elapsed / 1000);
    label.style.opacity = String(labelOpacity);
    document.body.style.setProperty("--progress", String(progress));
    return t < 1;
  });

  if (token === playing) await api.hideSurface();
}

void onBlinkEvent((event) => {
  if (event.type === "blinkNudge") void play(event.startedAt, event.durationMs);
});
