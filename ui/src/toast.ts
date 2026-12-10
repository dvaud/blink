// Pre-break warning: a pill at the top of one monitor (the primary one, unless a fullscreen app
// keeps the warning off it), counting down to the break, in a window just big enough for it. The light behind it is drawn by the overlay under it (nudge.ts).

import "./lib/log";
import "./styles/overlay.css";
import { ROLES, applyDesign } from "./effects/design";
import { pillFrame } from "./effects/frames";
import { prefersReducedMotion } from "./effects/materialLayer";
import { styleWriter } from "./effects/styleWriter";
import { animate } from "./effects/timeline";
import { api, errorMessage, onBlinkEvent, type BreakKind } from "./lib/api";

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
const error = $("#error");
const pillStyle = styleWriter(pill);
const ringStyle = styleWriter(ring);
let shown: Warning | null = null;

function draw(warning: Warning, now: number): boolean {
  const frame = pillFrame(
    {
      ms: now - warning.startedAt,
      lengthMs: warning.endsAt - warning.startedAt,
      endedMs: warning.endedAt && warning.endedAt - warning.startedAt,
      breakFollows: false,
    },
    prefersReducedMotion(),
  );
  pillStyle("opacity", String(frame.opacity));
  pillStyle("transform", `translate(-50%, ${frame.slide * -80}%)`);
  // The ring's light is as long as the time left (its path is 100 long).
  ringStyle("stroke-dashoffset", String(100 - 100 * frame.remaining));
  const count = String(frame.secs);
  if (secs.textContent !== count) secs.textContent = count;
  return !frame.done;
}

async function show(next: Omit<Warning, "endedAt">) {
  if (shown?.startedAt === next.startedAt) return;
  const warning: Warning = { ...next, endedAt: null };
  shown = warning;
  applyDesign(ROLES[warning.kind]);
  name.textContent = NAMES[warning.kind];
  error.textContent = "";
  draw(warning, Date.now());
  await api.showSurface(false);
  await animate((now) => shown === warning && draw(warning, now));
}

function hide() {
  if (shown && shown.endedAt === null) shown.endedAt = Date.now();
}

async function run(action: () => Promise<void>) {
  try {
    await action();
  } catch (err) {
    error.textContent = errorMessage(err);
  }
}

$("#start").addEventListener("click", () => {
  const warning = shown;
  if (warning) void run(() => api.takeBreak(warning.kind));
});
$("#snooze").addEventListener("click", () => run(api.snoozeBreak));
$("#skip").addEventListener("click", () => run(api.skipBreak));

async function init() {
  // Listen first, then ask, so a warning that starts while this window loads is not missed.
  await onBlinkEvent((event) => {
    if (event.type === "warningStarted") void show(event);
    if (event.type === "warningEnded") hide();
  });
  const phase = await api.currentPhase();
  if (phase?.phase === "warning") void show(phase);
}

void init();
