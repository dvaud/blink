import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ROLES } from "../effects/design";
import { MaterialLayer, prefersReducedMotion } from "../effects/materialLayer";
import { formatSpan, type Overview, type Settings } from "../lib/api";
import { BrandMark } from "./BrandMark";
import { CURTAIN_TIME, HERO_BLINK, curtainFrame, heroBlinkDip, heroLightFrame, type CurtainMode } from "./onboardingCurtain";
import {
  FULLSCREEN_OPTIONS,
  RHYTHM_PRESETS,
  STEP_META,
  STEPS,
  hourTimeline,
  matchingPreset,
  nextStep,
  previousStep,
  stepIndex,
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

export function Onboarding(props: {
  overview: Overview;
  draft: Settings;
  /** `firstRun`: opened automatically on first launch; `tour`: replayed from General settings. */
  mode: "firstRun" | "tour";
  change: (patch: (s: Settings) => Settings) => Promise<boolean>;
  onTestBlink: () => Promise<void>;
  /** Leaves onboarding for the Settings view (`viaCurtain`: lifts the closed lid over Settings). */
  onOpenSettings: (viaCurtain?: boolean) => void;
  /** First-run outro: closes the window so Blink runs quietly in the menu bar / tray. */
  onStartBlink: () => void;
}) {
  const { overview, draft, mode, change, onTestBlink, onOpenSettings, onStartBlink } = props;
  const mac = overview.platform === "macos";
  const [step, setStep] = useState<OnboardingStep>("blink");
  const [demoKind, setDemoKind] = useState<DemoKind>("nudge");
  const [demoStyle, setDemoStyle] = useState<DemoStyle>(draft.style === "minimal" ? "minimal" : "full");
  const [tested, setTested] = useState(false);
  const [curtain, setCurtain] = useState<CurtainRun | null>(() => (prefersReducedMotion() ? null : { id: 1, mode: "opening" }));
  const nextRunId = useRef(2);
  const introBlinkSent = useRef(false);
  const outroTimer = useRef<number | null>(null);
  const testedTimer = useRef<number | null>(null);
  const stageHeadingRef = useRef<HTMLHeadingElement>(null);

  // Fire one real silk blink across the user's desktop when the tour opens (not under reduced motion).
  useEffect(() => {
    if (introBlinkSent.current || prefersReducedMotion()) return;
    introBlinkSent.current = true;
    void onTestBlink();
  }, [onTestBlink]);

  useEffect(
    () => () => {
      if (outroTimer.current !== null) window.clearTimeout(outroTimer.current);
      if (testedTimer.current !== null) window.clearTimeout(testedTimer.current);
    },
    [],
  );

  const busy = curtain !== null && curtain.mode !== "opening";

  const launchCurtain = useCallback((curtainMode: CurtainMode, callbacks?: { onApex?: () => void; onDone?: () => void }) => {
    if (prefersReducedMotion()) {
      callbacks?.onApex?.();
      callbacks?.onDone?.();
      return;
    }
    const id = nextRunId.current++;
    setCurtain({ id, mode: curtainMode, onApex: callbacks?.onApex, onDone: callbacks?.onDone });
  }, []);

  /** Transitions across the Act I <-> Act II boundary through a full eyelid close -> swap -> lift. */
  const goTo = useCallback(
    (target: OnboardingStep) => {
      if (busy || target === step) return;
      const crossesHero = step === "blink" || target === "blink";
      if (crossesHero && !prefersReducedMotion()) {
        launchCurtain("blink", { onApex: () => setStep(target) });
      } else {
        setStep(target);
      }
    },
    [busy, step, launchCurtain],
  );

  /** First-run outro: closes the silk eyelid, fires a parting desktop blink, and closes the window. */
  const handleStartBlink = useCallback(() => {
    if (busy) return;
    if (prefersReducedMotion()) {
      onStartBlink();
      return;
    }
    // Fire the real screen-wide blink partway into the closing lid so it radiates outward from the window.
    outroTimer.current = window.setTimeout(() => {
      outroTimer.current = null;
      void onTestBlink();
    }, Math.round(CURTAIN_TIME.close * 0.35));
    launchCurtain("closing", { onDone: () => onStartBlink() });
  }, [busy, launchCurtain, onStartBlink, onTestBlink]);

  /** Leaves for Settings through the closed eyelid -> Settings lifts the lid open. */
  const handleToSettings = useCallback(() => {
    if (busy) return;
    launchCurtain("closing", { onDone: () => onOpenSettings(true) });
  }, [busy, launchCurtain, onOpenSettings]);

  // Move focus smoothly to the new act's heading after stepping (not on initial load).
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    stageHeadingRef.current?.focus();
  }, [step]);

  // Keyboard navigation (Left / Right / Escape).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onOpenSettings(false);
        return;
      }
      if (busy) return;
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

  const handleTestBlink = () => {
    void onTestBlink();
    setTested(true);
    if (testedTimer.current !== null) window.clearTimeout(testedTimer.current);
    testedTimer.current = window.setTimeout(() => setTested(false), 2600);
  };

  const prev = previousStep(step);
  const next = nextStep(step);
  const meta = STEP_META[step];

  return (
    <main
      className={`card ob-root step-${step} demo-${demoKind} ${curtain ? `curtain-${curtain.mode}` : ""}`}
      aria-label="Welcome to Blink"
    >
      {/* Persistent full-window WebGL2 eyelid curtain: opens the tour, bridges Act I <-> II, and closes the outro. */}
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
            <button type="button" tabIndex={0} className="ob-text-btn" onClick={() => onOpenSettings(false)}>
              Skip
            </button>
          )}
          <button type="button" tabIndex={0} className="ob-close-btn" aria-label="Close welcome" onClick={() => onOpenSettings(false)}>
            <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
              <path d="M2.25 2.25l7.5 7.5M9.75 2.25l-7.5 7.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </div>

      {/* Act canvas */}
      <div className="ob-content">
        {step === "blink" && (
          <Act1Opening
            onBegin={() => goTo("light")}
            onSkip={() => onOpenSettings(false)}
          />
        )}
        {step === "light" && (
          <Act2Light
            headingRef={stageHeadingRef}
            draft={draft}
            demoKind={demoKind}
            setDemoKind={setDemoKind}
            demoStyle={demoStyle}
            setDemoStyle={setDemoStyle}
            tested={tested}
            onTestBlink={handleTestBlink}
          />
        )}
        {step === "rhythm" && <Act3Schedule headingRef={stageHeadingRef} mac={mac} draft={draft} change={change} />}
        {step === "ready" && (
          <Act4Ready
            headingRef={stageHeadingRef}
            mac={mac}
            mode={mode}
            platform={overview.platform}
            draft={draft}
          />
        )}
      </div>

      {/* Minimal bottom navigation bar (Acts II–IV) */}
      {step !== "blink" && (
        <nav className="ob-footer" aria-label="Welcome steps">
          <div className="ob-footer-left">
            {prev && (
              <button type="button" tabIndex={0} className="ob-text-btn ob-back-btn" onClick={() => goTo(prev)}>
                <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
                  <path d="M7.5 2.25L3.75 6l3.75 3.75" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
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
                  <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
                    <path d="M2.5 6h7M6.5 2.75L9.75 6 6.5 9.25" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              </div>
            ) : (
              <button type="button" tabIndex={0} className="ob-btn-primary" onClick={handleToSettings}>
                <span>Back to Settings</span>
                <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
                  <path d="M2.5 6h7M6.5 2.75L9.75 6 6.5 9.25" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            )}
          </div>
        </nav>
      )}
    </main>
  );
}

