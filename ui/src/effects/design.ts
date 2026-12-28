// The reminder design's constants: colours, the role each light plays, and the motion timings.
// They are the ones in design/reminders.html (the mock-up the look was agreed on); the shader in
// material.ts and the text layer in styles/overlay.css both take their values from here.

import type { BreakKind } from "../lib/api";

/** The only colours in the design: three lights on one night sky, and the ink for text. */
export const TOKENS = {
  night: "#070d22",
  teal: "#2de5b5",
  violet: "#7c5cf6",
  pink: "#f472d0",
  ink: "#f5f3ff",
} as const;

export type Light = "teal" | "violet" | "pink";

/** What each of the three lights does in one reminder. */
export interface Roles {
  /** The leading light, at the top. */
  lead: Light;
  body: Light;
  /** The bright fringe along the edge of the lid. */
  fringe: Light;
}

/** The long break rotates the lights instead of adding colours. The nudge uses the eye break's. */
export const ROLES: Record<BreakKind, Roles> = {
  short: { lead: "teal", body: "violet", fringe: "pink" },
  long: { lead: "violet", body: "pink", fringe: "teal" },
};

/**
 * The long break's cloth: an aurora comes up over the desktop and its curtains turn into the folds
 * of a sheet of silk, which then lies nearly still (the shader's `silk` block). The paces are the
 * ones the user picked from design/long-break-silk.html.
 * `fade`: how slowly the lights glow up and the night covers the desktop (1: lit after 1.3 s,
 * covered after 3.6 s). `turn`: how slowly the curtains then become folds (1: 2.7 s). `drift`: how
 * fast everything moves by itself. `glintEvery`: every so many seconds a small light runs along
 * each fold's crest, the first time as the folds settle. `lead`: the share of the curtains' light
 * that is there already when the break starts, brought up through the warning's countdown so the
 * aurora doesn't come from nothing (the user picked it from design/long-break-lead-in.html).
 */
export const SILK = { fade: 2.2, turn: 1.7, drift: 1, glintEvery: 60, lead: 0.16 } as const;

/** Motion timings in milliseconds; a pair is `[from, to]`. */
export const TIME = {
  /**
   * The blink nudge at its designed length (`total`); see `nudgeFrame` for other lengths. It
   * comes up slowly, and nothing in it is sudden: the lid takes about a second to come down. It
   * has no word: the user removed the "Blink" label; nothing but the light may appear.
   */
  nudge: { edgeIn: 900, lidStart: 450, lidClose: 950, lidDwell: 150, lidOpen: 1050, edgeOut: 800, total: 3000 },
  /** `auroraFrom`: when, before a long break, the first of its aurora shows (see `SILK.lead`). */
  warning: { edgesSwellLast: 3000, pillIn: 400, pillOut: 375, auroraFrom: 600 },
  /**
   * The lid closing into a break, counted from the break's start. `calm`: from then on only the
   * light's slow drift moves. `ring`: when the long break's breath starts.
   */
  breakIn: { lid: 1500, sky: [150, 1200], edgeOut: [300, 1050], leakOut: 675, text: [900, 1500], ring: 900, calm: 2600 },
  /**
   * The long break arrives by itself, without the lid (see `SILK`). Until `text` begins, the
   * screen is still the user's: the curtains come up over their work, and keys and clicks still
   * reach it, so a thought can be finished. Then the count comes in and the break has the
   * screen. `settled`: the cloth has come to rest. `handover`: over this long the aurora the
   * warning brought up passes from the window that drew the warning's light to the break's.
   */
  longIn: {
    handover: 600,
    text: [Math.round(2300 * SILK.fade), Math.round(3100 * SILK.fade)],
    settled: Math.round(1000 * (1.3 * SILK.fade + 3.1 * SILK.turn)),
  },
  /** The end of a minimal break: the hairline brightens, then fades out. */
  breakOut: { brighten: 350, lift: 750, textOut: 330, dimFrom: 660 },
  /**
   * The eye break's outro ("organic shimmer", chosen from design/eye-break-outro.html): the open
   * night releases gently from the bottom up while the aurora's own warped rays shimmer and
   * dissolve upward into finer filaments.
   */
  shortOut: { night: [40, 1050] as const, lights: [80, 1550] as const, textOut: 360 },
  /**
   * The long break's outro ("aurora exhale", chosen from design/long-break-outro.html): the same
   * exit verb as the eye break — the dark silk cloth exhales softly from the centre outward while
   * each fold's sheen blooms upward in place into shimmering aurora rays and dissolves.
   */
  longOut: { night: [40, 1250] as const, lights: [100, 1950] as const, textOut: 380 },
  breath: { in: 4000, out: 6000 },
  reduced: { fadeIn: 500, fadeOut: 600, textIn: [200, 800] },
  /**
   * The minimal reminders arrive and leave more slowly than the full ones: they must never catch
   * the eye. `lidClose`, `lidDwell`, `lidOpen`: the one dip of the minimal nudge's lids.
   */
  mini: { in: 1400, out: 1200, lidClose: 1100, lidDwell: 250, lidOpen: 1200 },
} as const;

