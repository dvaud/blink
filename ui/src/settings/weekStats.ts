// The numbers behind the "Last 7 days" card (and the earlier weeks it steps back to), kept apart from the component so they can be tested.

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
  breaksWorkedThrough: number;
  breaksSkipped: number;
  breaksSnoozed: number;
  blinkNudges: number;
}

export function weekTotals(history: HistoryDay[]): WeekTotals {
  const totals: WeekTotals = { activeMs: 0, breaksCompleted: 0, breaksWorkedThrough: 0, breaksSkipped: 0, breaksSnoozed: 0, blinkNudges: 0 };
  for (const { stats } of history) {
    totals.activeMs += stats.activeMs;
    totals.breaksCompleted += stats.breaksCompleted;
    totals.breaksWorkedThrough += stats.breaksWorkedThrough;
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

/**
 * The chart's title for the days shown: `Last 7 days` for the latest week, otherwise their range,
 * `November 23 – 29` or `November 27 – December 3`, with the year when it isn't `thisYear`
 * (`December 22 – 28, 2025`), and both years for a week across New Year.
 */
export function weekTitle(days: HistoryDay[], weeksBack: number, thisYear: number): string {
  if (weeksBack === 0 || days.length === 0) return "Last 7 days";
  const first = localDate(days[0].date);
  const last = localDate(days[days.length - 1].date);
  if (first.getFullYear() !== last.getFullYear()) {
    return `${DAY_OF_MONTH.format(first)}, ${first.getFullYear()} – ${DAY_OF_MONTH.format(last)}, ${last.getFullYear()}`;
  }
  const end = last.getMonth() === first.getMonth() ? String(last.getDate()) : DAY_OF_MONTH.format(last);
  const range = `${DAY_OF_MONTH.format(first)} – ${end}`;
  return last.getFullYear() === thisYear ? range : `${range}, ${last.getFullYear()}`;
}

/** A `YYYY-MM-DD` date as a count of days, free of time zones and daylight saving. */
const dayNumber = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / 86_400_000;
};

/**
 * How many weeks back the chart can step from the last seven days (`latest`, oldest first):
 * as far as the week that holds the oldest day on record (`firstDay`), and no further.
 */
export function maxWeeksBack(firstDay: string | null, latest: HistoryDay[]): number {
  if (firstDay === null || latest.length === 0) return 0;
  return Math.max(0, Math.ceil((dayNumber(latest[0].date) - dayNumber(firstDay)) / 7));
}

/** `1 break`, `3 breaks`. */
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
