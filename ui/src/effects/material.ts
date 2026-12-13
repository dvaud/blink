// The one material every reminder is drawn with: light that comes down from the top edge like an
// eyelid (and, in a blink, up from the bottom edge like the lower one). The reminders differ only in the inputs they feed it (MaterialInputs). The shader is
// the one in design/reminders.html, where the look was agreed on.
//
// Framework-free on purpose: pages only create it, feed it inputs and a time, and destroy it.
// Each window draws its own monitor; windows stay in step because their inputs and time come
// from shared timestamps.

import { COLUMN, LID, MINI, ROLES, SILK, TOKENS, rgb, type Roles } from "./design";

/** What the material draws. Every input is 0 when off; all but the two lids, `age` and `sway` run from 0 to 1. */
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
  /**
   * The long break's cloth: behind a closed lid there is no curtain of light but an aurora that
   * turns into silk, and it arrives by itself (see `SILK`). `age` is where in that it is.
   */
  silk: number;
  /** Seconds since the long break started. */
  age: number;
  /**
   * How much of the aurora's light is there before it glows up by itself (0..1): what a warning's
   * countdown showed of it. Each curtain glows up from this instead of from nothing.
   */
  pre: number;
  /**
   * Seconds added to `age` for what moves by itself in the cloth (the curtains' sway); negative
   * before the break is due. The warning's window and the break's draw the same curtains in the
   * same places by counting from one moment.
   */
  sway: number;
  /** How full the breath is: the silk's folds move with it, and the hairline swells. */
  breath: number;
  /** The brightening beat before a break lifts. */
  lift: number;
  /** How far a break's dark surface (night sky or silk cloth) has released (0..1). */
  clear: number;
  /** How far a break's aurora light has shimmered and dissolved (0..1). */
  dissipate: number;
  /** The edge light reduced to a hairline on all four edges: the minimal reminders. */
  hair: number;
  /** How far the hairline's lids are closed (see `MINI`): the minimal nudge. */
  squint: number;
  /** How much of the hairline has run out, from the bottom centre round to the top centre: the minimal eye break. */
  spent: number;
}

