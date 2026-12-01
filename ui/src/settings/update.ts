// How the settings window describes the self-update state (`Overview.update`).

import { formatSpan, type UpdateStatus } from "../lib/api";

/** The button next to the update line: check now, restart into the downloaded version, or none. */
export type UpdateAction = "check" | "install" | null;

/** "just now", "5 min ago", "2 h ago". */
export function ago(ms: number): string {
  return ms < 60_000 ? "just now" : `${formatSpan(ms)} ago`;
}

export function describeUpdate(status: UpdateStatus, now: number): { text: string; action: UpdateAction } {
  switch (status.state) {
    case "unavailable":
      return { text: "This build doesn't update itself.", action: null };
    case "idle":
      return { text: "Not checked for updates yet.", action: "check" };
    case "checking":
      return { text: "Checking for updates…", action: null };
    case "upToDate":
      return { text: `Up to date (checked ${ago(now - status.checkedAt)}).`, action: "check" };
    case "downloading":
      return {
        text: `Downloading Blink ${status.version}${status.percent === null ? "" : ` (${status.percent}%)`}…`,
        action: null,
      };
    case "ready":
      return { text: `Blink ${status.version} is ready. It installs when Blink restarts.`, action: "install" };
    case "failed":
      return { text: `Updating failed (${ago(now - status.checkedAt)}): ${status.message}`, action: "check" };
  }
}
