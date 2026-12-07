import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ROLES, TOKENS } from "../effects/design";
import { breakFrame, miniBreakFrame, miniNudgeFrame, nudgeFrame, type BreakFrame, type Frame } from "../effects/frames";
import { createMaterial, OFF, type Material } from "../effects/material";
import type { FullscreenReminders, Overview, Settings } from "../lib/api";
import { BrandMark } from "./BrandMark";
import { RHYTHM_PRESETS, STEP_META, STEPS, matchingPreset, nextStep, previousStep, stepIndex, type OnboardingStep } from "./onboardingModel";
import { formatAccelerator, type Platform } from "./shortcut";

type DemoKind = "nudge" | "short" | "long";
type DemoStyle = "full" | "minimal";

const DEMO_TABS: { kind: DemoKind; label: string; cadence: string; caption: string }[] = [
  {
    kind: "nudge",
    label: "Blink nudge",
    cadence: "Every 5 min",
    caption: "Pure edge light that dips once like a blink — click-through, zero words, never steals focus.",
  },
  {
    kind: "short",
    label: "Eye break",
    cadence: "Every 20 min",
    caption: "A quiet 20-second night sky after a soft warning pill, giving your eyes room to look far away.",
  },
  {
    kind: "long",
    label: "Long break",
    cadence: "Every 60 min",
    caption: "Rotates Blink's light and paces a gentle breathing ring while you stretch and step away.",
  },
];

const FULLSCREEN_CHOICES: { value: FullscreenReminders; label: string }[] = [
  { value: "never", label: "Never" },
  { value: "minimal", label: "Minimised" },
  { value: "always", label: "Always" },
];

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Splits a formatted accelerator into individual glass keycaps (`⌥⇧⌘B` -> `["⌥","⇧","⌘","B"]`). */
function splitKeycaps(formatted: string): string[] {
  if (!formatted) return [];
  if (formatted.includes("+")) return formatted.split("+").filter(Boolean);
  return Array.from(formatted);
}