export const OFF: MaterialInputs = { edge: 0, lid: 0, lower: 0, deep: 0, leak: 0, silk: 0, age: 0, pre: 0, sway: 0, breath: 0, lift: 0, clear: 0, dissipate: 0, hair: 0, squint: 0, spent: 0 };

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
uniform float uT, uEdge, uLid, uLower, uDeep, uLeak, uSilk, uAge, uPre, uSway, uBreath, uLift, uClear, uDissipate, uHair, uSquint, uSpent, uArch, uColumn;
uniform vec2 uMini;
uniform vec4 uPace;
uniform vec3 uLead, uBody, uFringe, uNight;
out vec4 o;
float hash(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float noise(vec2 p){ vec2 i=floor(p), f=fract(p); vec2 u=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1.,0.)),u.x), mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),u.x), u.y); }
float fbm(vec2 p){ float v=0., a=.5; for(int i=0;i<4;i++){ v+=a*noise(p); p=p*2.03+vec2(17.1,9.2); a*=.5; } return v; }
float fall(float a, float b, float x){ return 1.-smoothstep(a,b,x); }    // 1 below a, 0 above b (a < b)
float seg(float x, float a, float b){ return clamp((x-a)/(b-a),0.,1.); }
void main(){
  vec2 uv=gl_FragCoord.xy/uRes; uv.y=1.-uv.y; float asp=uRes.x/uRes.y; vec2 p=vec2(uv.x*asp,uv.y); float t=uT;
  vec3 C=vec3(0.); float A=0.;                       // premultiplied colour and alpha, built back to front

  // Distance to the top, the nearer side and the bottom edge. A frame that is only the hairline draws nothing
  // away from them, and may play for minutes over a film or a game: it ends here for the rest of the screen.
  vec2 hs=vec2(asp*.5,.5), q=(uv-.5)*vec2(asp,1.);
  float dT=q.y+hs.y, dS=hs.x-abs(q.x), dB=hs.y-q.y;
  if(uEdge<=0.&&uLid<=0.&&uLower<=0.&&uLeak<=0.&&min(dT,min(dS,dB))>.11){ o=vec4(0.); return; }

  // The light itself: vertical rays and slow ribbons. Computed only for the layers that actually
  // read them — settled long-break silk (uSilk > 0, m >= 1, not exiting) needs none of these
  // expensive 4-octave fbm calls, and the eye-break outro computes its own warped rays/ribbons.
  bool exiting=uClear>0.||uDissipate>0.;
  bool silkSettled=uSilk>0.&&!exiting&&uAge>=max(1.3*uPace.x+3.1*uPace.y,3.6*uPace.x);
  bool needWave=uEdge>0.||uHair>0.||uLower>0.||(uLid>0.&&uSilk<=0.);
  bool needRays=uEdge>0.||uLower>0.||uLeak>0.||(uLid>0.&&uSilk<=0.&&!exiting)||(uSilk>0.&&!silkSettled);
  bool needRib=uLower>0.||(uLid>0.&&uSilk<=0.&&!exiting);
  float wave=needWave ? fbm(vec2(p.x*1.4+t*.10,t*.13)) : 0.;
  float rays=needRays ? smoothstep(.22,.82,fbm(vec2(p.x*8.+fbm(vec2(p.x*1.2,t*.06))*3.,uv.y*.7-t*.10))) : 0.;
  float rib=needRib ? pow(.5+.5*sin((uv.y+(fbm(vec2(p.x*.8+t*.04,3.1))-.5)*.55)*8.-t*.33),3.) : 0.;
  vec3 night=uNight*mix(.45,1.15,uv.y);
  vec3 tint=needWave ? mix(uLead,uBody,smoothstep(0.,1.,uv.y*.9+(wave-.5)*.5)) : vec3(0.);   // one colour rule: the leading light at the top

  // Edge light: a crisp rim on all four edges with a soft glow behind it, on a faint night backing so it
  // reads over white windows.
  if(uEdge>0.){
    // Distance to the nearest screen edge. The rim follows a tightly rounded corner; the glow a softer one.
    float eRim=abs(-.022*log(exp(-dT/.022)+exp(-dS/.022)+exp(-dB/.022)));
    float e=max(0.,-.06*log(exp(-dT/.06)+exp(-dS/.06)+exp(-dB/.06)));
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

  // The long break's cloth. It needs no lid to bring it: the lid is closed from its first frame, and this
  // sets what is behind it. An aurora comes up over the desktop, and its curtains turn into the folds of a
  // sheet of silk: nothing fades out and nothing fades in, every curtain is a fold from the start.
  // sc: the picture where the cloth has come. cover: how much of the desktop it has taken, per pixel.
  // extra: its light, drawn over the desktop too where the cloth has not come yet. shade: how much the
  // desktop dims under it. uPace: SILK's fade, turn and drift, and how often the glints come back.
  vec3 sc=vec3(0.), extra=vec3(0.); float cover=1., shade=0.;
  if(uSilk>0.){
    float F=uPace.x, G=uPace.y, a=uAge, E=1.3*F+2.7*G;                  // E: when the lights have become the folds
    float am=(a+uSway)*uPace.z, tm=t*uPace.z;                           // the clocks of what moves by itself
    float m=silkSettled ? 1. : smoothstep(1.3*F,E,a);                   // how far the lights have turned into folds
    float air=silkSettled ? 0. : 1.-smoothstep(0.,E+.4*G,a);            // how far above the screen it all still is
    float airOut=exiting ? smoothstep(0.,1.,uClear)*.42 : 0.;
    float airEff=max(air,airOut);
    float lift=airEff>0. ? airEff*.28*(.6*sin(q.x*2.1+q.y*1.3-am*.9)+.4*sin(q.x*1.2-q.y*2.4+am*.7+1.7)) : 0.;   // the air still under it: wide, slow billows
    vec2 s=airEff>0. ? q*(1.-.10*air-.08*airOut)+vec2(.05*air+.04*airOut,-.035*air-.03*airOut) : q;
    if(exiting){ s*=1.-.06*smoothstep(0.,1.,uClear); }
    float y=s.y+.5;          // in the air it is nearer: a little larger, and not yet in its place
    float n=noise(s*.9+vec2(tm*.020,-tm*.014));                         // two slow, smooth warps: the cloth's lie
    float mm=noise(s*1.6+vec2(-tm*.016,tm*.011)+n*1.4+5.2);
    float k=noise(s*vec2(.7,2.3)+vec2(3.,tm*.012)+mm);
    float phS=(s.x*.75+s.y)*9.5+n*7.+mm*4.5+tm*.10+uBreath*1.1;         // where on a fold of the silk this point is; the breath moves the folds along
    float ph=silkSettled ? phS : mix((s.x*.35+s.y)*13.+5.75+1.3*sin(s.x*1.9+am*.25)+.55*sin(s.x*4.7-am*.40+1.),phS,m)+lift*5.;
    float w=(ph-1.5708)/6.2832, band=floor(w+.5), x=w-band;             // which band, and where across it: 0 on its crest, growing downwards
    float fold=.5+.5*sin(ph), fold2=.5+.5*sin((s.x*1.2-s.y*.35)*4.2+mm*6.+k*3.-tm*.06-lift*2.);   // and a second, broader set across the first
    // The glints: a small light runs along a fold's crest and leaves a thread of light behind it, which fades.
    // The first runs as the folds settle; then all the folds get one again every uPace.w seconds, each a
    // moment apart.
    float u=dot(s,vec2(.8,-.6));                                        // the way the folds run
    float since=a-(E-G+hash(vec2(band,3.))*.7*G);
    float T=-1.2+.40*mod(max(since,0.),uPace.w), gone=T-u;              // where the light is, and how far it has passed this point
    float tip=exp(-pow(gone/.11,2.))*step(0.,since);
    float trail=smoothstep(0.,.12,gone)*exp(-max(gone,0.)/.8)*step(0.,since);   // the thread behind it fades in about two seconds
    float spec=pow(fold,28.)*(.35+.65*fold2)*m*(.40+.60*trail)+pow(fold,40.)*tip*m*.93;   // the thread of light on a fold's crest
    vec3 base=mix(uLead,uBody,smoothstep(.2,.8,mm*.55+y*.5+.02));       // the silk's colour
    base=mix(base,uFringe,smoothstep(.55,.9,k)*.6);
    float valley=1.-.40*pow(1.-fold,3.)*m;                              // the shade in a fold's valley
    vec3 dark=uNight*mix(.45,1.15,clamp(y,0.,1.))*.55*valley;
    float d=length(vec2(q.x,uv.y-uColumn))/min(1.,asp/1.6);             // from the middle of the text column
    if(exiting){
      // The long break's outro ("aurora exhale", in place): the dark silk exhales softly from the
      // centre outward while each fold's sheen blooms upward in its own phase field into vertical
      // aurora rays that shimmer and dissolve. Scaled by arrival progress for early skip/snooze.
      float rad=length(vec2(q.x*.78,q.y*1.05));
      float warpField=rad*.68+fold*.20+mm*.12;
      float arriveBody=smoothstep(.9*F,3.6*F,a);
      float arriveLight=max(uPre,smoothstep(0.,1.3*F,a));
      float aBody=(1.-smoothstep(warpField*.52-.12,warpField*.52+.36,uClear))*arriveBody;
      float lightGo=clamp((uDissipate-warpField*.42)/.58,0.,1.);
      float lEnv=sin(3.14159*lightGo);
      float lHere=1.-smoothstep(.46,1.,lightGo);
      float bloom=smoothstep(.04,.52,lightGo);
      float rise=.08*uDissipate;
      vec3 aurGlow=vec3(0.);
      for(int j=0;j<2;j++){
        if(j==1&&bloom<=.001) break;
        float bj=band+float(j), xj=x-float(j)+rise*bloom, up=max(-xj,0.);
        float r1=noise(vec2(s.x*6.+bj*17.,am*.10+bj));
        float r2=noise(vec2(s.x*26.+bj*31.+r1*3.,am*.16+bj-t*.35));
        float H=mix(.197,.24+.50*r1,bloom);
        float lowerW=mix(.197,.085,bloom);
        float pj=xj>0.?exp(-pow(xj/lowerW,mix(2.,1.35,bloom))):exp(-pow(up/H,mix(2.,1.3,bloom)));
        pj*=1.-smoothstep(1.,1.45,up);
        float streak=mix(1.,.46+.95*r2,smoothstep(.02,.28,up)*bloom);
        float shWave=.5+.5*sin(up*16.+t*6.4+r1*4.5+bj*2.3);
        float shimmer=mix(1.,.62+1.15*pow(shWave,1.7),lEnv*bloom);
        vec3 ca=mix(uFringe,uLead,smoothstep(.02,.26,up));
        ca=mix(ca,uBody,smoothstep(.28,.68,up));
        float core=exp(-abs(xj)/.055)*bloom*.16;
        ca=mix(ca,vec3(1.),core*.55);
        float sh=j==0?mix(pow(fold,2.6),pj,smoothstep(0.,.65,bloom)):pj*smoothstep(.12,.65,bloom);
        vec3 col=mix(base,ca,bloom*.78);
        float tex=mix((.86+.16*uBreath)*.50,(.68+.38*rays)*streak*.80*(1.+core),bloom);
        float crossMod=mix(.5+.5*fold2,.72+.28*fold2,bloom);
        aurGlow+=col*sh*crossMod*tex*shimmer;
      }
      float ring=exp(-pow((uClear*1.12-warpField*.62)/.20,2.))*sin(3.14159*uClear);
      vec3 outLight=(aurGlow*(1.+.38*ring)*lHere+base*.08*(.86+.16*uBreath)*aBody+mix(base,vec3(1.),.65)*spec*.30*aBody)*mix(valley,1.,smoothstep(0.,.65,uClear))*arriveLight;
      float lum=max(outLight.r,max(outLight.g,outLight.b));
      float aN=max(aBody,clamp(lum*.98,0.,.40)*(1.-.42*uDissipate));
      float calm=1.-.34*fall(.16,.42,d)*seg(a,2.2*F,3.5*F)*(1.-smoothstep(0.,.35,uClear));
      sc=dark*calm;
      cover=aN;
      extra=outLight*calm;
      shade=.25*smoothstep(.3*F,2.2*F,a)*(1.-smoothstep(0.,.55,uClear));
    } else if(silkSettled){
      // Fast path for settled silk (the 5-minute steady state): m == 1, air == 0, cover == 1.
      // Algebraically identical to the general branch below, skipping all curtain ray/noise work.
      vec3 glow=base*pow(fold,2.6)*(.5+.5*fold2)*(.86+.16*uBreath)*.50;
      vec3 light=(glow+base*.08*(.86+.16*uBreath)+mix(base,vec3(1.),.65)*spec*.30)*valley;
      float calm=1.-.34*fall(.16,.42,d);
      sc=(dark+light)*calm;
      cover=1.;
      extra=vec3(0.);
      shade=0.;
    } else {
      // The curtains. Each has a bright lower edge, and rays standing on it: fine upright streaks, each reaching
      // its own height, the fringe light at the foot, the leading light above, the body light at the tips. A
      // curtain is taller than the gap to the next, so the one below shows through this one's foot: two are
      // drawn here, this band's and the one below's. Turning into silk, the rays shorten into the band, the
      // streaks smooth out, and what is left is the fold's sheen.
      vec3 glow=vec3(0.); float claim=0.;
      for(int j=0;j<2;j++){
        if(j==1&&m>=1.) break;                                             // at rest a fold is only its own
        float bj=band+float(j), xj=x-float(j)-.10*(1.-m), up=max(-xj,0.);  // across this curtain: 0 on its lower edge, up above it
        float r1=noise(vec2(s.x*6.+bj*17.,am*.10+bj));                     // how high the curtain reaches here
        float r2=noise(vec2(s.x*27.+bj*31.+r1*3.,am*.16+bj));              // its fine streaks
        float H=mix(.20+.52*r1,.197,m);
        float pj=xj>0.?exp(-pow(xj/mix(.014,.197,m),mix(1.,2.,m))):exp(-pow(up/H,mix(1.25,2.,m)));
        pj*=1.-smoothstep(1.,1.45,up);
        float core=exp(-abs(xj)/.022)*(1.-m);                              // the edge itself, the brightest thing in it
        float streak=mix(1.,.48+.95*r2,smoothstep(.02,.30,up));            // the foot is one line of light; the streaks show above it
        float herej=mix((uPre+(1.-uPre)*smoothstep(0.,1.3*F,a-hash(vec2(bj,3.))*.9*F))*(.55+.45*noise(vec2(s.x*1.4+bj*7.,am*.22))),1.,m);   // each glows up in its own time, unevenly along its length, from what the warning already showed of it
        vec3 ca=mix(uFringe,uLead,smoothstep(.03,.24,up)); ca=mix(ca,uBody,smoothstep(.26,.66,up));
        ca=mix(ca,vec3(1.),.30*core);
        float sh=j==0?mix(pj,pow(fold,2.6),smoothstep(.7,1.,m)):pj;        // this band's light ends as the fold's sheen
        float tex=mix((.72+.42*rays)*streak*1.35*(1.+.5*core),(.86+.16*uBreath)*.50,m);
        glow+=mix(ca,base,m)*sh*mix(.9,.5+.5*fold2,m)*tex*herej;
        claim+=pj*herej;
      }
      vec3 light=(glow+base*.08*(.86+.16*uBreath)*m+mix(base,vec3(1.),.65)*spec*.30)*valley*(1.+.6*lift);
      float body=smoothstep(.9*F,3.6*F,a);
      cover=clamp(max(body+(fold-.6)*.6*sin(3.14159*body),.34*min(claim*1.4,1.)*(1.-m)),0.,1.);   // a faint night behind the light, then the cloth, thin between its folds
      float calm=1.-.34*fall(.16,.42,d)*seg(a,2.2*F,3.5*F);               // a little darker there, so the count stays readable
      sc=(dark+light)*calm;
      extra=light*calm*(1.-cover);                                        // the light is whole from the start, wherever the cloth has not come yet
      shade=.25*smoothstep(.3*F,2.2*F,a);                                 // the desktop dims under it as it comes
    }
  }

  // The lid: light coming down from the top edge. Shallow, it is arched like an eyelid and translucent;
  // deep, it is the curtain that closes the screen, and uDeep turns what is behind it into night sky.
  if(uLid>0.){
    if(silkSettled&&uDeep>=1.&&uLid>=1.4){
      C=sc; A=1.;
    } else {
    float shallow=fall(uArch*1.2,uArch*3.5,uLid);                      // 1 while the lid is only a blink, 0 once it is a curtain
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
    if(uSilk<=0.&&(uClear>0.||uDissipate>0.)){
      // The eye break's outro ("organic shimmer"): the open night releases gently from the bottom up,
      // while the aurora's own warped rays shimmer with two upward waves and dissolve into finer
      // filaments, catching violet and pink on the crests. Backing stays only behind actual light.
      float rise=.10*uDissipate;
      vec2 lp=vec2(p.x,uv.y+rise);
      float warp=fbm(vec2(lp.x*1.2,t*.06));
      float rz=smoothstep(.22,.82,fbm(vec2(lp.x*8.+warp*3.,lp.y*.7-t*.10)));
      float rb=pow(.5+.5*sin((lp.y+(fbm(vec2(lp.x*.8+t*.04,3.1))-.5)*.55)*8.-t*.33),3.);
      float fine=smoothstep(.28,.80,fbm(vec2(lp.x*16.+warp*4.8,lp.y*1.05-t*.16)));
      float lateral=fbm(vec2(lp.x*2.8+warp*1.1,4.3));
      float field=rz*.52+lateral*.33+fine*.15;
      float order=clamp(field*.78+(1.-uv.y)*.22,0.,1.);
      float go=clamp((uDissipate-order*.48)/.52,0.,1.);
      float env=sin(3.14159*go);
      float w1=.5+.5*sin(uv.y*10.+t*5.4+warp*4.5+lateral*6.);
      float w2=.5+.5*sin(uv.y*16.+t*8.4-warp*3.2+fine*3.5);
      float shimmer=pow(w1*.58+w2*.42,1.8);
      float reach=fall(.02,mix(.72,.48,uDissipate),lp.y);
      float tex=mix(rz*.55+rb*.45,(rz*.48+fine*.52)*(.82+.42*rb),smoothstep(0.,.6,go));
      float here=1.-smoothstep(.48,1.,go);
      float shine=mix(1.,.50+1.95*shimmer,env);
      vec3 lc=mix(tint,uFringe,rb*.22)+uLead*rz*.16;
      vec3 shift=mix(uBody,uFringe,smoothstep(.25,.80,shimmer)*.58+uv.y*.25)*1.18;
      lc=mix(lc,shift,env*.52);
      vec3 crest=uFringe*pow(shimmer,2.6)*env*.32;
      vec3 L=(lc*shine+crest)*reach*tex*.60*here*ad;
      float lf=clamp(uClear*1.32-(1.-uv.y)*.32,0.,1.);
      float aOpen=1.-lf*lf*(3.-2.*lf);
      float lum=max(L.r,max(L.g,L.b));
      float aLight=clamp(lum*1.15,0.,.52)*(1.-.28*uDissipate);
      float aN=max(aOpen,aLight)*ad;
      C=night*aN+C*(1.-aN); A=aN+A*(1.-aN);
      C+=L; A=max(A,max(C.r,max(C.g,C.b)));
    } else {
      vec3 dc=(uSilk>0. ? sc : night+col*fall(.02,.72,uv.y)*(rays*.55+rib*.45)*.60)+uFringe*fr*.45;
      vec3 Cl=mix(Ct,dc*ad,uDeep); float Al=mix(At,ad,uDeep);
      Cl*=cover; Al*=cover;                                             // the cloth takes the screen bit by bit
      C*=1.-shade; A=shade+A*(1.-shade);                                // and what is under it dims
      C=Cl+C*(1.-Al); A=Al+A*(1.-Al);
      C+=extra*ad; A=max(A,max(C.r,max(C.g,C.b)));                      // its light, over the desktop too
    }
    }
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
export const MAX_PIXELS = 2_600_000;
/**
 * Break screens draw only soft aurora and silk folds (the text and progress line are native DOM
 * on top at full display DPR), so a lower backing resolution looks identical while cutting GPU
 * fragment work and framebuffer memory by ~70%.
 */
export const BREAK_RESOLUTION = 0.45;
export const BREAK_MAX_PIXELS = 800_000;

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
export function createMaterial(
  canvas: HTMLCanvasElement,
  roles: Roles = ROLES.short,
  resolution = RESOLUTION,
  maxPixels = MAX_PIXELS,
): Material | null {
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
      silk: u("uSilk"),
      age: u("uAge"),
      pre: u("uPre"),
      sway: u("uSway"),
      breath: u("uBreath"),
      lift: u("uLift"),
      clear: u("uClear"),
      dissipate: u("uDissipate"),
      hair: u("uHair"),
      squint: u("uSquint"),
      spent: u("uSpent"),
    } satisfies Record<keyof MaterialInputs, WebGLUniformLocation | null>,
  };
  gl.useProgram(program);
  gl.uniform3fv(u("uNight"), rgb(TOKENS.night));
  gl.uniform1f(u("uColumn"), COLUMN.cy);
  gl.uniform4f(u("uPace"), SILK.fade, SILK.turn, SILK.drift, SILK.glintEvery);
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
    scale = Math.min(scale, Math.sqrt(maxPixels / Math.max(1, width * height)));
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