/* ── Persistent Full-Window WebGL2 Eyelid Curtain ─────────────────────────── */

/**
 * One persistent WebGL2 `MaterialLayer` above the onboarding acts. Never unmounts between steps,
 * so the eyelid closes smoothly into Blink's night sky, swaps the panel hidden behind it, and
 * lifts back open cleanly.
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

    const webgl = layer.prepare(ROLES.short);
    wrap.classList.add("active");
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
          // For a pure closing curtain (outro), keep the night sky covering the window while the
          // window closes or swaps to Settings so there is no 1-frame flash.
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

/* ── Act I: Living Translucent Silk-Light Opening ─────────────────────────── */

function Act1Opening({ onBegin, onSkip }: { onBegin: () => void; onSkip: () => void }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const upperPathRef = useRef<SVGPathElement>(null);
  const lowerPathRef = useRef<SVGPathElement>(null);
  const irisRef = useRef<SVGEllipseElement>(null);
  const lashesRef = useRef<SVGGElement>(null);

  const hoverTarget = useRef(0);
  const blinkStart = useRef<number | null>(null);
  const nextAutoBlink = useRef<number>(0);

  const triggerHeroBlink = useCallback(() => {
    if (prefersReducedMotion()) return;
    const now = performance.now();
    blinkStart.current = now;
    nextAutoBlink.current = now + HERO_BLINK.every;
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const canvas = document.createElement("canvas");
    host.append(canvas);
    const layer = new MaterialLayer(canvas, 0.85);
    const reduced = prefersReducedMotion();
    const webgl = layer.prepare(ROLES.short);
    stageRef.current?.classList.toggle("no-webgl", !webgl);

    const began = performance.now();
    nextAutoBlink.current = began + HERO_BLINK.firstAt;
    let hover = 0;
    let raf = 0;

    const applyEyePose = (dip: number) => {
      // Morph smoothly between an open almond eye (dip = 0) and Blink's curved closed-lid smile (dip = 1).
      const topCy = 18 + dip * 32; // 18 (arched open) -> 50 (curved smile down)
      const botCy = 50 - (1 - dip) * 0; // bottom stays at 50, meeting top at dip = 1
      const dUpper = `M 10 34 C 22 ${topCy.toFixed(2)}, 54 ${topCy.toFixed(2)}, 66 34`;
      const dLower = `M 10 34 C 22 ${botCy.toFixed(2)}, 54 ${botCy.toFixed(2)}, 66 34`;
      upperPathRef.current?.setAttribute("d", dUpper);
      lowerPathRef.current?.setAttribute("d", dLower);
      if (lowerPathRef.current) lowerPathRef.current.style.opacity = String(Math.max(0, 1 - dip * 1.15));
      if (irisRef.current) {
        const irisVis = Math.max(0, 1 - dip * 1.65);
        irisRef.current.style.opacity = String(irisVis);
        irisRef.current.setAttribute("ry", (8.5 * Math.max(0.08, 1 - dip)).toFixed(2));
      }
      if (lashesRef.current) {
        lashesRef.current.style.opacity = String(Math.max(0, (dip - 0.35) / 0.65));
      }
    };

    const draw = (now: number) => {
      if (document.hidden) return;
      const elapsed = Math.max(0, now - began);
      hover += (hoverTarget.current - hover) * 0.12;

      if (!reduced && now >= nextAutoBlink.current) {
        blinkStart.current = now;
        nextAutoBlink.current = now + HERO_BLINK.every;
      }

      let blinkMs: number | null = null;
      if (blinkStart.current !== null) {
        const dt = now - blinkStart.current;
        if (dt < HERO_BLINK.total) blinkMs = dt;
        else blinkStart.current = null;
      }

      const frame = heroLightFrame(elapsed, blinkMs, hover, reduced);
      const drawn = webgl && layer.render(frame, elapsed);
      stageRef.current?.classList.toggle("no-webgl", !drawn);
      applyEyePose(reduced ? 0.15 : heroBlinkDip(blinkMs));

      if (!reduced) raf = window.requestAnimationFrame(draw);
    };

    draw(began);
    const onVis = () => {
      if (!document.hidden && !reduced) {
        window.cancelAnimationFrame(raf);
        raf = window.requestAnimationFrame(draw);
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVis);
      layer.destroy();
      host.replaceChildren();
    };
  }, []);

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (prefersReducedMotion() || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / Math.max(1, rect.width) - 0.5) * 2;
    const py = ((e.clientY - rect.top) / Math.max(1, rect.height) - 0.5) * 2;
    stageRef.current.style.setProperty("--px", px.toFixed(3));
    stageRef.current.style.setProperty("--py", py.toFixed(3));
  };

  const handlePointerLeave = () => {
    stageRef.current?.style.setProperty("--px", "0");
    stageRef.current?.style.setProperty("--py", "0");
  };

  const eyeId = useId();

  return (
    <div
      ref={stageRef}
      className="ob-act1"
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
    >
      <div ref={hostRef} className="ob-ambient-host" aria-hidden="true" />
      <div className="ob-ambient-fallback" aria-hidden="true" />

      <div className="ob-hero">
        <button
          type="button"
          tabIndex={0}
          className="ob-hero-eye-btn"
          aria-label="Preview a blink"
          onClick={triggerHeroBlink}
          onMouseEnter={() => (hoverTarget.current = 0.65)}
          onMouseLeave={() => (hoverTarget.current = 0)}
        >
          <svg className="ob-hero-eye-svg" viewBox="0 0 76 68" aria-hidden="true">
            <defs>
              <linearGradient id={`${eyeId}-bg`} x1="0" y1="0" x2="0" y2="68" gradientUnits="userSpaceOnUse">
                <stop offset="0" stopColor="#080e28" />
                <stop offset="0.55" stopColor="#14144a" />
                <stop offset="1" stopColor="#081c38" />
              </linearGradient>
              <linearGradient id={`${eyeId}-silk`} x1="0" y1="54" x2="76" y2="12" gradientUnits="userSpaceOnUse">
                <stop offset="0" stopColor="#2de5b5" stopOpacity="0.9" />
                <stop offset="0.5" stopColor="#7c5cf6" stopOpacity="0.9" />
                <stop offset="1" stopColor="#f472d0" stopOpacity="0.88" />
              </linearGradient>
              <linearGradient id={`${eyeId}-stroke`} x1="10" y1="22" x2="66" y2="48" gradientUnits="userSpaceOnUse">
                <stop offset="0" stopColor="#ffffff" />
                <stop offset="0.6" stopColor="#f5f3ff" />
                <stop offset="1" stopColor="#b8faea" />
              </linearGradient>
              <clipPath id={`${eyeId}-clip`}>
                <rect width="76" height="68" rx="18" />
              </clipPath>
            </defs>
            <g clipPath={`url(#${eyeId}-clip)`}>
              <rect width="76" height="68" fill={`url(#${eyeId}-bg)`} />
              <ellipse cx="24" cy="54" rx="34" ry="20" fill={`url(#${eyeId}-silk)`} opacity="0.48" />
              <ellipse cx="56" cy="20" rx="28" ry="18" fill={`url(#${eyeId}-silk)`} opacity="0.34" />
              <g className="ob-eye-glyph" fill="none" stroke={`url(#${eyeId}-stroke)`} strokeLinecap="round" strokeLinejoin="round">
                <ellipse ref={irisRef} className="ob-eye-iris" cx="38" cy="34" rx="8.5" ry="8.5" fill={`url(#${eyeId}-stroke)`} stroke="none" />
                <path ref={lowerPathRef} d="M 10 34 C 22 50, 54 50, 66 34" strokeWidth="3.6" />
                <path ref={upperPathRef} d="M 10 34 C 22 18, 54 18, 66 34" strokeWidth="4.2" />
                <g ref={lashesRef} style={{ opacity: 0 }} strokeWidth="3.2">
                  <path d="M 24 44 L 20 51" />
                  <path d="M 38 47 L 38 55" />
                  <path d="M 52 44 L 56 51" />
                </g>
              </g>
              <rect x="0.75" y="0.75" width="74.5" height="66.5" rx="17.25" fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="1.5" />
            </g>
          </svg>
        </button>

        <h1 className="ob-display">
          Rest your eyes
          <br />
          without losing flow.
        </h1>
        <p className="ob-lead">
          Soft translucent light along your screen edges — reminders you feel, never jarring pop-ups.
        </p>

        <div className="ob-hero-cta">
          <button
            type="button"
            tabIndex={0}
            className="ob-btn-primary ob-btn-lg ob-hero-primary"
            onClick={onBegin}
            onMouseEnter={() => (hoverTarget.current = 1)}
            onMouseLeave={() => (hoverTarget.current = 0)}
            onFocus={() => (hoverTarget.current = 0.7)}
            onBlur={() => (hoverTarget.current = 0)}
          >
            <span>See how it works</span>
            <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
              <path d="M2.5 6h7M6.5 2.75L9.75 6 6.5 9.25" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button type="button" tabIndex={0} className="ob-text-btn ob-hero-skip" onClick={onSkip}>
            Skip to Settings
          </button>
        </div>
      </div>
    </div>
  );
}

