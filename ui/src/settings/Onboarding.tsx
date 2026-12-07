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

const DEMO_CARDS: { kind: DemoKind; title: string; cadence: string; detail: string; swatch: string }[] = [
  {
    kind: "nudge",
    title: "Blink nudge",
    cadence: "Every 5 min",
    detail: "Soft light dips like an eyelid. Click-through, no words.",
    swatch: "nudge",
  },
  {
    kind: "short",
    title: "Eye break",
    cadence: "Every 20 min",
    detail: "A 20-second night sky to look far away (20-20-20).",
    swatch: "short",
  },
  {
    kind: "long",
    title: "Long break",
    cadence: "Every 60 min",
    detail: "Rotated colours and a breathing ring to step away.",
    swatch: "long",
  },
];

const FULLSCREEN_CHOICES: { value: FullscreenReminders; label: string }[] = [
  { value: "never", label: "Never" },
  { value: "minimal", label: "Only minimised" },
  { value: "always", label: "Always" },
];

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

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

  /** Act I -> Act II with a silky eyelid aurora sweep (instant under reduced motion). */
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
    }, 520);
  }, [blinking, goTo]);

  useEffect(
    () => () => {
      if (blinkTimer.current !== null) window.clearTimeout(blinkTimer.current);
      if (testedTimer.current !== null) window.clearTimeout(testedTimer.current);
    },
    [],
  );

  // Move focus softly to the heading when stepping between acts (not on initial load).
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    stageHeadingRef.current?.focus();
  }, [step]);

  // Keyboard navigation matching Curtain's welcome window (Left / Right / Escape).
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
    testedTimer.current = window.setTimeout(() => setTested(false), 2400);
  };

  const prev = previousStep(step);
  const next = nextStep(step);
  const meta = STEP_META[step];

  return (
    <div className="ob-shell">
      <div className={`ob-frame step-${step} demo-${demoKind} ${blinking ? "is-blinking" : ""}`}>
        <main className="card ob-stage" aria-label="Welcome to Blink">
          {/* Top chrome: overlaid on Act I so the curved aurora lids sweep from the very top edge. */}
          <div className="ob-top">
            {step !== "blink" ? (
              <div className="ob-crumb">
                <BrandMark className="ob-mini-logo" />
                <span className="ob-crumb-app">Blink</span>
                <span className="ob-crumb-sep" aria-hidden="true">·</span>
                <span className="ob-crumb-step">{meta.label}</span>
              </div>
            ) : (
              <span />
            )}
            <div className="ob-top-right">
              {step !== "blink" && next && (
                <button type="button" tabIndex={0} className="ob-ghost ob-top-skip" onClick={onFinish}>
                  Skip
                </button>
              )}
              <button type="button" tabIndex={0} className="ob-close" aria-label="Close welcome" onClick={onFinish}>
                <span aria-hidden="true">✕</span>
              </button>
            </div>
          </div>

          <div className="ob-body">
            {step === "blink" && (
              <Act1Blink
                mac={mac}
                blinking={blinking}
                onBegin={beginWithBlink}
                onSkip={onFinish}
              />
            )}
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
            {step === "rhythm" && (
              <Act3Rhythm
                headingRef={stageHeadingRef}
                mac={mac}
                draft={draft}
                change={change}
              />
            )}
            {step === "ready" && (
              <Act4Ready
                headingRef={stageHeadingRef}
                mac={mac}
                platform={overview.platform}
                draft={draft}
              />
            )}
          </div>

          {step !== "blink" && (
            <nav className="ob-nav" aria-label="Welcome steps">
              <div className="ob-nav-left">
                {prev && (
                  <button type="button" tabIndex={0} className="ob-ghost" onClick={() => goTo(prev)}>
                    <span aria-hidden="true">‹</span> Back
                  </button>
                )}
              </div>

              <div className="ob-dots" role="tablist" aria-label="Onboarding progress">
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
                      className={`ob-dot ${active ? "active" : ""} ${stepIndex(s) < stepIndex(step) ? "done" : ""}`}
                      onClick={() => goTo(s)}
                    />
                  );
                })}
              </div>

              <div className="ob-nav-right">
                {next ? (
                  <button type="button" tabIndex={0} className="primary ob-next" onClick={() => goTo(next)}>
                    {meta.nextLabel} <span aria-hidden="true">→</span>
                  </button>
                ) : (
                  <button type="button" tabIndex={0} className="primary ob-next" onClick={onFinish}>
                    Open Blink Settings <span aria-hidden="true">→</span>
                  </button>
                )}
              </div>
            </nav>
          )}
        </main>
      </div>
    </div>
  );
}

