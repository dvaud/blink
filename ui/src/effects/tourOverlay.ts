// Fullscreen onboarding tour effects (intro & outro) rendered by the light overlay window on a
// dedicated WebGL2 canvas that mounts only while a tour effect plays and tears itself down as soon
// as it finishes, leaving MaterialLayer's `#light` canvas untouched.
//
// Pure frame math (`tourEffectFrame`) has no DOM dependencies so unit tests run it in Node.

import type { TourEffect } from "../lib/bindings";
import { TOKENS, rgb } from "./design";
import { clamp01, easeInOutCubic, easeOutCubic, segment } from "./timeline";

/**
 * The `intro`'s lids, in ms from its first frame on screen: they close over the desktop, stay
 * closed and opaque for `openMs - closedMs` (the settings window shows the tour's first page
 * meanwhile, on the `closed` cue the overlay sends at `closedMs`), and open on the tour.
 */
export const TOUR_LID = {
  /** The lids start to close (the line of light is still pouring round the edges). */
  closeMs: 480,
  /** They meet: from here nothing of the desktop shows. The overlay sends `closed`. */
  closedMs: 1400,
  /** They start to part. */
  openMs: 1800,
  /** How long before `openMs` a `closed` cue may still be sent: the settings window needs the
   *  time to swap its page (the cue's trip through the shell, one render). Later, it is `skipped`. */
  cueMarginMs: 150,
} as const;

/** Total playback duration of each tour effect, in milliseconds. */
export const TOUR_DURATION_MS: Record<TourEffect, number> = {
  intro: 3100,
  outro: 4800,
};

/** Normalized screen coordinates (`uv`, origin top-left) of Blink's tray / menu bar icon. */
export const TOUR_TARGETS = {
  macos: { x: 0.822, y: 0.026 },
  other: { x: 0.88, y: 0.974 },
} as const;

export interface TourUniforms {
  /** Soft volumetric edge rim (intro). */
  edge: number;
  /** Perimeter hairline pour opacity (intro). */
  hair: number;
  /** Unpoured fraction of the perimeter hairline, 1 -> 0 as it pours (intro). */
  spent: number;
  /** Curved almond silk eyelid close amount, 0 -> 1 (intro). */
  close: number;
  /** Almond portal opening amount, 0 -> 1 (intro). */
  aperture: number;
  /** Night depth behind the closing eyelids (intro). */
  deep: number;
  /** The closed lids cover the whole screen opaquely, seam included (intro, 1 while they are closed). */
  seal: number;
  /** Outro aurora contraction: 0 = wide diagonal gas, 1 = slender twin braided S-ribbons. */
  morph: number;
  /** Outro ribbon packet position along the axis toward `target` (0.42 -> 1.10). */
  travel: number;
  /** Outro aurora stream opacity. */
  streamA: number;
  /** Soft impact bloom right on the tray / menu bar target. */
  impact: number;
  /** Dual perimeter hairline race progress around all 4 desktop edges. */
  raceP: number;
  /** Dual perimeter hairline race opacity. */
  raceA: number;
  /** Target corner x in 0..1 screen UV. */
  targetX: number;
  /** Target corner y in 0..1 screen UV (top-right < 0.5, bottom-right >= 0.5). */
  targetY: number;
}

export interface TourFrame {
  u: TourUniforms;
  done: boolean;
}

export const TOUR_OFF: TourUniforms = {
  edge: 0,
  hair: 0,
  spent: 0,
  close: 0,
  aperture: 0,
  deep: 0,
  seal: 0,
  morph: 0,
  travel: 0.42,
  streamA: 0,
  impact: 0,
  raceP: 0,
  raceA: 0,
  targetX: TOUR_TARGETS.macos.x,
  targetY: TOUR_TARGETS.macos.y,
};

/** Returns the tray / menu bar UV target for `platform` (`macos` top-right, others bottom-right). */
export function tourTarget(platform: string): { x: number; y: number } {
  return platform === "macos" ? TOUR_TARGETS.macos : TOUR_TARGETS.other;
}

