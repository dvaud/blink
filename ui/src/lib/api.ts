// Typed wrappers for the Rust commands and events. The types come from ./bindings.ts, which is
// generated from crates/core: change the Rust types, then run
// `cargo run -p blink-core --example codegen`.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type {
  AppError,
  BlinkEvent,
  BreakKind,
  CurrentPhase,
  DesktopApp,
  ErrorCode,
  HistoryDay,
  Overview,
  Settings,
  SurfaceInfo,
  TourCue,
  TourEffect,
  TourEffectPayload,
  UpdateStatus,
} from "./bindings";

export type * from "./bindings";

/** The Tauri event every Blink window listens on (`engine::EVENT` in Rust). */
const EVENT = "blink://event";
/** `surfaces::PING` in Rust. */
const PING = "blink://ping";
/** `surfaces::TOUR_EFFECT` in Rust. */
const TOUR_EFFECT = "blink://tour-effect";
/** `surfaces::TOUR_CUE` in Rust. */
const TOUR_CUE = "blink://tour-cue";

export const api = {
  getSettings: () => invoke<Settings>("get_settings"),
  /** Resolves with the settings as saved; rejects with an {@link AppError}. */
  saveSettings: (settings: Settings) => invoke<Settings>("save_settings", { settings }),
  getOverview: () => invoke<Overview>("get_overview"),
  /** The seven days `weeksBack` weeks before the last seven (which the overview has), oldest first. */
  getHistory: (weeksBack: number) => invoke<HistoryDay[]>("get_history", { weeksBack }),
  /** Settings window: the apps open now, by name, to choose the ones to exclude from. */
  openApps: () => invoke<DesktopApp[]>("open_apps"),
  /** The warning or break in progress, as this window's display shows it (see {@link onBlinkEvent}). */
  currentPhase: () => invoke<CurrentPhase | null>("current_phase"),
  takeBreak: (kind: BreakKind) => invoke<void>("take_break", { kind }),
  skipBreak: () => invoke<void>("skip_break"),
  snoozeBreak: () => invoke<void>("snooze_break"),
  /** Pauses for `minutes`, or until resumed when `null`. */
  pause: (minutes: number | null) => invoke<void>("pause", { minutes }),
  /** Pauses until midnight, or with work hours on until the next day's hours begin. */
  pauseUntilTomorrow: () => invoke<void>("pause_until_tomorrow"),
  resume: () => invoke<void>("resume"),
  testBlink: () => invoke<void>("test_blink"),
  /** Plays a fullscreen onboarding tour effect (`intro` or `outro`) on the light overlays. */
  playTourEffect: (effect: TourEffect) => invoke<void>("play_tour_effect", { effect }),
  /** Primary light overlay only: how the `intro` effect is getting on, for the settings window. */
  tourCue: (cue: TourCue) => invoke<void>("tour_cue", { cue }),
  /** Settings window: the welcome tour shows (`true`) or no longer does; reminders wait while it shows. */
  setTourOpen: (open: boolean) => invoke<void>("set_tour_open", { open }),
  /** macOS: the settings window without its title bar strip while the tour fills it (a no-op elsewhere). */
  setTourChrome: (seamless: boolean) => invoke<void>("set_tour_chrome", { seamless }),
  /** Overlay windows only: where this window sits on the desktop, and whether its display leads the reminder that started last. */
  surfaceInfo: () => invoke<SurfaceInfo | null>("surface_info"),
  /** Overlay windows only: show once the first frame is drawn. */
  showSurface: (focus: boolean) => invoke<void>("surface_show", { focus }),
  /** Shows this window while the screen is still the user's: it takes no focus, and clicks pass through it. */
  showSurfaceOpen: () => invoke<void>("surface_show_open"),
  /** This window takes the screen it was shown open on: clicks reach it, and with `focus` the keyboard too. */
  takeSurface: (focus: boolean) => invoke<void>("surface_take", { focus }),
  hideSurface: () => invoke<void>("surface_hide"),
  /** Light overlays only: this page is loaded and listening (see {@link onPing}). */
  surfaceAlive: () => invoke<void>("surface_alive"),
  /** Settings window: turns global shortcuts off while one is being recorded, and back on. */
  recordShortcut: (active: boolean) => invoke<void>("record_shortcut", { active }),
  /** Checks for an update now and downloads it; resolves with the new state. */
  checkForUpdates: () => invoke<UpdateStatus>("check_for_updates"),
  /** Installs the downloaded update and restarts Blink. */
  installUpdate: () => invoke<void>("install_update"),
  /** Quits Blink, as "Quit Blink" in the tray menu does. */
  quit: () => invoke<void>("quit"),
};

/**
 * Subscribes to scheduler events. Await it before asking for the current state, so that nothing
 * that happens in between is missed.
 *
 * It listens as this window, not for everything: the app sends each window the event as its
 * display shows the reminder (`engine::emit` in Rust; on a display with a fullscreen app a break
 * is `minimal`, or never starts), and a listener for everything would also get what is meant for
 * the other windows.
 */
export function onBlinkEvent(handler: (event: BlinkEvent) => void): Promise<UnlistenFn> {
  return getCurrentWebviewWindow().listen<BlinkEvent>(EVENT, (e) => handler(e.payload));
}

/**
 * Light overlays only: the app asks whether this page is still listening, whenever it has
 * something for it to draw. Answer with `api.surfaceAlive()`; overlays that stay silent are
 * replaced.
 */
export function onPing(handler: () => void): Promise<UnlistenFn> {
  return listen(PING, handler);
}

/**
 * Light overlays only: subscribes to fullscreen onboarding tour effects (`intro` and `outro`).
 */
export function onTourEffect(handler: (payload: TourEffectPayload) => void): Promise<UnlistenFn> {
  return listen<TourEffectPayload>(TOUR_EFFECT, (e) => handler(e.payload));
}

/**
 * Settings window only: how the desktop's `intro` effect is getting on (`started`, `closed`,
 * `skipped`). The tour's first page appears while the lids are closed. Subscribe before asking for
 * the effect, so no cue is missed.
 */
export function onTourCue(handler: (cue: TourCue) => void): Promise<UnlistenFn> {
  return listen<TourCue>(TOUR_CUE, (e) => handler(e.payload));
}

export function isAppError(err: unknown): err is AppError {
  return typeof err === "object" && err !== null && "code" in err && "message" in err;
}

/** The error code of a failed command, or `null` for anything else. */
export function errorCode(err: unknown): ErrorCode | null {
  return isAppError(err) ? err.code : null;
}

/** A message fit to show the user, whatever was thrown. */
export function errorMessage(err: unknown): string {
  if (isAppError(err)) {
    const fields = err.fields.map((f) => `${f.field}: ${f.message}`);
    return [err.message, ...fields].join(" ");
  }
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return JSON.stringify(err);
}

/** A length of time in words, to the minute: `45 min`, `2 h`, `3 h 12 min`. */
export function formatSpan(ms: number): string {
  const total = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** `m:ss`, or `h:mm:ss` from an hour up. Rounds up, so a countdown shows 0:00 only at the end. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}`;
}
