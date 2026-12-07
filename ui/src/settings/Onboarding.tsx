import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ROLES } from "../effects/design";
import { MaterialLayer, prefersReducedMotion } from "../effects/materialLayer";
import { formatSpan, type Overview, type Settings, type TourEffect } from "../lib/api";
import { BrandMark } from "./BrandMark";
import { OnboardingAurora } from "./onboardingAurora";
import { curtainFrame, type CurtainMode } from "./onboardingCurtain";
import {
  FULLSCREEN_OPTIONS,
  INTERVAL_STEPPERS,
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
import type { PreviewKind, PreviewStyle } from "./previewModel";
import { ReminderPreview } from "./ReminderPreview";
import { formatAccelerator, type Platform } from "./shortcut";

type DemoKind = PreviewKind;
type DemoStyle = PreviewStyle;

/** A reminder's length in words: `20 seconds`, `5 min`. */
const lengthInWords = (secs: number) => (secs < 60 ? `${secs} seconds` : formatSpan(secs * 1000));

/**
 * The reminders the preview plays. `reminder`: where its interval and length are in the settings.
 * `full`, `minimal`: what happens on the screen in each style, given the reminder's length in words.
 */
const DEMO_TABS: {
  kind: DemoKind;
  label: string;
  reminder: "blink" | "shortBreak" | "longBreak";
  full: (length: string) => string;
  minimal: (length: string) => string;
}[] = [
  {
    kind: "nudge",
    label: "Blink nudge",
    reminder: "blink",
    full: () => "Light comes up on the screen edges and dips once, like an eyelid. You can keep typing: it takes neither the keyboard nor the mouse.",
    minimal: () => "A hairline of light on the screen edges. Its top and bottom lines dip once.",
  },
  {
    kind: "short",
    label: "Eye break",
    reminder: "shortBreak",
    full: (length) => `A short warning, then the screen closes for ${length} so you can look into the distance. You can snooze or skip it.`,
    minimal: (length) => `Nothing closes. A hairline on the screen edges runs out with the ${length}.`,
  },
  {
    kind: "long",
    label: "Long break",
    reminder: "longBreak",
    full: (length) => `${length} away from the screen, with a ring to breathe with.`,
    minimal: (length) => `Nothing closes. For ${length}, the hairline swells and settles at the pace of a slow breath.`,
  },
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
}

const TRANSITION_MS: Record<TransitionKind, number> = {
  "blink-light": 660,
  "light-rhythm": 680,
  "rhythm-ready": 680,
  "rhythm-light": 620,
  "ready-rhythm": 620,
  "light-blink": 560,
  jump: 420,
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

/** Duration (ms) for the Act IV window dissolution before closing into the desktop outro. */
const OUTRO_DISSOLVE_MS = 340;

export function Onboarding(props: {
  overview: Overview;
  draft: Settings;
  /** `firstRun`: opened automatically on first launch; `tour`: replayed from General settings. */
  mode: "firstRun" | "tour";
  change: (patch: (s: Settings) => Settings) => Promise<boolean>;
  onTestBlink: () => Promise<void>;
  /** Plays the fullscreen desktop onboarding tour effect (`intro` or `outro`). */
  onPlayTourEffect: (effect: TourEffect) => void;
  /** Leaves onboarding for the Settings view (`viaCurtain`: lifts the closed lid over Settings). */
  onOpenSettings: (viaCurtain?: boolean) => void;
  /** First-run outro: closes the window so Blink runs quietly in the menu bar / tray. */
  onStartBlink: () => void;
}) {
  const { overview, draft, mode, change, onTestBlink, onPlayTourEffect, onOpenSettings, onStartBlink } = props;
  const mac = overview.platform === "macos";
  const [step, setStep] = useState<OnboardingStep>("blink");
  const [transition, setTransition] = useState<ActTransition | null>(null);
  const [demoKind, setDemoKind] = useState<DemoKind>("nudge");
  const [demoStyle, setDemoStyle] = useState<DemoStyle>(draft.style === "minimal" ? "minimal" : "full");
  const [tested, setTested] = useState(false);
  const [exiting, setExiting] = useState(false);
  const [noWebgl, setNoWebgl] = useState(false);
  const [curtain, setCurtain] = useState<CurtainRun | null>(null);

  const auroraHostRef = useRef<HTMLDivElement>(null);
  const auroraRef = useRef<OnboardingAurora | null>(null);
  const nextRunId = useRef(1);
  const introEffectSent = useRef(false);
  const transitionTimer = useRef<number | null>(null);
  const outroTimer = useRef<number | null>(null);
  const testedTimer = useRef<number | null>(null);
  const stageHeadingRef = useRef<HTMLHeadingElement>(null);

  // Mount ONE persistent WebGL2 aurora across the entire tour so the night sky never resets or flickers.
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
    const minimal = step === "light" ? demoStyle === "minimal" : draft.style === "minimal";
    const zoom = transition ? TRANSITION_ZOOM[transition.kind] : 1;
    auroraRef.current?.setState({
      step,
      minimal,
      demoKind,
      zoom,
      outroFade: exiting ? 1 : 0,
    });
  }, [step, draft.style, demoKind, demoStyle, transition, exiting]);

  // Trigger the fullscreen desktop opening almond silk eyelids once when the tour mounts.
  useEffect(() => {
    if (introEffectSent.current || prefersReducedMotion()) return;
    introEffectSent.current = true;
    onPlayTourEffect("intro");
  }, [onPlayTourEffect]);

  useEffect(
    () => () => {
      if (transitionTimer.current !== null) window.clearTimeout(transitionTimer.current);
      if (outroTimer.current !== null) window.clearTimeout(outroTimer.current);
      if (testedTimer.current !== null) window.clearTimeout(testedTimer.current);
    },
    [],
  );

  const busy = curtain !== null || exiting;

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

      setTransition({ from: step, to: target, kind });
      setStep(target);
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

  // Move focus smoothly to the new act's heading once the transition settles (not on initial load).
  const mounted = useRef(false);
  const lastFocusedStep = useRef<OnboardingStep>("blink");
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (transition !== null || lastFocusedStep.current === step) return;
    lastFocusedStep.current = step;
    stageHeadingRef.current?.focus({ preventScroll: true });
  }, [step, transition]);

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

  const handleTestBlink = useCallback(() => {
    void onTestBlink();
    setTested(true);
    if (testedTimer.current !== null) window.clearTimeout(testedTimer.current);
    testedTimer.current = window.setTimeout(() => setTested(false), 2600);
  }, [onTestBlink]);

  const setInert = useCallback((el: HTMLDivElement | null) => {
    if (el) (el as HTMLDivElement & { inert?: boolean }).inert = true;
  }, []);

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
        return (
          <Act2Light
            headingRef={ref}
            draft={draft}
            demoKind={demoKind}
            setDemoKind={setDemoKind}
            demoStyle={demoStyle}
            setDemoStyle={setDemoStyle}
            tested={tested}
            onTestBlink={handleTestBlink}
          />
        );
      case "rhythm":
        return <Act3Schedule headingRef={ref} mac={mac} draft={draft} change={change} />;
      case "ready":
        return <Act4Ready headingRef={ref} mac={mac} platform={overview.platform} draft={draft} />;
    }
  };

  const rootClasses = [
    "card",
    "ob-root",
    `step-${step}`,
    `demo-${demoKind}`,
    noWebgl ? "no-webgl" : "",
    transition ? `ob-transitioning tx-${transition.kind}` : "",
    exiting ? "is-exiting" : "",
    curtain ? `curtain-${curtain.mode}` : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <main className={rootClasses} aria-label="Welcome to Blink">
      {/* Persistent WebGL2 aurora sky across Acts I–IV (never unmounts between steps). */}
      <div ref={auroraHostRef} className="ob-aurora-host" aria-hidden="true" />
      <div className="ob-aurora-fallback" aria-hidden="true" />

      {/* Eyelid curtain for handing off smoothly into Settings. */}
      <OnboardingCurtain
        run={curtain}
        onFinished={(id) => setCurtain((cur) => (cur && cur.id === id ? null : cur))}
      />

      {/* Minimal top chrome */}
      <div className="ob-top">
        {step !== "blink" ? (
          <div className="ob-brand-crumb">
            <BrandMark className="ob-mini-logo" />
            <span className="ob-crumb-title">Blink</span>
          </div>
        ) : (
          <span />
        )}
        <div className="ob-top-actions">
          {step !== "blink" && next && (
            <button
              type="button"
              tabIndex={0}
              className="ob-text-btn"
              disabled={busy}
              onClick={() => {
                if (!busy) onOpenSettings(false);
              }}
            >
              Skip
            </button>
          )}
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

      {/* Choreographed act viewport */}
      <div className="ob-content">
        {transition && (
          <div
            key={`exit-${transition.from}`}
            ref={setInert}
            className="ob-stage-layer is-exiting"
            aria-hidden="true"
          >
            {renderAct(transition.from, false)}
          </div>
        )}
        <div key={`active-${step}`} className={`ob-stage-layer ${transition ? "is-entering" : ""}`}>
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
              <div className="ob-finish-actions">
                <button type="button" tabIndex={0} className="ob-text-btn" onClick={handleToSettings}>
                  Open Settings
                </button>
                <button type="button" tabIndex={0} className="ob-btn-primary" onClick={handleStartBlink}>
                  <span>Start Blink</span>
                </button>
              </div>
            ) : (
              <div className="ob-finish-actions">
                <button type="button" tabIndex={0} className="ob-text-btn" onClick={handleToSettings}>
                  Open Settings
                </button>
                <button type="button" tabIndex={0} className="ob-btn-primary" onClick={handleToSettings}>
                  <span>Done</span>
                </button>
              </div>
            )}
          </div>
        </nav>
      )}
    </main>
  );
}

