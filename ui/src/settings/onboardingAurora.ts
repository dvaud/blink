// Continuous WebGL2 aurora backdrop for onboarding Acts I-IV.
//
// Act I ("blink"): a translucent silk veil sweeps downward until its bottom lip arrives at y = 0.84,
// then hands off seamlessly (zero early pop-in) into a 60%-liquid / 40%-gas ribbon pool that slowly,
// non-linearly creeps over 10 full seconds into Blink's diagonal BrandMark S-curve aurora (60% gas /
// 40% liquid).
//
// Acts II-IV: the same diagonal logo aurora stays alive as the continuous dark cinema sky, softening
// behind the UI, zooming smoothly during transitions, shifting subtly toward violet/pink during a
// Long break preview, and dialing down to a crisp minimal perimeter hairline when minimal is active.

import { TOKENS, rgb } from "../effects/design";
import { clamp01, easeInOutCubic, easeOutCubic, segment } from "../effects/timeline";
import type { OnboardingStep } from "./onboardingModel";

export interface AuroraState {
  step: OnboardingStep;
  minimal: boolean;
  demoKind: "nudge" | "short" | "long";
  /** Smooth 1.0..1.35 zoom factor during T3-A / S1-A transitions. */
  zoom: number;
  /** 0..1 fade-out as the window dissolves into the desktop outro. */
  outroFade: number;
}

export interface AwakeningFrame {
  /** 0..1 downward silk curtain lip progress (`y` reaches 0.84 before landing pool appears). */
  curtainP: number;
  /** 0..1 opacity of the falling silk curtain. */
  curtainA: number;
  /** 0..1 opacity of the bottom liquid/gas logo aurora (strictly 0 until curtain lip reaches y=0.84!). */
  auroraA: number;
  /** 0..1 organic creep from horizontal bottom ribbon (0) to diagonal BrandMark S-curve (1) over 10 seconds. */
  shape: number;
  /** 0.40 (60% liquid / 40% gas at landing) -> 0.60 (60% gas / 40% liquid settled). */
  gas: number;
  /** Soft perimeter hairline strength. */
  edge: number;
}

export const AWAKENING_TIMING = {
  /** Brief lead-in (ms) so desktop intro eyelids begin closing before the interior silk veil sweeps down. */
  veilDelayMs: 320,
  /** Falling translucent silk veil duration (ms), sweeping across 320..1670ms. */
  veilMs: 1350,
  /** When the horizontal pool begins appearing (strictly after falling lip reaches y=0.84). */
  handoffStartMs: 1440,
  handoffEndMs: 1700,
  /** Non-linear organic creep duration from horizontal pool to diagonal logo aurora (10 full seconds!). */
  meltStartMs: 1770,
  meltDurationMs: 10_000,
} as const;

/**
 * Non-linear 10 s organic creep: gentle hesitant departure, warm breathy swell, and an ultra-long
 * asymptotic settle into Blink's diagonal logo S-curve. Monotonic across `0..1`.
 */
export function organicCreep(t: number): number {
  const x = clamp01(t);
  const warped = 1 - Math.pow(1 - Math.pow(x, 1.45), 2.6);
  const breathRipple = Math.sin(x * Math.PI * 2.5) * Math.sin(x * Math.PI) * 0.032;
  return clamp01(warped + breathRipple);
}

/**
 * Pure keyframe math for the Act I awakening sequence at `elapsedMs` after the tour became visible.
 * `veilDelayMs`: how long the silk veil waits before it falls; the whole sequence after it moves
 * with it. 0 when the tour is revealed under the desktop's closed lids (they part on it), the
 * usual lead-in (`AWAKENING_TIMING.veilDelayMs`) when it fades in instead.
 * Under `reduced`, immediately returns the calm settled diagonal logo aurora.
 */
