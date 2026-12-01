// Pre-break warning: a small card at the top of the primary monitor, counting down to the break.

import "./lib/log";
import "./styles/overlay.css";
import { animate } from "./effects/timeline";
import { api, errorMessage, onBlinkEvent, type BreakKind } from "./lib/api";

interface Warning {
  kind: BreakKind;
  startedAt: number;
  endsAt: number;
}

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const title = $("#title");
const error = $("#error");
let shown: Warning | null = null;

async function show(warning: Warning) {
  if (shown?.startedAt === warning.startedAt) return;
  shown = warning;
  error.textContent = "";
  const name = warning.kind === "long" ? "Long break" : "Eye break";
  document.body.classList.add("visible");
  await api.showSurface(false);
  await animate((now) => {
    if (shown !== warning) return false;
    const secs = Math.max(0, Math.ceil((warning.endsAt - now) / 1000));
    title.textContent = `${name} in ${secs}s`;
    return now < warning.endsAt;
  });
}

function hide() {
  shown = null;
  document.body.classList.remove("visible");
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
