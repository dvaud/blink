// The settings window's side of the work hours (`WorkHours` in crates/core/src/hours.rs): the
// days in week order, times of day as the time fields read and write them, and what the status
// card says while Blink is outside the hours.

import type { HoursStart, Weekday, WorkHours } from "../lib/api";

/** The week as the days row shows it, Monday first. */
export const WEEK: { day: Weekday; short: string; name: string }[] = [
  { day: "mon", short: "Mon", name: "Monday" },
  { day: "tue", short: "Tue", name: "Tuesday" },
  { day: "wed", short: "Wed", name: "Wednesday" },
  { day: "thu", short: "Thu", name: "Thursday" },
  { day: "fri", short: "Fri", name: "Friday" },
  { day: "sat", short: "Sat", name: "Saturday" },
  { day: "sun", short: "Sun", name: "Sunday" },
];

/** The days with `day` switched on or off, in week order. */
export function toggleDay(days: Weekday[], day: Weekday): Weekday[] {
  const on = days.includes(day);
  return WEEK.map((d) => d.day).filter((d) => (d === day ? !on : days.includes(d)));
}

/** Minutes after midnight as a time field's value: 540 is "09:00". */
export function minutesToTime(minute: number): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;
}

/** A time field's value ("09:00", or "09:00:30" with seconds) as minutes after midnight; null when empty or unreadable. */
export function timeToMinutes(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(value.trim());
  if (!match) return null;
  const [h, m] = [Number(match[1]), Number(match[2])];
  return h < 24 && m < 60 ? h * 60 + m : null;
}

/** The hours run past midnight into the next day (a night shift). */
export const crossesMidnight = (hours: WorkHours) => hours.endMinute < hours.startMinute;

/** A time of day in the user's own convention: "9:00 AM" or "09:00". */
export function formatTime(minute: number, locale?: string): string {
  const at = new Date(2000, 0, 1, Math.floor(minute / 60), minute % 60);
  return at.toLocaleTimeString(locale, { timeStyle: "short" });
}

/** When reminders are back, for the status card: "at 9:00 AM" later today, "tomorrow at 9:00 AM", or "Mon 9:00 AM". */
export function describeHoursBegin(begin: HoursStart, locale?: string): string {
  const time = formatTime(begin.minute, locale);
  if (begin.inDays === 0) return `at ${time}`;
  if (begin.inDays === 1) return `tomorrow at ${time}`;
  return `${WEEK.find((d) => d.day === begin.day)?.short ?? begin.day} ${time}`;
}
