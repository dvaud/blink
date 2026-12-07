// Recording and showing global shortcuts. Accelerators are written the way blink-core's
// `Accelerator` prints them (`CmdOrCtrl+Alt+Shift+B`), so a recorded shortcut is already in
// canonical form.

/** `Overview.platform`: `macos`, `windows` or `linux`. */
export type Platform = string;

/** The keys a shortcut can be made of, from what `KeyboardEvent.code` calls them. */
const NAMED_KEYS: Record<string, string> = {
  Space: "Space",
  Enter: "Enter",
  NumpadEnter: "Enter",
  Tab: "Tab",
  Backspace: "Backspace",
  Delete: "Delete",
  Insert: "Insert",
  Escape: "Escape",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Minus: "Minus",
  Equal: "Equal",
  BracketLeft: "BracketLeft",
  BracketRight: "BracketRight",
  Backslash: "Backslash",
  Semicolon: "Semicolon",
  Quote: "Quote",
  Backquote: "Backquote",
  Comma: "Comma",
  Period: "Period",
  Slash: "Slash",
};

const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "AltGraph", "Meta", "OS", "Super", "Hyper"]);

/** The modifiers in canonical order, as blink-core writes them. */
const MODIFIERS = ["CmdOrCtrl", "Ctrl", "Super", "Alt", "Shift"] as const;
type Modifier = (typeof MODIFIERS)[number];

/** The accelerator name of a physical key, or `null` if shortcuts can't use it. */
export function keyName(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  return NAMED_KEYS[code] ?? null;
}

const isFunctionKey = (key: string) => /^F([1-9]|1[0-9]|2[0-4])$/.test(key);

export type KeyPress = Pick<KeyboardEvent, "code" | "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">;

export type Recorded =
  /** A complete shortcut. */
  | { kind: "done"; accelerator: string }
  /** Only modifiers so far: keep listening, and show what is held. */
  | { kind: "pending"; accelerator: string }
  | { kind: "cancel" }
  | { kind: "clear" }
  | { kind: "invalid"; reason: string };

function modifiersOf(e: KeyPress, platform: Platform): Modifier[] {
  const held = new Set<Modifier>();
  // The "primary" modifier is Command on macOS and Control elsewhere: saved as CmdOrCtrl, so the
  // settings mean the same on either system.
  if (platform === "macos") {
    if (e.metaKey) held.add("CmdOrCtrl");
    if (e.ctrlKey) held.add("Ctrl");
  } else {
    if (e.ctrlKey) held.add("CmdOrCtrl");
    if (e.metaKey) held.add("Super");
  }
  if (e.altKey) held.add("Alt");
  if (e.shiftKey) held.add("Shift");
  return MODIFIERS.filter((m) => held.has(m));
}

/** What a key press means while a shortcut is being recorded. */
export function recordKey(e: KeyPress, platform: Platform): Recorded {
  const modifiers = modifiersOf(e, platform);
  if (MODIFIER_KEYS.has(e.key)) return { kind: "pending", accelerator: modifiers.join("+") };
  if (modifiers.length === 0 && e.code === "Escape") return { kind: "cancel" };
  if (modifiers.length === 0 && (e.code === "Backspace" || e.code === "Delete")) return { kind: "clear" };
  const key = keyName(e.code);
  if (key === null) return { kind: "invalid", reason: "That key can't be used in a shortcut." };
  if (!isFunctionKey(key) && modifiers.every((m) => m === "Shift")) {
    const primary = platform === "macos" ? "⌘, ⌥ or ⌃" : "Ctrl or Alt";
    return { kind: "invalid", reason: `Hold ${primary} as well (only F1–F24 work alone).` };
  }
  return { kind: "done", accelerator: [...modifiers, key].join("+") };
}

const MAC_SYMBOLS: Record<string, string> = {
  CmdOrCtrl: "⌘",
  Super: "⌘",
  Ctrl: "⌃",
  Alt: "⌥",
  Shift: "⇧",
};
/** Apple's order for modifier symbols. */
const MAC_ORDER = ["Ctrl", "Alt", "Shift", "CmdOrCtrl", "Super"];

const KEY_LABELS: Record<string, string> = {
  Up: "↑",
  Down: "↓",
  Left: "←",
  Right: "→",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Escape: "Esc",
};

/** A shortcut's keys as the system names them, in its order: `⌥ ⇧ ⌘ B` on macOS, `Ctrl Alt Shift B` elsewhere. */
export function acceleratorKeys(accelerator: string, platform: Platform): string[] {
  const parts = accelerator.split("+").filter((p) => p !== "");
  if (parts.length === 0) return [];
  const last = parts[parts.length - 1];
  const isModifier = (p: string) => (MODIFIERS as readonly string[]).includes(p);
  const key = isModifier(last) ? null : last;
  const modifiers = parts.filter((p) => p !== key);
  const keyLabel = key === null ? [] : [KEY_LABELS[key] ?? key];
  if (platform === "macos") {
    const ordered = [...new Set(modifiers)].sort((a, b) => MAC_ORDER.indexOf(a) - MAC_ORDER.indexOf(b));
    return [...ordered.map((m) => MAC_SYMBOLS[m] ?? m), ...keyLabel];
  }
  const names = modifiers.map((m) => (m === "CmdOrCtrl" ? "Ctrl" : m === "Super" ? (platform === "windows" ? "Win" : "Super") : m));
  return [...new Set(names), ...keyLabel];
}

/** A shortcut the way the system shows it: `⌥⇧⌘B` on macOS, `Ctrl+Alt+Shift+B` elsewhere. */
export function formatAccelerator(accelerator: string, platform: Platform): string {
  return acceleratorKeys(accelerator, platform).join(platform === "macos" ? "" : "+");
}

const MAC_NAMES: Record<string, string> = { CmdOrCtrl: "Command", Super: "Command", Ctrl: "Control", Alt: "Option", Shift: "Shift" };
const KEY_NAMES: Record<string, string> = {
  Up: "Up Arrow",
  Down: "Down Arrow",
  Left: "Left Arrow",
  Right: "Right Arrow",
  Minus: "Minus",
  Equal: "Equals",
  BracketLeft: "Left Bracket",
  BracketRight: "Right Bracket",
  Backslash: "Backslash",
  Semicolon: "Semicolon",
  Quote: "Quote",
  Backquote: "Backtick",
  Comma: "Comma",
  Period: "Period",
  Slash: "Slash",
  Escape: "Escape",
};

/**
 * A shortcut in words for screen readers, which read `⌥⇧⌘B` poorly: "Option Shift Command B" on
 * macOS, in the order the symbols are shown. Elsewhere the shortcut is shown in words already
 * (`Ctrl+Alt+Shift+B`), and that is what is read.
 */
export function speakAccelerator(accelerator: string, platform: Platform): string {
  if (platform !== "macos") return formatAccelerator(accelerator, platform);
  const parts = accelerator.split("+").filter((p) => p !== "");
  const isModifier = (p: string) => (MODIFIERS as readonly string[]).includes(p);
  const last = parts[parts.length - 1];
  const key = last === undefined || isModifier(last) ? null : last;
  const modifiers = [...new Set(parts.filter((p) => p !== key))];
  modifiers.sort((a, b) => MAC_ORDER.indexOf(a) - MAC_ORDER.indexOf(b));
  const keyName = key === null ? [] : [KEY_NAMES[key] ?? key];
  return [...new Set(modifiers.map((m) => MAC_NAMES[m] ?? m)), ...keyName].join(" ");
}
