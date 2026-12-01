// Break screen: one window per monitor, created when the pre-break warning starts and closed after
// the break. The glow grows over the screen, a countdown runs, and it recedes when the break ends.
// A break that ran its full length ends with a chime (if the setting is on), played by the
// primary monitor's window only.
// The suggestion under the title changes from break to break (lib/tips.ts).

import { log } from "./lib/log";
import "./styles/overlay.css";
import { chime } from "./effects/chime";
import { GlowLayer } from "./effects/glowLayer";
import { BREAK_COLORS } from "./effects/palettes";
import { animate, easeInOutCubic, easeOutCubic, segment } from "./effects/timeline";
import { api, errorMessage, formatDuration, onBlinkEvent, type BreakKind } from "./lib/api";
import { tipFor } from "./lib/tips";

const INTRO_MS = 1400;
const OUTRO_MS = 800;
/** Leave on our own if the end of the break is this late: never stay up over the desktop. */
const END_GRACE_MS = 3000;

const TITLES: Record<BreakKind, string> = { short: "Eye break", long: "Long break" };

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const glow = new GlowLayer($<HTMLCanvasElement>("#glow"));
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

let active: ActiveBreak | null = null;
let leavingAt: number | null = null;
let chimeAtEnd = false;
let token = 0;

async function start(next: ActiveBreak) {
  if (active && active.startedAt === next.startedAt) return;
  active = next;
  leavingAt = null;
  chimeAtEnd = false;
  const my = ++token;

  const info = await api.surfaceInfo();
  if (my !== token) return;
  if (!info) {
    log.error("no surface info for this window; the break screen stays hidden");
    return;
  }
  const webgl = glow.prepare({
    rect: info.rect,
    origin: info.origin,
    reach: info.reach,
    colors: BREAK_COLORS,
    intensity: 0.94,
  });
  document.body.classList.toggle("no-webgl", !webgl);
  if (info.primary) {
    void api.getSettings().then((settings) => {
      if (my === token) chimeAtEnd = settings.breakEndSound;
    });
  }

  ui.title.textContent = TITLES[next.kind];
  ui.message.textContent = tipFor(next.kind, next.startedAt);
  ui.actions.hidden = next.strict;
  ui.error.textContent = "";
  await api.showSurface(true);

  await animate((now) => {
    if (my !== token) return false;
    if (leavingAt === null && now >= next.endsAt + END_GRACE_MS) {
      log.warn("break end not received in time; leaving on our own");
      leavingAt = now;
    }
    const intro = easeOutCubic(segment(now, next.startedAt, next.startedAt + INTRO_MS));
    const outro = leavingAt === null ? 0 : easeInOutCubic(segment(now, leavingAt, leavingAt + OUTRO_MS));
    const progress = intro * (1 - outro);
    glow.render(progress, (now - next.startedAt) / 1000);
    document.body.style.setProperty("--progress", String(progress));
    document.body.style.setProperty(
      "--content",
      String(segment(now, next.startedAt + 500, next.startedAt + 1200) * (1 - outro)),
    );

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

function leave(completed: boolean) {
  if (!active || leavingAt !== null) return;
  leavingAt = Date.now();
  if (completed && chimeAtEnd) {
    try {
      chime();
    } catch (err) {
      log.warn(`no chime: ${errorMessage(err)}`);
    }
  }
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

async function init() {
  // Listen first, then ask: this window may load after the break started (it is created on
  // demand), and an event sent in between must not be missed.
  await onBlinkEvent((event) => {
    if (event.type === "breakStarted") void start(event);
    if (event.type === "breakEnded") leave(event.outcome === "completed");
  });
  const phase = await api.currentPhase();
  if (phase?.phase === "break") void start(phase);
}

void init();
