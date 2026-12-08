import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ROLES } from "../effects/design";
import { MaterialLayer, prefersReducedMotion } from "../effects/materialLayer";
import { onTourCue, type Overview, type Settings, type TourEffect } from "../lib/api";
import { log } from "../lib/log";
import { BrandMark } from "./BrandMark";
import { AWAKENING_TIMING, OnboardingAurora } from "./onboardingAurora";
import { curtainFrame, type CurtainMode } from "./onboardingCurtain";
import {
  FULLSCREEN_OPTIONS,
  INTERVAL_STEPPERS,
  CUSTOM_PRESET,
  RHYTHM_PRESETS,
  STEP_META,
  STEPS,
  matchingPreset,
  nextStep,
  previousStep,
  stepIndex,
  stepInterval,
  stepperMinMins,
  type OnboardingStep,
} from "./onboardingModel";
import type { PreviewKind } from "./previewModel";
import { ReminderPreview } from "./ReminderPreview";
import { formatAccelerator, type Platform } from "./shortcut";
import { OPENING, openingFallbackReason, openingRecheckMs, openingReveal, type OpeningSignals } from "./tourOpening";

type DemoKind = PreviewKind;

/** The reminders the preview plays, in its order. */
const DEMO_TABS: { kind: DemoKind; label: string }[] = [
  { kind: "nudge", label: "Blink nudge" },
  { kind: "short", label: "Eye break" },
  { kind: "long", label: "Long break" },
];

/** Splits a formatted accelerator into individual keycaps (`⌥⇧⌘B` -> `["⌥","⇧","⌘","B"]`). */
function splitKeycaps(formatted: string): string[] {
  if (!formatted) return [];
  if (formatted.includes("+")) return formatted.split("+").filter(Boolean);
  return Array.from(formatted);
}

interface CurtainRun {
  id: number;
  mode: CurtainMode;
  onApex?: () => void;
  onDone?: () => void;
}

type TransitionKind =
  | "blink-light"
  | "light-rhythm"
  | "rhythm-ready"
  | "rhythm-light"
  | "ready-rhythm"
  | "light-blink"
  | "jump";

interface ActTransition {
  from: OnboardingStep;
  to: OnboardingStep;
  kind: TransitionKind;
  /** The page that leaves is still drawn (until `EXIT_MS`). */
  leaving: boolean;
}

// The user found the first build's page turns (about 0.65 s) too fast to read; the mock-ups ran
// several seconds. Every animation and delay of a `.tx-*` block in onboarding.css must end within
// its length here.
const TRANSITION_MS: Record<TransitionKind, number> = {
  "blink-light": 1450,
  "light-rhythm": 1500,
  "rhythm-ready": 1500,
  "rhythm-light": 1100,
  "ready-rhythm": 1100,
  "light-blink": 1000,
  jump: 650,
};

const TRANSITION_ZOOM: Record<TransitionKind, number> = {
  "blink-light": 1.24,
  "light-rhythm": 1.22,
  "rhythm-ready": 1.16,
  "rhythm-light": 0.9,
  "ready-rhythm": 0.92,
  "light-blink": 0.88,
  jump: 1.1,
};

/**
 * When the page that leaves is taken off, in ms: as the last of its exit animations in
 * onboarding.css ends (for the preview monitor, a moment before, when it is all but faded).
 * It must not wait for the whole transition: on macOS the monitor, once its exit had ended,
 * showed again at full strength over the arriving page until the transition was over (WebKit
 * does not keep an opacity of 0 on a `preserve-3d` layer with layers of its own inside).
 */
const EXIT_MS: Record<TransitionKind, number> = {
  "blink-light": 550,
  "light-rhythm": 780,
  "rhythm-ready": 700,
  "rhythm-light": 480,
  "ready-rhythm": 500,
  "light-blink": 510,
  jump: 330,
};

/**
 * How long (ms) Act IV takes to dissolve before the window closes into the desktop outro: the
 * page lets go first (`.is-exiting` in onboarding.css) while the desktop's aurora, which starts
 * after a lead-in (`tourOverlay.ts`), fades in over it.
 */
const OUTRO_DISSOLVE_MS = 1300;

