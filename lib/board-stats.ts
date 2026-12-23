// Home stats per board mode. Pure.
//
// Goal: This week (x / goal), Weeks at goal, Days logged — unchanged.
// Simple: Streak, Days logged, Last 30 days (x / 30).
//
// `boardStatsForMode` also serves a friend's card (SharedBoard): it needs only
// the fields both owned and shared boards carry.

import { addLocalDays } from "@/lib/board-layout";
import { buildDayLookup, isSimpleBoard, resolveCurrentWeekTarget, resolveHabitStartLocalDate, resolveSimpleAnchor } from "@/lib/board";
import type { AddOneDevice, SharedBoard } from "@/types/addone";

export const SIMPLE_RECENT_WINDOW_DAYS = 30;
// The longest stretch the app can see: the board's day log holds 256 days.
const STREAK_LOOKBACK_DAYS = 256;

export interface SimpleBoardStats {
  daysLogged: number;
  /** Logged or not for each of the last 30 days, oldest first (days before the era start are false). */
  last30Days: boolean[];
  last30: number;
  streak: number;
}

export type BoardStats =
  | {
      daysLogged: number;
      mode: "goal";
      thisWeek: number;
      thisWeekTarget: number;
      weeksAtGoal: number;
    }
  | ({ mode: "simple" } & SimpleBoardStats);

type StatsEntity = AddOneDevice | SharedBoard;

/**
 * Streak: logged days in a row ending today, or ending yesterday while today
 * is still open. Days logged: every logged day of this era (the cloud total
 * when it knows more than the board's window). Last 30 days: logged days among
 * today and the 29 before it.
 */
export function simpleBoardStats(entity: StatsEntity): SimpleBoardStats {
  const lookup = buildDayLookup(entity);
  const today = entity.logicalToday;
  const anchor = resolveSimpleAnchor(entity);
  const inEra = (localDate: string) => localDate >= anchor && localDate <= today;

  let streak = 0;
  let cursor = lookup(today) ? today : addLocalDays(today, -1);
  while (streak < STREAK_LOOKBACK_DAYS && inEra(cursor) && lookup(cursor)) {
    streak += 1;
    cursor = addLocalDays(cursor, -1);
  }

  const last30Days = Array.from({ length: SIMPLE_RECENT_WINDOW_DAYS }, (_, index) => {
    const localDate = addLocalDays(today, index - (SIMPLE_RECENT_WINDOW_DAYS - 1));
    return inEra(localDate) && lookup(localDate);
  });

  let localDaysLogged = 0;
  for (let offset = 0; offset < STREAK_LOOKBACK_DAYS; offset += 1) {
    const localDate = addLocalDays(today, -offset);
    if (!inEra(localDate)) {
      break;
    }

    if (lookup(localDate)) {
      localDaysLogged += 1;
    }
  }

  return {
    daysLogged: Math.max(localDaysLogged, entity.recordedDaysTotal ?? 0),
    last30: last30Days.filter(Boolean).length,
    last30Days,
    streak,
  };
}

function goalCurrentWeekCount(entity: StatsEntity) {
  const habitStart = resolveHabitStartLocalDate(entity);
  const week = entity.today.weekIndex;
  return (entity.days[week] ?? []).slice(0, entity.today.dayIndex + 1).filter((done, dayIndex) => {
    const localDate = entity.dateGrid?.[week]?.[dayIndex];
    return done && (!habitStart || !localDate || localDate >= habitStart);
  }).length;
}

/** The stats a board shows for its mode. For a friend's card, pass the SharedBoard as it comes. */
export function boardStatsForMode(entity: StatsEntity): BoardStats {
  if (isSimpleBoard(entity)) {
    return { mode: "simple", ...simpleBoardStats(entity) };
  }

  return {
    daysLogged: entity.recordedDaysTotal,
    mode: "goal",
    thisWeek: goalCurrentWeekCount(entity),
    thisWeekTarget: resolveCurrentWeekTarget(entity),
    weeksAtGoal: entity.successfulWeeksTotal,
  };
}
