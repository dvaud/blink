// The break's countdown, written so that it stands still. The reminders' typeface has no tabular
// numerals (styles/type.css): a 1 is half as wide as a 0, and a centred "0:11" turning into
// "0:10" would move every glyph. So each numeral gets a cell of one width (`.count-digit`), and
// the colon keeps its own.

export interface CountCell {
  char: string;
  /** A numeral: it gets a cell of the common width. */
  digit: boolean;
}

/** The cells of a count such as "0:20", one per character. */
export function countCells(text: string): CountCell[] {
  return [...text].map((char) => ({ char, digit: char >= "0" && char <= "9" }));
}

/**
 * Writes `text` into `element` as cells, touching only the cells that changed. Where the element
 * has a role (the break's timer), the whole count is its label, so a screen reader says "0:20"
 * and not one numeral after another; a label on an element without a role is not allowed.
 */
export function writeCount(element: HTMLElement, text: string): void {
  if (element.dataset.count === text) return;
  // Whatever stood there before the first count (plain text) goes.
  if (element.dataset.count === undefined) element.textContent = "";
  element.dataset.count = text;
  if (element.hasAttribute("role")) element.setAttribute("aria-label", text);
  const cells = countCells(text);
  while (element.childElementCount > cells.length) element.lastElementChild!.remove();
  while (element.childElementCount < cells.length) element.append(document.createElement("span"));
  cells.forEach((cell, index) => {
    const span = element.children[index] as HTMLElement;
    span.setAttribute("aria-hidden", "true");
    span.classList.toggle("count-digit", cell.digit);
    if (span.textContent !== cell.char) span.textContent = cell.char;
  });
}