export function Onboarding(props: {
  overview: Overview;
  draft: Settings;
  change: (patch: (s: Settings) => Settings) => Promise<boolean>;
  onTestBlink: () => Promise<void>;
  onFinish: () => void;
}) {
  const { overview, draft, change, onTestBlink, onFinish } = props;
  const mac = overview.platform === "macos";
  const [step, setStep] = useState<OnboardingStep>("blink");
  const [blinking, setBlinking] = useState(false);
  const [demoKind, setDemoKind] = useState<DemoKind>("nudge");
  const [demoStyle, setDemoStyle] = useState<DemoStyle>(draft.style === "minimal" ? "minimal" : "full");
  const [tested, setTested] = useState(false);
  const blinkTimer = useRef<number | null>(null);
  const testedTimer = useRef<number | null>(null);
  const stageHeadingRef = useRef<HTMLHeadingElement>(null);

  const goTo = useCallback((target: OnboardingStep) => {
    setBlinking(false);
    if (blinkTimer.current !== null) {
      window.clearTimeout(blinkTimer.current);
      blinkTimer.current = null;
    }
    setStep(target);
  }, []);

  /** Act I -> Act II with a silky full-window aurora blink sweep (instant under reduced motion). */
  const beginWithBlink = useCallback(() => {
    if (reducedMotion()) {
      goTo("light");
      return;
    }
    if (blinking) return;
    setBlinking(true);
    blinkTimer.current = window.setTimeout(() => {
      blinkTimer.current = null;
      setBlinking(false);
      setStep("light");
    }, 560);
  }, [blinking, goTo]);

  useEffect(
    () => () => {
      if (blinkTimer.current !== null) window.clearTimeout(blinkTimer.current);
      if (testedTimer.current !== null) window.clearTimeout(testedTimer.current);
    },
    [],
  );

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
        onFinish();
        return;
      }
      if (e.key === "ArrowLeft") {
        const prev = previousStep(step);
        if (prev) {
          e.preventDefault();
          goTo(prev);
        }
      } else if (e.key === "ArrowRight") {
        if (step === "blink") {
          e.preventDefault();
          beginWithBlink();
        } else {
          const next = nextStep(step);
          if (next) {
            e.preventDefault();
            goTo(next);
          }
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step, goTo, beginWithBlink, onFinish]);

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
    <main className={`card ob-root step-${step} demo-${demoKind} ${blinking ? "is-blinking" : ""}`} aria-label="Welcome to Blink">
      {/* Live atmospheric aurora canvas on Act I — subtle, real WebGL2 silk light */}
      {step === "blink" && <AmbientAuroraCanvas closing={blinking} />}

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
            <button type="button" tabIndex={0} className="ob-text-btn" onClick={onFinish}>
              Skip
            </button>
          )}
          <button type="button" tabIndex={0} className="ob-close-btn" aria-label="Close welcome" onClick={onFinish}>
            <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
              <path d="M2.25 2.25l7.5 7.5M9.75 2.25l-7.5 7.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </div>

      {/* Act canvas */}
      <div className="ob-content">
        {step === "blink" && <Act1Opening mac={mac} blinking={blinking} onBegin={beginWithBlink} onSkip={onFinish} />}
        {step === "light" && (
          <Act2Light
            headingRef={stageHeadingRef}
            demoKind={demoKind}
            setDemoKind={setDemoKind}
            demoStyle={demoStyle}
            setDemoStyle={setDemoStyle}
            tested={tested}
            onTestBlink={handleTestBlink}
          />
        )}
        {step === "rhythm" && <Act3Rhythm headingRef={stageHeadingRef} mac={mac} draft={draft} change={change} />}
        {step === "ready" && <Act4Ready headingRef={stageHeadingRef} mac={mac} platform={overview.platform} draft={draft} />}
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
            ) : (
              <button type="button" tabIndex={0} className="ob-btn-primary" onClick={onFinish}>
                <span>Open Settings</span>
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

/* ── Live Ambient WebGL2 Aurora for Act I ─────────────────────────────────── */

/**
 * Drives Blink's real shader softly at the top and bottom edges of Act I, then sweeps a real
 * eyelid blink across the canvas when `closing` becomes true.
 */
function AmbientAuroraCanvas({ closing }: { closing: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const closingAt = useRef<number | null>(null);

  useEffect(() => {
    closingAt.current = closing ? performance.now() : null;
  }, [closing]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let material: Material | null = null;
    try {
      material = createMaterial(canvas, ROLES.short);
      material?.resize();
    } catch {
      material = null;
    }
    if (!material) return;

    const reduced = reducedMotion();
    const start = performance.now();
    let raf = 0;

    const tick = (now: number) => {
      if (document.hidden || !material || material.isLost()) return;
      const t = reduced ? 0 : (now - start) / 1000;
      // Gentle breathing silk light on the top and bottom edges.
      const breath = reduced ? 0.5 : 0.5 + 0.5 * Math.sin(t * 0.9);
      let lid = 0.085 + 0.025 * breath;
      let lower = 0.042 + 0.015 * breath;
      let edge = 0.55 + 0.12 * breath;
      let deep = 0;

      if (closingAt.current !== null && !reduced) {
        const p = Math.min(1, (now - closingAt.current) / 520);
        const ease = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
        lid = 0.1 + 1.25 * ease;
        lower = 0.05 + 0.25 * Math.sin(p * Math.PI);
        edge = 0.72;
        deep = ease * 0.75;
      }

      material.render({ ...OFF, edge, lid, lower, deep }, 22 + t);
      if (!reduced) raf = window.requestAnimationFrame(tick);
    };

    tick(start);
    const onResize = () => material?.resize();
    const onVis = () => {
      if (!document.hidden && !reduced) {
        window.cancelAnimationFrame(raf);
        raf = window.requestAnimationFrame(tick);
      }
    };
    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVis);
      material?.destroy();
    };
  }, []);

  return <canvas ref={canvasRef} className="ob-ambient-canvas" aria-hidden="true" />;
}

/* ── Act I: Pure Atmospheric Opening ──────────────────────────────────────── */

function Act1Opening({ mac, blinking, onBegin, onSkip }: { mac: boolean; blinking: boolean; onBegin: () => void; onSkip: () => void }) {
  return (
    <div className={`ob-act1 ${blinking ? "is-leaving" : ""}`}>
      <div className="ob-hero">
        <div className="ob-hero-mark">
          <BrandMark className="ob-hero-logo" />
        </div>
        <p className="ob-kicker">{mac ? "Blink for macOS" : "Blink for Windows"}</p>
        <h1 className="ob-display">
          Rest your eyes
          <br />
          without losing flow.
        </h1>
        <p className="ob-lead">
          Quiet reminders drawn as soft silk light along your screen — never a jarring pop-up.
        </p>
        <div className="ob-hero-cta">
          <button type="button" tabIndex={0} className="ob-btn-primary ob-btn-lg" onClick={onBegin}>
            <span>See how it works</span>
            <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
              <path d="M2.5 6h7M6.5 2.75L9.75 6 6.5 9.25" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button type="button" tabIndex={0} className="ob-text-btn" onClick={onSkip}>
            Skip to Settings
          </button>
        </div>
      </div>
    </div>
  );
}