const smootherstep = (t: number) => {
  const x = clamp01(t);
  return x * x * x * (x * (x * 6 - 15) + 10);
};

const sinPeak = (t: number) => (t <= 0 || t >= 1 ? 0 : Math.sin(t * Math.PI));

/**
 * Pure frame math for the desktop `intro` and `outro` tour effects at `ms` milliseconds.
 * Under `reduced === true`, finishes immediately with all uniforms zeroed so nothing animates.
 */
export function tourEffectFrame(
  effect: TourEffect,
  ms: number,
  platform: string,
  reduced: boolean,
): TourFrame {
  const target = tourTarget(platform);
  const base: TourUniforms = { ...TOUR_OFF, targetX: target.x, targetY: target.y };
  const duration = TOUR_DURATION_MS[effect];
  if (reduced || ms >= duration) {
    return { u: base, done: true };
  }

  if (effect === "intro") {
    const { closeMs, closedMs, openMs } = TOUR_LID;
    // 0..680 ms: the hairline pours round the screen, handing over to the edge rim.
    const pourP = easeOutCubic(segment(ms, 0, 680));
    const hair = 1 - segment(ms, 680, 1000);
    const spent = 1 - pourP;
    const edge = 0.85 * segment(ms, 0, 460) * (1 - segment(ms, openMs + 400, duration));
    // 480..1400 ms: the lids close; 1400..1800 ms: closed; 1800..3100 ms: they part.
    const close = easeInOutCubic(segment(ms, closeMs, closedMs));
    const aperture = easeInOutCubic(segment(ms, openMs, duration));
    const deep = close * (1 - aperture * 0.25);
    // Opaque over the last of the closing and the whole time they are closed.
    const seal = smootherstep(segment(ms, closedMs - 200, closedMs)) * (1 - smootherstep(segment(ms, openMs, openMs + 150)));

    return {
      u: {
        ...base,
        edge,
        hair,
        spent,
        close,
        aperture,
        deep,
        seal,
      },
      done: false,
    };
  }

  const p = clamp01(ms / duration);

  // Outro (4800 ms, the pace of the approved mock-up): O2-C wide diagonal aurora -> O2-A twin
  // braided ribbons -> impact -> O2-B dual perimeter race.
  // 0.10..0.26: after a lead-in in which the tour's window lets go first, the wide diagonal
  // gaseous aurora (uMorph = 0) fades in over the desktop.
  const streamIn = smootherstep(segment(p, 0.1, 0.26));
  const streamOut = 1 - smootherstep(segment(p, 0.56, 0.68));
  // 0.22..0.54: contracts (uMorph: 0 -> 1) into twin braided S-ribbons while still traveling
  // 0.20..0.64 (uTravel: 0.42 -> 1.10) across the desktop into target.
  const morph = smootherstep(segment(p, 0.22, 0.54));
  const travel = 0.42 + 0.68 * Math.pow(smootherstep(segment(p, 0.2, 0.64)), 1.15);
  // 0.56..0.72: soft impact bloom right on target.
  const impact = sinPeak(segment(p, 0.56, 0.72)) * 0.85;
  // 0.60..0.98: dual perimeter hairlines race in both directions around all 4 desktop edges from target.
  const raceP = smootherstep(segment(p, 0.6, 0.95)) * 1.08;
  const raceA = sinPeak(segment(p, 0.58, 0.98)) * 0.94;

  return {
    u: {
      ...base,
      morph,
      travel,
      streamA: streamIn * streamOut * 0.94,
      impact,
      raceP,
      raceA,
    },
    done: false,
  };
}

const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;

uniform vec2 uRes;
uniform float uT;
uniform float uEdge, uHair, uSpent, uClose, uAperture, uDeep, uSeal;
uniform float uMorph, uTravel, uStreamA, uImpact, uRaceP, uRaceA;
uniform vec2 uTarget;
uniform vec3 uLead, uBody, uFringe, uNight;

