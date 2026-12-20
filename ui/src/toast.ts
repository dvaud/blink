// Pre-break warning: a pill at the top of one monitor (the primary one, unless a fullscreen app
// keeps the warning off it), counting down to the break, in a window just big enough for it. The light behind it is drawn by the overlay under it (nudge.ts).

import { log } from "./lib/log";
import "./styles/overlay.css";
import { ROLES, TIME, applyDesign } from "./effects/design";
import { pillFrame } from "./effects/frames";
import { prefersReducedMotion } from "./effects/materialLayer";
import { styleWriter } from "./effects/styleWriter";
import { Waker, animate } from "./effects/timeline";
import { api, errorMessage, onBlinkEvent, type BreakKind } from "./lib/api";

/** Leave on our own if the end of the warning is this late: never stay stuck on screen. */
const END_GRACE_MS = 3000;

interface Warning {
  kind: BreakKind;
  startedAt: number;
  endsAt: number;
  endedAt: number | null;
}

const NAMES: Record<BreakKind, string> = { short: "Eye break", long: "Long break" };

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const pill = $("#pill");
const name = $("#name");
const secs = $("#secs");
const ring = $<HTMLElement>("#ring");
const startBtn = $<HTMLButtonElement>("#start");
const snoozeBtn = $<HTMLButtonElement>("#snooze");
const skipBtn = $<HTMLButtonElement>("#skip");
const error = $("#error");
const pillStyle = styleWriter(pill);
const ringStyle = styleWriter(ring);
let activeWaker: Waker | null = null;
let shown: Warning | null = null;
let actionInFlight = false;

function setInteractive(enabled: boolean) {
  startBtn.disabled = !enabled;
  snoozeBtn.disabled = !enabled;
  skipBtn.disabled = !enabled;
  pillStyle("pointer-events", enabled ? "" : "none");
}

function draw(warning: Warning, now: number): boolean | number {
  if (warning.endedAt === null && now >= warning.endsAt + END_GRACE_MS) {
    log.warn("warning end not received in time; hiding the pill on our own");
    warning.endedAt = now;
    setInteractive(false);
  }
  const ms = now - warning.startedAt;
  const frame = pillFrame(
    {
      ms,
      lengthMs: warning.endsAt - warning.startedAt,
      endedMs: warning.endedAt && warning.endedAt - warning.startedAt,
      breakFollows: false,
    },
    prefersReducedMotion(),
  );
  pillStyle("opacity", String(frame.opacity));
  pillStyle("transform", `translate(-50%, ${frame.slide * -80}%)`);
  // The ring's light is as long as the time left (its path is 100 long), quantized to 0.5% steps.
  const offset = Math.round((100 - 100 * frame.remaining) * 2) / 2;
  ringStyle("stroke-dashoffset", String(offset));
  const count = String(frame.secs);
  if (secs.textContent !== count) secs.textContent = count;
  if (frame.done) return false;
  // Once the pill has slid in and isn't fading out, only the tiny countdown ring moves: 10 fps.
  const steady = warning.endedAt === null && ms >= TIME.warning.pillIn;
  return steady ? 95 : 27;
}

async function show(next: Omit<Warning, "endedAt">) {
  if (shown?.startedAt === next.startedAt && shown.endedAt === null) return;
  const warning: Warning = { ...next, endedAt: null };
  shown = warning;
  actionInFlight = false;
  setInteractive(true);
  const runWaker = new Waker();
  activeWaker?.wake();
  activeWaker = runWaker;
  applyDesign(ROLES[warning.kind]);
  name.textContent = NAMES[warning.kind];
  error.textContent = "";
  draw(warning, Date.now());
  try {
    await api.showSurface(false);
  } catch (err) {
    log.warn(`showing the warning pill: ${errorMessage(err)}`);
  }
  if (shown !== warning) return;
  try {
    await animate((now) => (shown === warning ? draw(warning, now) : false), undefined, runWaker);
  } catch (err) {
    log.error(`drawing the warning pill failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (shown === warning) {
    shown = null;
    if (activeWaker === runWaker) activeWaker = null;
    setInteractive(false);
    try {
      await api.hideSurface();
    } catch (err) {
      log.warn(`hiding the warning pill: ${errorMessage(err)}`);
    }
  }
}

function hide() {
  if (shown && shown.endedAt === null) {
    shown.endedAt = Date.now();
    setInteractive(false);
    activeWaker?.wake();
  }
}

const isEnded = (warning: Warning) => warning.endedAt !== null;

async function run(action: () => Promise<void>) {
  const current = shown;
  if (!current || isEnded(current) || actionInFlight) return;
  actionInFlight = true;
  setInteractive(false);
  try {
    await action();
  } catch (err) {
    if (shown === current) {
      error.textContent = errorMessage(err);
      actionInFlight = false;
      if (!isEnded(current)) setInteractive(true);
    }
  }
}

startBtn.addEventListener("click", () => {
  const warning = shown;
  if (warning) void run(() => api.takeBreak(warning.kind));
});
snoozeBtn.addEventListener("click", () => void run(api.snoozeBreak));
skipBtn.addEventListener("click", () => void run(api.skipBreak));

async function init() {
  const bootstrap = { sawWarning: false };
  // Listen first, then ask, so a warning that starts while this window loads is not missed.
  await onBlinkEvent((event) => {
    if (event.type === "warningStarted") {
      bootstrap.sawWarning = true;
      void show(event).catch((err) => log.error(`showing the warning pill failed: ${errorMessage(err)}`));
    }
    if (event.type === "warningEnded") {
      bootstrap.sawWarning = true;
      hide();
    }
  });
  try {
    const phase = await api.currentPhase();
    if (phase?.phase === "warning" && !bootstrap.sawWarning) {
      void show(phase).catch((err) => log.error(`showing the warning pill failed: ${errorMessage(err)}`));
    }
  } catch (err) {
    log.warn(`could not ask what is running: ${errorMessage(err)}`);
  }
}

void init().catch((err) => log.error(`toast page init failed: ${errorMessage(err)}`));