/* ── Act II: Uncluttered Live Light Showcase ──────────────────────────────── */

function Act2Light(props: {
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  demoKind: DemoKind;
  setDemoKind: (k: DemoKind) => void;
  demoStyle: DemoStyle;
  setDemoStyle: (s: DemoStyle) => void;
  tested: boolean;
  onTestBlink: () => void;
}) {
  const { headingRef, demoKind, setDemoKind, demoStyle, setDemoStyle, tested, onTestBlink } = props;
  const active = DEMO_TABS.find((t) => t.kind === demoKind) ?? DEMO_TABS[0];

  return (
    <div className="ob-act ob-act2">
      <header className="ob-act-head">
        <h1 ref={headingRef} tabIndex={-1} className="ob-heading">
          Light that respects your focus.
        </h1>
        <p className="ob-copy">
          Preview Blink's real shader below — switch between reminders or try a live nudge on your display.
        </p>
      </header>

      <div className="ob-stage-wrap">
        <ReminderStage kind={demoKind} style={demoStyle} />

        {/* Sleek floating glass control bar below the stage */}
        <div className="ob-stage-controls">
          <div className="ob-pill-tabs" role="group" aria-label="Choose a reminder to preview">
            {DEMO_TABS.map((tab) => (
              <button
                key={tab.kind}
                type="button"
                tabIndex={0}
                aria-pressed={demoKind === tab.kind}
                className={`ob-pill-tab ${demoKind === tab.kind ? "active" : ""}`}
                onClick={() => setDemoKind(tab.kind)}
              >
                <span className={`ob-tab-dot dot-${tab.kind}`} aria-hidden="true" />
                <span>{tab.label}</span>
              </button>
            ))}
          </div>

          <div className="ob-stage-meta">
            <div className="ob-mini-seg" role="group" aria-label="Preview reminder style">
              <button type="button" tabIndex={0} aria-pressed={demoStyle === "full"} onClick={() => setDemoStyle("full")}>
                Full
              </button>
              <button type="button" tabIndex={0} aria-pressed={demoStyle === "minimal"} onClick={() => setDemoStyle("minimal")}>
                Minimised
              </button>
            </div>
            <button type="button" tabIndex={0} className="ob-live-btn" onClick={onTestBlink}>
              {tested ? "Sent to your display" : "Try a live blink nudge"}
            </button>
          </div>
        </div>
      </div>

      <p className="ob-caption">
        <span className="ob-caption-cadence">{active.cadence}</span>
        <span className="ob-caption-dot" aria-hidden="true">·</span>
        <span>
          {demoStyle === "minimal"
            ? "Edge-only hairline — automatically used over films, games, and fullscreen apps."
            : active.caption}
        </span>
      </p>
    </div>
  );
}

/**
 * Live 16:10 mock desktop running Blink's real WebGL2 material shader (`createMaterial`),
 * with a clean CSS fallback when WebGL2 is unavailable.
 */
