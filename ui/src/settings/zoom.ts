// Zoom for the settings window: ⌘+ / ⌘− / ⌘0 (Ctrl on Windows and Linux; on macOS also the View
// menu). The page and its window grow and shrink together, so the layout stays as designed:
// everything gets larger, nothing wraps differently or gets cut off. The level is kept for the
// next time the window opens, and a small badge shows it for a moment.

import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { currentMonitor, getCurrentWindow, LogicalPosition, LogicalSize } from "@tauri-apps/api/window";
import { errorMessage } from "../lib/api";
import { log } from "../lib/log";
import { LEVELS, nextLevel, zoomStep, type ZoomStep } from "./zoomSteps";

/** The window's smallest size at 100% (`surfaces::open_settings`). */
const MIN = { width: 420, height: 480 };
const KEY = "blink.settings.zoom";

let level = 1;
/** Steps run one after another: each one sizes the window from where the last one left it. */
let pending: Promise<void> = Promise.resolve();

function stored(): number {
  try {
    const value = Number(localStorage.getItem(KEY));
    return LEVELS.includes(value) ? value : 1;
  } catch {
    return 1;
  }
}

function store(value: number) {
  try {
    localStorage.setItem(KEY, String(value));
  } catch {
    // Not kept for next time; the zoom still works.
  }
}

/** Zooms the page to `to` and scales the window by the same factor, keeping it on its screen. */
async function apply(to: number) {
  const from = level;
  if (to === from) return;
  const win = getCurrentWindow();
  const scale = await win.scaleFactor();
  const size = (await win.innerSize()).toLogical(scale);
  let width = (size.width * to) / from;
  let height = (size.height * to) / from;
  const monitor = await currentMonitor();
  const position = (await win.outerPosition()).toLogical(scale);
  let { x, y } = position;
  if (monitor) {
    const area = monitor.workArea;
    const origin = area.position.toLogical(monitor.scaleFactor);
    const room = area.size.toLogical(monitor.scaleFactor);
    // The title bar is above the inner size.
    const titleBar = (await win.outerSize()).toLogical(scale).height - size.height;
    width = Math.min(width, room.width);
    height = Math.min(height, room.height - titleBar);
    x = Math.min(Math.max(x, origin.x), origin.x + room.width - width);
    y = Math.min(Math.max(y, origin.y), origin.y + room.height - height - titleBar);
  }
  const min = new LogicalSize(Math.min(MIN.width * to, width), Math.min(MIN.height * to, height));
  // Page and window change together, so the layout never shows at the wrong size for long.
  await Promise.all([getCurrentWebview().setZoom(to), win.setMinSize(min), win.setSize(new LogicalSize(width, height))]);
  if (x !== position.x || y !== position.y) await win.setPosition(new LogicalPosition(x, y));
  level = to;
}

let badge: HTMLElement | null = null;
let hideBadge = 0;

/** Shows the level for a moment, and tells VoiceOver. */
function show(value: number) {
  if (!badge) {
    badge = document.createElement("div");
    badge.className = "zoom-badge";
    badge.setAttribute("role", "status");
    document.body.append(badge);
  }
  badge.textContent = `${Math.round(value * 100)}%`;
  badge.classList.add("shown");
  window.clearTimeout(hideBadge);
  hideBadge = window.setTimeout(() => badge?.classList.remove("shown"), 1100);
}

function zoom(step: ZoomStep) {
  pending = pending.then(async () => {
    const to = nextLevel(level, step);
    try {
      await apply(to);
      store(to);
    } catch (err) {
      log.warn(`could not zoom the settings window: ${errorMessage(err)}`);
    }
    show(level);
  });
}

/** Applies the level kept from last time and starts listening for the zoom keys and menu. */
export function setupZoom() {
  const mac = navigator.platform.startsWith("Mac");
  const kept = stored();
  if (kept !== 1) {
    pending = pending.then(() => apply(kept)).catch((err) => log.warn(`could not zoom the settings window: ${errorMessage(err)}`));
  }
  window.addEventListener("keydown", (e) => {
    const step = zoomStep(e, mac);
    if (!step) return;
    e.preventDefault();
    zoom(step);
  });
  // The View menu (macOS), whose keys reach the menu before the page.
  void listen<string>("zoom", (e) => {
    if (e.payload === "in" || e.payload === "out" || e.payload === "reset") zoom(e.payload);
  });
}