export function Onboarding(props: {
  overview: Overview;
  draft: Settings;
  /** `firstRun`: opened automatically on first launch; `tour`: replayed from General settings. */
  mode: "firstRun" | "tour";
  change: (patch: (s: Settings) => Settings) => Promise<boolean>;
  /** Plays the fullscreen desktop onboarding tour effect (`intro` or `outro`). */
  onPlayTourEffect: (effect: TourEffect) => void;
  /**
   * The tour's first act is on screen. Until then a replayed tour lies hidden over Settings
   * (which stays as it is while the desktop's lids close over it), and a first run shows only
   * the tour's night.
   */
  onShown: () => void;
  /** Leaves onboarding for the Settings view (`viaCurtain`: lifts the closed lid over Settings). */
  onOpenSettings: (viaCurtain?: boolean) => void;
  /** First-run outro: closes the window so Blink runs quietly in the menu bar / tray. */
  onStartBlink: () => void;
}) {
  const { overview, draft, mode, change, onPlayTourEffect, onShown, onOpenSettings, onStartBlink } = props;
  const mac = overview.platform === "macos";
  const [step, setStep] = useState<OnboardingStep>("blink");
  const [transition, setTransition] = useState<ActTransition | null>(null);
  const [demoKind, setDemoKind] = useState<DemoKind>("nudge");
  const [exiting, setExiting] = useState(false);
  const [noWebgl, setNoWebgl] = useState(false);
  const [curtain, setCurtain] = useState<CurtainRun | null>(null);
  /**
   * The opening: `waiting` while the desktop's lids close (no act yet), `fading` when the tour
   * appears with a plain fade instead (`tourOpening.ts`), `null` once it is shown.
   */
  const [opening, setOpening] = useState<"waiting" | "fading" | null>("waiting");

  const auroraHostRef = useRef<HTMLDivElement>(null);
  const auroraRef = useRef<OnboardingAurora | null>(null);
  const nextRunId = useRef(1);
  const introEffectSent = useRef(false);
  const transitionTimer = useRef<number | null>(null);
  const exitTimer = useRef<number | null>(null);
  const outroTimer = useRef<number | null>(null);
  const stageHeadingRef = useRef<HTMLHeadingElement>(null);
  const playRef = useRef(onPlayTourEffect);
  playRef.current = onPlayTourEffect;
  const shownRef = useRef(onShown);
  shownRef.current = onShown;

  // Mount ONE persistent WebGL2 aurora across the entire tour so the night sky never resets or flickers.
  // It draws nothing until the tour is visible (`awaken`, in the opening below).
  useEffect(() => {
    const host = auroraHostRef.current;
    if (!host) return;
    const canvas = document.createElement("canvas");
    host.append(canvas);
    const aurora = new OnboardingAurora(canvas);
    auroraRef.current = aurora;
    setNoWebgl(!aurora.webgl);
    aurora.start();
    return () => {
      auroraRef.current = null;
      aurora.destroy();
      host.replaceChildren();
    };
  }, []);

  // Keep the persistent WebGL2 aurora synchronized with the active act, reminder style, and transitions.
  useEffect(() => {
    const zoom = transition ? TRANSITION_ZOOM[transition.kind] : 1;
    auroraRef.current?.setState({
      step,
      minimal: draft.style === "minimal",
      demoKind,
      zoom,
      outroFade: exiting ? 1 : 0,
    });
  }, [step, draft.style, demoKind, transition, exiting]);

  // The opening: the desktop closes its eyes (the `intro` effect) and opens them on the tour. The
  // first act appears while the lids are closed, on the overlay's `closed` cue; without one in
  // time (or under reduced motion) it fades in. See `tourOpening.ts`. Act I's awakening starts
  // at that moment: its veil falls at once under the lids, after the usual lead-in on a fade.
  useEffect(() => {
    const signals: OpeningSignals = {
      requestedAt: performance.now(),
      startedAt: null,
      closedAt: null,
      skipped: false,
      reduced: prefersReducedMotion(),
    };
    let cancelled = false;
    let decided = false;
    let timer = 0;
    let unlisten: (() => void) | null = null;

    const decide = () => {
      if (cancelled || decided) return;
      const now = performance.now();
      const reveal = openingReveal(signals, now);
      window.clearTimeout(timer);
      if (reveal === "wait") {
        timer = window.setTimeout(decide, openingRecheckMs(signals, now) + 1);
        return;
      }
      decided = true;
      if (reveal === "underLid") {
        log.info(`welcome tour shown under the closed lids (${Math.round(now - signals.requestedAt)} ms after it was opened)`);
        auroraRef.current?.awaken(0);
        setOpening(null);
        shownRef.current();
        return;
      }
      log.info(`welcome tour fades in: ${openingFallbackReason(signals)}`);
      auroraRef.current?.awaken(AWAKENING_TIMING.veilDelayMs);
      setOpening("fading");
      timer = window.setTimeout(() => {
        if (cancelled) return;
        setOpening(null);
        shownRef.current();
      }, OPENING.fadeMs);
    };

    if (signals.reduced) {
      decide();
    } else {
      // Listen first, then ask for the effect, so that no cue is missed.
      onTourCue((cue) => {
        const now = performance.now();
        if (cue === "started") signals.startedAt ??= now;
        else if (cue === "closed") signals.closedAt ??= now;
        else signals.skipped = true;
        decide();
      })
        .then(
          (un) => {
            if (cancelled) un();
            else unlisten = un;
          },
          (err) => log.warn(`could not listen for the tour's cues: ${err instanceof Error ? err.message : String(err)}`),
        )
        .finally(() => {
          if (cancelled) return;
          if (!introEffectSent.current) {
            introEffectSent.current = true;
            playRef.current("intro");
          }
          decide();
        });
    }
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      unlisten?.();
    };
  }, []);

  useEffect(
    () => () => {
      if (transitionTimer.current !== null) window.clearTimeout(transitionTimer.current);
      if (exitTimer.current !== null) window.clearTimeout(exitTimer.current);
      if (outroTimer.current !== null) window.clearTimeout(outroTimer.current);
    },
    [],
  );

  const busy = curtain !== null || exiting || opening !== null;

  const launchCurtain = useCallback((curtainMode: CurtainMode, callbacks?: { onApex?: () => void; onDone?: () => void }) => {
    if (prefersReducedMotion()) {
      callbacks?.onApex?.();
      callbacks?.onDone?.();
      return;
    }
    const id = nextRunId.current++;
    setCurtain({ id, mode: curtainMode, onApex: callbacks?.onApex, onDone: callbacks?.onDone });
  }, []);

  /** Choreographed multi-plane transition between acts (instant swap under reduced motion). */
  const goTo = useCallback(
    (target: OnboardingStep) => {
      if (busy || target === step) return;
      if (transitionTimer.current !== null) {
        window.clearTimeout(transitionTimer.current);
        transitionTimer.current = null;
      }
      if (exitTimer.current !== null) {
        window.clearTimeout(exitTimer.current);
        exitTimer.current = null;
      }
      if (prefersReducedMotion()) {
        setTransition(null);
        setStep(target);
        return;
      }
      let kind: TransitionKind = "jump";
      if (step === "blink" && target === "light") kind = "blink-light";
      else if (step === "light" && target === "rhythm") kind = "light-rhythm";
      else if (step === "rhythm" && target === "ready") kind = "rhythm-ready";
      else if (step === "rhythm" && target === "light") kind = "rhythm-light";
      else if (step === "ready" && target === "rhythm") kind = "ready-rhythm";
      else if (step === "light" && target === "blink") kind = "light-blink";

      setTransition({ from: step, to: target, kind, leaving: true });
      setStep(target);
      exitTimer.current = window.setTimeout(() => {
        exitTimer.current = null;
        setTransition((cur) => (cur ? { ...cur, leaving: false } : cur));
      }, EXIT_MS[kind]);
      transitionTimer.current = window.setTimeout(() => {
        transitionTimer.current = null;
        setTransition(null);
      }, TRANSITION_MS[kind]);
    },
    [busy, step],
  );

  /** Combined outro: fires the desktop aurora effect, dissolves the window cleanly, then closes it. */
  const handleStartBlink = useCallback(() => {
    if (busy) return;
    if (prefersReducedMotion()) {
      onStartBlink();
      return;
    }
    setExiting(true);
    onPlayTourEffect("outro");
    auroraRef.current?.setState({ outroFade: 1 });
    outroTimer.current = window.setTimeout(() => {
      outroTimer.current = null;
      onStartBlink();
    }, OUTRO_DISSOLVE_MS);
  }, [busy, onPlayTourEffect, onStartBlink]);

  /** Leaves for Settings through the closed eyelid -> Settings lifts the lid open. */
  const handleToSettings = useCallback(() => {
    if (busy) return;
    launchCurtain("closing", { onDone: () => onOpenSettings(true) });
  }, [busy, launchCurtain, onOpenSettings]);

  // The keyboard goes to the new act's heading once its transition has settled. A replayed tour
  // starts there too: the button that opened it is gone. A first run starts on the page itself.
  const lastFocusedStep = useRef<OnboardingStep | null>(mode === "tour" ? null : "blink");
  useEffect(() => {
    if (opening !== null || transition !== null || lastFocusedStep.current === step) return;
    lastFocusedStep.current = step;
    stageHeadingRef.current?.focus({ preventScroll: true });
  }, [step, transition, opening]);

  // Keyboard navigation (Left / Right / Escape).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      if (busy) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onOpenSettings(false);
        return;
      }
      if (e.key === "ArrowLeft") {
        const prev = previousStep(step);
        if (prev) {
          e.preventDefault();
          goTo(prev);
        }
      } else if (e.key === "ArrowRight") {
        const next = nextStep(step);
        if (next) {
          e.preventDefault();
          goTo(next);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step, busy, goTo, onOpenSettings]);

  const prev = previousStep(step);
  const next = nextStep(step);
  const meta = STEP_META[step];

  const renderAct = (which: OnboardingStep, activeLayer: boolean) => {
    const ref = activeLayer ? stageHeadingRef : undefined;
    switch (which) {
      case "blink":
        return (
          <Act1Opening
            headingRef={ref}
            onBegin={() => goTo("light")}
            onSkip={() => {
              if (!busy) onOpenSettings(false);
            }}
          />
        );
      case "light":
        return <Act2Light headingRef={ref} draft={draft} change={change} demoKind={demoKind} setDemoKind={setDemoKind} />;
      case "rhythm":
        return <Act3Schedule headingRef={ref} draft={draft} change={change} />;
      case "ready":
        return <Act4Ready headingRef={ref} mac={mac} platform={overview.platform} draft={draft} />;
    }
  };

  /** Nothing of the tour but its night (and, on a replay, not even that) until the lids are closed. */
  const waiting = opening === "waiting";
  const rootClasses = [
    "card",
    "ob-root",
    `step-${step}`,
    `demo-${demoKind}`,
    noWebgl ? "no-webgl" : "",
    waiting ? "is-opening" : "",
    opening === "fading" ? "is-revealing" : "",
    // A replay lies over Settings until it is shown.
    opening !== null && mode === "tour" ? "over-settings" : "",
    transition ? `ob-transitioning tx-${transition.kind}` : "",
    exiting ? "is-exiting" : "",
    // macOS: the page reaches under the title bar (App.tsx asks the shell for it).
    mac ? "is-seamless" : "",
    curtain ? `curtain-${curtain.mode}` : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <main className={rootClasses} aria-label="Welcome to Blink" inert={waiting || undefined}>
      {/* Persistent WebGL2 aurora sky across Acts I–IV (never unmounts between steps). */}
      <div ref={auroraHostRef} className="ob-aurora-host" aria-hidden="true" />
      <div className="ob-aurora-fallback" aria-hidden="true" />

      {/* Eyelid curtain for handing off smoothly into Settings. */}
      <OnboardingCurtain
        run={curtain}
        onFinished={(id) => setCurtain((cur) => (cur && cur.id === id ? null : cur))}
      />

      {!waiting && (
        <>
          {/* Minimal top chrome. On macOS it lies under the hidden title bar and drags the window. */}
          <div className="ob-top" data-tauri-drag-region={mac || undefined}>
            {step !== "blink" ? (
              <div className="ob-brand-crumb">
                <BrandMark className="ob-mini-logo" />
                <span className="ob-crumb-title">Blink</span>
              </div>
            ) : (
              <span />
            )}
            <div className="ob-top-actions">
              <button
                type="button"
                tabIndex={0}
                className="ob-close-btn"
                aria-label="Close welcome"
                disabled={busy}
                onClick={() => {
                  if (!busy) onOpenSettings(false);
                }}
              >
                <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
                  <path d="M2.25 2.25l7.5 7.5M9.75 2.25l-7.5 7.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                </svg>
              </button>
            </div>
          </div>

          {/* Choreographed act viewport. Each act keeps its key, so the act that leaves stays the
              same one (its preview keeps playing) while it overlaps the act that arrives. */}
          <div className="ob-content">
            {transition?.leaving && (
              <div key={transition.from} className="ob-stage-layer is-exiting" aria-hidden="true" inert>
                {renderAct(transition.from, false)}
              </div>
            )}
            <div key={step} className={`ob-stage-layer ${transition ? "is-entering" : ""}`}>
              {renderAct(step, true)}
            </div>
          </div>

          {/* Minimal bottom navigation bar (Acts II–IV) */}
          {step !== "blink" && (
            <nav className="ob-footer" aria-label="Welcome steps">
              <div className="ob-footer-left">
                {prev && (
                  <button type="button" tabIndex={0} className="ob-text-btn" onClick={() => goTo(prev)}>
                    <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
                      <path d="M9.5 6h-7M5.5 2.75L2.25 6 5.5 9.25" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span>Back</span>
                  </button>
                )}
              </div>

              <div className="ob-steps" role="tablist" aria-label="Onboarding progress">
                {STEPS.map((s) => {
                  const active = s === step;
                  return (
                    <button
                      key={s}
                      type="button"
                      role="tab"
                      tabIndex={0}
                      aria-selected={active}
                      aria-label={`${STEP_META[s].label}: ${STEP_META[s].short}`}
                      className={`ob-step-pill ${active ? "active" : ""} ${stepIndex(s) < stepIndex(step) ? "done" : ""}`}
                      onClick={() => goTo(s)}
                    />
                  );
                })}
              </div>

              <div className="ob-footer-right">
                {next ? (
                  <button type="button" tabIndex={0} className="ob-btn-primary" onClick={() => goTo(next)}>
                    <span>{meta.nextLabel}</span>
                    <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
                      <path d="M2.5 6h7M6.5 2.75L9.75 6 6.5 9.25" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                ) : mode === "firstRun" ? (
                  // First run: Blink starts quietly in the background, or the user goes on to Settings.
                  <div className="ob-finish-actions">
                    <button type="button" tabIndex={0} className="ob-text-btn" onClick={handleToSettings}>
                      Open Settings
                    </button>
                    <button type="button" tabIndex={0} className="ob-btn-primary" onClick={handleStartBlink}>
                      <span>Start Blink</span>
                    </button>
                  </div>
                ) : (
                  // Replayed from Settings: back to where it was opened from.
                  <button type="button" tabIndex={0} className="ob-btn-primary" onClick={handleToSettings}>
                    <span>Done</span>
                  </button>
                )}
              </div>
            </nav>
          )}
        </>
      )}
    </main>
  );
}

