import { hex, type Rgb } from "./glowMorph";

/** Bright and airy: the nudge is translucent and click-through. */
export const BLINK_COLORS: [Rgb, Rgb, Rgb] = [hex("#22d3ee"), hex("#8b5cf6"), hex("#f0abfc")];

/** Deep and calm: the break screen needs to be readable on top. */
export const BREAK_COLORS: [Rgb, Rgb, Rgb] = [hex("#0b1a3a"), hex("#2a1857"), hex("#7c6cf2")];