function ReminderStage({ kind, style }: { kind: DemoKind; style: DemoStyle }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [fallback, setFallback] = useState(false);
  const [hud, setHud] = useState<{ text: number; left: number; inhale: boolean; secs: number }>({
    text: 0,
    left: 0.72,
    inhale: true,
    secs: 18,
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const roles = kind === "long" ? ROLES.long : ROLES.short;
    let material: Material | null = null;
    try {
      material = createMaterial(canvas, roles);
      if (material) {
        material.resize();
        setFallback(false);
      } else {
        setFallback(true);
      }
    } catch {
      setFallback(true);
    }

    const reduced = reducedMotion();
    const startWall = performance.now();
    const initialMs = kind === "nudge" ? 1050 : kind === "short" ? 2600 : 3200;

    let raf = 0;
    const step = (now: number) => {
      if (document.hidden) return;
      const elapsed = reduced ? 0 : now - startWall;
      let frame: Frame;
      if (style === "minimal") {
        if (kind === "nudge") {
          const cycle = (initialMs + elapsed) % 3600;
          frame = cycle < 3000 ? miniNudgeFrame(cycle, 3000, reduced) : { u: OFF, fade: 0, still: true };
        } else {
          const len = kind === "short" ? 9000 : 10000;
          const cycle = (initialMs + elapsed) % len;
          frame = miniBreakFrame({ ms: cycle, lengthMs: len, leavingMs: null }, kind, reduced);
        }
        setHud((prev) => (prev.text === 0 ? prev : { ...prev, text: 0 }));
      } else if (kind === "nudge") {
        const cycle = (initialMs + elapsed) % 3700;
        frame = cycle < 3000 ? nudgeFrame(cycle, 3000, reduced) : { u: OFF, fade: 0, still: true };
        setHud((prev) => (prev.text === 0 ? prev : { ...prev, text: 0 }));
      } else {
        const len = kind === "short" ? 12000 : 14000;
        const cycle = (initialMs + elapsed) % len;
        const bf: BreakFrame = breakFrame({ ms: cycle, lengthMs: len, leavingMs: null }, kind, reduced);
        frame = bf;
        const secs = kind === "short" ? Math.max(1, Math.ceil(20 * bf.left)) : Math.max(1, Math.ceil(300 * bf.left));
        setHud((prev) =>
          Math.abs(prev.text - bf.text) < 0.02 && Math.abs(prev.left - bf.left) < 0.01 && prev.inhale === bf.inhale && prev.secs === secs
            ? prev
            : { text: bf.text, left: bf.left, inhale: bf.inhale, secs },
        );
      }

      if (material && !material.isLost()) {
        canvas.style.opacity = frame.fade >= 1 ? "" : String(frame.fade);
        material.render(frame.u, 20 + (initialMs + elapsed) / 1000);
      }
      if (!reduced) raf = window.requestAnimationFrame(step);
    };

    step(startWall);
    const onResize = () => material?.resize();
    const onVisibility = () => {
      if (!document.hidden && !reduced) {
        window.cancelAnimationFrame(raf);
        raf = window.requestAnimationFrame(step);
      }
    };
    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVisibility);
      material?.destroy();
    };
  }, [kind, style]);

  const showOverlay = style === "full" && kind !== "nudge" && hud.text > 0.02;
  const formattedTime = kind === "short" ? `0:${String(hud.secs).padStart(2, "0")}` : `${Math.floor(hud.secs / 60)}:${String(hud.secs % 60).padStart(2, "0")}`;

  return (
    <div
      role="img"
      className={`ob-stage-frame style-${style} kind-${kind}`}
      aria-label={`Live preview of ${kind === "nudge" ? "blink nudge" : kind === "short" ? "eye break" : "long break"} in ${style} mode`}
    >
      <div className="ob-desk" aria-hidden="true">
        <div className="ob-desk-win ob-desk-back">
          <div className="ob-desk-bar"><i /><i /><i /></div>
          <div className="ob-desk-lines">
            <span style={{ width: "64%" }} />
            <span style={{ width: "82%" }} />
            <span style={{ width: "48%" }} />
            <span style={{ width: "74%" }} />
          </div>
        </div>
        <div className="ob-desk-win ob-desk-front">
          <div className="ob-desk-bar"><i /><i /><i /></div>
          <div className="ob-desk-code">
            <span><em className="k1">const</em> pace = <em className="k2">20_20_20</em>;</span>
            <span><em className="k1">if</em> (eyes.tired) <em className="k3">lookAway</em>(<em className="k4">"20s"</em>);</span>
            <span className="cm">// soft light, never a pop-up</span>
            <span><em className="k3">breathe</em>();</span>
          </div>
        </div>
      </div>

      <canvas ref={canvasRef} className="ob-stage-canvas" aria-hidden="true" />
      {fallback && <div className={`ob-stage-fallback style-${style} kind-${kind}`} aria-hidden="true" />}

      {showOverlay && (
        <div className="ob-hud" style={{ opacity: hud.text }} aria-hidden="true">
          <span className="ob-hud-cap">{kind === "long" ? "LONG BREAK" : "EYE BREAK"}</span>
          <span className="ob-hud-title">{kind === "long" ? (hud.inhale ? "Breathe in" : "Breathe out") : "Look far away"}</span>
          <span className="ob-hud-num">{formattedTime}</span>
          <span className="ob-hud-bar">
            <i
              style={{
                transform: `scaleX(${hud.left})`,
                background:
                  kind === "long"
                    ? `linear-gradient(90deg, ${TOKENS.violet}, ${TOKENS.pink})`
                    : `linear-gradient(90deg, ${TOKENS.teal}, ${TOKENS.violet})`,
              }}
            />
          </span>
        </div>
      )}
    </div>
  );
}

