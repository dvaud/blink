import { describe, expect, it } from "vitest";
import { acceleratorKeys, formatAccelerator, keyName, recordKey, speakAccelerator, type KeyPress } from "./shortcut";

const press = (code: string, mods: Partial<KeyPress> = {}, key = code): KeyPress => ({
  code,
  key,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...mods,
});

describe("keyName", () => {
  it("names letters, digits, function keys and punctuation like blink-core does", () => {
    expect(keyName("KeyB")).toBe("B");
    expect(keyName("Digit7")).toBe("7");
    expect(keyName("F24")).toBe("F24");
    expect(keyName("ArrowUp")).toBe("Up");
    expect(keyName("BracketLeft")).toBe("BracketLeft");
    expect(keyName("F25")).toBeNull();
    expect(keyName("IntlBackslash")).toBeNull();
  });
});

describe("recordKey", () => {
  it("saves the primary modifier as CmdOrCtrl on each system", () => {
    const mods = { altKey: true, shiftKey: true };
    expect(recordKey(press("KeyB", { ...mods, metaKey: true }, "∫"), "macos")).toEqual({
      kind: "done",
      accelerator: "CmdOrCtrl+Alt+Shift+B",
    });
    expect(recordKey(press("KeyB", { ...mods, ctrlKey: true }), "windows")).toEqual({
      kind: "done",
      accelerator: "CmdOrCtrl+Alt+Shift+B",
    });
    // The other one keeps its own name.
    expect(recordKey(press("KeyB", { ctrlKey: true }), "macos")).toEqual({ kind: "done", accelerator: "Ctrl+B" });
    expect(recordKey(press("KeyB", { metaKey: true }), "windows")).toEqual({ kind: "done", accelerator: "Super+B" });
  });

  it("waits while only modifiers are held", () => {
    expect(recordKey(press("ShiftLeft", { shiftKey: true, ctrlKey: true }, "Shift"), "windows")).toEqual({
      kind: "pending",
      accelerator: "CmdOrCtrl+Shift",
    });
  });

  it("cancels on Escape and clears on Backspace or Delete", () => {
    expect(recordKey(press("Escape"), "windows")).toEqual({ kind: "cancel" });
    expect(recordKey(press("Backspace"), "macos")).toEqual({ kind: "clear" });
    expect(recordKey(press("Delete"), "windows")).toEqual({ kind: "clear" });
    // With a modifier they are ordinary keys.
    expect(recordKey(press("Escape", { ctrlKey: true }), "windows")).toEqual({ kind: "done", accelerator: "CmdOrCtrl+Escape" });
  });

  it("refuses shortcuts that would take over typing", () => {
    expect(recordKey(press("KeyB"), "windows").kind).toBe("invalid");
    expect(recordKey(press("KeyB", { shiftKey: true }), "macos").kind).toBe("invalid");
    expect(recordKey(press("IntlRo", { ctrlKey: true }), "windows").kind).toBe("invalid");
    // Function keys may stand alone.
    expect(recordKey(press("F9"), "windows")).toEqual({ kind: "done", accelerator: "F9" });
  });
});

describe("formatAccelerator", () => {
  it("uses symbols in Apple's order on macOS", () => {
    expect(formatAccelerator("CmdOrCtrl+Alt+Shift+B", "macos")).toBe("⌥⇧⌘B");
    expect(formatAccelerator("Ctrl+Super+Up", "macos")).toBe("⌃⌘↑");
  });

  it("spells modifiers out elsewhere", () => {
    expect(formatAccelerator("CmdOrCtrl+Alt+Shift+B", "windows")).toBe("Ctrl+Alt+Shift+B");
    expect(formatAccelerator("Super+Period", "windows")).toBe("Win+.");
    expect(formatAccelerator("CmdOrCtrl+Shift", "linux")).toBe("Ctrl+Shift");
    expect(formatAccelerator("", "windows")).toBe("");
  });
});

describe("acceleratorKeys", () => {
  it("gives one key cap per key, in the order the system shows them", () => {
    expect(acceleratorKeys("CmdOrCtrl+Alt+Shift+B", "macos")).toEqual(["⌥", "⇧", "⌘", "B"]);
    expect(acceleratorKeys("CmdOrCtrl+Alt+Shift+B", "windows")).toEqual(["Ctrl", "Alt", "Shift", "B"]);
    expect(acceleratorKeys("Super+Period", "windows")).toEqual(["Win", "."]);
    // Modifiers still held while a shortcut is being recorded.
    expect(acceleratorKeys("CmdOrCtrl+Shift", "macos")).toEqual(["⇧", "⌘"]);
    expect(acceleratorKeys("F9", "macos")).toEqual(["F9"]);
    expect(acceleratorKeys("", "macos")).toEqual([]);
  });
});

describe("speakAccelerator", () => {
  it("names the keys in the order they are shown", () => {
    expect(speakAccelerator("CmdOrCtrl+Alt+Shift+B", "macos")).toBe("Option Shift Command B");
    expect(speakAccelerator("Ctrl+CmdOrCtrl+Up", "macos")).toBe("Control Command Up Arrow");
    expect(speakAccelerator("Super+Alt+Comma", "macos")).toBe("Option Command Comma");
    // Shown in words already elsewhere, and read as shown.
    expect(speakAccelerator("CmdOrCtrl+Alt+Shift+B", "windows")).toBe("Ctrl+Alt+Shift+B");
    expect(speakAccelerator("F5", "macos")).toBe("F5");
  });
});