/* ── Act I: Opening Silk Aurora Blink ─────────────────────────────────────── */

function Act1Blink({ mac, blinking, onBegin, onSkip }: { mac: boolean; blinking: boolean; onBegin: () => void; onSkip: () => void }) {
  return (
    <div className={`ob-act1 ${blinking ? "closing" : ""}`}>
      {/* Decorative top & bottom curved silk-aurora lids mirroring Blink's real nudge */}
      <div className="ob-lid ob-lid-top" aria-hidden="true" />
      <div className="ob-lid ob-lid-bottom" aria-hidden="true" />

      <div className="ob-hero">
        <div className="ob-hero-icon-wrap">
          <BrandMark className="ob-hero-logo" />
        </div>
        <span className="ob-eyebrow">{mac ? "Blink for macOS" : "Blink for Windows"}</span>
        <h1 className="ob-hero-title">Gentle light, never a jolt.</h1>
        <p className="ob-hero-sub">
          Quiet reminders to blink and rest your eyes — drawn as soft light along your screen, never an intrusive pop-up.
        </p>

        <div className="ob-hero-actions">
          <button type="button" tabIndex={0} className="primary ob-cta" onClick={onBegin}>
            See how it works <span aria-hidden="true">→</span>
          </button>
          <button type="button" tabIndex={0} className="ob-link" onClick={onSkip}>
            Skip to Settings
          </button>
        </div>
      </div>
    </div>
  );
}

/* ── Act II: Interactive Live Reminder Sandbox ────────────────────────────── */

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
  const activeCard = DEMO_CARDS.find((c) => c.kind === demoKind) ?? DEMO_CARDS[0];

  return (
    <div className="ob-act">
      <div className="ob-head">
        <h1 ref={headingRef} tabIndex={-1} className="ob-title">
          Three calm ways Blink reminds you.
        </h1>
        <p className="ob-sub">
          Pick any reminder to preview Blink's real light on a mock desktop, or feel a live nudge on your own display.
        </p>
      </div>

      <div className="ob-stage-bar">
        <div className="segmented ob-style-seg" role="group" aria-label="Preview reminder style">
          <button type="button" tabIndex={0} aria-pressed={demoStyle === "full"} onClick={() => setDemoStyle("full")}>
            Full
          </button>
          <button type="button" tabIndex={0} aria-pressed={demoStyle === "minimal"} onClick={() => setDemoStyle("minimal")}>
            Minimised
          </button>
        </div>
        <button type="button" tabIndex={0} className="ob-try-btn" onClick={onTestBlink}>
          {tested ? "Sent to your screen ✓" : "Try a live blink nudge"}
        </button>
      </div>

      <ReminderStage kind={demoKind} style={demoStyle} />

      <div className="ob-demo-grid" role="group" aria-label="Choose a reminder to preview">
        {DEMO_CARDS.map((card) => {
          const selected = card.kind === demoKind;
          return (
            <button
              key={card.kind}
              type="button"
              tabIndex={0}
              aria-pressed={selected}
              className={`ob-demo-card ${selected ? "selected" : ""}`}
              onClick={() => setDemoKind(card.kind)}
            >
              <span className="ob-demo-card-top">
                <span className={`ob-swatch swatch-${card.swatch}`} aria-hidden="true" />
                <span className="ob-demo-cadence">{card.cadence}</span>
              </span>
              <strong>{card.title}</strong>
              <small>{card.detail}</small>
            </button>
          );
        })}
      </div>

      <p className="ob-stage-caption">
        {demoStyle === "minimal"
          ? "Minimised mode draws only a thin hairline on your screen edges — automatically used over films, games, and fullscreen apps."
          : activeCard.kind === "nudge"
            ? "Blink nudges are pure light with no words or boxes. They stay click-through so your work is never interrupted."
            : activeCard.kind === "short"
              ? "Eye breaks arrive after a quiet 10 s warning pill and gently dim the screen so you can focus 20 feet away."
              : "Long breaks rotate Blink's colours and pace a soft breathing ring while you stretch and step away."}
      </p>
    </div>
  );
}

