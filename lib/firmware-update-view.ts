// What the app says about a board's firmware. Pure: tested in tests/firmware-update-view.test.mjs.
//
// The board reports each step when it starts it, and nothing in between: no percent, no bytes. So the
// app shows steps. Never draw a percent or a time left here: nobody knows them.

import type { DeviceFirmwareOtaState, DeviceFirmwareUpdateSummary } from "@/types/addone";

export const UPDATE_STEPS = ["Reach the board", "Download", "Check the file", "Restart", "Final check"] as const;

const STEP_OF: Partial<Record<DeviceFirmwareOtaState, number>> = {
  requested: 0,
  downloading: 1,
  downloaded: 2,
  verifying: 2,
  staged: 3,
  rebooting: 3,
  pending_confirm: 4,
};

/** Where it stopped, only for failures that say so. */
const FAILED_STEP_OF: Partial<Record<DeviceFirmwareOtaState, number>> = {
  failed_download: 1,
  failed_verify: 2,
  failed_boot: 3,
  rolled_back: 4,
};

const FAILURES = new Set<string>(["failed_download", "failed_verify", "failed_stage", "failed_boot", "rolled_back", "recovery_needed", "blocked"]);

/** Longer than this without news, and the page says what to do. An update took one to four minutes on real boards. */
const LATE_MS = [3 * 60_000, 5 * 60_000, 3 * 60_000, 3 * 60_000, 5 * 60_000];
/** Power lost this soon after an update can bring the old version back. */
const FRESH_MS = 10 * 60_000;

export type FirmwarePhase = "checking" | "unknown" | "current" | "done" | "ready" | "updating" | "failed" | "waiting";

export interface FirmwareView {
  phase: FirmwarePhase;
  /** A few words for a row in a list. */
  short: string;
  title: string;
  body: string | null;
  installed: string;
  /** The version that waits or is on its way. */
  next: string | null;
  /** The step it is at, or where it stopped. All of them once it is done. */
  step: number | null;
  action: "Install" | "Try again" | null;
  /** The update can't move on until the board is back. */
  isPaused: boolean;
  /** The board's update needs a newer app. */
  needsApp: boolean;
}

export function isFirmwareUpdateRunning(state: string | null | undefined) {
  return Boolean(state && state in STEP_OF);
}

function ageMs(now: number, ...times: (string | null | undefined)[]) {
  const latest = Math.max(...times.map((time) => (time ? Date.parse(time) : NaN)).filter(Number.isFinite));
  return Number.isFinite(latest) ? now - latest : 0;
}

/** These two take the request but often fetch the file only after a restart. Any later one may be loading by now. */
const FETCHES_AFTER_RESTART = new Set(["2.0.0", "2.1.0"]);

function runningBody(step: number, isPaused: boolean, isLate: boolean, installed: string) {
  if (isPaused) return "The board is offline. Check its power and Wi‑Fi.";
  if (!isLate) {
    if (step === 3) return "The board starts with the new version. Its lights go off for a moment.";
    if (step === 4) return "The new version runs. The board makes sure that everything works. Keep it plugged in.";
    return "Keep the board plugged in. You can leave this page, the update goes on.";
  }
  if (step === 0 && FETCHES_AFTER_RESTART.has(installed)) return "The board hasn’t started yet. Unplug it, wait a few seconds and plug it in again.";
  if (step === 0) return "The board hasn’t answered yet. Keep the board plugged in and on Wi‑Fi.";
  if (step === 3) return "The board hasn’t come back yet. Check that it has power and that your Wi‑Fi works.";
  return "This takes longer than usual. Keep the board plugged in.";
}

/**
 * The words under the switch for automatic updates, or null where it changes nothing. Boards before
 * 2.2.1 don't check our signature, so the server waits for a tap there (start_automatic_firmware_update).
 */
export function automaticUpdatesNote(installed: string, enabled: boolean) {
  if (/-mine(\.\d+)?$/.test(installed)) return null;
  if (!enabled) return "New firmware waits here until you tap Install.";
  const [major, minor, patch] = installed.split(/[.-]/).map(Number);
  const isOld = major < 2 || (major === 2 && (minor < 2 || (minor === 2 && patch < 1)));
  return isOld
    ? "This board needs one update that you start yourself. After that, new firmware installs by itself."
    : "New firmware installs by itself. The board restarts once, and its lights go off for a moment. Your days and settings stay.";
}

/** Whether a tap on Install would work now. `installed`: what the board itself says last, newer than the summary after an update by itself. */
export function canInstallNow(input: Parameters<typeof firmwareView>[0]) {
  const { action, next } = firmwareView(input);
  return action !== null && next !== input.installed;
}

function needsUsb(summary: DeviceFirmwareUpdateSummary) {
  return summary.lastFailureCode === "command_rejected" && /unsupported command kind/i.test(summary.lastFailureDetail ?? "");
}

