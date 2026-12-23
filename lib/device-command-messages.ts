// Turns typed command outcomes (lib/device-command-roundtrip.ts) into the errors screens show.
// This is the only place those outcomes become English.

import type { DeviceCommandProblem } from "@/lib/device-command-roundtrip";

export const NO_ACTIVE_DEVICE_MESSAGE = "No AddOne device is active.";
export const DEVICE_OFFLINE_MESSAGE =
  "The device is offline. Reconnect it through cloud or join its AddOne AP for live changes.";
export const SNAPSHOT_REFRESH_TIMEOUT_MESSAGE = "The device did not publish a fresh runtime snapshot in time.";
export const COMMAND_REJECTED_MESSAGE = "The device rejected the requested change.";

export type DeviceCommandMessages = {
  /** Shown when a snapshot refresh run on the command's behalf timed out. Defaults to the standard refresh message. */
  refreshTimeout?: string;
  /** Shown when the board did not confirm the command in time. */
  timeout: string;
};

export function commandProblemToError(problem: DeviceCommandProblem, messages: DeviceCommandMessages): unknown {
  const timeoutMessage =
    problem.phase === "snapshot_refresh" ? messages.refreshTimeout ?? SNAPSHOT_REFRESH_TIMEOUT_MESSAGE : messages.timeout;
  if (problem.status === "unconfirmed") {
    return new Error(timeoutMessage);
  }

  const failure = problem.failure;
  switch (failure.code) {
    case "no_device":
      return new Error(NO_ACTIVE_DEVICE_MESSAGE);
    case "device_offline":
      return new Error(DEVICE_OFFLINE_MESSAGE);
    case "board_date_missing":
      return new Error("The device board is missing today's date.");
    case "board_date_changed":
      return new Error("The board date changed. Try again.");
    case "superseded":
      return new Error(timeoutMessage);
    case "request_failed":
      // The original error object, so callers can still recognise it (for example CancelledError).
      return failure.cause;
    case "command_rejected":
      // The board's own reason wins. Without one, the command-row path reports the action's
      // timeout message and the snapshot path the generic rejection, as they always have.
      return new Error(failure.detail ?? (failure.seenBy === "command" ? timeoutMessage : COMMAND_REJECTED_MESSAGE));
  }
}

export function requireConfirmed<TOutcome extends { status: string }>(
  outcome: TOutcome,
  messages: DeviceCommandMessages,
): Extract<TOutcome, { status: "confirmed" }> {
  if (outcome.status !== "confirmed") {
    throw commandProblemToError(outcome as unknown as DeviceCommandProblem, messages);
  }

  return outcome as Extract<TOutcome, { status: "confirmed" }>;
}