export function awakeningParams(
  elapsedMs: number,
  reduced: boolean,
  veilDelayMs: number = AWAKENING_TIMING.veilDelayMs,
): AwakeningFrame {
  if (reduced) {
    return {
      curtainP: 1,
      curtainA: 0,
      auroraA: 1,
      shape: 1,
      gas: 0.6,
      edge: 0.42,
    };
  }

  // On the clock of the usual lead-in: a shorter delay moves the whole sequence earlier.
  const ms = Math.max(0, elapsedMs - veilDelayMs + AWAKENING_TIMING.veilDelayMs);
  const { veilMs, handoffStartMs, handoffEndMs, meltStartMs, meltDurationMs } = AWAKENING_TIMING;

  const veilAt = AWAKENING_TIMING.veilDelayMs;
  const curtainP = easeInOutCubic(segment(ms, veilAt, veilAt + veilMs));
  const curtainIn = easeOutCubic(segment(ms, veilAt, veilAt + 340));
  const curtainOut = 1 - easeInOutCubic(segment(ms, handoffStartMs, handoffEndMs));
  const curtainA = curtainIn * curtainOut * 0.92;

  // Strictly 0 until the falling silk lip has physically reached y = 0.84.
  const auroraA = ms <= handoffStartMs ? 0 : easeInOutCubic(segment(ms, handoffStartMs, handoffEndMs));

  const creepLin = segment(ms, meltStartMs, meltStartMs + meltDurationMs);
  const shape = organicCreep(creepLin);
  const gas = 0.4 + 0.2 * shape;
  const edge = 0.4 + 0.22 * curtainA;

  return { curtainP, curtainA, auroraA, shape, gas, edge };
}

const VERTEX_SHADER = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform float uT;
uniform float uEdge;
uniform float uHair;
uniform float uSweep;
uniform float uSweepA;
uniform float uLiquid;
uniform float uShape;
uniform float uGas;
uniform float uZoom;
uniform float uLong;
uniform float uTide;
uniform float uOutro;
uniform vec3 uLead;
uniform vec3 uBody;
uniform vec3 uFringe;
uniform vec3 uNight;
out vec4 o;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * noise(p);
    p = p * 2.03 + vec2(17.1, 9.2);
    a *= 0.5;
  }
  return v;
}

