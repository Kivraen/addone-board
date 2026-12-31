// How friends do this week, for "Friends this week" on Home. Pure, so the tests can load it on its own.

import type { SharedBoard } from "../../types/addone";
import { checkedInToday, completedWeek, isBehindMe, lastLitDay } from "./today";

const DAY_MS = 86_400_000;
/** Without a lit day for this long nobody waits for them, and they can't be nudged either. */
const QUIET_DAYS = 14;

export type WeekBoard = Pick<SharedBoard, "boardMode" | "days" | "lastActivityAt" | "lastSnapshotAt" | "lastCheckInAt" | "logicalToday" | "today" | "weeklyTarget" | "weekTargets">;

export interface FriendWeek {
  /** Lit days this week. */
  count: number;
  /** Monday to Sunday. */
  days: boolean[];
  done: boolean;
  /** Null: a habit without a goal. */
  goal: number | null;
  isReached: boolean;
  /** No lit day for two weeks. */
  isQuiet: boolean;
  /** After a missed day, today and every other day that is left are needed for the goal. */
  isTight: boolean;
  /** Monday is 0. */
  today: number;
  toGo: number;
}

const localDate = (at: Date) => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;

export function friendWeek(board: WeekBoard, now = new Date()): FriendWeek {
  const { dayIndex, weekIndex } = board.today;
  const own = Date.parse(board.logicalToday);
  const mine = Date.parse(localDate(now));
  // A board that is away stays in its day: the days since then have gone by, too.
  const since = Number.isNaN(own) || isBehindMe(board, now) ? 0 : Math.max(0, Math.round((mine - own) / DAY_MS));
  const isThisWeek = dayIndex + since <= 6;
  const today = (dayIndex + since) % 7;
  const days = Array.from({ length: 7 }, (_, day) => isThisWeek && day <= dayIndex && board.days[weekIndex]?.[day] === true);
  const count = days.filter(Boolean).length;
  const target = (isThisWeek && board.weekTargets?.[weekIndex]) || board.weeklyTarget;
  const goal = board.boardMode === "simple" || !(target > 0) ? null : target;
  const done = checkedInToday(board, now);
  const toGo = goal === null ? 0 : Math.max(0, goal - count);
  const isReached = completedWeek(board, now) !== null;
  const missed = days.slice(0, today).some((isLit) => !isLit);
  const isQuiet = mine - lastLitDay(board) > QUIET_DAYS * DAY_MS;
  return { count, days, done, goal, isQuiet, isReached, isTight: !done && !isQuiet && missed && toGo > 0 && toGo === 7 - today, today, toGo };
}

/** In a few words, under the lights of the week. */
export function weekText({ count, goal, isReached, isTight, toGo }: FriendWeek): string {
  if (isReached) return "Goal reached";
  if (isTight) return toGo === 1 ? "Needs today" : "Needs every day";
  if (goal !== null) return `${count} of ${goal}`;
  return count === 1 ? "1 day" : `${count} days`;
}

/** Whose week is about to be lost comes first, then who hasn't done today, then who has done today or reached the goal, then who has been quiet. */
export function weekRank({ done, isQuiet, isReached, isTight }: FriendWeek): number {
  if (isTight) return 0;
  if (done || isReached) return 2;
  return isQuiet ? 3 : 1;
}