/* ── Persistent Full-Window WebGL2 Eyelid Curtain ─────────────────────────── */

/** On `<html>` while a curtain is up: the page's scrollbar would be drawn over it. */
const CURTAIN_ON = "ob-curtain-on";

/**
 * One persistent WebGL2 `MaterialLayer` used when handing off from Onboarding into Settings.
 * `.ob-curtain` stays laid out via `visibility: hidden` (never `display: none`) and activates
 * BEFORE `layer.prepare(...)` so the WebGL2 surface always has real pixel dimensions. It starts
 * in a layout effect, so its first frame is drawn before the page under it is ever painted, and
 * while it is up the page can't scroll or show a scrollbar over it.
 */
export function OnboardingCurtain({
  run,
  onFinished,
}: {
  run: CurtainRun | null;
  onFinished: (id: number) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<MaterialLayer | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const finishedRef = useRef(onFinished);
  finishedRef.current = onFinished;

  // One canvas & GPU context for the life of the curtain.
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const canvas = document.createElement("canvas");
    host.append(canvas);
    const layer = new MaterialLayer(canvas, 0.85);
    layerRef.current = layer;
    return () => {
      layerRef.current = null;
      layer.destroy();
      host.replaceChildren();
      document.documentElement.classList.remove(CURTAIN_ON);
    };
  }, []);

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const layer = layerRef.current;
    if (!wrap || !layer) return;
    const root = document.documentElement;
    if (!run) {
      wrap.classList.remove("active", "no-webgl");
      wrap.style.setProperty("--curtain-cover", "0");
      root.classList.remove(CURTAIN_ON);
      return;
    }

    const reduced = prefersReducedMotion();
    if (reduced) {
      run.onApex?.();
      run.onDone?.();
      finishedRef.current(run.id);
      return;
    }

    // Activate BEFORE prepare() so the canvas always has full viewport pixel dimensions.
    root.classList.add(CURTAIN_ON);
    wrap.classList.add("active");
    const webgl = layer.prepare(ROLES.short);
    wrap.classList.toggle("no-webgl", !webgl);

    const start = performance.now();
    let apexCalled = false;
    let doneCalled = false;
    let raf = 0;

    const step = (now: number) => {
      const elapsed = Math.max(0, now - start);
      const state = curtainFrame(run.mode, elapsed, false);
      const drawn = webgl && layer.render(state.frame, elapsed);
      wrap.classList.toggle("no-webgl", !drawn);
      wrap.style.setProperty("--curtain-cover", String(Math.min(1, state.frame.u.lid / 1.15) * state.frame.fade));

      if (state.pastApex && !apexCalled) {
        apexCalled = true;
        run.onApex?.();
      }
      if (state.done) {
        if (!doneCalled) {
          doneCalled = true;
          if (run.mode !== "closing") {
            wrap.classList.remove("active");
            wrap.style.setProperty("--curtain-cover", "0");
            root.classList.remove(CURTAIN_ON);
            finishedRef.current(run.id);
          }
          run.onDone?.();
        }
        return;
      }
      raf = window.requestAnimationFrame(step);
    };

    step(start);
    return () => window.cancelAnimationFrame(raf);
  }, [run]);

  return (
    <div ref={wrapRef} className="ob-curtain" aria-hidden="true">
      <div ref={hostRef} className="ob-curtain-host" />
      <div className="ob-curtain-fallback" />
    </div>
  );
}