/* ── Persistent Full-Window WebGL2 Eyelid Curtain ─────────────────────────── */

/**
 * One persistent WebGL2 `MaterialLayer` used when handing off from Onboarding into Settings.
 * `.ob-curtain` stays laid out via `visibility: hidden` (never `display: none`) and activates
 * BEFORE `layer.prepare(...)` so the WebGL2 surface always has real pixel dimensions.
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
  useEffect(() => {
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
    };
  }, []);

  useEffect(() => {
    const wrap = wrapRef.current;
    const layer = layerRef.current;
    if (!wrap || !layer) return;
    if (!run) {
      wrap.classList.remove("active", "no-webgl");
      wrap.style.setProperty("--curtain-cover", "0");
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
  demoKind: DemoKind;
  setDemoKind: (k: DemoKind) => void;
  demoStyle: DemoStyle;
  setDemoStyle: (s: DemoStyle) => void;
  tested: boolean;
  onTestBlink: () => void;
}) {
  const { headingRef, draft, demoKind, setDemoKind, demoStyle, setDemoStyle, tested, onTestBlink } = props;
  const active = DEMO_TABS.find((t) => t.kind === demoKind) ?? DEMO_TABS[0];
  // The schedule is chosen on the next page; coming back, the preview and its caption follow it.
  const reminder = draft[active.reminder];
  const length = lengthInWords(reminder.durationSecs);
  const stageWrapRef = useRef<HTMLDivElement>(null);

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
          Light that respects your focus.
        </h1>
        <div className="ob-head-row">
          <p className="ob-copy">Pick a reminder to watch it play.</p>
          <button type="button" tabIndex={0} className="ob-live-btn" onClick={onTestBlink}>
            {tested ? "Sent to your screen" : "Try a nudge on your screen"}
          </button>
        </div>
      </header>

      <div ref={stageWrapRef} className="ob-stage-wrap">
        <div
          className="ob-stage-deck"
          onPointerMove={handlePointerMove}
          onPointerLeave={handlePointerLeave}
        >
          <div className="ob-stage-floor" aria-hidden="true" />
          <div className="ob-stage-tilt">
            <ReminderPreview kind={demoKind} style={demoStyle} lengthMs={reminder.durationSecs * 1000} />
            <div className="ob-stage-sheen" aria-hidden="true" />
          </div>
        </div>

        <div className="ob-stage-controls">
          <div className="ob-mini-seg" role="group" aria-label="Choose a reminder to preview">
            {DEMO_TABS.map((tab) => (
              <button key={tab.kind} type="button" tabIndex={0} aria-pressed={demoKind === tab.kind} onClick={() => setDemoKind(tab.kind)}>
                {tab.label}
              </button>
            ))}
          </div>
          <div className="ob-mini-seg" role="group" aria-label="Preview reminder style">
            <button type="button" tabIndex={0} aria-pressed={demoStyle === "full"} onClick={() => setDemoStyle("full")}>
              Full
            </button>
            <button type="button" tabIndex={0} aria-pressed={demoStyle === "minimal"} onClick={() => setDemoStyle("minimal")}>
              Minimised
            </button>
          </div>
        </div>
      </div>

      <p className="ob-caption">
        <strong>{reminder.enabled ? `Every ${formatSpan(reminder.intervalSecs * 1000)}.` : "Turned off."}</strong>{" "}
        {demoStyle === "minimal" ? `${active.minimal(length)} Used over films, games and other fullscreen apps.` : active.full(length)}
      </p>
    </div>
  );
}

/* ── Act III: R2 Live Interval Steppers, Presets & Behavior Sheet ────────── */