out vec4 o;

float sq(float x) {
  return x * x;
}

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm4(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * vnoise(p);
    p = p * 2.03 + vec2(17.1, 9.2);
    a *= 0.5;
  }
  return v;
}

float fbm3(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += a * vnoise(p);
    p = p * 2.03 + vec2(17.1, 9.2);
    a *= 0.5;
  }
  return v;
}

float fall(float a, float b, float x) {
  return 1.0 - smoothstep(a, b, x);
}

void main() {
  vec2 uv = vec2(gl_FragCoord.x / uRes.x, 1.0 - gl_FragCoord.y / uRes.y);
  float asp = uRes.x / max(1.0, uRes.y);
  vec2 p = vec2(uv.x * asp, uv.y);
  float t = uT;

  vec3 C = vec3(0.0);
  float A = 0.0;

  // Intro: perimeter hairline pour + soft volumetric edge rim + curved almond silk eyelids.
  if (uHair > 0.001 || uEdge > 0.001 || uClose > 0.001) {
    vec2 hs = vec2(asp * 0.5, 0.5);
    vec2 q = (uv - 0.5) * vec2(asp, 1.0);
    float dT = q.y + hs.y;
    float dS = hs.x - abs(q.x);
    float dB = hs.y - q.y;

    float wave = fbm4(vec2(p.x * 1.4 + t * 0.14, t * 0.16));
    float rays = smoothstep(
      0.18,
      0.84,
      fbm4(vec2(p.x * 7.2 + fbm4(vec2(p.x * 1.2, t * 0.08)) * 3.0, uv.y * 0.65 - t * 0.14))
    );
    float ribBase = max(0.0, 0.5 + 0.5 * sin((uv.y + (fbm4(vec2(p.x * 0.9 + t * 0.05, 3.1)) - 0.5) * 0.5) * 8.5 - t * 0.36));
    float rib = pow(ribBase, 2.5);
    vec3 night = uNight * mix(0.45, 1.15, uv.y);
    vec3 tint = mix(uLead, uBody, smoothstep(0.0, 1.0, uv.y * 0.88 + (wave - 0.5) * 0.55));

    // 1. Perimeter hairline pour
    if (uHair > 0.001) {
      float eH = abs(-0.007 * log(exp(-dT / 0.007) + exp(-dS / 0.007) + exp(-dB / 0.007)));
      float along = dT <= min(dS, dB) ? abs(q.x) : (dS <= dB ? hs.x + dT : hs.x + 1.0 + dS);
      float endPos = (1.0 - uSpent) * (asp + 1.06);
      float left = fall(endPos - 0.08, endPos, along);
      float rim = exp(-eH / 0.0042);
      float glow = exp(-eH / 0.015) * 0.38;
      vec3 hc = mix(tint, vec3(1.0), rim * 0.36);
      float ha = clamp(uHair * left * (rim + glow), 0.0, 1.0);
      C = hc * ha + C * (1.0 - ha);
      A = ha + A * (1.0 - ha);
    }

    // 2. Soft volumetric edge rim
    if (uEdge > 0.001) {
      float eRim = abs(-0.022 * log(exp(-dT / 0.022) + exp(-dS / 0.022) + exp(-dB / 0.022)));
      float e = max(0.0, -0.06 * log(exp(-dT / 0.06) + exp(-dS / 0.06) + exp(-dB / 0.06)));
      float rim = exp(-eRim / 0.006);
      float glow = (exp(-e / 0.036) * 0.44 + exp(-e / 0.105) * 0.14) * (0.72 + 0.45 * rays);
      vec3 ec = mix(tint, vec3(1.0), rim * 0.32);
      float ba = clamp(uEdge * 0.22 * exp(-e / 0.075), 0.0, 1.0);
      C = night * ba + C * (1.0 - ba);
      A = ba + A * (1.0 - ba);
      float ea = clamp(uEdge * (rim * 0.9 + glow), 0.0, 1.0);
      C = ec * ea + C * (1.0 - ea);
      A = ea + A * (1.0 - ea);
    }

    // 3. Curved almond silk eyelids (clean, silky, no prism kiss)
    if (uClose > 0.001) {
      float nx = (uv.x - 0.5) * 2.0;
      float almond = max(0.0, 1.0 - nx * nx * 0.88);
      float halfGap = max(0.0, (1.0 - uClose) * 0.56 + uAperture * 0.80);
      float curveY = halfGap * (0.30 + 0.70 * pow(almond, 0.85)) + (wave - 0.5) * 0.055;
      float dy = abs(uv.y - 0.5);
      float intoLid = dy - curveY;
      float feather = mix(0.115, 0.065, uAperture * 0.65);
      float inside = smoothstep(-feather * 0.35, feather * 1.4, intoLid);

      float frTeal = exp(-sq((intoLid - feather * 0.42) / (feather * 0.58)));
      float frPink = exp(-sq((intoLid + feather * 0.14) / (feather * 0.50)));
      float frSoft = exp(-sq((intoLid - feather * 0.06) / (feather * 0.38)));

      vec3 lidColor = mix(tint, uFringe, clamp(rib * 0.28 + frPink * 0.62, 0.0, 1.0));
      lidColor += uLead * (rays * 0.22 + frTeal * 0.48);
      lidColor += vec3(0.96, 0.95, 1.0) * frSoft * (0.20 + 0.18 * uAperture);

      float veilFade = uClose * (1.0 - smoothstep(0.74, 1.0, uAperture));
      float aT = clamp(
        (inside * 0.52 * (0.72 + 0.45 * rays + 0.38 * rib) + (frSoft * 0.26 + frPink * 0.28 + frTeal * 0.26)) * veilFade,
        0.0,
        1.0
      );
      float baT = inside * 0.38 * veilFade;
      vec3 Ct = lidColor * aT + night * baT * (1.0 - aT);
      float At = aT + baT * (1.0 - aT);

      float ad = clamp(max(inside, (frSoft + frPink) * 0.36) * veilFade, 0.0, 1.0);
      vec3 dc = night + lidColor * (rays * 0.48 + rib * 0.40) * 0.60 + uFringe * frPink * 0.36;

      vec3 Cl = mix(Ct, dc * ad, uDeep);
      float Al = mix(At, ad, uDeep);
      C = Cl + C * (1.0 - Al);
      A = Al + A * (1.0 - Al);

      // Closed: the night with the lids' light in it covers every pixel, the seam included,
      // so nothing behind shows through while the settings window changes its page.
      if (uSeal > 0.001) {
        C = mix(C, dc, uSeal);
        A = mix(A, 1.0, uSeal);
      }
    }
  }

  // Outro 1: O2-C wide diagonal gaseous aurora morphing into O2-A twin braided S-ribbons into uTarget.
  if (uStreamA > 0.001) {
    float endM = smoothstep(0.0, 0.72, uMorph);
    vec2 startP;
    if (uTarget.y < 0.5) {
      startP = mix(vec2(0.04, 0.79), vec2(0.18, 0.76), uMorph);
    } else {
      // Smoothly pivot the wide bottom-left->top-right aurora into an upper-left->bottom-right
      // diagonal aimed at the bottom-right tray without flattening or clipping the bottom edge.
      vec2 a = mix(vec2(0.04, 0.79), vec2(0.02, 0.42), endM);
      vec2 b = mix(vec2(0.02, 0.42), vec2(0.14, 0.24), endM);
      startP = mix(a, b, endM);
    }
    vec2 endP = mix(vec2(0.96, 0.22), uTarget, endM);
    vec2 dir = endP - startP;
    float len = length(dir);
    vec2 ax = dir / max(1e-4, len);
    vec2 perp = vec2(-ax.y, ax.x);
    vec2 rel = uv - startP;
    float s = dot(rel, ax) / max(1e-4, len);
    float w = dot(rel, perp);

    float g1 = fbm3(vec2(uv.x * 3.4 - t * 0.11, uv.y * 3.1 + t * 0.09));
    float g2 = fbm3(vec2(uv.x * 5.2 + t * 0.08, uv.y * 4.8 - t * 0.11));

    float envSigma = mix(0.68, 0.23, uMorph);
    float env = exp(-sq((s - uTravel) / envSigma))
      * smoothstep(-0.18, 0.10, s)
      * fall(0.96, 1.12, s);

    float taper = mix(1.0, mix(1.0, 0.30, smoothstep(0.25, 1.0, s)), uMorph);
    float sepBase = mix(0.078, 0.052 * taper, uMorph);
    float braidWave = sin(s * 6.2 - t * 1.05) * mix(0.014, 0.056 * taper, uMorph);
    float gasWobble = mix(0.14, 0.068 * taper, uMorph);

    float off1 = -sepBase * (1.0 - 0.55 * uMorph) + braidWave + (g1 - 0.5) * gasWobble;
    float off2 = sepBase * (1.0 - 0.55 * uMorph) - braidWave * 0.9 + (g2 - 0.5) * gasWobble * 1.1;

    float sig1 = mix(0.165, mix(0.062, 0.024, smoothstep(0.25, 1.0, s)), uMorph);
    float sig2 = sig1 * 1.18;

    float r1 = exp(-sq((w - off1) / sig1));
    float r2 = exp(-sq((w - off2) / sig2)) * mix(0.76, 0.88, uMorph);

    vec3 c1 = mix(uLead, uBody, smoothstep(0.05, 0.78, s));
    vec3 c2 = mix(uBody, uFringe, smoothstep(0.22, 0.95, s));
    float a1 = r1 * env * uStreamA * (0.66 + 0.46 * g1);
    float a2 = r2 * env * uStreamA * (0.62 + 0.50 * g2);
    float aTot = clamp(a1 + a2 * 0.85, 0.0, 0.88);
    C += (c1 * a1 + c2 * a2) * mix(0.76, 0.95, uMorph);
    A = max(A, aTot);
  }

  // Outro 2: Soft impact bloom right on uTarget when the ribbons arrive.
  if (uImpact > 0.001) {
    vec2 dp = (uv - uTarget) * vec2(asp, 1.0);
    float d = length(dp);
    float bloom = exp(-d / 0.055) * 0.72 + exp(-d / 0.14) * 0.25;
    float aI = clamp(bloom * uImpact, 0.0, 0.85);
    C += mix(uLead, uFringe, 0.30) * aI * 0.95;
    A = max(A, aI);
  }

  // Outro 3: O2-B dual perimeter hairlines racing in both directions around all 4 edges from uTarget,
  // generalized for both top-right (uTarget.y < 0.5) and bottom-right (uTarget.y >= 0.5) bars.
  if (uRaceA > 0.001) {
    float dTop = uv.y;
    float dBot = 1.0 - uv.y;
    float yFromBar = uTarget.y < 0.5 ? dTop : dBot;
    float dNear = uTarget.y < 0.5 ? dTop : dBot;
    float dFar = uTarget.y < 0.5 ? dBot : dTop;
    float dLeft = uv.x;
    float dRight = 1.0 - uv.x;
    float dE = min(min(dNear, dFar), min(dLeft, dRight));
    float hair = exp(-dE / 0.021);
    float lenCCW = uTarget.x + 1.0;
    float lenCW = (1.0 - uTarget.x) + 2.0;
    float dPerim;
    if (dNear <= dLeft && dNear <= dRight && dNear <= dFar) {
      dPerim = uv.x <= uTarget.x
        ? (uTarget.x - uv.x) / lenCCW
        : (uv.x - uTarget.x) / lenCW;
    } else if (dLeft < dNear && dLeft <= dFar && dLeft <= dRight) {
      dPerim = (uTarget.x + yFromBar) / lenCCW;
    } else if (dRight < dNear && dRight <= dFar && dRight < dLeft) {
      dPerim = ((1.0 - uTarget.x) + yFromBar) / lenCW;
    } else {
      dPerim = ((1.0 - uTarget.x) + 1.0 + (1.0 - uv.x)) / lenCW;
    }
    float raceWave = exp(-sq((dPerim - uRaceP) / 0.24)) * fall(uRaceP - 0.04, uRaceP + 0.15, dPerim);
    vec3 outroTint = mix(uLead, uBody, smoothstep(0.06, 0.70, uv.x));
    outroTint = mix(outroTint, uFringe, smoothstep(0.42, 0.96, uv.x) * 0.65);
    float aR = clamp(hair * raceWave * uRaceA, 0.0, 0.92);
    C += outroTint * aR * 0.96;
    A = max(A, aR);
  }

  A = clamp(A, 0.0, 1.0);
  o = vec4(clamp(C, vec3(0.0), vec3(A)), A);
}`;

const MAX_PIXELS = 2_600_000;

interface UniformLocations {
  res: WebGLUniformLocation | null;
  t: WebGLUniformLocation | null;
  edge: WebGLUniformLocation | null;
  hair: WebGLUniformLocation | null;
  spent: WebGLUniformLocation | null;
  close: WebGLUniformLocation | null;
  aperture: WebGLUniformLocation | null;
  deep: WebGLUniformLocation | null;
  seal: WebGLUniformLocation | null;
  morph: WebGLUniformLocation | null;
  travel: WebGLUniformLocation | null;
  streamA: WebGLUniformLocation | null;
  impact: WebGLUniformLocation | null;
  raceP: WebGLUniformLocation | null;
  raceA: WebGLUniformLocation | null;
  target: WebGLUniformLocation | null;
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("could not create tour overlay shader");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`tour overlay shader compile failed: ${info}`);
  }
  return shader;
}

/**
 * Self-contained WebGL2 overlay canvas for the desktop onboarding tour effects. Mounts a dedicated
 * canvas over `container` on `prepare()` and completely removes and releases its GPU context on
 * `destroy()`, so it never interferes with `MaterialLayer`'s `#light` canvas.
 */