void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  uv.y = 1.0 - uv.y;
  float asp = uRes.x / max(1.0, uRes.y);
  vec2 p = vec2(uv.x * asp, uv.y);
  float t = uT;

  vec3 C = vec3(0.0);
  float A = 0.0;

  // Subtle shift toward violet/pink while previewing Long break in Act II
  vec3 lead = mix(uLead, uBody, uLong * 0.72);
  vec3 body = mix(uBody, uFringe, uLong * 0.72);
  vec3 fringe = mix(uFringe, uLead, uLong * 0.45);

  vec2 hs = vec2(asp * 0.5, 0.5);
  vec2 q = (uv - 0.5) * vec2(asp, 1.0);
  float dT = q.y + hs.y;
  float dS = hs.x - abs(q.x);
  float dB = hs.y - q.y;

  float wave = fbm(vec2(p.x * 1.4 + t * 0.14, t * 0.16));
  float rays = smoothstep(0.18, 0.84, fbm(vec2(p.x * 7.2 + fbm(vec2(p.x * 1.2, t * 0.08)) * 3.0, uv.y * 0.65 - t * 0.14)));
  vec3 night = uNight * mix(0.45, 1.15, uv.y);
  vec3 tint = mix(lead, body, smoothstep(0.0, 1.0, uv.y * 0.88 + (wave - 0.5) * 0.55));

  // 1. Crisp minimal perimeter hairline (active when minimal style is chosen)
  if (uHair > 0.001) {
    float eH = abs(-0.007 * log(max(1e-30, exp(-dT / 0.007) + exp(-dS / 0.007) + exp(-dB / 0.007))));
    float rim = exp(-eH / 0.0038);
    float glow = exp(-eH / 0.014) * 0.34;
    vec3 hc = mix(tint, vec3(1.0), rim * 0.34);
    float ha = clamp(uHair * (rim * 0.92 + glow), 0.0, 1.0);
    C = hc * ha + C * (1.0 - ha);
    A = ha + A * (1.0 - ha);
  }

  // 2. Soft volumetric edge rim
  if (uEdge > 0.001) {
    float eRim = abs(-0.022 * log(max(1e-30, exp(-dT / 0.022) + exp(-dS / 0.022) + exp(-dB / 0.022))));
    float e = max(0.0, -0.06 * log(max(1e-30, exp(-dT / 0.06) + exp(-dS / 0.06) + exp(-dB / 0.06))));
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

  // 3. Falling translucent silk veil drifting downward until its lip reaches y = 0.84
  if (uSweepA > 0.001) {
    float nx = (uv.x - 0.5) * 2.0;
    float archBow = (1.0 - nx * nx) * 0.075 * (1.0 - uSweep);
    float drift = (fbm(vec2(uv.x * 2.8 + t * 0.22, uv.y * 1.6 - t * 0.18)) - 0.5) * 0.14;
    float lipY = mix(-0.10, 0.84, uSweep) + archBow + drift * uSweep;
    float bandTop = mix(-0.22, 0.52, pow(max(uSweep, 0.0001), 1.3));
    float inBand = smoothstep(bandTop - 0.20, bandTop + 0.16, uv.y) * (1.0 - smoothstep(lipY - 0.12, lipY + 0.14, uv.y));
    float veilNorm = (uv.y - lipY) / 0.095;
    float softVeil = exp(-(veilNorm * veilNorm)) * (0.65 + 0.55 * rays);
    vec3 sc = uv.x < 0.5
      ? mix(lead, body, smoothstep(0.05, 0.52, uv.x))
      : mix(body, fringe, smoothstep(0.46, 0.94, uv.x));
    float sa = clamp(uSweepA * (inBand * 0.34 * (0.65 + 0.55 * rays) + softVeil * 0.48), 0.0, 1.0);
    C = sc * sa + C * (1.0 - sa);
    A = sa + A * (1.0 - sa);
  }

  // 4. Liquid-to-Gas Spectrum Aurora:
  //    uShape (0 -> 1) creeps over 10 s from the horizontal pool into Blink's diagonal logo S-curve.
  //    uGas moves from 0.40 (60% liquid / 40% gas) to 0.60 (60% gas / 40% liquid).
  if (uLiquid > 0.001) {
    float g = clamp(uGas, 0.0, 1.0);
    float sh = clamp(uShape, 0.0, 1.0);
    float rise = uTide * 0.62;

    vec2 suv = (uv - 0.5) / max(0.4, uZoom) + 0.5;
    vec2 sp = vec2(suv.x * asp, suv.y);

    vec2 warp = vec2(
      fbm(vec2(sp.x * 1.4 + t * 0.14, suv.y * 1.8 - t * 0.12)) - 0.5,
      fbm(vec2(sp.x * 1.7 - t * 0.11 + 3.7, suv.y * 2.1 - t * 0.15)) - 0.5
    );
    float vapour = fbm(vec2(sp.x * 2.1 + warp.x * 1.1 + t * 0.09, suv.y * 2.4 - t * 0.16 + warp.y * 0.78));
    float wisps = smoothstep(0.18, 0.86, fbm(vec2(sp.x * 6.6 + warp.x * 2.2, suv.y * 0.9 - t * 0.14)));

    float liqWave1 = (sin(suv.x * 4.4 + t * 1.1) * 0.022 + cos(suv.x * 7.8 - t * 0.75) * 0.010) * (1.0 - g * 0.55);
    float liqWave2 = (cos(suv.x * 3.6 - t * 0.88 + 1.1) * 0.018 + sin(suv.x * 6.8 + t * 0.62) * 0.008) * (1.0 - g * 0.55);
    float gasDrift1 = ((vapour - 0.5) * 0.11 + warp.y * 0.06) * g;
    float gasDrift2 = ((fbm(vec2(sp.x * 2.3 - t * 0.1 + 5.1, suv.y * 2.1 - t * 0.12)) - 0.5) * 0.095) * g;

    // Blink BrandMark diagonal S-curve ribbons
    float logoR1 = mix(0.84, 0.30, suv.x) - 0.075 * sin(suv.x * 4.25) + 0.028 * cos(suv.x * 2.1 + t * 0.25);
    float logoR2 = mix(0.93, 0.52, suv.x) - 0.048 * sin(suv.x * 4.1);

    // Organic right-wing-first updraft driven by fbm vapour noise
    float shRaw = clamp(sh * 1.28 - (1.0 - suv.x) * 0.24 + (vapour - 0.5) * 0.14 * sin(sh * 3.14159), 0.0, 1.0);
    float shOrg = shRaw * shRaw * (3.0 - 2.0 * shRaw);
    float yR1 = mix(0.84, logoR1, shOrg) - rise + liqWave1 + gasDrift1;
    float yR2 = mix(0.91, logoR2, shOrg * 0.94 + sh * 0.06) - rise * 0.88 + liqWave2 + gasDrift2;

    float w1 = mix(0.052, 0.148, g);
    float dist1 = abs(suv.y - yR1);
    float d1n = dist1 / w1;
    float band1 = exp(-(d1n * d1n)) * mix(1.0, 0.54 + 0.68 * vapour, g) * mix(1.0, 0.72 + 0.44 * wisps, g);
    float s1n = dist1 / mix(0.024, 0.058, g);
    float silkSpine = exp(-(s1n * s1n)) * mix(0.55, 0.24, g);
    float upMist1 = exp(-max(0.0, yR1 - suv.y) / (0.12 + 0.06 * g))
      * smoothstep(yR1 + 0.05, yR1 - 0.05, suv.y)
      * (0.35 + 0.72 * wisps)
      * (0.45 + 0.62 * vapour)
      * g;

    float w2 = mix(0.048, 0.135, g);
    float fill2 = smoothstep(yR2 - w2, yR2 + w2 * 0.9, suv.y) * mix(0.90, 0.58 + 0.58 * vapour, g);
    float d2n = (suv.y - yR2) / mix(0.028, 0.088, g);
    float edge2 = exp(-(d2n * d2n)) * mix(0.75, 0.55 + 0.50 * wisps, g);

    // Colour flow matching BrandMark.tsx: teal bottom-left -> violet centre -> pink upper-right
    float diag = clamp(suv.x * 0.78 + (1.0 - suv.y) * 0.34 + warp.x * 0.20 * g, 0.0, 1.0);
    vec3 colR1 = diag < 0.5
      ? mix(lead, body, smoothstep(0.05, 0.52, diag))
      : mix(body, fringe, smoothstep(0.46, 0.94, diag));
    vec3 colR2 = mix(vec3(0.06, 0.65, 0.60), lead, smoothstep(0.0, 0.52, suv.x));
    colR2 = mix(colR2, body, smoothstep(0.48, 0.96, suv.x + warp.x * 0.16 * g));

    // Gentle readability hush behind the hero headline
    vec2 hc = (uv - vec2(0.5, 0.44)) * vec2(1.15, 1.55);
    float textGuard = mix(0.60, 1.0, smoothstep(0.18, 0.58, length(hc)));

    vec3 ac = vec3(0.0);
    float aa = 0.0;

    float a2 = clamp((fill2 * 0.54 + edge2 * 0.32) * uLiquid * textGuard, 0.0, 1.0);
    ac = colR2 * a2 + ac * (1.0 - a2);
    aa = a2 + aa * (1.0 - a2);

    float am = clamp(upMist1 * 0.34 * uLiquid * textGuard, 0.0, 1.0);
    ac = colR1 * am + ac * (1.0 - am);
    aa = am + aa * (1.0 - am);

    float a1 = clamp((band1 * 0.64 + silkSpine * 0.58) * uLiquid * mix(1.0, textGuard, sh * 0.62), 0.0, 1.0);
    vec3 c1 = mix(colR1, vec3(0.97, 0.98, 1.0), silkSpine * 0.30);
    ac = c1 * a1 + ac * (1.0 - a1);
    aa = a1 + aa * (1.0 - a1);

    C = ac + C * (1.0 - aa);
    A = aa + A * (1.0 - aa);
  }

  float vis = clamp(1.0 - uOutro, 0.0, 1.0);
  C *= vis;
  A = clamp(A * vis, 0.0, 1.0);
  C += (hash(gl_FragCoord.xy + fract(t)) - 0.5) / 255.0 * A;
  o = vec4(clamp(C, vec3(0.0), vec3(A)), A);
}`;

/** Starts the fbm drift well-spread, matching `materialLayer.ts`. */
const TIME_OFFSET_SEC = 20;
/** WebKit drops canvases drawn once while hidden: gently redraw still frames at this cadence. */
const STILL_REDRAW_MS = 250;
/** Renders soft gaseous light at half CSS resolution (matching `material.ts`), capped for HiDPI. */
const AURORA_SCALE = 0.5;
const MAX_PIXELS = 320_000;

interface Uniforms {
  res: WebGLUniformLocation | null;
  t: WebGLUniformLocation | null;
  edge: WebGLUniformLocation | null;
  hair: WebGLUniformLocation | null;
  sweep: WebGLUniformLocation | null;
  sweepA: WebGLUniformLocation | null;
  liquid: WebGLUniformLocation | null;
  shape: WebGLUniformLocation | null;
  gas: WebGLUniformLocation | null;
  zoom: WebGLUniformLocation | null;
  long: WebGLUniformLocation | null;
  tide: WebGLUniformLocation | null;
  outro: WebGLUniformLocation | null;
}

function isReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function approach(current: number, target: number, dtSec: number, rate: number): number {
  const alpha = 1 - Math.exp(-Math.max(0, dtSec) * rate);
  return current + (target - current) * alpha;
}

export class OnboardingAurora {
  readonly webgl: boolean;

  private readonly canvas: HTMLCanvasElement;
  private readonly onContextLostCallback?: () => void;
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private vs: WebGLShader | null = null;
  private fs: WebGLShader | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private loc: Uniforms | null = null;

  private state: AuroraState = {
    step: "blink",
    minimal: false,
    demoKind: "nudge",
    zoom: 1,
    outroFade: 0,
  };

  // Smoothly interpolated transition channels.
  private actMix = 0;
  private minimalMix = 0;
  private longMix = 0;
  private zoomCur = 1;
  private outroCur = 0;

  private started = false;
  private destroyed = false;
  private startedAt = 0;
  /**
   * When the tour became visible (`awaken`), the clock of Act I's awakening. Until then nothing is
   * drawn: the window shows only the tour's night.
   */
  private awakenedAt: number | null = null;
  private veilDelayMs: number = AWAKENING_TIMING.veilDelayMs;
  private lastFrameAt = 0;
  private raf = 0;
  private stillTimer = 0;

  private readonly onVisibility = () => {
    if (this.destroyed || !this.started) return;
    if (document.hidden) {
      window.cancelAnimationFrame(this.raf);
      this.raf = 0;
      return;
    }
    this.lastFrameAt = performance.now();
    this.drawFrame(this.lastFrameAt);
    if (!isReducedMotion() && this.raf === 0) {
      this.raf = window.requestAnimationFrame(this.tick);
    }
  };

  private readonly onContextLost = (e: Event) => {
    e.preventDefault();
    if (this.destroyed) return;
    if (typeof window !== "undefined") {
      window.cancelAnimationFrame(this.raf);
      window.clearInterval(this.stillTimer);
    }
    this.raf = 0;
    this.stillTimer = 0;
    this.started = false;
    this.onContextLostCallback?.();
  };

  private readonly tick = (now: number) => {
    this.raf = 0;
    if (this.destroyed || document.hidden) return;
    this.drawFrame(now);
    if (!isReducedMotion()) {
      this.raf = window.requestAnimationFrame(this.tick);
    }
  };

  constructor(canvas: HTMLCanvasElement, onContextLost?: () => void) {
    this.canvas = canvas;
    this.onContextLostCallback = onContextLost;
    this.canvas.addEventListener("webglcontextlost", this.onContextLost);
    this.webgl = this.initWebGL();
  }

  private initWebGL(): boolean {
    const gl = this.canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
    });
    if (!gl) return false;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return false;
    }

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return false;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return false;
    }

    const vao = gl.createVertexArray();
    const u = (name: string) => gl.getUniformLocation(program, name);
    gl.useProgram(program);
    gl.uniform3fv(u("uNight"), rgb(TOKENS.night));
    gl.uniform3fv(u("uLead"), rgb(TOKENS.teal));
    gl.uniform3fv(u("uBody"), rgb(TOKENS.violet));
    gl.uniform3fv(u("uFringe"), rgb(TOKENS.pink));

    this.gl = gl;
    this.vs = vs;
    this.fs = fs;
    this.program = program;
    this.vao = vao;
    this.loc = {
      res: u("uRes"),
      t: u("uT"),
      edge: u("uEdge"),
      hair: u("uHair"),
      sweep: u("uSweep"),
      sweepA: u("uSweepA"),
      liquid: u("uLiquid"),
      shape: u("uShape"),
      gas: u("uGas"),
      zoom: u("uZoom"),
      long: u("uLong"),
      tide: u("uTide"),
      outro: u("uOutro"),
    };
    return true;
  }

  start(): void {
    if (this.destroyed || this.started || !this.webgl) return;
    this.started = true;
    const now = performance.now();
    this.startedAt = now;
    this.lastFrameAt = now;

    const reduced = isReducedMotion();
    this.syncTargetsImmediate(reduced);
    if (!document.hidden) this.drawFrame(now);

    document.addEventListener("visibilitychange", this.onVisibility);
    if (reduced) {
      this.stillTimer = window.setInterval(() => {
        if (!this.destroyed && !document.hidden) {
          this.drawFrame(performance.now());
        }
      }, STILL_REDRAW_MS);
    } else if (!document.hidden) {
      this.raf = window.requestAnimationFrame(this.tick);
    }
  }

  /**
   * The tour is visible from now on: Act I's awakening starts (again, if it had). `veilDelayMs`:
   * see `awakeningParams`.
   */
  awaken(veilDelayMs: number): void {
    if (this.destroyed) return;
    const now = performance.now();
    this.awakenedAt = now;
    this.veilDelayMs = veilDelayMs;
    // Read by scripts/settings-preview.mjs: whether, and how, the awakening started.
    this.canvas.dataset.veilDelayMs = String(veilDelayMs);
    if (this.started && !document.hidden) this.drawFrame(now);
  }

  setState(patch: Partial<AuroraState>): void {
    this.state = { ...this.state, ...patch };
    if (this.started && !this.destroyed && isReducedMotion() && !document.hidden) {
      this.syncTargetsImmediate(true);
      this.drawFrame(performance.now());
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.started = false;

    if (typeof window !== "undefined") {
      window.cancelAnimationFrame(this.raf);
      window.clearInterval(this.stillTimer);
    }
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisibility);
    }
    this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
    this.raf = 0;
    this.stillTimer = 0;

    const gl = this.gl;
    if (gl) {
      if (this.program) gl.deleteProgram(this.program);
      if (this.vs) gl.deleteShader(this.vs);
      if (this.fs) gl.deleteShader(this.fs);
      if (this.vao) gl.deleteVertexArray(this.vao);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
    this.gl = null;
    this.program = null;
    this.vs = null;
    this.fs = null;
    this.vao = null;
    this.loc = null;
  }

  private targetValues() {
    const inCinemaActs = this.state.step !== "blink";
    return {
      act: inCinemaActs ? 1 : 0,
      minimal: inCinemaActs && this.state.minimal ? 1 : 0,
      long: this.state.step === "light" && this.state.demoKind === "long" ? 1 : 0,
      zoom: Math.max(0.5, Math.min(2.0, this.state.zoom)),
      outro: clamp01(this.state.outroFade),
    };
  }

  private syncTargetsImmediate(snap: boolean): void {
    if (!snap) return;
    const target = this.targetValues();
    this.actMix = target.act;
    this.minimalMix = target.minimal;
    this.longMix = target.long;
    this.zoomCur = target.zoom;
    this.outroCur = target.outro;
  }

  private resizeBuffer(): [number, number] {
    const rect = this.canvas.getBoundingClientRect();
    const width = rect.width || this.canvas.clientWidth;
    const height = rect.height || this.canvas.clientHeight;
    const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), 2);
    let scale = Math.min(dpr * AURORA_SCALE, 0.75);
    scale = Math.min(scale, Math.sqrt(MAX_PIXELS / Math.max(1, width * height)));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    return [w, h];
  }

  private drawFrame(now: number): void {
    const gl = this.gl;
    const loc = this.loc;
    if (!gl || !loc || !this.program || gl.isContextLost()) return;

    const reduced = isReducedMotion();
    const dtSec = Math.min(0.1, Math.max(0, (now - this.lastFrameAt) / 1000));
    this.lastFrameAt = now;

    const target = this.targetValues();
    if (reduced) {
      this.syncTargetsImmediate(true);
    } else {
      this.actMix = approach(this.actMix, target.act, dtSec, 5.5);
      this.minimalMix = approach(this.minimalMix, target.minimal, dtSec, 6.5);
      this.longMix = approach(this.longMix, target.long, dtSec, 5.0);
      // Eased over most of a page turn (about 1.5 s) and of the window's outro dissolve (1.3 s).
      this.zoomCur = approach(this.zoomCur, target.zoom, dtSec, 4.5);
      this.outroCur = approach(this.outroCur, target.outro, dtSec, 3.4);
    }

    const [w, h] = this.resizeBuffer();
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    // Not visible yet: only the night (the page's own background) shows.
    if (this.awakenedAt === null) return;

    const elapsedMs = Math.max(0, now - this.startedAt);
    const tSec = reduced ? TIME_OFFSET_SEC : TIME_OFFSET_SEC + elapsedMs / 1000;
    const aw = awakeningParams(now - this.awakenedAt, reduced, this.veilDelayMs);

    const mix = (a: number, b: number, k: number) => a + (b - a) * k;
    const breath = reduced ? 0.5 : 0.5 + 0.5 * Math.sin(tSec);

    const curtainP = aw.curtainP;
    const curtainA = aw.curtainA * (1 - this.actMix);
    const shape = mix(aw.shape, 1, this.actMix);
    const gas = mix(aw.gas, 0.6, this.actMix);
    const skyAuroraA = mix(0.46, 0.16, this.minimalMix);
    const auroraA = mix(aw.auroraA, skyAuroraA, this.actMix);
    const act1Edge = aw.edge + (reduced ? 0 : 0.06 * breath);
    const skyEdge = mix(0.18, 0.04, this.minimalMix);
    const edge = mix(act1Edge, skyEdge, this.actMix);
    const hair = this.minimalMix * 0.62;
    const tide = this.outroCur * 0.42;

    if (this.outroCur >= 0.999) return;
    if (edge <= 0.001 && hair <= 0.001 && curtainA <= 0.001 && auroraA <= 0.001) return;

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.uniform2f(loc.res, w, h);
    gl.uniform1f(loc.t, tSec);
    gl.uniform1f(loc.edge, edge);
    gl.uniform1f(loc.hair, hair);
    gl.uniform1f(loc.sweep, curtainP);
    gl.uniform1f(loc.sweepA, curtainA);
    gl.uniform1f(loc.liquid, auroraA);
    gl.uniform1f(loc.shape, shape);
    gl.uniform1f(loc.gas, gas);
    gl.uniform1f(loc.zoom, this.zoomCur);
    gl.uniform1f(loc.long, this.longMix);
    gl.uniform1f(loc.tide, tide);
    gl.uniform1f(loc.outro, this.outroCur);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