function Act3Schedule(props: {
  headingRef?: React.RefObject<HTMLHeadingElement | null>;
  mac: boolean;
  draft: Settings;
  change: (patch: (s: Settings) => Settings) => Promise<boolean>;
}) {
  const { headingRef, mac, draft, change } = props;
  const currentPreset = matchingPreset(draft);
  const activeFullscreen = FULLSCREEN_OPTIONS.find((o) => o.value === draft.smartPause.fullscreen) ?? FULLSCREEN_OPTIONS[1];

  const fullscreenLabel = useId();
  const fullscreenHint = useId();
  const callsLabel = useId();
  const callsHint = useId();
  const loginLabel = useId();
  const loginHint = useId();

  return (
    <div className="ob-act ob-act3">
      <header className="ob-act-head">
        <h1 ref={headingRef} tabIndex={-1} className="ob-heading">
          Set your schedule.
        </h1>
        <p className="ob-copy">
          Pick a starting pace — every interval and work-hours rule stays editable in Settings.
        </p>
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
                <span className="ob-step-val">{mins} min</span>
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
              onClick={() => void change(preset.apply)}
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
      </div>

      {/* Unified behavior sheet with clear, verb-first labels */}
      <div className="ob-sheet">
        <div className="ob-sheet-row" role="group" aria-labelledby={fullscreenLabel} aria-describedby={fullscreenHint}>
          <div className="ob-row-lead">
            <span className="ob-row-icon" aria-hidden="true">
              <svg viewBox="0 0 18 18" width="15" height="15" fill="none">
                <rect x="2.25" y="3.5" width="13.5" height="10" rx="2.2" stroke="currentColor" strokeWidth="1.4" />
                <path d="M5.5 7.5V6h1.5M12.5 10.5V12H11" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            <div className="ob-row-text">
              <strong id={fullscreenLabel}>Remind over fullscreen apps</strong>
              <small id={fullscreenHint}>{activeFullscreen.hint}</small>
            </div>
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
          <div className="ob-row-lead">
            <span className="ob-row-icon" aria-hidden="true">
              <svg viewBox="0 0 18 18" width="15" height="15" fill="none">
                <rect x="6.5" y="2.25" width="5" height="8.25" rx="2.5" stroke="currentColor" strokeWidth="1.4" />
                <path d="M4.25 8.75a4.75 4.75 0 0 0 9.5 0M9 13.5v2.25" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
            </span>
            <div className="ob-row-text">
              <strong id={callsLabel}>Hold reminders during calls</strong>
              <small id={callsHint}>Waits automatically while your microphone is active.</small>
            </div>
          </div>
          <span className="toggle ob-switch-wrap">
            <input
              type="checkbox"
              role="switch"
              tabIndex={0}
              aria-labelledby={callsLabel}
              aria-describedby={callsHint}
              checked={draft.smartPause.callsEnabled}
              onChange={(e) => void change((s) => ({ ...s, smartPause: { ...s.smartPause, callsEnabled: e.target.checked } }))}
            />
            <span className="switch" aria-hidden="true" />
          </span>
        </label>

        <label className="ob-sheet-row ob-sheet-toggle">
          <div className="ob-row-lead">
            <span className="ob-row-icon" aria-hidden="true">
              <svg viewBox="0 0 18 18" width="15" height="15" fill="none">
                <path d="M9 2.75v5.5M5.3 4.85a5.75 5.75 0 1 0 7.4 0" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
              </svg>
            </span>
            <div className="ob-row-text">
              <strong id={loginLabel}>Launch Blink at login</strong>
              <small id={loginHint}>Starts quietly in your {mac ? "menu bar" : "notification area"} when you sign in.</small>
            </div>
          </div>
          <span className="toggle ob-switch-wrap">
            <input
              type="checkbox"
              role="switch"
              tabIndex={0}
              aria-labelledby={loginLabel}
              aria-describedby={loginHint}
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
          <div className="ob-ref-text">
            <strong>{mac ? "Click the menu bar icon" : "Click the tray icon"}</strong>
            <small>Take a break, pause, or return to Settings</small>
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
        </div>

        <div className="ob-ref-row">
          <div className="ob-ref-text">
            <strong>Take a break anytime</strong>
            <small>Start an eye break from any app</small>
          </div>
          <span className="ob-key-group">
            {takeKeys.length > 0 ? takeKeys.map((k, i) => <kbd key={i} className="ob-key">{k}</kbd>) : <kbd className="ob-key">Off</kbd>}
          </span>
        </div>

        <div className="ob-ref-row">
          <div className="ob-ref-text">
            <strong>Skip or dismiss</strong>
            <small>Clear a warning or break without the mouse</small>
          </div>
          <span className="ob-key-group">
            {skipKeys.length > 0 ? skipKeys.map((k, i) => <kbd key={i} className="ob-key">{k}</kbd>) : <kbd className="ob-key">Off</kbd>}
          </span>
        </div>
      </div>
    </div>
  );
}