export class TourOverlay {
  private readonly container?: HTMLElement;
  private canvas: HTMLCanvasElement | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private loc: UniformLocations | null = null;
  private failed = false;

  private readonly onResize = () => {
    this.resize();
  };

  constructor(container?: HTMLElement) {
    this.container = container;
  }

  /**
   * Mounts a dedicated overlay canvas and compiles the WebGL2 shader. Returns `false` when WebGL2
   * is unavailable; throws if shader compilation or linking fails.
   */
  prepare(): boolean {
    if (this.failed) return false;
    if (this.gl && !this.gl.isContextLost()) {
      this.resize();
      this.clear();
      return true;
    }
    this.destroy();

    const parent = this.container ?? document.body;
    const canvas = document.createElement("canvas");
    canvas.dataset.tourOverlay = "true";
    canvas.style.position = "fixed";
    canvas.style.inset = "0";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.pointerEvents = "none";
    canvas.style.zIndex = "2";
    parent.appendChild(canvas);

    const gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
    });
    if (!gl) {
      canvas.remove();
      return false;
    }

    try {
      const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX);
      const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT);
      const program = gl.createProgram();
      if (!program) throw new Error("could not create tour overlay program");
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        const info = gl.getProgramInfoLog(program);
        gl.deleteProgram(program);
        throw new Error(`tour overlay program link failed: ${info}`);
      }

      const vao = gl.createVertexArray();
      const u = (name: string) => gl.getUniformLocation(program, name);
      gl.useProgram(program);
      gl.uniform3fv(u("uNight"), rgb(TOKENS.night));
      gl.uniform3fv(u("uLead"), rgb(TOKENS.teal));
      gl.uniform3fv(u("uBody"), rgb(TOKENS.violet));
      gl.uniform3fv(u("uFringe"), rgb(TOKENS.pink));

      this.canvas = canvas;
      this.gl = gl;
      this.program = program;
      this.vao = vao;
      this.loc = {
        res: u("uRes"),
        t: u("uT"),
        edge: u("uEdge"),
        hair: u("uHair"),
        spent: u("uSpent"),
        close: u("uClose"),
        aperture: u("uAperture"),
        deep: u("uDeep"),
        seal: u("uSeal"),
        morph: u("uMorph"),
        travel: u("uTravel"),
        streamA: u("uStreamA"),
        impact: u("uImpact"),
        raceP: u("uRaceP"),
        raceA: u("uRaceA"),
        target: u("uTarget"),
      };
      window.addEventListener("resize", this.onResize);
      this.resize();
      this.clear();
      return true;
    } catch (err) {
      this.failed = true;
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      canvas.remove();
      throw err;
    }
  }

  /** Draws one frame of `u` at `timeSec`. Returns `false` if not prepared or context was lost. */
  render(u: TourUniforms, timeSec: number): boolean {
    const { canvas, gl, program, vao, loc } = this;
    if (!canvas || !gl || !program || !loc || gl.isContextLost()) return false;

    this.resize();
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (
      u.edge <= 0.001 &&
      u.hair <= 0.001 &&
      u.close <= 0.001 &&
      u.streamA <= 0.001 &&
      u.impact <= 0.001 &&
      u.raceA <= 0.001
    ) {
      return true;
    }

    gl.useProgram(program);
    gl.bindVertexArray(vao);
    gl.uniform2f(loc.res, canvas.width, canvas.height);
    gl.uniform1f(loc.t, timeSec);
    gl.uniform1f(loc.edge, u.edge);
    gl.uniform1f(loc.hair, u.hair);
    gl.uniform1f(loc.spent, u.spent);
    gl.uniform1f(loc.close, u.close);
    gl.uniform1f(loc.aperture, u.aperture);
    gl.uniform1f(loc.deep, u.deep);
    gl.uniform1f(loc.seal, u.seal);
    gl.uniform1f(loc.morph, u.morph);
    gl.uniform1f(loc.travel, u.travel);
    gl.uniform1f(loc.streamA, u.streamA);
    gl.uniform1f(loc.impact, u.impact);
    gl.uniform1f(loc.raceP, u.raceP);
    gl.uniform1f(loc.raceA, u.raceA);
    gl.uniform2f(loc.target, u.targetX, u.targetY);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return true;
  }

  clear(): void {
    const { canvas, gl } = this;
    if (!canvas || !gl || gl.isContextLost()) return;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /** Releases the WebGL2 context and removes the temporary overlay canvas from the DOM. */
  destroy(): void {
    if (typeof window !== "undefined") {
      window.removeEventListener("resize", this.onResize);
    }
    if (this.gl) {
      if (!this.gl.isContextLost()) {
        if (this.program) this.gl.deleteProgram(this.program);
        if (this.vao) this.gl.deleteVertexArray(this.vao);
        this.gl.getExtension("WEBGL_lose_context")?.loseContext();
      }
    }
    this.canvas?.remove();
    this.canvas = null;
    this.gl = null;
    this.program = null;
    this.vao = null;
    this.loc = null;
  }

  private resize(): void {
    const { canvas } = this;
    if (!canvas) return;
    const width = Math.max(1, canvas.clientWidth || window.innerWidth);
    const height = Math.max(1, canvas.clientHeight || window.innerHeight);
    const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), 2);
    let scale = Math.min(dpr * 0.5, 0.75);
    scale = Math.min(scale, Math.sqrt(MAX_PIXELS / Math.max(1, width * height)));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
  }
}
