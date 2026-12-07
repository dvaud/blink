// The onboarding's small screen: a desktop on which the reminders play one after another, as they
// will on the real one. The light is the reminders' own material, the moments come from their own
// frame functions (previewModel.ts), and the text is laid out like the break screen and the
// warning pill, in the same unit (`--u`, 1% of the screen's width): see `.ob-screen` in
// onboarding.css.

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { ROLES, cssVariables } from "../effects/design";
import { MaterialLayer, prefersReducedMotion } from "../effects/materialLayer";
import { TIPS } from "../lib/tips";
import { previewAt, sequenceAt, type PreviewKind, type PreviewStyle } from "./previewModel";

const NAMES: Record<PreviewKind, string> = { nudge: "Blink nudge", short: "Eye break", long: "Long break" };

/** With reduced motion the picture stands still; it is drawn again this often (see `MaterialLayer`). */
const STILL_REDRAW_MS = 250;

export function ReminderPreview(props: {
  /**
   * The reminder to play from its start; the others follow it in turn. A new `start` (another
   * reminder, or the same one again) starts over. With reduced motion: the one still picture shown.
   */
  start: { kind: PreviewKind; at: number };
  style: PreviewStyle;
  /** How long the breaks last, from the settings: where their countdowns start. */
  shortMs: number;
  longMs: number;
  /** Told which reminder is playing whenever another one starts. */
  onPlaying?: (kind: PreviewKind) => void;
}) {
  const { start, style, shortMs, longMs, onPlaying } = props;
  const [kind, setKind] = useState<PreviewKind>(start.kind);
  const breakKind = kind === "long" ? "long" : "short";
  const screen = useRef<HTMLDivElement>(null);
  const lightHost = useRef<HTMLDivElement>(null);
  const layer = useRef<MaterialLayer | null>(null);
  const pill = useRef<HTMLDivElement>(null);
  const ring = useRef<SVGCircleElement>(null);
  const secs = useRef<HTMLElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const count = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLElement>(null);
  const cue = useRef<HTMLDivElement>(null);
  const playing = useRef(onPlaying);
  playing.current = onPlaying;

  // The design unit, as on a real screen: 1% of this one's width.
  useLayoutEffect(() => {
    const el = screen.current;
    if (!el) return;
    const fit = () => el.style.setProperty("--u", `${el.clientWidth / 100}px`);
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // One canvas and one GPU context for as long as the preview is on the page, whatever it shows.
  // The canvas is made here and not by React: a canvas whose context was given back can't be
  // drawn on again, so each layer needs its own.
  useEffect(() => {
    const host = lightHost.current;
    if (!host) return;
    const canvas = document.createElement("canvas");
    host.append(canvas);
    // Every pixel: the picture is small, and the rim and the hairline are thin in it.
    const made = new MaterialLayer(canvas, 1);
    layer.current = made;
    return () => {
      layer.current = null;
      made.destroy();
      host.replaceChildren();
    };
  }, []);

  useEffect(() => {
    const el = screen.current;
    const light = layer.current;
    if (!el || !light) return;
    const reduced = prefersReducedMotion();
    const lengths = { short: shortMs, long: longMs };
    const began = performance.now();
    let pass = -1;
    let shown: PreviewKind | null = null;
    let webgl = false;
    let frameRequest = 0;

    const setText = (target: HTMLElement | null, text: string) => {
      if (target && target.textContent !== text) target.textContent = text;
    };

    const draw = (now: number) => {
      // With reduced motion nothing advances by itself: the still picture of the reminder picked.
      const place = reduced ? { kind: start.kind, ms: 0, pass: 0 } : sequenceAt(start.kind, style, now - began, lengths);
      // Each pass starts like a reminder does in the app: with a clear canvas, and a new one if
      // the GPU context was lost meanwhile.
      if (place.pass !== pass) {
        pass = place.pass;
        webgl = light.prepare(ROLES[place.kind === "long" ? "long" : "short"]);
      }
      if (place.kind !== shown) {
        shown = place.kind;
        setKind(place.kind);
        playing.current?.(place.kind);
      }
      const lengthMs = place.kind === "nudge" ? 0 : lengths[place.kind];
      const moment = previewAt(place.kind, style, place.ms, lengthMs, reduced);
      const { u, fade } = moment.frame;
      const drawn = webgl && light.render(moment.frame, place.ms);
      // Without WebGL2: the plain glows and night sky the real windows fall back to.
      el.classList.toggle("no-webgl", !drawn);
      el.style.setProperty("--glow", String(Math.max(u.edge, u.leak) * fade));
      el.style.setProperty("--sky", String(u.deep > 0 ? Math.min(1, u.lid) * fade : 0));
      el.style.setProperty("--hair", String(u.hair * (1 - u.spent) * fade));

      if (pill.current) {
        pill.current.style.opacity = String(moment.pill?.opacity ?? 0);
        if (moment.pill) {
          pill.current.style.transform = `translate(-50%, ${moment.pill.slide * -80}%)`;
          if (ring.current) ring.current.style.strokeDashoffset = String(100 - 100 * moment.pill.remaining);
          setText(secs.current, String(moment.pill.secs));
        }
      }
      if (column.current) {
        column.current.style.opacity = String(moment.column?.opacity ?? 0);
        if (moment.column) {
          if (line.current) line.current.style.transform = `scaleX(${moment.column.left})`;
          setText(count.current, moment.column.count);
          setText(cue.current, moment.column.cue ?? "");
        }
      }
    };

    const step = (now: number) => {
      if (document.hidden) return; // nothing is drawn for a window nobody sees
      draw(now);
      frameRequest = window.requestAnimationFrame(step);
    };
    const resume = () => {
      window.cancelAnimationFrame(frameRequest);
      if (!reduced) frameRequest = window.requestAnimationFrame(step);
    };

    draw(began);
    resume();
    const still = reduced ? window.setInterval(() => !document.hidden && draw(performance.now()), STILL_REDRAW_MS) : 0;
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.cancelAnimationFrame(frameRequest);
      window.clearInterval(still);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [start, style, shortMs, longMs]);

  return (
    <div className="ob-stage-frame">
      <div
        ref={screen}
        role="img"
        className="ob-screen"
        data-kind={kind}
        data-style={style}
        style={cssVariables(ROLES[breakKind]) as CSSProperties}
        aria-label={`A small screen playing the ${NAMES[kind].toLowerCase()}${style === "minimal" ? ", minimised" : ""}`}
      >
        <div className="ob-desk" aria-hidden="true">
          <div className="ob-desk-win ob-desk-back">
            <div className="ob-desk-bar"><i /><i /><i /></div>
            <div className="ob-desk-side"><span /><span /><span /><span /></div>
            <div className="ob-desk-lines">
              <span style={{ width: "58%" }} />
              <span style={{ width: "82%" }} />
              <span style={{ width: "70%" }} />
              <span style={{ width: "40%" }} />
              <span style={{ width: "76%" }} />
              <span style={{ width: "64%" }} />
            </div>
          </div>
          <div className="ob-desk-win ob-desk-front">
            <div className="ob-desk-bar"><i /><i /><i /></div>
            <div className="ob-desk-page">
              <b />
              <span style={{ width: "94%" }} />
              <span style={{ width: "88%" }} />
              <span style={{ width: "97%" }} />
              <span style={{ width: "61%" }} />
              <em />
              <span style={{ width: "91%" }} />
              <span style={{ width: "72%" }} />
            </div>
          </div>
        </div>

        <div ref={lightHost} className="ob-screen-light" aria-hidden="true" />
        <div className="ob-screen-fallback" aria-hidden="true"><i className="sky" /><i className="glow" /><i className="hair" /></div>

        {/* The break screen's column, part for part (break.html). */}
        <div ref={column} className="obs-column" aria-hidden="true">
          <div className="obs-head">
            <div className="obs-title">{NAMES[breakKind]}</div>
            <div className="obs-tip">{TIPS[breakKind][0]}</div>
          </div>
          <div ref={count} className="obs-count" />
          <div className="obs-line"><i ref={line} /></div>
          <div className="obs-actions">
            <span className="obs-btn">Snooze</span>
            <span className="obs-btn">Skip</span>
            <div ref={cue} className="obs-cue" />
          </div>
        </div>

        {/* The warning pill (toast.html). */}
        <div ref={pill} className="obs-pill" aria-hidden="true">
          <span className="obs-ring">
            <svg viewBox="0 0 40 40">
              <defs>
                <linearGradient id="obs-ring-light" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" className="lead" />
                  <stop offset="1" className="body" />
                </linearGradient>
              </defs>
              <circle className="track" cx="20" cy="20" r="17" />
              <circle ref={ring} className="run" cx="20" cy="20" r="17" pathLength={100} />
            </svg>
            <b ref={secs} />
          </span>
          <span className="obs-name">{NAMES[breakKind]}</span>
          <span className="obs-divider" />
          <span className="obs-btn primary">Start now</span>
          <span className="obs-btn">Snooze</span>
          <span className="obs-btn">Skip</span>
        </div>
      </div>
    </div>
  );
}
