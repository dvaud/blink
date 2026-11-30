// Pre-break warning: a small card at the top of the primary monitor, counting down to the break.

import "./styles/overlay.css";
import { animate } from "./effects/timeline";
import { api, errorMessage, onBlinkEvent, type CurrentPhase } from "./lib/api";

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const title = $("#title");
const error = $("#error");
let shownFor: number | null = null;

async function show(phase: CurrentPhase) {
  if (shownFor === phase.startedAt) return;
  shownFor = phase.startedAt;
  const name = phase.kind === "long" ? "Long break" : "Eye break";
  document.body.classList.add("visible");
  await api.showSurface(false);
  await animate((now) => {
    if (shownFor !== phase.startedAt) return false;
    const secs = Math.max(0, Math.ceil((phase.endsAt - now) / 1000));
    title.textContent = `${name} in ${secs}s`;
    return now < phase.endsAt;
  });
}

async function run(action: () => Promise<void>) {
  try {
    await action();
  } catch (err) {
    error.textContent = errorMessage(err);
  }
}

$("#start").addEventListener("click", async () => {
  const phase = await api.currentPhase();
  if (phase) await run(() => api.takeBreak(phase.kind));
});
$("#snooze").addEventListener("click", () => run(api.snoozeBreak));
$("#skip").addEventListener("click", () => run(api.skipBreak));

void onBlinkEvent((event) => {
  if (event.type === "warningStarted") void show({ phase: "warning", strict: false, ...event });
  if (event.type === "warningEnded") {
    shownFor = null;
    document.body.classList.remove("visible");
  }
});

void api.currentPhase().then((phase) => {
  if (phase?.phase === "warning") void show(phase);
});
