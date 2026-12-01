// A glowing gradient shape that grows from an origin point until it covers the whole desktop.
//
// Framework-free on purpose: pages (React or not) only create it, feed it a progress value and
// destroy it. Every window renders the same field in desktop coordinates, so the shape is
// continuous across monitors as long as all windows use the same origin, reach and clock.

import type { Rect } from "../lib/api";

export type Rgb = [number, number, number];

export interface GlowMorphOptions {
  /** This window's rectangle in desktop coordinates. */
  rect: Rect;
  /** Where the shape grows from, in desktop coordinates. */
  origin: { x: number; y: number };
  /** Distance from the origin to the farthest desktop corner: progress 1 covers everything. */
  reach: number;
  colors: [Rgb, Rgb, Rgb];
  /** Opacity of the filled area, 0..1. */
  intensity: number;
  /** Render below native resolution: softer look, a fraction of the GPU cost. */
  resolutionScale?: number;
}

export interface GlowMorph {
  /** Draws one frame. `progress` 0 = nothing, 1 = full cover; `timeSec` drives the motion. */
  render(progress: number, timeSec: number): void;
  update(options: Partial<GlowMorphOptions>): void;
  resize(): void;
  /** True once the GPU context is gone (sleep, driver reset): create a new one on a new canvas. */
  isLost(): boolean;
  destroy(): void;
}

const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 uResolution;
uniform vec4 uRect;
uniform vec2 uOrigin;
uniform float uReach;
uniform float uProgress;
uniform float uTime;
uniform float uIntensity;
uniform vec3 uColorA;
uniform vec3 uColorB;
uniform vec3 uColorC;
out vec4 fragColor;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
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
  vec2 uv = gl_FragCoord.xy / uResolution;
  vec2 p = uRect.xy + vec2(uv.x, 1.0 - uv.y) * uRect.zw;   // desktop coordinates, y down
  vec2 d = p - uOrigin;
  float dist = length(d);
  float k = dist / uReach;                                // 0 at the origin, 1 at the far corner

  // An organic edge: noise around the circle that drifts over time. The radius overshoots so
  // that progress 1 covers every corner even where the edge dips inward.
  vec2 dir = d / max(dist, 1e-3);
  float wobble = (fbm(dir * 1.7 + vec2(uTime * 0.25, -uTime * 0.2)) - 0.5) * 0.35;
  float edge = uProgress * 1.45 * (1.0 + wobble);
  float sd = k - edge;                                    // negative inside the shape

  float fill = 1.0 - smoothstep(-0.08, 0.04, sd);
  float rim = exp(-pow(sd / 0.035, 2.0)) * smoothstep(0.0, 0.08, uProgress);

  float flow = fbm(p / uReach * 2.2 + vec2(uTime * 0.06, -uTime * 0.05));
  vec3 col = mix(uColorA, uColorB, smoothstep(0.25, 0.75, flow));
  col = mix(col, uColorC, smoothstep(0.3, 1.0, k / max(edge, 1e-3)) * 0.5);
  col += uColorC * rim * 0.8;

  float alpha = clamp(fill * uIntensity + rim * 0.55, 0.0, 1.0);
  alpha = clamp(alpha + (hash(gl_FragCoord.xy + fract(uTime)) - 0.5) / 255.0, 0.0, 1.0); // dither
  fragColor = vec4(min(col, vec3(1.0)) * alpha, alpha);    // premultiplied
}`;

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(`shader compile failed: ${gl.getShaderInfoLog(shader)}`);
  }
  return shader;
}

/**
 * Returns `null` when WebGL2 is unavailable; callers fall back to a CSS effect. Throws when the
 * shader doesn't compile or link, which is a bug or a broken driver and worth logging.
 */
export function createGlowMorph(canvas: HTMLCanvasElement, initial: GlowMorphOptions): GlowMorph | null {
  const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false });
  if (!gl) return null;

  let options = { resolutionScale: 0.6, ...initial };
  const program = gl.createProgram()!;
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`program link failed: ${gl.getProgramInfoLog(program)}`);
  }

  const vao = gl.createVertexArray();
  const u = (name: string) => gl.getUniformLocation(program, name);
  const loc = {
    resolution: u("uResolution"),
    rect: u("uRect"),
    origin: u("uOrigin"),
    reach: u("uReach"),
    progress: u("uProgress"),
    time: u("uTime"),
    intensity: u("uIntensity"),
    colors: [u("uColorA"), u("uColorB"), u("uColorC")],
  };

  const resize = () => {
    const scale = (window.devicePixelRatio || 1) * (options.resolutionScale ?? 1);
    canvas.width = Math.max(1, Math.round(canvas.clientWidth * scale));
    canvas.height = Math.max(1, Math.round(canvas.clientHeight * scale));
  };
  resize();

  return {
    render(progress, timeSec) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (progress <= 0) return;
      const { rect, origin, reach, colors, intensity } = options;
      gl.useProgram(program);
      gl.bindVertexArray(vao);
      gl.uniform2f(loc.resolution, canvas.width, canvas.height);
      gl.uniform4f(loc.rect, rect.x, rect.y, rect.width, rect.height);
      gl.uniform2f(loc.origin, origin.x, origin.y);
      gl.uniform1f(loc.reach, Math.max(reach, 1));
      gl.uniform1f(loc.progress, progress);
      gl.uniform1f(loc.time, timeSec);
      gl.uniform1f(loc.intensity, intensity);
      colors.forEach((c, i) => gl.uniform3f(loc.colors[i], c[0], c[1], c[2]));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    update(next) {
      options = { ...options, ...next };
    },
    resize,
    isLost: () => gl.isContextLost(),
    destroy() {
      gl.deleteProgram(program);
      gl.deleteVertexArray(vao);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

/** Converts `#rrggbb` to the 0..1 RGB triple the shader takes. */
export function hex(color: string): Rgb {
  const n = parseInt(color.replace("#", ""), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
