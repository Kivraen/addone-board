// Turns typed command outcomes (lib/device-command-roundtrip.ts) into the errors screens show.
// This is the only place those outcomes become English.

import type { DeviceCommandProblem } from "@/lib/device-command-roundtrip";

export const NO_ACTIVE_DEVICE_MESSAGE = "No AddOne device is active.";
export const DEVICE_OFFLINE_MESSAGE = "Your board is offline.";
export const SNAPSHOT_REFRESH_TIMEOUT_MESSAGE = "The device did not publish a fresh runtime snapshot in time.";
export const NEW_HABIT_STARTED_MESSAGE = "A new habit was started on this board.";
export const COMMAND_REJECTED_MESSAGE = "The device rejected the requested change.";

/** Its text is written for people, so `plainProblem` shows it as it is. */
export class PlainError extends Error {}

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
      return new PlainError("The board date changed. Try again.");
    case "habit_changed":
      return new PlainError(`${NEW_HABIT_STARTED_MESSAGE} Try again.`);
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
    throw new PlainError(RESTORE_WAITING_MESSAGE);
  }

  return requireConfirmed(outcome, messages);
}

const LOST_CONNECTION =
  /network request|failed to fetch|load failed|timed out|no answer in time|connection was lost|appears to be offline|could not connect|network is unreachable/i;
const NO_ANSWER = /(did not|didn't) (confirm|publish|answer|finish|clear|start)/i;

const textOf = (error: unknown) => (error instanceof Error ? error.message : "");

/** What went wrong, read from an error's text: the only place that does. */
function problemKind(error: unknown) {
  const text = textOf(error);
  if (LOST_CONNECTION.test(text)) return "no-connection";
  if (text === DEVICE_OFFLINE_MESSAGE) return "board-offline";
  if (text.startsWith(NEW_HABIT_STARTED_MESSAGE)) return "new-habit";
  return NO_ANSWER.test(text) ? "no-answer" : "other";
}

/**
 * Any error as a sentence for people. A server's or a board's own error text names fields nobody
 * has heard of, so it never gets through: then it is `fallback`, which says what to do.
 */
export function plainProblem(error: unknown, fallback: string) {
  if (error instanceof PlainError) return error.message;
  switch (problemKind(error)) {
    case "no-connection":
      return "No connection. Check your internet, then try again.";
    case "board-offline":
      return "Your board is offline. Check that it has power and Wi-Fi, then try again.";
    case "no-answer":
      return "Your board didn't answer in time. Look at the board before you try again.";
    default:
      return fallback;
  }
}

/** As plainProblem, for signing in: the app's own sentences (auth-provider) stay as they are. */
export function plainAuthError(text: string, fallback: string) {
  return /AddOne|internet connection|Your account/.test(text) ? text : plainProblem(new Error(text), fallback);
}

/**
 * What the History page says when saving fails. After a lost connection or no answer the days may
 * still arrive, so those don't claim that nothing was saved.
 */
export function historySaveProblem(error: unknown, { isStartSaved }: { isStartSaved: boolean }) {
  const kind = problemKind(error);
  if (kind === "new-habit") {
    return `${NEW_HABIT_STARTED_MESSAGE} The days on this page belong to the old habit, so they are not saved. Go back and open History again.`;
  }
  const days = {
    "no-connection": "The connection was lost, so your days may not be saved.",
    "board-offline": "Your board is offline, so your days are not saved.",
    "no-answer": "Your board didn't answer in time, so your days may not be saved.",
    other: "Something went wrong, and your days are not saved.",
  }[kind];
  return `${days}${isStartSaved ? " The earlier start is saved." : ""} Your changes are still on this page, so you can try again.`;
}

/** Whether it failed for want of a connection: then the next answer from AddOne shows what really happened. */
export const isLostConnection = (error: unknown) => problemKind(error) === "no-connection";

/** What Home says when a check-in or its Undo fails. It may have reached the board, unless the board was offline. */
export function checkInProblem(error: unknown, { isUndo = false } = {}) {
  switch (problemKind(error)) {
    case "no-connection":
      return isUndo ? "No connection. Today may still be checked in." : "No connection. Your check-in may not have been saved.";
    case "board-offline":
      return "Your board is offline. You can still press its button.";
    case "no-answer":
      return "Your board didn't answer in time. Look at the board before you try again.";
    default:
      return plainProblem(error, "That didn't work. Try again.");
  }
}

/** What settings say when Apply fails. */
export function settingsSaveProblem(error: unknown, { areChangesKept }: { areChangesKept: boolean }) {
  const kind = problemKind(error);
  if (kind === "new-habit") {
    return `${NEW_HABIT_STARTED_MESSAGE} Check its settings, then try again.`;
  }
  if (error instanceof PlainError) return error.message;
  const what = {
    "no-connection": "The connection was lost, so your board may not have your changes.",
    "board-offline": "Your board is offline, so it doesn't have your changes yet.",
    "no-answer": "Your board didn't answer in time, so it may not have your changes.",
    other: "Something went wrong, so your board may not have your changes.",
  }[kind];
  return `${what} ${areChangesKept ? "They are still here, so you can try again." : "To try again, open that board's settings."}`;
}
