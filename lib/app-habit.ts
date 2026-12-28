// A habit without a board (`inApp`): what the app says when one can't start,
// and which way a new board takes it over. Plain data in, plain data out.

import { PlainError } from "@/lib/device-command-messages";
import type { AddOneDevice } from "@/types/addone";

export type AppHabitRefusal = "closed" | "full" | "has_board" | "too_many";

/** Why start_app_habit or keep_habit_in_app said no, in words. */
export const APP_HABIT_REFUSALS: Record<AppHabitRefusal, string> = {
  closed: "Habits without a board can’t start right now. Try again another day.",
  full: "Many people started today. Try again tomorrow.",
  has_board: "You have a board. Its habit is on Home.",
  too_many: "You started a few habits today. Try again tomorrow.",
};

type StartedHabit = { dailyMinimum: string; habitName: string; weeklyTarget: number | null };

/**
 * Starts a habit. After a try that ended without an answer the habit may be there already, with
 * what was typed then, and the server hands that one back: what is typed now is saved on it.
 */
export function createAppHabitStarter<TAnswer extends { deviceId: string | null; status: "ok" | AppHabitRefusal }>(ports: {
  save(deviceId: string, habit: StartedHabit): Promise<unknown>;
  start(habit: StartedHabit): Promise<TAnswer>;
}) {
  let mayBeThere = false;
  return async (habit: StartedHabit) => {
    const isRetry = mayBeThere;
    mayBeThere = true;
    const answer = await ports.start(habit);
    if (isRetry && answer.status === "ok" && answer.deviceId) await ports.save(answer.deviceId, habit);
    mayBeThere = false;
    return answer;
  };
}

/** How a habit goes from the app onto a board: over the board's own days only when its owner said so. */
export type AppHabitMove = { replacesDays: boolean };

/** The board turned out to have days, so nothing was moved: only its owner can say that they may go. */
export class BoardHasDaysError extends PlainError {}

/** Why move_app_habit_to_board said no, in words; null for anything else. */
export function appHabitMoveProblem(message: string) {
  if (/This board has days of its own/.test(message)) {
    return new BoardHasDaysError("The board has days of its own, so your habit stays in the app. You can move it in the board’s settings.");
  }
  return /This habit is no longer in the app/.test(message) ? new PlainError("The habit isn’t in the app anymore. It’s on another board or was deleted.") : null;
}

/**
 * Asked again after a lost answer, the board has the habit already. Its report may be in by now, and
 * another one could take long, so then the board's own yes to the first request is enough.
 */
export function isMoveAskedAgain(target: Pick<AddOneDevice, "boardId">, sourceBoardId: string | null | undefined, appHabit: AppHabitMove | undefined) {
  return Boolean(appHabit && sourceBoardId && target.boardId === sourceBoardId);
}

type NewBoard = Pick<AddOneDevice, "dayLog" | "days" | "id" | "inApp" | "lastReportAt" | "recordedDaysTotal">;

/** The count and the report are read side by side, so either may be the newer one. */
export function hasOwnDays(board: Pick<AddOneDevice, "dayLog" | "days" | "recordedDaysTotal">) {
  return board.recordedDaysTotal > 0 || board.days.some((week) => week.some(Boolean)) || Object.values(board.dayLog ?? {}).some(Boolean);
}

/** Whether the board said which days it holds after it joined at `addedAt`. Before that, no days only means not known. */
export function hasReportedSince(board: Pick<AddOneDevice, "lastReportAt">, addedAt: string | null | undefined) {
  return Boolean(addedAt && board.lastReportAt && Date.parse(board.lastReportAt) > Date.parse(addedAt));
}

/**
 * What happens to the habit in the app once a new board is in the account:
 * `move` it onto the empty board without asking, `ask` when the board has
 * days of its own that a move would replace, `wait` until the board has said
 * whether it does, `null` when there is no habit.
 */
export function appHabitForNewBoard(
  devices: readonly Pick<AddOneDevice, "accountRemovalState" | "boardId" | "id" | "inApp" | "name">[],
  board: NewBoard,
  addedAt: string | null | undefined,
): { boardId: string; deviceId: string; name: string; way: "ask" | "move" | "wait" } | null {
  const habit = devices.find((device) => device.inApp && device.accountRemovalState === "active" && device.boardId && device.id !== board.id);
  if (!habit?.boardId || board.inApp) return null;
  const way = hasOwnDays(board) ? "ask" : hasReportedSince(board, addedAt) ? "move" : "wait";
  return { boardId: habit.boardId, deviceId: habit.id, name: habit.name, way };
}
