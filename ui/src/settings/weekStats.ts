// The numbers behind the "Last 7 days" card, kept apart from the component so they can be tested.

import type { HistoryDay } from "../lib/api";

const MINUTE = 60_000;
/** Axis tops in minutes. Each halves to a round number, for the middle gridline. */
const AXIS_STEPS = [10, 20, 30, 60, 120, 240, 360, 480, 600, 720, 960, 1440];

/** The top of the screen-time axis: the smallest round step that fits the longest day. */
export function axisMax(longestMs: number): number {
  const step = AXIS_STEPS.find((minutes) => minutes * MINUTE >= longestMs) ?? AXIS_STEPS[AXIS_STEPS.length - 1];
  return step * MINUTE;
}

export interface WeekTotals {
  activeMs: number;
  breaksCompleted: number;
  breaksSkipped: number;
  breaksSnoozed: number;
  blinkNudges: number;
}

export function weekTotals(history: HistoryDay[]): WeekTotals {
  const totals: WeekTotals = { activeMs: 0, breaksCompleted: 0, breaksSkipped: 0, breaksSnoozed: 0, blinkNudges: 0 };
  for (const { stats } of history) {
    totals.activeMs += stats.activeMs;
    totals.breaksCompleted += stats.breaksCompleted;
    totals.breaksSkipped += stats.breaksSkipped;
    totals.breaksSnoozed += stats.breaksSnoozed;
    totals.blinkNudges += stats.blinkNudges;
  }
  return totals;
}

/** A `YYYY-MM-DD` date as local noon, so formatting never slips to the day before. */
const localDate = (date: string) => new Date(`${date}T12:00:00`);

const WEEKDAY = new Intl.DateTimeFormat("en", { weekday: "short" });
const FULL_DAY = new Intl.DateTimeFormat("en", { weekday: "long", day: "numeric", month: "long" });
const DAY_OF_MONTH = new Intl.DateTimeFormat("en", { day: "numeric", month: "long" });

/** `Mon`, `Tue`, … */
export const weekday = (date: string) => WEEKDAY.format(localDate(date));
/** `Tuesday, December 1` */
export const fullDay = (date: string) => FULL_DAY.format(localDate(date));
/** `December 1` */
export const dayOfMonth = (date: string) => DAY_OF_MONTH.format(localDate(date));

/** `1 break`, `3 breaks`. */
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
