// Inline styles written only when they change. An animation loop that writes every style on every
// frame makes the page restyle, and repaint what is not on a layer of its own, sixty times a
// second even when nothing on screen moved: on a break screen that was most of what the break
// cost. Values are compared as the strings last written, not as the browser reads them back
// (it may round them).

/** Returns a setter for `element`'s inline styles (and custom properties) that skips repeats. */
export function styleWriter(element: ElementCSSInlineStyle): (property: string, value: string) => void {
  const written = new Map<string, string>();
  return (property, value) => {
    if (written.get(property) === value) return;
    written.set(property, value);
    element.style.setProperty(property, value);
  };
}

/**
 * `value` (0..1) rounded to `steps` steps. A line `steps` / 4 device pixels long that is drawn as
 * `scaleX(quantize(value, steps))` moves only when its end has moved a quarter of a pixel, which
 * no one can see, and is left alone on the frames in between.
 */
export function quantize(value: number, steps: number): number {
  if (!(steps >= 1)) return value;
  return Math.round(value * steps) / steps;
}