/**
 * Live 16:10 mock desktop running Blink's real WebGL2 material shader (`createMaterial` +
 * `nudgeFrame` / `breakFrame` / `miniNudgeFrame` / `miniBreakFrame`), with a crisp CSS fallback.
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
    // Start each demo right at its iconic visual moment so it's immediately clear (and great in stills).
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
      className={`ob-demo-stage style-${style} kind-${kind} ${fallback ? "is-fallback" : ""}`}
      aria-label={`Live preview of ${kind === "nudge" ? "blink nudge" : kind === "short" ? "eye break" : "long break"} in ${style} mode`}
    >
      {/* Miniature desktop wallpaper & work window so the translucent light reads in context */}
      <div className="ob-mock-desk" aria-hidden="true">
        <div className="ob-mock-win ob-mock-win-back">
          <div className="ob-mock-tb"><i /><i /><i /></div>
          <div className="ob-mock-lines">
            <span style={{ width: "68%" }} />
            <span style={{ width: "84%" }} />
            <span style={{ width: "52%" }} />
            <span style={{ width: "76%" }} />
          </div>
        </div>
        <div className="ob-mock-win ob-mock-win-front">
          <div className="ob-mock-tb"><i /><i /><i /></div>
          <div className="ob-mock-code">
            <span><em className="k1">const</em> rhythm = <em className="k2">20_20_20</em>;</span>
            <span><em className="k1">if</em> (eyes.tired) <em className="k3">rest</em>(<em className="k4">"20s"</em>);</span>
            <span className="cm">// soft light, never a pop-up</span>
            <span><em className="k3">breathe</em>();</span>
          </div>
        </div>
      </div>

      {/* Real WebGL2 material shader canvas */}
      <canvas ref={canvasRef} className="ob-demo-canvas" aria-hidden="true" />

      {/* Crisp CSS fallback when WebGL2 is unavailable */}
      {fallback && <div className={`ob-demo-fallback style-${style} kind-${kind}`} aria-hidden="true" />}

      {/* Break text overlay (never shown on blink nudge or minimal mode) */}
      {showOverlay && (
        <div className="ob-demo-hud" style={{ opacity: hud.text }} aria-hidden="true">
          <span className="ob-hud-cap">{kind === "long" ? "LONG BREAK" : "EYE BREAK"}</span>
          <span className="ob-hud-title">{kind === "long" ? (hud.inhale ? "Breathe in" : "Breathe out") : "Look far away"}</span>
          <span className="ob-hud-num">{formattedTime}</span>
          <span className="ob-hud-line">
            <i style={{ transform: `scaleX(${hud.left})`, background: kind === "long" ? `linear-gradient(90deg, ${TOKENS.violet}, ${TOKENS.pink})` : `linear-gradient(90deg, ${TOKENS.teal}, ${TOKENS.violet})` }} />
          </span>
        </div>
      )}
    </div>
  );
}