/* ── Act II: the reminders, played on a small screen ─────────────────────── */

function Act2Light(props: {
  headingRef: React.RefObject<HTMLHeadingElement | null>;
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

      <div className="ob-stage-wrap">
        <ReminderPreview kind={demoKind} style={demoStyle} lengthMs={reminder.durationSecs * 1000} />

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

/* ── Act III: Visual Schedule & Clear Smart-Pause Choices ────────────────── */

function Act3Schedule(props: {
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  mac: boolean;
  draft: Settings;
  change: (patch: (s: Settings) => Settings) => Promise<boolean>;
}) {
  const { headingRef, mac, draft, change } = props;
  const currentPreset = matchingPreset(draft);
  const timeline = useMemo(() => hourTimeline(draft), [draft]);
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

      {/* Live 60-minute light cadence strip: updates immediately when you switch presets */}
      <div className={`ob-timeline ${timeline.minimal ? "is-minimal" : ""}`} aria-hidden="true">
        <div className="ob-timeline-track">
          <div className="ob-timeline-rail" />
          {timeline.ticks.map((tick) => (
            <span
              key={`${tick.kind}-${tick.minute}`}
              className={`ob-tick ob-tick-${tick.kind}`}
              style={{ left: `${tick.at * 100}%` }}
            />
          ))}
        </div>
        <div className="ob-timeline-meta">
          <span className="ob-timeline-summary">{timeline.summary}</span>
          <span className="ob-timeline-scale">First 60 min</span>
        </div>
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

/* ── Act IV: Ready — Where Blink Lives & Bookend Outro ───────────────────── */

function Act4Ready(props: {
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  mac: boolean;
  mode: "firstRun" | "tour";
  platform: Platform;
  draft: Settings;
}) {
  const { headingRef, mac, mode, platform, draft } = props;
  const takeKeys = draft.shortcuts.takeBreak ? splitKeycaps(formatAccelerator(draft.shortcuts.takeBreak, platform)) : [];
  const skipKeys = draft.shortcuts.skipBreak ? splitKeycaps(formatAccelerator(draft.shortcuts.skipBreak, platform)) : [];

  return (
    <div className="ob-act ob-act4">
      {/* Realistic translucent macOS menu bar / Windows taskbar preview */}
      <div className="ob-bar-preview">
        <div className="ob-sysbar" aria-hidden="true">
          {mac ? (
            <>
              <svg className="ob-sys-icon" viewBox="0 0 18 14" width="15" height="12" fill="none">
                <path d="M2 5.2a10 10 0 0 1 14 0M4.8 8a6.2 6.2 0 0 1 8.4 0M7.6 10.7a2.3 2.3 0 0 1 2.8 0" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
              </svg>
              <svg className="ob-sys-icon" viewBox="0 0 22 12" width="19" height="11" fill="none">
                <rect x="1" y="1.5" width="17" height="9" rx="2.2" stroke="currentColor" strokeWidth="1.25" />
                <rect x="3" y="3.5" width="11.5" height="5" rx="1" fill="currentColor" />
                <path d="M19.8 4.2v3.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
              <span className="ob-sys-highlight">
                <svg className="ob-sys-eye" viewBox="0 0 24 16" width="16" height="11">
                  <path d="M 2 8 C 5.5 2.5, 18.5 2.5, 22 8 C 18.5 13.5, 5.5 13.5, 2 8 Z" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinejoin="round" />
                  <circle cx="12" cy="8" r="3" fill="currentColor" />
                </svg>
                <span>19m</span>
              </span>
              <span className="ob-sys-clock">Tue 10:42</span>
            </>
          ) : (
            <>
              <svg className="ob-sys-icon" viewBox="0 0 12 12" width="11" height="11" fill="none">
                <path d="M2.5 7.5L6 4l3.5 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span className="ob-sys-highlight">
                <BrandMark className="ob-sys-win-logo" />
                <span>Blink</span>
              </span>
              <svg className="ob-sys-icon" viewBox="0 0 18 14" width="14" height="11" fill="none">
                <path d="M2 5.2a10 10 0 0 1 14 0M4.8 8a6.2 6.2 0 0 1 8.4 0M7.6 10.7a2.3 2.3 0 0 1 2.8 0" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
              </svg>
              <span className="ob-sys-clock">10:42</span>
            </>
          )}
        </div>
        <p className="ob-bar-note">
          Blink lives quietly in your {mac ? "menu bar" : "notification area"}.
        </p>
      </div>

      <div className="ob-ready-copy">
        <h1 ref={headingRef} tabIndex={-1} className="ob-heading ob-center">
          Blink is ready.
        </h1>
        <p className="ob-copy ob-center">
          {mode === "firstRun"
            ? `Start Blink to close this window — your first eye break is already counting down in the ${mac ? "menu bar" : "notification area"}.`
            : `Your changes are already saved. Blink keeps running quietly in your ${mac ? "menu bar" : "notification area"}.`}
        </p>
      </div>

      {/* Unified quick-reference strip with individual keycaps */}
      <div className="ob-ref-sheet">
        <div className="ob-ref-row">
          <div className="ob-ref-text">
            <strong>{mac ? "Click the menu bar icon" : "Click the tray icon"}</strong>
            <small>Take a break, pause, or return to Settings</small>
          </div>
          <span className="ob-key-group" aria-hidden="true">
            <span className="ob-key ob-key-icon">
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