/* ── Act III: Calm Rhythm & Unified Frosted Sheet ─────────────────────────── */

function Act3Rhythm(props: {
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  mac: boolean;
  draft: Settings;
  change: (patch: (s: Settings) => Settings) => Promise<boolean>;
}) {
  const { headingRef, mac, draft, change } = props;
  const currentPreset = matchingPreset(draft);
  const fullscreenLabel = useId();
  const callsLabel = useId();
  const callsHint = useId();
  const loginLabel = useId();
  const loginHint = useId();

  return (
    <div className="ob-act ob-act3">
      <header className="ob-act-head">
        <h1 ref={headingRef} tabIndex={-1} className="ob-heading">
          Choose your rhythm.
        </h1>
        <p className="ob-copy">
          Changes save instantly — every interval and work schedule stays editable in Settings.
        </p>
      </header>

      <div className="ob-rhythm-grid" role="group" aria-label="Reminder rhythm presets">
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

      {/* Single unified macOS-style frosted sheet instead of stacked boxes */}
      <div className="ob-sheet">
        <div className="ob-sheet-row" role="group" aria-labelledby={fullscreenLabel}>
          <div className="ob-row-lead">
            <span className="ob-row-icon" aria-hidden="true">
              <svg viewBox="0 0 18 18" width="16" height="16" fill="none">
                <rect x="2.25" y="3.5" width="13.5" height="10" rx="2.2" stroke="currentColor" strokeWidth="1.4" />
                <path d="M5.5 7.5V6h1.5M12.5 10.5V12H11" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            <div className="ob-row-text">
              <strong id={fullscreenLabel}>Fullscreen apps</strong>
              <small>Films, games, or slides.</small>
            </div>
          </div>
          <div className="ob-mini-seg">
            {FULLSCREEN_CHOICES.map((opt) => (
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
              <svg viewBox="0 0 18 18" width="16" height="16" fill="none">
                <rect x="6.5" y="2.25" width="5" height="8.25" rx="2.5" stroke="currentColor" strokeWidth="1.4" />
                <path d="M4.25 8.75a4.75 4.75 0 0 0 9.5 0M9 13.5v2.25" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
            </span>
            <div className="ob-row-text">
              <strong id={callsLabel}>Pause during calls</strong>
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
              <svg viewBox="0 0 18 18" width="16" height="16" fill="none">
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

/* ── Act IV: Serene Finale — Where Blink Lives ────────────────────────────── */

function Act4Ready(props: {
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  mac: boolean;
  platform: Platform;
  draft: Settings;
}) {
  const { headingRef, mac, platform, draft } = props;
  const takeKeys = draft.shortcuts.takeBreak ? splitKeycaps(formatAccelerator(draft.shortcuts.takeBreak, platform)) : [];
  const skipKeys = draft.shortcuts.skipBreak ? splitKeycaps(formatAccelerator(draft.shortcuts.skipBreak, platform)) : [];

  return (
    <div className="ob-act ob-act4">
      {/* Realistic translucent macOS menu bar / Windows taskbar preview */}
      <div className="ob-bar-preview">
        <div className="ob-sysbar" aria-hidden="true">
          {mac ? (
            <>
              {/* Hairline Wi-Fi icon */}
              <svg className="ob-sys-icon" viewBox="0 0 18 14" width="15" height="12" fill="none">
                <path d="M2 5.2a10 10 0 0 1 14 0M4.8 8a6.2 6.2 0 0 1 8.4 0M7.6 10.7a2.3 2.3 0 0 1 2.8 0" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
              </svg>
              {/* Hairline Battery icon */}
              <svg className="ob-sys-icon" viewBox="0 0 22 12" width="19" height="11" fill="none">
                <rect x="1" y="1.5" width="17" height="9" rx="2.2" stroke="currentColor" strokeWidth="1.25" />
                <rect x="3" y="3.5" width="11.5" height="5" rx="1" fill="currentColor" />
                <path d="M19.8 4.2v3.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
              {/* Highlighted Blink menu bar item */}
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
          You're all set.
        </h1>
        <p className="ob-copy ob-center">
          Close this window whenever you're ready — Blink keeps running in the background and your first eye break is already underway.
        </p>
      </div>

      {/* Minimal unified quick-reference strip with tactile individual keycaps */}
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
