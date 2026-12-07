import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ROLES } from "../effects/design";
import { MaterialLayer, prefersReducedMotion } from "../effects/materialLayer";
import { formatSpan, onTourCue, type Overview, type Settings, type TourEffect } from "../lib/api";
import { log } from "../lib/log";
import { BrandMark } from "./BrandMark";
import { OnboardingAurora } from "./onboardingAurora";
import { curtainFrame, type CurtainMode } from "./onboardingCurtain";
import {
  CUSTOM_PACE_HINT,
  INTERVAL_STEPPERS,
  PACES,
  STEP_META,
  STEPS,
  applyPace,
  firstReminderLine,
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

/** The reminders the preview plays, in its order. `reminder`: where it is set in the settings. */
const DEMO_TABS: {
  kind: DemoKind;
  label: string;
  reminder: "blink" | "shortBreak" | "longBreak";
}[] = [
  { kind: "nudge", label: "Blink nudge", reminder: "blink" },
  { kind: "short", label: "Eye break", reminder: "shortBreak" },
  { kind: "long", label: "Long break", reminder: "longBreak" },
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

/**
 * A page change: the page leaves (`out`), then the next one arrives (`in`), the top bar and the
 * footer with it, so two pages are never on screen together. `dir` is 1 going forward, -1 back.
 */
interface PageChange {
  phase: "out" | "in";
  dir: 1 | -1;
}

/** How long the page shown takes to leave, and the next to arrive (ms); `.ob-tx-*` in onboarding.css. */
const PAGE_OUT_MS = 160;
const PAGE_IN_MS = 240;

/** Duration (ms) for the Act IV window dissolution before closing into the desktop outro. */
const OUTRO_DISSOLVE_MS = 340;

export function Onboarding(props: {
  overview: Overview;
  draft: Settings;
  /** `firstRun`: opened automatically on first launch; `tour`: replayed from General settings. */
  mode: "firstRun" | "tour";
  change: (patch: (s: Settings) => Settings) => Promise<boolean>;
  /** Plays a real blink nudge on the user's screen, in the style set. */
  onTestBlink: () => void;
  /** Plays the fullscreen desktop onboarding tour effect (`intro` or `outro`). */
  onPlayTourEffect: (effect: TourEffect) => void;
  /**
   * The tour's first page is on screen. Until then a replayed tour lies hidden over Settings
   * (which stays as it is while the desktop's lids close over it), and a first run shows only
   * the tour's night.
   */
  onShown: () => void;
  /** Leaves onboarding for the Settings view (`viaCurtain`: lifts the closed lid over Settings). */
  onOpenSettings: (viaCurtain?: boolean) => void;
  /** First-run outro: closes the window so Blink runs quietly in the menu bar / tray. */
  onStartBlink: () => void;
}) {
  const { overview, draft, mode, change, onTestBlink, onPlayTourEffect, onShown, onOpenSettings, onStartBlink } = props;
  const mac = overview.platform === "macos";
  const [step, setStep] = useState<OnboardingStep>("blink");
  const [pageChange, setPageChange] = useState<PageChange | null>(null);
  const [demoKind, setDemoKind] = useState<DemoKind>("nudge");
  const [exiting, setExiting] = useState(false);
  const [noWebgl, setNoWebgl] = useState(false);
  const [curtain, setCurtain] = useState<CurtainRun | null>(null);
  /**
   * The opening: `waiting` while the desktop's lids close (no page yet), `fading` when the tour
   * appears with a plain fade instead (`tourOpening.ts`), `null` once it is shown.
   */
  const [opening, setOpening] = useState<"waiting" | "fading" | null>("waiting");

  const auroraHostRef = useRef<HTMLDivElement>(null);
  const auroraRef = useRef<OnboardingAurora | null>(null);
  const nextRunId = useRef(1);
  const introEffectSent = useRef(false);
  const pageTimer = useRef<number | null>(null);
  const outroTimer = useRef<number | null>(null);
  const stageHeadingRef = useRef<HTMLHeadingElement>(null);
  const playRef = useRef(onPlayTourEffect);
  playRef.current = onPlayTourEffect;
  const shownRef = useRef(onShown);
  shownRef.current = onShown;

  // Mount ONE persistent WebGL2 aurora across the entire tour so the night sky never resets or flickers.
  // It starts before the first page shows, so the page's light is there the moment it does.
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

  // Keep the persistent aurora in step with the page, the reminder style and the outro.
  useEffect(() => {
    auroraRef.current?.setState({
      step,
      minimal: draft.style === "minimal",
      demoKind,
      outroFade: exiting ? 1 : 0,
    });
  }, [step, draft.style, demoKind, exiting]);

  // The opening: the desktop closes its eyes (the `intro` effect) and opens them on the tour. The
  // first page appears while the lids are closed, on the overlay's `closed` cue; without one in
  // time (or under reduced motion) it fades in. See `tourOpening.ts`.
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
        setOpening(null);
        shownRef.current();
        return;
      }
      log.info(`welcome tour fades in: ${openingFallbackReason(signals)}`);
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
      if (pageTimer.current !== null) window.clearTimeout(pageTimer.current);
      if (outroTimer.current !== null) window.clearTimeout(outroTimer.current);
    },
    [],
  );

  const busy = curtain !== null || exiting || pageChange !== null || opening !== null;

  const launchCurtain = useCallback((curtainMode: CurtainMode, callbacks?: { onApex?: () => void; onDone?: () => void }) => {
    if (prefersReducedMotion()) {
      callbacks?.onApex?.();
      callbacks?.onDone?.();
      return;
    }
    const id = nextRunId.current++;
    setCurtain({ id, mode: curtainMode, onApex: callbacks?.onApex, onDone: callbacks?.onDone });
  }, []);

  /** Changes the page: the one shown leaves, then the next arrives (at once under reduced motion). */
  const goTo = useCallback(
    (target: OnboardingStep) => {
      if (busy || target === step) return;
      if (prefersReducedMotion()) {
        setStep(target);
        return;
      }
      const dir = stepIndex(target) > stepIndex(step) ? 1 : -1;
      setPageChange({ phase: "out", dir });
      pageTimer.current = window.setTimeout(() => {
        setStep(target);
        setPageChange({ phase: "in", dir });
        pageTimer.current = window.setTimeout(() => {
          pageTimer.current = null;
          setPageChange(null);
        }, PAGE_IN_MS);
      }, PAGE_OUT_MS);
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

  // The keyboard goes to the new page's heading once it has arrived. A replayed tour starts there
  // too: the button that opened it is gone.
  const lastFocusedStep = useRef<OnboardingStep | null>(mode === "tour" ? null : "blink");
  useEffect(() => {
    if (opening !== null || pageChange !== null || lastFocusedStep.current === step) return;
    lastFocusedStep.current = step;
    stageHeadingRef.current?.focus({ preventScroll: true });
  }, [step, pageChange, opening]);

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

  const renderAct = (which: OnboardingStep) => {
    switch (which) {
      case "blink":
        return (
          <Act1Opening
            headingRef={stageHeadingRef}
            onBegin={() => goTo("light")}
            onSkip={() => {
              if (!busy) onOpenSettings(false);
            }}
          />
        );
      case "light":
        return (
          <Act2Light
            headingRef={stageHeadingRef}
            draft={draft}
            change={change}
            demoKind={demoKind}
            setDemoKind={setDemoKind}
            onTestBlink={onTestBlink}
          />
        );
      case "rhythm":
        return <Act3Schedule headingRef={stageHeadingRef} draft={draft} change={change} />;
      case "ready":
        return <Act4Ready headingRef={stageHeadingRef} mac={mac} overview={overview} draft={draft} change={change} />;
    }
  };

  /** Nothing of the tour but its night (and, on a replay, not even that) until the lids are closed. */
  const waiting = opening === "waiting";
  const rootClasses = [
    "ob-root",
    `step-${step}`,
    `demo-${demoKind}`,
    noWebgl ? "no-webgl" : "",
    waiting ? "is-opening" : "",
    opening === "fading" ? "is-revealing" : "",
    // A replay lies over Settings until it is shown.
    opening !== null && mode === "tour" ? "over-settings" : "",
    pageChange ? `ob-transitioning ob-tx-${pageChange.phase}` : "",
    exiting ? "is-exiting" : "",
    curtain ? `curtain-${curtain.mode}` : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <main
      className={rootClasses}
      aria-label="Welcome to Blink"
      inert={waiting || undefined}
      style={pageChange ? ({ "--ob-tx-dir": pageChange.dir } as React.CSSProperties) : undefined}
    >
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
          {/* The window's own title bar says "Blink"; under it only the way out on pages 2 and 3. */}
          <div className="ob-top">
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
          </div>

          <div className="ob-content">
            <div key={step} className="ob-page">
              {renderAct(step)}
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

/* ── Act II: The Reminders, Played on a Large, Level Screen ──────────────── */

/** How long "Try a nudge on this screen" says that it was sent. */
const TESTED_MS = 2400;

function Act2Light(props: {
  headingRef?: React.RefObject<HTMLHeadingElement | null>;
  draft: Settings;
  change: (patch: (s: Settings) => Settings) => Promise<boolean>;
  /** The reminder playing on the preview. */
  demoKind: DemoKind;
  setDemoKind?: (k: DemoKind) => void;
  onTestBlink: () => void;
}) {
  const { headingRef, draft, change, demoKind, setDemoKind, onTestBlink } = props;
  // Where the preview starts playing: the nudge on arrival, then whatever is picked.
  const [start, setStart] = useState<{ kind: DemoKind; at: number }>({ kind: "nudge", at: 0 });
  const [tested, setTested] = useState(false);
  const testedTimer = useRef<number | null>(null);
  const style = draft.style === "minimal" ? "minimal" : "full";

  useEffect(
    () => () => {
      if (testedTimer.current !== null) window.clearTimeout(testedTimer.current);
    },
    [],
  );

  const play = (kind: DemoKind) => setStart({ kind, at: performance.now() });

  const setStyle = (next: Settings["style"]) => {
    if (next === draft.style) return;
    // The reminder playing starts over in the new style.
    play(demoKind);
    void change((s) => ({ ...s, style: next }));
  };

  const tryNudge = () => {
    onTestBlink();
    play("nudge");
    setTested(true);
    if (testedTimer.current !== null) window.clearTimeout(testedTimer.current);
    testedTimer.current = window.setTimeout(() => {
      testedTimer.current = null;
      setTested(false);
    }, TESTED_MS);
  };

  return (
    <div className="ob-act ob-act2">
      <header className="ob-act-head">
        <h1 ref={headingRef} tabIndex={-1} className="ob-heading">
          Light that respects your focus.
        </h1>
      </header>

      <div className="ob-stage">
        <ReminderPreview
          start={start}
          style={style}
          shortMs={draft.shortBreak.durationSecs * 1000}
          longMs={draft.longBreak.durationSecs * 1000}
          onPlaying={setDemoKind}
        />
      </div>

      <div className="ob-stage-controls">
        <div className="ob-mini-seg ob-demo-tabs" role="group" aria-label="Reminder to watch">
          {DEMO_TABS.map((tab) => {
            const reminder = draft[tab.reminder];
            return (
              <button key={tab.kind} type="button" tabIndex={0} aria-pressed={demoKind === tab.kind} onClick={() => play(tab.kind)}>
                <span className="ob-demo-name">{tab.label}</span>
                <span className="ob-demo-every">{reminder.enabled ? `every ${formatSpan(reminder.intervalSecs * 1000)}` : "off"}</span>
              </button>
            );
          })}
        </div>
        <div className="ob-mini-seg" role="group" aria-label="Reminder style">
          <button type="button" tabIndex={0} aria-pressed={style === "full"} onClick={() => setStyle("full")}>
            Full
          </button>
          <button type="button" tabIndex={0} aria-pressed={style === "minimal"} onClick={() => setStyle("minimal")}>
            Minimised
          </button>
        </div>
        <button type="button" tabIndex={0} className="ob-try-btn" onClick={tryNudge}>
          {/* Both labels take their place, so the button keeps its width when its label changes. */}
          <span className={tested ? "is-hidden" : ""} aria-hidden={tested}>
            Try a nudge on this screen
          </span>
          <span className={tested ? "" : "is-hidden"} aria-hidden={!tested}>
            Sent to your screen
          </span>
        </button>
      </div>
    </div>
  );
}

/* ── Act III: One Decision, the Pace ─────────────────────────────────────── */

function Act3Schedule(props: {
  headingRef?: React.RefObject<HTMLHeadingElement | null>;
  draft: Settings;
  change: (patch: (s: Settings) => Settings) => Promise<boolean>;
}) {
  const { headingRef, draft, change } = props;
  const pace = matchingPreset(draft);
  const hint = PACES.find((p) => p.id === pace)?.hint ?? CUSTOM_PACE_HINT;
  const hintId = useId();
  const customHintId = useId();

  return (
    <div className="ob-act ob-act3">
      <header className="ob-act-head">
        <h1 ref={headingRef} tabIndex={-1} className="ob-heading">
          Set your schedule.
        </h1>
        <p className="ob-copy">You can change all of this later in Settings.</p>
      </header>

      <div className="ob-pace-block">
        <div className="ob-mini-seg ob-pace" role="group" aria-label="Pace" aria-describedby={hintId}>
          {PACES.map((p) => (
            <button key={p.id} type="button" tabIndex={0} aria-pressed={pace === p.id} onClick={() => void change((s) => applyPace(s, p.id))}>
              {p.title}
            </button>
          ))}
          {/* Not a choice to make here: selected whenever the intervals below match no pace. */}
          <button
            type="button"
            tabIndex={0}
            aria-pressed={pace === null}
            aria-disabled={pace !== null}
            aria-describedby={pace !== null ? customHintId : undefined}
            className="ob-pace-custom"
          >
            Custom
          </button>
        </div>
        <span id={customHintId} className="sr-only">
          Selected when you change an interval below.
        </span>
        <p id={hintId} className="ob-pace-hint" aria-live="polite">
          {hint}
        </p>
      </div>

      <div className="ob-steppers" role="group" aria-label="Reminder intervals">
        {INTERVAL_STEPPERS.map((st) => {
          const mins = Math.round(draft[st.key].intervalSecs / 60);
          const minMins = stepperMinMins(draft, st.key);
          const lower = st.label.toLowerCase();
          return (
            <div key={st.key} className="ob-step-tile">
              <span className="ob-step-label">
                <i className="ob-step-dot" style={{ backgroundColor: st.accent }} aria-hidden="true" />
                {st.label}
              </span>
              <span className="ob-step-val">{draft[st.key].enabled ? `${mins} min` : "Off"}</span>
              <div className="ob-step-btns">
                <button
                  type="button"
                  tabIndex={0}
                  className="ob-step-btn"
                  aria-label={`Shorter ${lower} interval`}
                  disabled={mins <= minMins}
                  onClick={() => void change((s) => stepInterval(s, st.key, -st.stepMins))}
                >
                  −
                </button>
                <button
                  type="button"
                  tabIndex={0}
                  className="ob-step-btn"
                  aria-label={`Longer ${lower} interval`}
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
    </div>
  );
}

/* ── Act IV: Where Blink Lives and What Happens Next ─────────────────────── */

function Act4Ready(props: {
  headingRef?: React.RefObject<HTMLHeadingElement | null>;
  mac: boolean;
  overview: Overview;
  draft: Settings;
  change: (patch: (s: Settings) => Settings) => Promise<boolean>;
}) {
  const { headingRef, mac, overview, draft, change } = props;
  const platform: Platform = overview.platform;
  const takeKeys = draft.shortcuts.takeBreak ? splitKeycaps(formatAccelerator(draft.shortcuts.takeBreak, platform)) : [];
  const skipKeys = draft.shortcuts.skipBreak ? splitKeycaps(formatAccelerator(draft.shortcuts.skipBreak, platform)) : [];
  const place = mac ? "menu bar" : "notification area";
  const loginLabel = useId();
  const loginHint = useId();

  return (
    <div className="ob-act ob-act4">
      <header className="ob-act-head">
        <h1 ref={headingRef} tabIndex={-1} className="ob-heading">
          Blink is ready.
        </h1>
        <p className="ob-copy">{firstReminderLine(draft, overview.status, Date.now())}</p>
      </header>

      <div className="ob-ref-sheet">
        <div className="ob-ref-row">
          <div className="ob-ref-text">
            {draft.menuBarIcon ? (
              <>
                <strong>Blink lives in your {place}</strong>
                <small>Click its icon to take a break, pause, or open Settings.</small>
              </>
            ) : (
              <>
                <strong>Blink runs in the background</strong>
                <small>Its {place} icon is off. Open Blink again to reach Settings.</small>
              </>
            )}
          </div>
          {draft.menuBarIcon &&
            (mac ? (
              // The menu bar icon itself (a template image): an eye, drawn in the text colour.
              <svg className="ob-tray-icon" viewBox="0 0 24 16" width="20" height="14" aria-hidden="true">
                <path d="M 2 8 C 5.5 2.5, 18.5 2.5, 22 8 C 18.5 13.5, 5.5 13.5, 2 8 Z" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinejoin="round" />
                <circle cx="12" cy="8" r="3" fill="currentColor" />
              </svg>
            ) : (
              <BrandMark className="ob-tray-icon ob-tray-logo" />
            ))}
        </div>

        <div className="ob-ref-row">
          <div className="ob-ref-text">
            <strong>Take a break any time</strong>
            <small>Starts an eye break from any app.</small>
          </div>
          <Keycaps keys={takeKeys} />
        </div>

        <div className="ob-ref-row">
          <div className="ob-ref-text">
            <strong>Skip a break</strong>
            <small>Clears a warning or break without the mouse.</small>
          </div>
          <Keycaps keys={skipKeys} />
        </div>

        <label className="ob-ref-row ob-ref-toggle">
          <span className="ob-ref-text">
            <strong id={loginLabel}>Launch Blink at login</strong>
            <small id={loginHint}>Starts quietly in your {place} when you sign in.</small>
          </span>
          <span className="toggle">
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

/** A shortcut as key caps, or "Off" when none is set. */
function Keycaps({ keys }: { keys: string[] }) {
  return (
    <span className="ob-key-group">
      {keys.length > 0 ? keys.map((k, i) => <kbd key={i} className="ob-key">{k}</kbd>) : <kbd className="ob-key">Off</kbd>}
    </span>
  );
}
