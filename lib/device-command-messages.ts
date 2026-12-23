// Turns typed command outcomes (lib/device-command-roundtrip.ts) into the errors screens show.
// This is the only place those outcomes become English.

import type { DeviceCommandProblem } from "@/lib/device-command-roundtrip";

export const NO_ACTIVE_DEVICE_MESSAGE = "No AddOne device is active.";
export const DEVICE_OFFLINE_MESSAGE =
  "The device is offline. Reconnect it through cloud or join its AddOne AP for live changes.";
export const SNAPSHOT_REFRESH_TIMEOUT_MESSAGE = "The device did not publish a fresh runtime snapshot in time.";
export const NEW_HABIT_STARTED_MESSAGE = "A new habit was started on this board.";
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

/** The restore is on its way to a board that hasn't answered: nothing is lost, and nobody has to press anything. */
export const RESTORE_WAITING_MESSAGE =
  "Your board hasn’t answered yet. Your days are safe in your account and go onto the board by themselves once it’s online.";

/** As requireConfirmed, for days going back onto a board: a sent restore stays in line until the board takes it. */
export function requireRestored<TOutcome extends { status: string }>(outcome: TOutcome, messages: DeviceCommandMessages) {
  const problem = outcome as unknown as DeviceCommandProblem;
  if (problem.status === "unconfirmed" && problem.phase !== "snapshot_refresh") {
    throw new Error(RESTORE_WAITING_MESSAGE);
  }

  return requireConfirmed(outcome, messages);
}

/**
 * What the History page says when saving fails. A server's or a board's own error text names fields
 * nobody has heard of, so it never gets through. After a lost connection or no answer the days may
 * still arrive, so those don't claim that nothing was saved.
 */
export function historySaveProblem(error: unknown, { isStartSaved }: { isStartSaved: boolean }) {
  const text = error instanceof Error ? error.message : "";
  if (text === NEW_HABIT_STARTED_MESSAGE) {
    return `${text} The days on this page belong to the old habit, so they are not saved. Go back and open History again.`;
  }
  const days = /network request|failed to fetch|load failed|timed out|connection was lost|appears to be offline|could not connect|network is unreachable/i.test(text)
    ? "The connection was lost, so your days may not be saved."
    : text === DEVICE_OFFLINE_MESSAGE
      ? "Your board is offline, so your days are not saved."
      : /(did not|didn't) (confirm|publish)/i.test(text)
        ? "Your board didn't answer in time, so your days may not be saved."
        : "Something went wrong, and your days are not saved.";
  return `${days}${isStartSaved ? " The earlier start is saved." : ""} Your changes are still on this page, so you can try again.`;
}