/**
 * How strong the nudge's light is at its peak. It is the one reminder that appears while the
 * user works, so it is quieter than the rest.
 */
export const NUDGE_STRENGTH = 0.7;

/**
 * The minimal reminders: a hairline of the edge light on the screen edges and nothing else, for
 * people who want only a thought put in their mind while they work or watch a film. Each reminder
 * does one thing with the hairline: its lids dip (nudge), it runs out with the time (eye break),
 * it swells and settles with the breath (long break).
 * `strength`: the hairline at rest. `lid`, `lower`: how far its top line bows down and its bottom
 * line rises when the lids are closed, in screen heights: a few pixels. `settle`: how much of the
 * light a long break's breath takes away between breaths.
 */
export const MINI = { strength: 0.7, lid: 0.034, lower: 0.02, settle: 0.45 } as const;

/**
 * How far the lid comes down, in screen heights: for a blink, and to close the screen. In a blink
 * the lower lid comes up to meet it (`lower`), by less, as in an eye; both stay small, so they
 * don't get in the way of work. Down to about `arch` a lid is arched like an eyelid; deeper, it
 * flattens into a curtain.
 */
export const LID = { blink: 0.11, lower: 0.065, arch: 0.17, closed: 1.45 } as const;

/**
 * The middle of a break's text column, as a fraction of the screen's height: the long break's
 * cloth is a little darker round it, so the count stays readable.
 */
export const COLUMN = { cy: 0.5 } as const;

export type Rgb = [number, number, number];

/** Converts `#rrggbb` to the 0..1 RGB triple the shader takes. */
export function rgb(hex: string): Rgb {
  const n = parseInt(hex.replace("#", ""), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

const css = (color: Rgb, alpha = 1) => {
  const [r, g, b] = color.map((v) => Math.round(v * 255));
  return alpha === 1 ? `rgb(${r} ${g} ${b})` : `rgb(${r} ${g} ${b} / ${alpha})`;
};

/** `color`, `amount` of the way to white. */
const towardsWhite = (color: Rgb, amount: number): Rgb => color.map((v) => v + (1 - v) * amount) as Rgb;

/**
 * The colours of the text layer for `roles`, as CSS custom properties. Mixed here rather than
 * with `color-mix()` in CSS, which older system web views don't have.
 */
export function cssVariables(roles: Roles): Record<string, string> {
  const night = rgb(TOKENS.night);
  const lead = rgb(TOKENS[roles.lead]);
  const body = rgb(TOKENS[roles.body]);
  return {
    "--ink": TOKENS.ink,
    "--night": TOKENS.night,
    "--glass": css(night, 0.9),
    "--lead": css(lead),
    "--lead-glow": css(lead, 0.34),
    // Behind the primary button while the pointer is on it.
    "--lead-wash": css(lead, 0.16),
    // The primary button: the leading light, softened.
    "--lead-soft": css(towardsWhite(lead, 0.38)),
    // The line of light runs from the leading light to the body light, each a little brighter.
    "--lead-hi": css(towardsWhite(lead, 0.22)),
    "--body-hi": css(towardsWhite(body, 0.22)),
  };
}

/** Sets the text layer's colours on the page. Call it before the window is shown. */
export function applyDesign(roles: Roles): void {
  const style = document.documentElement.style;
  for (const [name, value] of Object.entries(cssVariables(roles))) style.setProperty(name, value);
}
