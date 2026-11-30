// Typed wrappers for the Rust commands and events. The shapes mirror the Rust types; their JSON
// Schemas are in /schema (generated from crates/core).

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type BreakKind = "short" | "long";
export type Outcome = "completed" | "started" | "skipped" | "snoozed" | "cancelled";

export interface ReminderSettings {
  enabled: boolean;
  intervalSecs: number;
  durationSecs: number;
}

export interface SmartPause {
  idleEnabled: boolean;
  idleThresholdSecs: number;
  fullscreenEnabled: boolean;
  callsEnabled: boolean;
}

export interface Settings {
  version: number;
  blink: ReminderSettings;
  shortBreak: ReminderSettings;
  longBreak: ReminderSettings;
  preBreakWarningSecs: number;
  snoozeSecs: number;
  strictMode: boolean;
  smartPause: SmartPause;
  launchAtLogin: boolean;
}

export type State = "working" | "idle" | "busy" | "paused" | "warning" | "onBreak";

export interface CurrentPhase {
  phase: "warning" | "break";
  kind: BreakKind;
  startedAt: number;
  endsAt: number;
  strict: boolean;
}

export interface Status {
  state: State;
  pausedUntil: number | null;
  current: CurrentPhase | null;
  nextBreak: { kind: BreakKind; inMs: number } | null;
  nextBlinkInMs: number | null;
}

export interface DayStats {
  blinkNudges: number;
  breaksCompleted: number;
  breaksSkipped: number;
  breaksSnoozed: number;
  activeMs: number;
}

export interface Overview {
  status: Status;
  signals: { idleMs: number; fullscreen: boolean; inCall: boolean };
  today: DayStats;
  platform: string;
}

export type BlinkEvent =
  | { type: "blinkNudge"; startedAt: number; durationMs: number }
  | { type: "warningStarted"; kind: BreakKind; startedAt: number; endsAt: number }
  | { type: "warningEnded"; kind: BreakKind; outcome: Outcome }
  | { type: "breakStarted"; kind: BreakKind; startedAt: number; endsAt: number; strict: boolean }
  | { type: "breakEnded"; kind: BreakKind; outcome: Outcome }
  | { type: "paused"; until: number | null }
  | { type: "resumed" };

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where this overlay window sits on the desktop, so effects can line up across monitors. */
export interface SurfaceInfo {
  rect: Rect;
  origin: { x: number; y: number };
  reach: number;
  primary: boolean;
}

export const api = {
  getSettings: () => invoke<Settings>("get_settings"),
  saveSettings: (settings: Settings) => invoke<Settings>("save_settings", { settings }),
  getOverview: () => invoke<Overview>("get_overview"),
  currentPhase: () => invoke<CurrentPhase | null>("current_phase"),
  takeBreak: (kind: BreakKind) => invoke<void>("take_break", { kind }),
  skipBreak: () => invoke<void>("skip_break"),
  snoozeBreak: () => invoke<void>("snooze_break"),
  pause: (minutes: number | null) => invoke<void>("pause", { minutes }),
  resume: () => invoke<void>("resume"),
  testBlink: () => invoke<void>("test_blink"),
  surfaceInfo: () => invoke<SurfaceInfo | null>("surface_info"),
  showSurface: (focus: boolean) => invoke<void>("surface_show", { focus }),
  hideSurface: () => invoke<void>("surface_hide"),
};

export function onBlinkEvent(handler: (event: BlinkEvent) => void): Promise<UnlistenFn> {
  return listen<BlinkEvent>("blink://event", (e) => handler(e.payload));
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}`;
}

export function errorMessage(err: unknown): string {
  return typeof err === "string" ? err : err instanceof Error ? err.message : JSON.stringify(err);
}
