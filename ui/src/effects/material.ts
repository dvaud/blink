// The one material every reminder is drawn with: light that comes down from the top edge like an
// eyelid (and, in a blink, up from the bottom edge like the lower one). The reminders differ only in the inputs they feed it (MaterialInputs). The shader is
// the one in design/reminders.html, where the look was agreed on.
//
// Framework-free on purpose: pages only create it, feed it inputs and a time, and destroy it.
// Each window draws its own monitor; windows stay in step because their inputs and time come
// from shared timestamps.

import { LID, MINI, ORB, ROLES, TOKENS, rgb, type Roles } from "./design";

/** What the material draws. Every input is 0 when off; all but the two lids run from 0 to 1. */
export interface MaterialInputs {
  /** Light on all four screen edges: the nudge, and the last seconds of the warning. */
  edge: number;
  /** How far the light has come down from the top, in screen heights (see `LID`). */
  lid: number;
  /** How far the lower lid has come up from the bottom, in screen heights: only in a blink. */
  lower: number;
  /** Turns the lid from translucent light into the night sky of a break. */
  deep: number;
  /** Light at the top edge, behind the warning pill. */
  leak: number;
  /** The long break's drifting blooms and breathing ring. */
  bloom: number;
  /** How full the breath is: the ring swells with it, and so does the hairline. */
  breath: number;
  /** The brightening beat before a break lifts. */
  lift: number;
  /** The edge light reduced to a hairline on all four edges: the minimal reminders. */
  hair: number;
  /** How far the hairline's lids are closed (see `MINI`): the minimal nudge. */
  squint: number;
  /** How much of the hairline has run out, from the bottom centre round to the top centre: the minimal eye break. */
  spent: number;
}

export const OFF: MaterialInputs = { edge: 0, lid: 0, lower: 0, deep: 0, leak: 0, bloom: 0, breath: 0, lift: 0, hair: 0, squint: 0, spent: 0 };