function failureBody(summary: DeviceFirmwareUpdateSummary, canRetry: boolean) {
  const stays = `The board still runs ${summary.currentFirmwareVersion}.`;
  if (needsUsb(summary)) {
    return "This board can’t update over Wi‑Fi yet. Update it once over USB.";
  }
  switch (summary.currentState) {
    case "failed_download":
      return `The download stopped. ${stays} Check that your Wi‑Fi reaches it${canRetry ? ", then try again" : ""}.`;
    case "failed_verify":
      return `The file didn’t pass the board’s check, so it wasn’t installed. ${stays}`;
    case "failed_boot":
    case "rolled_back":
      return `The new version didn’t start as it should, so the board went back. It runs ${summary.currentFirmwareVersion} again.`;
    default:
      return `The board couldn’t install it. ${stays}`;
  }
}

/**
 * `locked`: why this board can't start an update now. `now` is passed in, so an update that hangs is
 * noticed without news from the board.
 */
export function firmwareView({
  hasError = false,
  installed,
  isLive,
  locked = null,
  now,
  summary,
}: {
  hasError?: boolean;
  /** The version the app knows without the summary. */
  installed: string;
  isLive: boolean;
  locked?: string | null;
  now: number;
  summary: DeviceFirmwareUpdateSummary | null;
}): FirmwareView {
  const base = { action: null, body: null, isPaused: false, needsApp: false, installed: summary?.currentFirmwareVersion || installed, next: null, step: null };
  if (!summary) {
    return hasError
      ? { ...base, body: "Check your connection and open this page again.", phase: "unknown", short: "Couldn’t check", title: "Couldn’t check for updates" }
      : { ...base, phase: "checking", short: "Checking", title: "Checking for updates" };
  }

  const state = summary.currentState;
  const next = summary.availableRelease?.firmwareVersion ?? null;
  const step = state ? STEP_OF[state] : undefined;
  if (state && step !== undefined) {
    // While it restarts, a board is offline for a moment.
    const isPaused = step < 3 && !isLive;
    const isLate = ageMs(now, summary.lastReportedAt, summary.lastRequestedAt) > LATE_MS[step];
    return {
      ...base,
      body: runningBody(step, isPaused, isLate, base.installed),
      // After the restart the board already reports the new one.
      next: next === base.installed ? null : next,
      phase: "updating",
      short: `Updating, step ${step + 1} of ${UPDATE_STEPS.length}`,
      step,
      isPaused,
      title: isPaused ? "Waiting for the board" : ["Reaching the board", "Downloading", "Checking the file", "Restarting", "Final check"][step],
    };
  }

  const current = { ...base, phase: "current" as const, short: "Up to date", title: "Up to date" };
  if (summary.availabilityReason === "up_to_date") {
    if (/-mine(\.\d+)?$/.test(base.installed)) {
      return { ...current, body: "This board runs a version you made. It takes no updates from us, so yours stays.", short: "Your own version", title: "Your own version" };
    }
    if (state === "succeeded" && summary.otaCompletedAt && ageMs(now, summary.otaCompletedAt) < FRESH_MS) {
      return { ...current, body: "Leave the board plugged in for a few more minutes.", phase: "done", short: "Just updated", step: UPDATE_STEPS.length, title: "Update installed" };
    }
    return current;
  }

  // What is shown may be out of date after a failed check: no button until the next one works.
  const blocker = locked ?? (hasError ? "The last check for updates failed. Check your connection." : null);
  const canInstall = summary.updateAvailable && summary.canRequestUpdate && !blocker;
  if (state && FAILURES.has(state)) {
    return {
      ...base,
      action: canInstall && !needsUsb(summary) ? "Try again" : null,
      body: [failureBody(summary, canInstall), summary.updateAvailable && !needsUsb(summary) ? blocker : null].filter(Boolean).join(" "),
      next: summary.updateAvailable ? next : null,
      phase: "failed",
      short: "Update didn’t finish",
      step: FAILED_STEP_OF[state] ?? null,
      title: "The update didn’t finish",
    };
  }

  if (summary.updateAvailable && next) {
    return {
      ...base,
      action: canInstall ? "Install" : null,
      body: blocker ?? "It takes one to four minutes. Keep the board plugged in and on Wi‑Fi. Your days and settings stay.",
      next,
      phase: "ready",
      short: `${next} is ready`,
      title: "An update is ready",
    };
  }

  if (summary.availabilityReason === "minimum_app_version_not_met" || summary.availabilityReason === "minimum_app_version_unknown") {
    const needed = summary.availableRelease?.minimumAppVersion;
    return { ...base, body: `Firmware ${next} needs ${needed ? `app ${needed} or newer` : "a newer app"}.`, needsApp: true, next, phase: "waiting", short: "Update the app first", title: "Update the app first" };
  }
  if (summary.availabilityReason === "partition_layout_unknown") {
    return { ...current, body: "This board can’t install updates over Wi‑Fi yet.", phase: "waiting", short: "No update", title: "No update for this board" };
  }
  // Nothing is offered to this board, whatever the reason: that is all there is to know.
  return { ...current, short: "No update", title: "No update for this board" };
}