/* ── Act III: Live Rhythm & Smart Setup ───────────────────────────────────── */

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
    <div className="ob-act">
      <div className="ob-head">
        <h1 ref={headingRef} tabIndex={-1} className="ob-title">
          Set your pace once.
        </h1>
        <p className="ob-sub">
          Each choice saves right away — you can fine-tune every interval and work schedule later in Settings.
        </p>
      </div>

      <div className="ob-presets" role="group" aria-label="Reminder rhythm presets">
        {RHYTHM_PRESETS.map((preset) => {
          const active = currentPreset === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              tabIndex={0}
              aria-pressed={active}
              className={`ob-preset ${active ? "active" : ""}`}
              onClick={() => void change(preset.apply)}
            >
              <span className="ob-preset-head">
                <strong>{preset.title}</strong>
                {preset.badge && <span className="ob-badge">{preset.badge}</span>}
              </span>
              <span className="ob-preset-summary">{preset.summary}</span>
              <small>{preset.detail}</small>
            </button>
          );
        })}
      </div>

      <div className="ob-setup-deck">
        <div className="ob-setup-card" role="group" aria-labelledby={fullscreenLabel}>
          <div className="ob-setup-info">
            <span className="ob-setup-icon" aria-hidden="true">▣</span>
            <div className="ob-setup-text">
              <strong id={fullscreenLabel}>Fullscreen apps</strong>
              <small>Films, games, or slides.</small>
            </div>
          </div>
          <div className="segmented">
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

        <label className="ob-setup-card ob-setup-toggle">
          <div className="ob-setup-info">
            <span className="ob-setup-icon" aria-hidden="true">◉</span>
            <div className="ob-setup-text">
              <strong id={callsLabel}>Hold reminders during calls</strong>
              <small id={callsHint}>Automatically waits while your microphone is in use.</small>
            </div>
          </div>
          <span className="toggle ob-inline-toggle">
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

        <label className="ob-setup-card ob-setup-toggle">
          <div className="ob-setup-info">
            <span className="ob-setup-icon" aria-hidden="true">↗</span>
            <div className="ob-setup-text">
              <strong id={loginLabel}>Launch Blink at login</strong>
              <small id={loginHint}>Starts quietly in your {mac ? "menu bar" : "notification area"} when you sign in.</small>
            </div>
          </div>
          <span className="toggle ob-inline-toggle">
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

/* ── Act IV: Finale — Where Blink Lives ───────────────────────────────────── */

function Act4Ready(props: {
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  mac: boolean;
  platform: Platform;
  draft: Settings;
}) {
  const { headingRef, mac, platform, draft } = props;
  const takeKey = draft.shortcuts.takeBreak ? formatAccelerator(draft.shortcuts.takeBreak, platform) : "Not set";
  const skipKey = draft.shortcuts.skipBreak ? formatAccelerator(draft.shortcuts.skipBreak, platform) : "Not set";

  return (
    <div className="ob-act ob-act4">
      {/* Stylized system bar callout showing exactly where Blink lives */}
      <div className="ob-menubar-wrap">
        <div className="ob-menubar" aria-hidden="true">
          {mac ? (
            <>
              <span className="ob-mb-muted">Wi-Fi</span>
              <span className="ob-mb-pill">
                <svg className="ob-mb-eye" viewBox="0 0 24 16">
                  <path d="M 2 8 C 5.5 2.5, 18.5 2.5, 22 8 C 18.5 13.5, 5.5 13.5, 2 8 Z" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinejoin="round" />
                  <circle cx="12" cy="8" r="3" fill="currentColor" />
                </svg>
                <span>19m</span>
              </span>
              <span className="ob-mb-muted">Tue 10:42</span>
            </>
          ) : (
            <>
              <span className="ob-mb-muted">^</span>
              <span className="ob-mb-pill">
                <BrandMark className="ob-mb-win-icon" />
                <span>Blink</span>
              </span>
              <span className="ob-mb-muted">10:42</span>
            </>
          )}
        </div>
        <p className="ob-menubar-caption">
          You'll find Blink right in your {mac ? "menu bar" : "notification area"}.
        </p>
      </div>

      <div className="ob-finale-head">
        <h1 ref={headingRef} tabIndex={-1} className="ob-title ob-title-center">
          Your eyes are in good hands.
        </h1>
        <p className="ob-sub ob-sub-center">
          Blink keeps running quietly even after you close this window. Your first eye break is already counting down.
        </p>
      </div>

      <div className="ob-tips">
        <div className="ob-tip">
          <span className="ob-tip-badge">{mac ? "Menu bar" : "Tray icon"}</span>
          <strong>Click Blink anytime</strong>
          <small>Take a break early, pause during focus, or reopen Settings.</small>
        </div>
        <div className="ob-tip">
          <span className="ob-tip-badge ob-kbd">{takeKey}</span>
          <strong>Take a break now</strong>
          <small>Starts an eye break from any app whenever your eyes feel tired.</small>
        </div>
        <div className="ob-tip">
          <span className="ob-tip-badge ob-kbd">{skipKey}</span>
          <strong>Skip a break</strong>
          <small>Dismisses a warning or break cleanly without touching the mouse.</small>
        </div>
      </div>
    </div>
  );
}