/* ── Act I: Pure Typography Over the Living Diagonal Aurora ──────────────── */

function Act1Opening({
  headingRef,
  onBegin,
  onSkip,
}: {
  headingRef?: React.RefObject<HTMLHeadingElement | null>;
  onBegin: () => void;
  onSkip: () => void;
}) {
  return (
    <div className="ob-act1">
      <div className="ob-hero">
        <h1 ref={headingRef} tabIndex={-1} className="ob-display">
          Rest your eyes
          <br />
          without losing flow.
        </h1>

        <div className="ob-hero-cta">
          <button type="button" tabIndex={0} className="ob-btn-primary ob-btn-lg" onClick={onBegin}>
            <span>See how it works</span>
            <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
              <path d="M2.5 6h7M6.5 2.75L9.75 6 6.5 9.25" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button type="button" tabIndex={0} className="ob-text-btn" onClick={onSkip}>
            Skip tour
          </button>
        </div>
      </div>
    </div>
  );
}

/* ── Act II: The Reminders, Played on a 3D-Tilting Small Screen ──────────── */

function Act2Light(props: {
  headingRef?: React.RefObject<HTMLHeadingElement | null>;
  draft: Settings;
  change: (patch: (s: Settings) => Settings) => Promise<boolean>;
  /** The reminder playing on the preview. */
  demoKind: DemoKind;
  setDemoKind: (k: DemoKind) => void;
}) {
  const { headingRef, draft, change, demoKind, setDemoKind } = props;
  // Where the preview starts playing: the nudge on arrival, then whatever is picked.
  const [start, setStart] = useState<{ kind: DemoKind; at: number }>({ kind: "nudge", at: 0 });
  const style = draft.style === "minimal" ? "minimal" : "full";
  const stageWrapRef = useRef<HTMLDivElement>(null);

  const play = (kind: DemoKind) => setStart({ kind, at: performance.now() });

  /** The real reminder style: the reminder playing starts over in it. */
  const setStyle = (nextStyle: Settings["style"]) => {
    if (nextStyle === draft.style) return;
    play(demoKind);
    void change((s) => ({ ...s, style: nextStyle }));
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (prefersReducedMotion() || !stageWrapRef.current) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = Math.max(-1, Math.min(1, ((e.clientX - rect.left) / Math.max(1, rect.width) - 0.5) * 2));
    const py = Math.max(-1, Math.min(1, ((e.clientY - rect.top) / Math.max(1, rect.height) - 0.5) * 2));
    stageWrapRef.current.style.setProperty("--tilt-x", `${(-py * 4.2).toFixed(2)}deg`);
    stageWrapRef.current.style.setProperty("--tilt-y", `${(px * 4.2).toFixed(2)}deg`);
    stageWrapRef.current.style.setProperty("--sheen-x", `${(px * 42).toFixed(1)}%`);
    stageWrapRef.current.style.setProperty("--sheen-a", "0.22");
  };

  const handlePointerLeave = () => {
    if (!stageWrapRef.current) return;
    stageWrapRef.current.style.setProperty("--tilt-x", "0deg");
    stageWrapRef.current.style.setProperty("--tilt-y", "0deg");
    stageWrapRef.current.style.setProperty("--sheen-x", "0%");
    stageWrapRef.current.style.setProperty("--sheen-a", "0");
  };

  return (
    <div className="ob-act ob-act2">
      <header className="ob-act-head">
        <h1 ref={headingRef} tabIndex={-1} className="ob-heading">
          How Blink reminds you.
        </h1>
      </header>

      <div ref={stageWrapRef} className="ob-stage-wrap">
        <div className="ob-stage-deck" onPointerMove={handlePointerMove} onPointerLeave={handlePointerLeave}>
          <div className="ob-stage-floor" aria-hidden="true" />
          <div className="ob-stage-tilt">
            <ReminderPreview
              start={start}
              style={style}
              shortMs={draft.shortBreak.durationSecs * 1000}
              longMs={draft.longBreak.durationSecs * 1000}
              onPlaying={setDemoKind}
            />
            <div className="ob-stage-sheen" aria-hidden="true" />
          </div>
        </div>

        <div className="ob-stage-controls">
          <div className="ob-mini-seg" role="group" aria-label="Reminder to watch">
            {DEMO_TABS.map((tab) => (
              <button key={tab.kind} type="button" tabIndex={0} aria-pressed={demoKind === tab.kind} onClick={() => play(tab.kind)}>
                {tab.label}
              </button>
            ))}
          </div>
          <div className="ob-mini-seg" role="group" aria-label="Reminder style">
            <button type="button" tabIndex={0} aria-pressed={style === "full"} onClick={() => setStyle("full")}>
              Full
            </button>
            <button type="button" tabIndex={0} aria-pressed={style === "minimal"} onClick={() => setStyle("minimal")}>
              Minimised
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ── Act III: R2 Live Interval Steppers, Presets & Behavior Sheet ────────── */

function Act3Schedule(props: {
  headingRef?: React.RefObject<HTMLHeadingElement | null>;
  draft: Settings;
  change: (patch: (s: Settings) => Settings) => Promise<boolean>;
}) {
  const { headingRef, draft, change } = props;
  // Custom is the card for intervals that match no preset, and stays picked once chosen by hand
  // (it changes no setting) until a preset is picked.
  const [customPicked, setCustomPicked] = useState(false);
  const matched = matchingPreset(draft);
  const currentPreset = customPicked ? null : matched;
  const fullscreenLabel = useId();
  const callsLabel = useId();
  const loginLabel = useId();

  return (
    <div className="ob-act ob-act3">
      <header className="ob-act-head">
        <h1 ref={headingRef} tabIndex={-1} className="ob-heading">
          Set your schedule.
        </h1>
      </header>

      {/* R2: Live interactive interval steppers */}
      <div className="ob-steppers" role="group" aria-label="Reminder intervals">
        {INTERVAL_STEPPERS.map((st) => {
          const mins = Math.round(draft[st.key].intervalSecs / 60);
          const minMins = stepperMinMins(draft, st.key);
          const lower = st.label.toLowerCase();
          return (
            <div key={st.key} className="ob-step-tile">
              <div className="ob-step-meta">
                <span className="ob-step-label">
                  <i className="ob-step-dot" style={{ backgroundColor: st.accent }} aria-hidden="true" />
                  {st.label}
                </span>
                <span className="ob-step-val">{draft[st.key].enabled ? `${mins} ${mins === 1 ? "minute" : "minutes"}` : "Off"}</span>
              </div>
              <div className="ob-step-btns">
                <button
                  type="button"
                  tabIndex={0}
                  className="ob-step-btn"
                  aria-label={`Decrease ${lower} interval`}
                  disabled={mins <= minMins}
                  onClick={() => void change((s) => stepInterval(s, st.key, -st.stepMins))}
                >
                  −
                </button>
                <button
                  type="button"
                  tabIndex={0}
                  className="ob-step-btn"
                  aria-label={`Increase ${lower} interval`}
                  disabled={mins >= st.maxMins}
                  onClick={() => void change((s) => stepInterval(s, st.key, st.stepMins))}
                >
                  +
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <div className="ob-rhythm-grid" role="group" aria-label="Schedule presets">
        {RHYTHM_PRESETS.map((preset) => {
          const active = currentPreset === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              tabIndex={0}
              aria-pressed={active}
              className={`ob-rhythm-option ${active ? "active" : ""}`}
              onClick={() => {
                setCustomPicked(false);
                void change(preset.apply);
              }}
            >
              <span className="ob-rhythm-top">
                <span className={`ob-radio ${active ? "checked" : ""}`} aria-hidden="true" />
                <strong>{preset.title}</strong>
              </span>
              <span className="ob-rhythm-cadence">{preset.summary}</span>
              <small>{preset.detail}</small>
            </button>
          );
        })}
        <button
          type="button"
          tabIndex={0}
          aria-pressed={currentPreset === null}
          className={`ob-rhythm-option ${currentPreset === null ? "active" : ""}`}
          onClick={() => setCustomPicked(true)}
        >
          <span className="ob-rhythm-top">
            <span className={`ob-radio ${currentPreset === null ? "checked" : ""}`} aria-hidden="true" />
            <strong>{CUSTOM_PRESET.title}</strong>
          </span>
          <span className="ob-rhythm-cadence">{CUSTOM_PRESET.summary}</span>
          <small>{CUSTOM_PRESET.detail}</small>
        </button>
      </div>

      {/* Unified behavior sheet with clear, verb-first labels */}
      <div className="ob-sheet">
        {/* The choices name how a reminder plays there, in the words of the preview's own switch
            (Full / Minimised), so the row needs no line of explanation. */}
        <div className="ob-sheet-row" role="group" aria-labelledby={fullscreenLabel}>
          <div className="ob-row-text">
            <strong id={fullscreenLabel}>Reminders in fullscreen apps</strong>
          </div>
          <div className="ob-mini-seg">
            {FULLSCREEN_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                tabIndex={0}
                aria-pressed={draft.smartPause.fullscreen === opt.value}
                onClick={() => void change((s) => ({ ...s, smartPause: { ...s.smartPause, fullscreen: opt.value } }))}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <label className="ob-sheet-row ob-sheet-toggle">
          <div className="ob-row-text">
            <strong id={callsLabel}>Pause reminders during calls</strong>
          </div>
          <span className="toggle ob-switch-wrap">
            <input
              type="checkbox"
              role="switch"
              tabIndex={0}
              aria-labelledby={callsLabel}
              checked={draft.smartPause.callsEnabled}
              onChange={(e) => void change((s) => ({ ...s, smartPause: { ...s.smartPause, callsEnabled: e.target.checked } }))}
            />
            <span className="switch" aria-hidden="true" />
          </span>
        </label>

        <label className="ob-sheet-row ob-sheet-toggle">
          <div className="ob-row-text">
            <strong id={loginLabel}>Launch Blink at login</strong>
          </div>
          <span className="toggle ob-switch-wrap">
            <input
              type="checkbox"
              role="switch"
              tabIndex={0}
              aria-labelledby={loginLabel}
              checked={draft.launchAtLogin}
              onChange={(e) => void change((s) => ({ ...s, launchAtLogin: e.target.checked }))}
            />
            <span className="switch" aria-hidden="true" />
          </span>
        </label>
      </div>
    </div>
  );
}

/* ── Act IV: Decluttered Ready Finale ────────────────────────────────────── */

function Act4Ready(props: {
  headingRef?: React.RefObject<HTMLHeadingElement | null>;
  mac: boolean;
  platform: Platform;
  draft: Settings;
}) {
  const { headingRef, mac, platform, draft } = props;
  const takeKeys = draft.shortcuts.takeBreak ? splitKeycaps(formatAccelerator(draft.shortcuts.takeBreak, platform)) : [];
  const skipKeys = draft.shortcuts.skipBreak ? splitKeycaps(formatAccelerator(draft.shortcuts.skipBreak, platform)) : [];

  return (
    <div className="ob-act ob-act4">
      <h1 ref={headingRef} tabIndex={-1} className="ob-heading ob-ready-title">
        Blink is ready.
      </h1>

      {/* 3-row quick-reference sheet with individual keycaps */}
      <div className="ob-ref-sheet">
        <div className="ob-ref-row">
          {draft.menuBarIcon ? (
            <>
              <div className="ob-ref-text">
                <strong>{mac ? "Click the menu bar icon" : "Click the tray icon"}</strong>
              </div>
              <span className="ob-key-group" aria-hidden="true">
                <span className="ob-key">
                  {mac ? (
                    <svg viewBox="0 0 24 16" width="15" height="10">
                      <path d="M 2 8 C 5.5 2.5, 18.5 2.5, 22 8 C 18.5 13.5, 5.5 13.5, 2 8 Z" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinejoin="round" />
                      <circle cx="12" cy="8" r="3" fill="currentColor" />
                    </svg>
                  ) : (
                    <BrandMark className="ob-sys-win-logo" />
                  )}
                </span>
              </span>
            </>
          ) : (
            // The icon is turned off: there is nothing to click, and opening Blink again is the way back.
            <div className="ob-ref-text">
              <strong>Blink runs in the background</strong>
              <small>Its {mac ? "menu bar" : "tray"} icon is off. Open Blink again to reach Settings</small>
            </div>
          )}
        </div>

        <div className="ob-ref-row">
          <div className="ob-ref-text">
            <strong>Take a break now</strong>
          </div>
          <span className="ob-key-group">
            {takeKeys.length > 0 ? takeKeys.map((k, i) => <kbd key={i} className="ob-key">{k}</kbd>) : <kbd className="ob-key">Off</kbd>}
          </span>
        </div>

        <div className="ob-ref-row">
          <div className="ob-ref-text">
            <strong>Skip a break</strong>
          </div>
          <span className="ob-key-group">
            {skipKeys.length > 0 ? skipKeys.map((k, i) => <kbd key={i} className="ob-key">{k}</kbd>) : <kbd className="ob-key">Off</kbd>}
          </span>
        </div>
      </div>
    </div>
  );
}