export interface Material {
  /** Draws one frame; `timeSec` drives the drift of the light. Clears the canvas when all inputs are 0. */
  render(inputs: MaterialInputs, timeSec: number): void;
  /** Which light plays which role from the next frame on. */
  setRoles(roles: Roles): void;
  /** Fits the drawing buffer to the canvas. Clears it when the size changed. */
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
uniform vec2 uRes;
uniform float uT, uEdge, uLid, uLower, uDeep, uLeak, uBloom, uBreath, uLift, uHair, uSquint, uSpent, uArch;
uniform vec2 uMini;
uniform vec3 uLead, uBody, uFringe, uNight, uOrb;
out vec4 o;
float hash(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float noise(vec2 p){ vec2 i=floor(p), f=fract(p); vec2 u=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1.,0.)),u.x), mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),u.x), u.y); }
float fbm(vec2 p){ float v=0., a=.5; for(int i=0;i<4;i++){ v+=a*noise(p); p=p*2.03+vec2(17.1,9.2); a*=.5; } return v; }
float fall(float a, float b, float x){ return 1.-smoothstep(a,b,x); }    // 1 below a, 0 above b (a < b)
float angle(vec2 v){ return dot(v,v)>1e-8 ? atan(v.y,v.x) : 0.; }
void main(){
  vec2 uv=gl_FragCoord.xy/uRes; uv.y=1.-uv.y; float asp=uRes.x/uRes.y; vec2 p=vec2(uv.x*asp,uv.y); float t=uT;
  vec3 C=vec3(0.); float A=0.;                       // premultiplied colour and alpha, built back to front

  // Distance to the top, the nearer side and the bottom edge. A frame that is only the hairline draws nothing
  // away from them, and may play for minutes over a film or a game: it ends here for the rest of the screen.
  vec2 hs=vec2(asp*.5,.5), q=(uv-.5)*vec2(asp,1.);
  float dT=q.y+hs.y, dS=hs.x-abs(q.x), dB=hs.y-q.y;
  if(uEdge<=0.&&uLid<=0.&&uLower<=0.&&uLeak<=0.&&uBloom<=0.&&min(dT,min(dS,dB))>.11){ o=vec4(0.); return; }

  // The light itself: vertical rays and slow ribbons. Every layer below is lit by this one field.
  float wave=fbm(vec2(p.x*1.4+t*.10,t*.13));
  float rays=smoothstep(.22,.82,fbm(vec2(p.x*8.+fbm(vec2(p.x*1.2,t*.06))*3.,uv.y*.7-t*.10)));
  float rib=pow(.5+.5*sin((uv.y+(fbm(vec2(p.x*.8+t*.04,3.1))-.5)*.55)*8.-t*.33),3.);
  vec3 night=uNight*mix(.45,1.15,uv.y);
  vec3 tint=mix(uLead,uBody,smoothstep(0.,1.,uv.y*.9+(wave-.5)*.5));   // one colour rule: the leading light at the top

  // Distance to the nearest screen edge. The rim follows a tightly rounded corner; the glow a softer one.
  float eRim=abs(-.022*log(exp(-dT/.022)+exp(-dS/.022)+exp(-dB/.022)));
  float e=max(0.,-.06*log(exp(-dT/.06)+exp(-dS/.06)+exp(-dB/.06)));
  float shallow=fall(uArch*1.2,uArch*3.5,uLid);                      // 1 while the lid is only a blink, 0 once it is a curtain

  // Edge light: a crisp rim on all four edges with a soft glow behind it, on a faint night backing so it
  // reads over white windows.
  if(uEdge>0.){
    float rim=exp(-eRim/.006);
    float glow=(exp(-e/.032)*.46+exp(-e/.10)*.14)*(.72+.45*rays);
    vec3 ec=tint;
    ec=mix(ec,vec3(1.),rim*.35);
    float ba=clamp(uEdge*.24*exp(-e/.07),0.,1.); C=night*ba; A=ba;
    float ea=clamp(uEdge*(rim*.9+glow),0.,1.); C=ec*ea+C*(1.-ea); A=ea+A*(1.-ea);
  }

  // Hairline: the edge light reduced to its rim, a few pixels wide on all four edges, on the same backing.
  // The minimal reminders are drawn with it, and each does one thing to it. uSquint: its top and bottom lines
  // are the lids, bowing towards each other (uMini: how far), with a faint light between line and screen edge.
  // uSpent: it is the line of light, running out from the bottom centre round both sides to the top centre.
  // uBreath: it is the ring, a little wider and softer at a full breath.
  if(uHair>0.){
    vec2 n=abs(uv-.5)*2.; float bow=1.-n.x*n.x;                          // most in the middle, nothing at the corners
    float hT=dT-uSquint*uMini.x*bow, hB=dB-uSquint*uMini.y*bow;
    float eH=abs(-.007*log(exp(-hT/.007)+exp(-dS/.007)+exp(-hB/.007)));     // a tighter corner than the rim's
    float lids=max(fall(-.005,0.,hT),fall(-.005,0.,hB));                // 1 between a lid's line and the screen edge
    // how far round the frame this point is, from the top centre to the bottom centre (asp+1 in all)
    float along=dT<=min(dS,dB) ? abs(q.x) : (dS<=dB ? hs.x+dT : hs.x+1.+dS);
    float end=(1.-uSpent)*(asp+1.06);
    float left=fall(end-.06,end,along);                                // what has not run out yet, with a soft end
    float rim=exp(-eH/(.0028+.0012*uBreath));
    float glow=exp(-eH/(.008+.009*uBreath))*(.26+.12*uBreath);
    vec3 hc=mix(tint,vec3(1.),rim*.30);
    float ba=clamp(uHair*left*(.28*exp(-eH/.011)+.20*lids),0.,1.); C=night*ba+C*(1.-ba); A=ba+A*(1.-ba);
    float ha=clamp(uHair*left*(rim*.95+glow+.26*lids),0.,1.); C=hc*ha+C*(1.-ha); A=ha+A*(1.-ha);
  }

  // The lid: light coming down from the top edge. Shallow, it is arched like an eyelid and translucent;
  // deep, it is the curtain that closes the screen, and uDeep turns what is behind it into night sky.
  if(uLid>0.){
    vec2 n=abs(uv-.5)*2.;
    float edge=uLid*(1.+shallow*.55*(n.x*n.x-.35))+(wave-.5)*min(.34,uLid*.5);
    float feather=clamp(uLid*.9,.04,.30);
    float inside=fall(edge-feather,edge,uv.y);
    float fr=exp(-pow((uv.y-edge+feather*.55)/(feather*.34),2.));          // the bright fringe along the lid's edge
    vec3 col=mix(tint,uFringe,clamp(fr*.75+rib*.22,0.,1.));
    col+=uLead*rays*.16;
    float quiet=1.-.22*shallow;                                       // a blink's lid is fainter than a closing one
    float a=clamp((inside*.40*(.75+.41*rays+.34*rib)+fr*.28)*quiet,0.,1.);
    float ba=inside*.30*quiet;
    vec3 Ct=col*a+night*ba*(1.-a); float At=a+ba*(1.-a);                  // translucent: a blink
    float ad=max(inside,fr*.6);                                       // deep: a break
    vec3 dc=night+col*fall(.02,.72,uv.y)*(rays*.55+rib*.45)*.60+uFringe*fr*.45;
    vec3 Cl=mix(Ct,dc*ad,uDeep); float Al=mix(At,ad,uDeep);
    C=Cl+C*(1.-Al); A=Al+A*(1.-Al);
  }

  // The lower lid: in a blink, the same light rises a little from the bottom edge to meet the lid, arched
  // the other way, so the two leave an eye-shaped opening. Always translucent.
  if(uLower>0.){
    vec2 n=abs(uv-.5)*2.; float y=1.-uv.y;
    float edge=uLower*(1.+.55*(n.x*n.x-.35))+(wave-.5)*min(.34,uLower*.5);
    float feather=clamp(uLower*.9,.04,.30);
    float inside=fall(edge-feather,edge,y);
    float fr=exp(-pow((y-edge+feather*.55)/(feather*.34),2.));
    vec3 col=mix(tint,uFringe,clamp(fr*.75+rib*.22,0.,1.));
    col+=uBody*rays*.16;
    float a=clamp((inside*.40*(.75+.41*rays+.34*rib)+fr*.28)*.78,0.,1.);   // as faint as the upper lid in a blink
    float ba=inside*.30*.78;
    C=col*a+night*ba*(1.-a)+C*(1.-(a+ba*(1.-a))); A=a+ba*(1.-a)+A*(1.-(a+ba*(1.-a)));
  }

  // Warning: light leaking from behind the pill along the top edge, growing as the countdown runs,
  // on the same night backing as the edge light.
  if(uLeak>0.){
    float shape=uLeak*fall(0.,.12+.50*uLeak,abs(uv.x-.5))*exp(-uv.y/(.03+.10*uLeak));
    float ba=clamp(shape*.45,0.,1.); C=night*ba+C*(1.-ba); A=ba+A*(1.-ba);
    float la=clamp(shape*(.55+.65*rays)*.9,0.,1.);
    vec3 lc=mix(uLead,uFringe,smoothstep(0.,.55,abs(uv.x-.5)*2.));
    C=lc*la+C*(1.-la); A=la+A*(1.-la);
  }

  // Long break: slow blooms of the same light, and a ring round the text that swells and settles at breathing
  // pace. It is the nudge's edge light bent into a circle: a crisp rim with a soft glow behind it.
  // uOrb is the ring's centre height, resting radius and swell.
  if(uBloom>0.){
    float unit=min(1.,asp/1.6);
    vec3 add=vec3(0.);
    for(int i=0;i<5;i++){
      float fi=float(i);
      vec2 c=vec2((.14+.72*fract(fi*.381+.17))*asp,.42+.42*hash(vec2(fi,9.3)));
      c+=.06*vec2(sin(t*.21+fi*1.7),cos(t*.17+fi*2.3));
      float r=.20+.10*hash(vec2(fi,1.7));
      vec3 bc=i%3==0?uLead:(i%3==1?uBody:uFringe);
      add+=bc*exp(-dot(p-c,p-c)/(r*r))*.24*(.75+.4*rays)*clamp(asp/1.6,.45,1.);   // dimmer where a narrow screen crowds them
    }
    vec2 od=p-vec2(asp*.5,uOrb.x); float d=length(od)/unit, R=uOrb.y+uOrb.z*uBreath;
    vec3 oc=mix(uLead,uBody,smoothstep(-1.,1.,od.y/(R*unit)));          // the ring follows the same rule
    oc=mix(oc,uFringe,.30*(.5+.5*sin(angle(od)*2.-t*.2+1.)));
    float dr=abs(d-R);
    add+=mix(oc,vec3(1.),exp(-dr/.004)*.35)*(exp(-dr/.004)*.55+exp(-dr/.022)*.30+exp(-max(d-R,0.)/.07)*(.10+.08*uBreath));
    C*=1.-.30*uBloom*fall(R-.06,R,d);                  // a darker centre, so the text stays readable
    C+=add*uBloom*A;
  }

  C*=1.+.22*uLift;                                     // the brightening beat before a break lifts
  C+=(hash(gl_FragCoord.xy+fract(t))-.5)/255.*A;       // dither against banding
  A=clamp(A,0.,1.);
  o=vec4(clamp(C,vec3(0.),vec3(A)),A);
}`;

/**
 * Drawing-buffer pixels per CSS pixel, times the display's own: the light is soft, so a screen
 * of it is drawn below native resolution.
 */
export const RESOLUTION = 0.7;
/** The most pixels drawn per frame, so a large screen doesn't overload a weak GPU. */
const MAX_PIXELS = 2_600_000;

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
 * `resolution`: see `RESOLUTION`; a small picture of a screen (the onboarding's preview) needs
 * every pixel, or its rim and hairline blur.
 */
export function createMaterial(canvas: HTMLCanvasElement, roles: Roles = ROLES.short, resolution = RESOLUTION): Material | null {
  const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false });
  if (!gl) return null;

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
    resolution: u("uRes"),
    time: u("uT"),
    lead: u("uLead"),
    body: u("uBody"),
    fringe: u("uFringe"),
    inputs: {
      edge: u("uEdge"),
      lid: u("uLid"),
      lower: u("uLower"),
      deep: u("uDeep"),
      leak: u("uLeak"),
      bloom: u("uBloom"),
      breath: u("uBreath"),
      lift: u("uLift"),
      hair: u("uHair"),
      squint: u("uSquint"),
      spent: u("uSpent"),
    } satisfies Record<keyof MaterialInputs, WebGLUniformLocation | null>,
  };
  gl.useProgram(program);
  gl.uniform3fv(u("uNight"), rgb(TOKENS.night));
  gl.uniform3f(u("uOrb"), ORB.cy, ORB.r, ORB.swell);
  gl.uniform1f(u("uArch"), LID.arch);
  gl.uniform2f(u("uMini"), MINI.lid, MINI.lower);

  const setRoles = (next: Roles) => {
    gl.useProgram(program);
    gl.uniform3fv(loc.lead, rgb(TOKENS[next.lead]));
    gl.uniform3fv(loc.body, rgb(TOKENS[next.body]));
    gl.uniform3fv(loc.fringe, rgb(TOKENS[next.fringe]));
  };
  setRoles(roles);

  const resize = () => {
    const { clientWidth: width, clientHeight: height } = canvas;
    let scale = Math.min(Math.max(window.devicePixelRatio || 1, 1), 2) * resolution;
    scale = Math.min(scale, Math.sqrt(MAX_PIXELS / Math.max(1, width * height)));
    const next = [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
    // Setting the size allocates a new buffer, even when it is the same size: only when it changed.
    if (canvas.width !== next[0] || canvas.height !== next[1]) [canvas.width, canvas.height] = next;
  };
  resize();

  return {
    render(inputs, timeSec) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (Object.values(inputs).every((value) => value <= 0)) return;
      gl.useProgram(program);
      gl.bindVertexArray(vao);
      gl.uniform2f(loc.resolution, canvas.width, canvas.height);
      gl.uniform1f(loc.time, timeSec);
      for (const name of Object.keys(loc.inputs) as (keyof MaterialInputs)[]) {
        gl.uniform1f(loc.inputs[name], inputs[name]);
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    setRoles,
    resize,
    isLost: () => gl.isContextLost(),
    destroy() {
      gl.deleteProgram(program);
      gl.deleteVertexArray(vao);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
