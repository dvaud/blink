// The arrows of the settings window's number fields (and the arrow keys in them).

/**
 * The number one step up (`direction` 1) or down (-1) from `value`, on whole multiples of `step`:
 * 7 goes to 10 or 5 in steps of 5. Down, it stops at `min`, so the arrows never lead to a number
 * the app would refuse as too small; one typed below `min` stays as it is.
 */
export function stepped(value: number, step: number, direction: 1 | -1, min: number): number {
  const steps = value / step;
  // 0.3 / 0.1 is 2.9999…: that close to a whole step, the number is on it.
  const at = Math.abs(steps - Math.round(steps)) < 1e-6 ? Math.round(steps) : steps;
  const next = Number(((direction === 1 ? Math.floor(at) + 1 : Math.ceil(at) - 1) * step).toFixed(2));
  return direction === 1 ? next : Math.min(value, Math.max(min, next));
}
