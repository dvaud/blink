// The tour's light: one WebGL2 canvas behind all four pages (it never resets between them).
//
// Page 1: a calm, low band of light along the bottom of the window, under the headline and its
// buttons. It is there from the moment the page shows, drifts slowly and never grows: a ceiling
// keeps every bit of it below the button group, so "Skip tour" always sits on the dark.
// Pages 2 to 4: the same light rises into Blink's diagonal S-curve (the app icon's) as a faint sky
// behind the page, dimmer in the minimal style, shifting toward violet and pink while the long
// break plays on page 2. No border, rim or hairline: the tour fills the window edge to edge.

import { TOKENS, rgb } from "../effects/design";
import { clamp01 } from "../effects/timeline";
import type { OnboardingStep } from "./onboardingModel";

export interface AuroraState {
  step: OnboardingStep;
  minimal: boolean;
  demoKind: "nudge" | "short" | "long";
  /** 0..1 fade-out as the window dissolves into the desktop outro. */
  outroFade: number;
}

/** Page 1's light, steady for as long as the page shows. */
export const FIRST_PAGE_LIGHT = {
  /** How strong the band is. */
  strength: 0.62,
  /** Its look: 0 a liquid ribbon, 1 a gas; in between, soft-edged. */
  gas: 0.42,
  /**
   * Nothing of it shows above this height (0 the top of the window, 1 the bottom); it fades in
   * over `ceilingSoft` below. The hero's button group ends at about 0.65 of the window's height.
   */
  ceiling: 0.68,
  ceilingSoft: 0.12,
} as const;

/** Pages 2 to 4: the faint sky. */
export const SKY_LIGHT = {
  strength: 0.46,
  minimalStrength: 0.16,
  gas: 0.6,
} as const;

/** What the shader draws, from the mixes the canvas eases between pages. */
export interface AuroraLevels {
  /** Overall strength, 0..1. */
  strength: number;
  /** 0 the horizontal band along the bottom, 1 the diagonal S-curve. */
  shape: number;
  gas: number;
  /** Nothing above this height (it is far above the window on pages 2 to 4). */
  ceiling: number;
}

/**
 * The light for `act` (0 on page 1, 1 on pages 2 to 4, in between while the page changes) and
 * `minimal` (0..1). Time plays no part in it: the light drifts in the shader but never grows.
 */
export function auroraLevels(act: number, minimal: number): AuroraLevels {
  const a = clamp01(act);
  const sky = SKY_LIGHT.strength + (SKY_LIGHT.minimalStrength - SKY_LIGHT.strength) * clamp01(minimal);
  const mix = (x: number, y: number) => x + (y - x) * a;
  return {
    strength: mix(FIRST_PAGE_LIGHT.strength, sky),
    shape: a,
    gas: mix(FIRST_PAGE_LIGHT.gas, SKY_LIGHT.gas),
    // From just under the buttons to well above the window.
    ceiling: mix(FIRST_PAGE_LIGHT.ceiling, -1),
  };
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
uniform float uLiquid;
uniform float uShape;
uniform float uGas;
uniform float uCeil;
uniform float uCeilSoft;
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
  float t = uT;

  vec3 C = vec3(0.0);
  float A = 0.0;

  // Subtle shift toward violet/pink while previewing Long break in Act II
  vec3 lead = mix(uLead, uBody, uLong * 0.72);
  vec3 body = mix(uBody, uFringe, uLong * 0.72);
  vec3 fringe = mix(uFringe, uLead, uLong * 0.45);

  // The light: a horizontal band along the bottom (uShape 0, page 1) or Blink's diagonal S-curve
  // (uShape 1, pages 2 to 4), more liquid or more gas (uGas).
  if (uLiquid > 0.001) {
    float g = clamp(uGas, 0.0, 1.0);
    float sh = clamp(uShape, 0.0, 1.0);
    float rise = uTide * 0.62;

    vec2 suv = uv;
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

    // Nothing above the ceiling (page 1: below the buttons).
    float underCeil = smoothstep(uCeil, uCeil + uCeilSoft, uv.y);
    ac *= underCeil;
    aa *= underCeil;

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
  liquid: WebGLUniformLocation | null;
  shape: WebGLUniformLocation | null;
  gas: WebGLUniformLocation | null;
  ceil: WebGLUniformLocation | null;
  ceilSoft: WebGLUniformLocation | null;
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
    outroFade: 0,
  };

  // Smoothly interpolated transition channels.
  private actMix = 0;
  private minimalMix = 0;
  private longMix = 0;
  private outroCur = 0;

  private started = false;
  private destroyed = false;
  private startedAt = 0;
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

  private readonly tick = (now: number) => {
    this.raf = 0;
    if (this.destroyed || document.hidden) return;
    this.drawFrame(now);
    if (!isReducedMotion()) {
      this.raf = window.requestAnimationFrame(this.tick);
    }
  };

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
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
      liquid: u("uLiquid"),
      shape: u("uShape"),
      gas: u("uGas"),
      ceil: u("uCeil"),
      ceilSoft: u("uCeilSoft"),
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
      outro: clamp01(this.state.outroFade),
    };
  }

  private syncTargetsImmediate(snap: boolean): void {
    if (!snap) return;
    const target = this.targetValues();
    this.actMix = target.act;
    this.minimalMix = target.minimal;
    this.longMix = target.long;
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
      this.outroCur = approach(this.outroCur, target.outro, dtSec, 14.0);
    }

    const elapsedMs = Math.max(0, now - this.startedAt);
    const tSec = reduced ? TIME_OFFSET_SEC : TIME_OFFSET_SEC + elapsedMs / 1000;
    const levels = auroraLevels(this.actMix, this.minimalMix);
    const tide = this.outroCur * 0.42;

    const [w, h] = this.resizeBuffer();
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (this.outroCur >= 0.999 || levels.strength <= 0.001) return;

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.uniform2f(loc.res, w, h);
    gl.uniform1f(loc.t, tSec);
    gl.uniform1f(loc.liquid, levels.strength);
    gl.uniform1f(loc.shape, levels.shape);
    gl.uniform1f(loc.gas, levels.gas);
    gl.uniform1f(loc.ceil, levels.ceiling);
    gl.uniform1f(loc.ceilSoft, FIRST_PAGE_LIGHT.ceilingSoft);
    gl.uniform1f(loc.long, this.longMix);
    gl.uniform1f(loc.tide, tide);
    gl.uniform1f(loc.outro, this.outroCur);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
