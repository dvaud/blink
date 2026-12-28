// Page logging into the app's log file (Blink.log in the OS log folder), next to the Rust logs.
// Import it first in every page entry: uncaught errors and rejected promises are logged too.

import * as tauriLog from "@tauri-apps/plugin-log";

const page = location.pathname.replace(/^\/|\.html$/g, "") || "page";

function send(write: (message: string) => Promise<void>, message: string) {
  // Never let logging itself throw (for example when a page runs outside Tauri).
  write(`[${page}] ${message}`).catch(() => {});
}

export const log = {
  error: (message: string) => send(tauriLog.error, message),
  warn: (message: string) => send(tauriLog.warn, message),
  info: (message: string) => send(tauriLog.info, message),
};

function describe(value: unknown): string {
  if (value instanceof Error) return value.stack ?? `${value.name}: ${value.message}`;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

window.addEventListener("error", (e) => log.error(`uncaught: ${describe(e.error ?? e.message)}`));
// What the content security policy (tauri.conf.json) blocked: without this it would only show as something
// missing on the page.
document.addEventListener("securitypolicyviolation", (e) =>
  log.error(`content security policy: ${e.violatedDirective} blocked ${e.blockedURI || "inline code"} (${e.sourceFile}:${e.lineNumber})`),
);
window.addEventListener("unhandledrejection", (e) => log.error(`unhandled rejection: ${describe(e.reason)}`));
