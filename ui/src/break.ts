// Break screen: one window per monitor, created when the pre-break warning starts and closed after
// the break. The glow grows over the screen, a countdown runs, and it recedes when the break ends.

import "./styles/overlay.css";
import { createGlowMorph, type GlowMorph } from "./effects/glowMorph";
import { BREAK_COLORS } from "./effects/palettes";
import { animate, easeInOutCubic, easeOutCubic, segment } from "./effects/timeline";
import { api, errorMessage, formatDuration, onBlinkEvent, type BreakKind } from "./lib/api";

const INTRO_MS = 1400;
const OUTRO_MS = 800;

const COPY: Record<BreakKind, { title: string; message: string }> = {
  short: { title: "Eye break", message: "Look at something far away and let your eyes relax." },
  long: { title: "Long break", message: "Stand up, stretch, and get some water." },
};

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const canvas = $<HTMLCanvasElement>("#glow");
const ui = {
  title: $("#title"),
  message: $("#message"),
  countdown: $("#countdown"),
  bar: $("#bar-fill"),
  actions: $("#actions"),
  error: $("#error"),
};

interface ActiveBreak {
  kind: BreakKind;
  startedAt: number;
  endsAt: number;
  strict: boolean;
}

let morph: GlowMorph | null = null;
let active: ActiveBreak | null = null;
let leavingAt: number | null = null;
let token = 0;

async function start(next: ActiveBreak) {
  if (active && active.startedAt === next.startedAt) return;
  active = next;
  leavingAt = null;
  const my = ++token;

  const info = await api.surfaceInfo();
  if (!info || my !== token) return;
  const options = { rect: info.rect, origin: info.origin, reach: info.reach, colors: BREAK_COLORS, intensity: 0.94 };
  if (morph) morph.update(options);
  else morph = createGlowMorph(canvas, options);
  document.body.classList.toggle("no-webgl", !morph);
  morph?.resize();
  morph?.render(0, 0);

  ui.title.textContent = COPY[next.kind].title;
  ui.message.textContent = COPY[next.kind].message;
  ui.actions.hidden = next.strict;
  ui.error.textContent = "";
  await api.showSurface(true);

  await animate((now) => {
    if (my !== token) return false;
    const intro = easeOutCubic(segment(now, next.startedAt, next.startedAt + INTRO_MS));
    const outro = leavingAt === null ? 0 : easeInOutCubic(segment(now, leavingAt, leavingAt + OUTRO_MS));
    const progress = intro * (1 - outro);
    morph?.render(progress, (now - next.startedAt) / 1000);
    document.body.style.setProperty("--progress", String(progress));
    document.body.style.setProperty("--content", String(segment(now, next.startedAt + 500, next.startedAt + 1200) * (1 - outro)));

    const total = next.endsAt - next.startedAt;
    ui.countdown.textContent = formatDuration(next.endsAt - now);
    ui.bar.style.transform = `scaleX(${Math.min(1, (now - next.startedAt) / total)})`;
    return !(leavingAt !== null && now >= leavingAt + OUTRO_MS);
  });

  if (my === token) {
    active = null;
    await api.hideSurface();
  }
}

function leave() {
  if (active && leavingAt === null) leavingAt = Date.now();
}

async function run(action: () => Promise<void>) {
  try {
    await action();
  } catch (err) {
    ui.error.textContent = errorMessage(err);
  }
}

$("#snooze").addEventListener("click", () => run(api.snoozeBreak));
$("#skip").addEventListener("click", () => run(api.skipBreak));
window.addEventListener("resize", () => morph?.resize());

void onBlinkEvent((event) => {
  if (event.type === "breakStarted") void start(event);
  if (event.type === "breakEnded") leave();
});

// This window may load after the break started (it is created on demand), so ask for the state.
void api.currentPhase().then((phase) => {
  if (phase?.phase === "break") void start(phase);
});
