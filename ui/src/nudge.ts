// The light overlay: one hidden, click-through window per monitor, created at startup so a
// reminder never has to wait for a window. It shows itself, plays, and hides again.
//
// It draws two things. The blink nudge: light on the screen edges while the lid dips like a
// blink. And the light of the pre-break warning, under the pill (which has its own small window,
// toast.ts): light leaking from behind the pill on the primary monitor, and the screen edges
// lighting up on every monitor before the break. When the break starts, its window opens on top
// of this one and this light fades out under the closing lid.

import { log } from "./lib/log";
import "./styles/overlay.css";
import { ROLES, applyDesign } from "./effects/design";
import { nudgeFrame, warningFrame, type Frame } from "./effects/frames";
import { OFF } from "./effects/material";
import { MaterialLayer, prefersReducedMotion } from "./effects/materialLayer";
import { animate } from "./effects/timeline";
import { api, onBlinkEvent, type BreakKind, type SurfaceInfo } from "./lib/api";

/** Let go of a warning whose end never arrived this long after it was due. */
const END_GRACE_MS = 3000;

const layer = new MaterialLayer(document.querySelector<HTMLCanvasElement>("#light")!);
const label = document.querySelector<HTMLElement>("#label")!;

interface Nudge {
  startedAt: number;
  durationMs: number;
}
interface Warning {
  kind: BreakKind;
  startedAt: number;
  endsAt: number;
  ended: { at: number; breakFollows: boolean } | null;
}

let nudge: Nudge | null = null;
let warning: Warning | null = null;
let info: SurfaceInfo | null = null;
let running = false;

applyDesign(ROLES.short);

/** The frame for `now`, and the start of whatever is playing. Drops what has finished. */
function frameAt(now: number): { frame: Frame; label: number; since: number } | null {
  const reduced = prefersReducedMotion();
  let light: { frame: Frame; since: number } | null = null;
  if (warning) {
    if (!warning.ended && now >= warning.endsAt + END_GRACE_MS) {
      log.warn("warning end not received in time; letting go of its light");
      warning.ended = { at: now, breakFollows: false };
    }
    const frame = warningFrame(
      {
        ms: now - warning.startedAt,
        lengthMs: warning.endsAt - warning.startedAt,
        endedMs: warning.ended && warning.ended.at - warning.startedAt,
        breakFollows: warning.ended?.breakFollows ?? false,
      },
      reduced,
    );
    if (frame.done) warning = null;
    else {
      // Only the primary monitor has the pill.
      if (!info?.primary) frame.u.leak = 0;
      light = { frame, since: warning.startedAt };
    }
  }
  if (nudge) {
    const ms = now - nudge.startedAt;
    if (ms >= nudge.durationMs) nudge = null;
    else {
      const frame = nudgeFrame(ms, nudge.durationMs, reduced);
      // A nudge during a warning is rare (the scheduler holds nudges back before a break).
      // The two lights add up; as still images, the nudge takes over.
      if (light && !reduced) {
        frame.u.edge = Math.max(frame.u.edge, light.frame.u.edge);
        frame.u.leak = light.frame.u.leak;
      }
      return { frame, label: frame.label, since: light?.since ?? nudge.startedAt };
    }
  }
  return light && { ...light, label: 0 };
}

function draw(now: number): boolean {
  const state = frameAt(now);
  const frame = state?.frame ?? { u: OFF, fade: 1, still: false };
  layer.render(frame, state ? now - state.since : 0);
  label.style.opacity = String(state?.label ?? 0);
  // Without WebGL2: a plain glow on the edges, as strong as the edge light would be.
  document.body.style.setProperty("--light", String(Math.max(frame.u.edge, frame.u.leak) * frame.fade));
  return state !== null;
}

/** Shows the window and draws until nothing is playing; then hides it. */
async function play() {
  if (running) return;
  running = true;
  try {
    info ??= await api.surfaceInfo();
    if (!info) {
      log.warn("no surface info for this window; skipping the reminder light");
      nudge = warning = null;
      return;
    }
    while (nudge || warning) {
      const webgl = layer.prepare(ROLES[warning?.kind ?? "short"]);
      document.body.classList.toggle("no-webgl", !webgl);
      draw(Date.now());
      await api.showSurface(false);
      await animate(draw);
      await api.hideSurface();
    }
  } finally {
    running = false;
  }
}

function startWarning(next: Omit<Warning, "ended">) {
  if (warning?.startedAt === next.startedAt) return;
  warning = { ...next, ended: null };
  // A nudge that is playing goes on in the warning's colours.
  if (running) layer.prepare(ROLES[next.kind]);
  void play();
}

async function init() {
  // Listen first, then ask: this window may be created when a warning has already started.
  await onBlinkEvent((event) => {
    if (event.type === "blinkNudge") {
      nudge = { startedAt: event.startedAt, durationMs: event.durationMs };
      void play();
    }
    if (event.type === "warningStarted") startWarning(event);
    if (event.type === "warningEnded" && warning && !warning.ended) {
      warning.ended = { at: Date.now(), breakFollows: event.outcome === "started" };
    }
  });
  const phase = await api.currentPhase();
  if (phase?.phase === "warning") startWarning(phase);
}

void init();
