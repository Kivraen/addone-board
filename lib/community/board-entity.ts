// A community board as the shared board code reads it (a SharedBoard), so a
// Simple board draws as Simple and a Goal board as Goal, through the same
// buildBoardCells / boardStatsForMode the Friends cards use. A snapshot:
// "today" is the snapshot's day (the RPCs give no time zone). recipe_id,
// anchor_date and day_log come from m2_community_reads_modes; a backend
// without them draws every card as Goal.
//
// A Goal card judges its weeks from the board's own start (anchor_date, the
// start the board judges from), so weeks before it stay dark as on the
// board. The RPCs carry one goal for the habit, not the board's goal per
// week: a board whose goal changed, or that had Simple weeks, can still show
// a past week judged with today's goal (see the week judging review).
// A board that doesn't report its start is judged from the first lit day in
// view: the weeks before it stay dark, because an empty week from before
// someone began is not a missed one.
// Only boards with the recipe engine report anchor_date, so a card with one
// judges its start week from the start date and one without it the way
// firmware before 2.0.0 does (judgesStartWeekFromStartDate in lib/board.ts).

import { paletteById } from "@/constants/palettes";
import { buildDayLookup, isSimpleBoard, resolveSimpleAnchor } from "@/lib/board";
import { addLocalDays, daysBetween, simpleDateForCell } from "@/lib/board-layout";
import { parseDayLog } from "@/lib/board-recipe";
import {
  CELEBRATION_TRANSITION_OPTIONS,
  CELEBRATION_TRANSITION_SPEED_OPTIONS,
  DEFAULT_CELEBRATION_DWELL_SECONDS,
  DEFAULT_CELEBRATION_TRANSITION,
  DEFAULT_CELEBRATION_TRANSITION_SPEED,
} from "@/lib/celebration-transitions";
import type { SharedBoard } from "@/types/addone";

import type { CommunityBoard, FollowingBoard } from "./types";

function dateGridFrom(currentWeekStart: string) {
  return Array.from({ length: 21 }, (_, weekIndex) =>
    Array.from({ length: 7 }, (_, dayIndex) => addLocalDays(currentWeekStart, weekIndex * -7 + dayIndex)),
  );
}

/** The first lit day in view, or the board's today when nothing is lit. */
function firstLitDay(days: boolean[][], dateGrid: string[][], today: string) {
  return days.reduce(
    (first, week, weekIndex) =>
      week.reduce((earliest, done, dayIndex) => (done && dateGrid[weekIndex][dayIndex] < earliest ? dateGrid[weekIndex][dayIndex] : earliest), first),
    today,
  );
}

export function communityBoardEntity(board: CommunityBoard): SharedBoard | null {
  if (!board.grid) return null;
  const { days, todayRow, currentWeekStart } = board.grid;
  // Without the week's dates the Simple layout cannot place days: draw the
  // 21x7 grid as Goal, the picture older apps draw.
  const datesKnown = Boolean(currentWeekStart);
  const mode = datesKnown ? board.mode : "goal";
  const recordedDaysTotal = days.flat().filter(Boolean).length;
  const dateGrid = currentWeekStart ? dateGridFrom(currentWeekStart) : undefined;
  // Where the judging of weeks starts.
  const start =
    currentWeekStart && dateGrid ? board.anchorDate ?? firstLitDay(days, dateGrid, addLocalDays(currentWeekStart, todayRow)) : null;
  // Past weeks whose goal was met by days from the start on (the green
  // weeks of the card; days before the start never count).
  const successfulWeeksTotal = days
    .slice(1)
    .filter((week, index) =>
      week.filter((done, dayIndex) => done && (!start || !dateGrid || dateGrid[index + 1][dayIndex] >= start)).length >=
      board.weeklyTarget,
    ).length;

  return {
    celebrationEnabled: false,
    celebrationDwellSeconds: DEFAULT_CELEBRATION_DWELL_SECONDS,
    celebrationTransition: DEFAULT_CELEBRATION_TRANSITION,
    celebrationTransitionSpeed: DEFAULT_CELEBRATION_TRANSITION_SPEED,
    customPalette: board.customPalette,
    id: board.boardId,
    viewerMembershipId: "",
    ownerAvatarUrl: board.avatarUrl,
    ownerName: board.displayName,
    habitName: board.habitName ?? "",
    habitStartedOnLocal: mode === "goal" ? start : null,
    // No online status or check-in time for community followers.
    syncState: "offline",
    lastSnapshotAt: null,
    lastActivityAt: board.lastActivityAt,
    lastCheckInAt: board.lastCheckInAt,
    recordedDaysTotal,
    successfulWeeksTotal,
    weeklyTarget: board.weeklyTarget,
    weekTargets: null,
    paletteId: paletteById[board.paletteId] ? board.paletteId : "classic",
    days,
    dateGrid,
    logicalToday: currentWeekStart ? addLocalDays(currentWeekStart, todayRow) : "",
    today: { weekIndex: 0, dayIndex: todayRow },
    boardMode: mode,
    // Only firmware with the recipe engine reports its start (anchor_date).
    recipeCaps: board.anchorDate ? 1 : 0,
    anchorDate: mode === "simple" ? board.anchorDate : null,
    dayLog: mode === "simple" ? parseDayLog(board.dayLog)?.days ?? null : null,
  };
}

/** The dates of the lit days the board shows: 21 weeks of a Goal board, 21 columns of eight days of a Simple one. */
function litDates(board: SharedBoard, dateGrid: string[][]): string[] {
  if (!isSimpleBoard(board)) {
    return dateGrid.flatMap((week, weekIndex) => week.filter((_, dayIndex) => board.days[weekIndex]?.[dayIndex]));
  }
  const isLit = buildDayLookup(board);
  const anchor = resolveSimpleAnchor(board);
  return Array.from({ length: 21 * 8 }, (_, cell) => simpleDateForCell({ anchor, col: Math.floor(cell / 8), row: cell % 8, today: board.logicalToday }))
    .filter((date): date is string => date !== null && date <= board.logicalToday && isLit(date));
}

/**
 * How long someone has kept at it, from the lights on the board: "54 days",
 * "in 9 weeks". The weeks run from the first lit one to the present one, also
 * when the board hasn't reported for a while: an old picture must not say
 * "this week". Never a total since the first day. Null while nothing is lit.
 */
export function keptUp(board: SharedBoard, now = new Date()): { days: string; weeks: string } | null {
  const weekStart = board.dateGrid?.[0]?.[0];
  let lit: number;
  let weeks: number;
  if (board.dateGrid && weekStart) {
    const dates = litDates(board, board.dateGrid);
    const mine = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    // One day of difference can be the time zones.
    const present = daysBetween(board.logicalToday, mine) > 1 ? mine : board.logicalToday;
    const weekOf = (date: string) => Math.floor(daysBetween(weekStart, date) / 7);
    const first = dates.reduce((earliest, date) => (date < earliest ? date : earliest), present);
    lit = dates.length;
    weeks = weekOf(present) - weekOf(first) + 1;
  } else {
    lit = board.days.flat().filter(Boolean).length;
    weeks = board.days.reduce((last, week, weekIndex) => (week.some(Boolean) ? weekIndex + 1 : last), 1);
  }
  if (lit === 0) return null;
  return { days: lit === 1 ? "1 day" : `${lit} days`, weeks: weeks === 1 ? "this week" : `in ${weeks} weeks` };
}

/**
 * A community board I follow, as a Friends card: the same card as a
 * share-code board, with my own flash settings, keyed by board id (there is
 * no device id). Never live: no online dot, no check-in time.
 */
/** The synthetic membership id of a community board card; never sent to the server. */
export const COMMUNITY_MEMBERSHIP_PREFIX = "community:";

/** Each read gives the boards that didn't change as they were. So do these, and only the cards of the others are drawn again. */
const followed = new WeakMap<FollowingBoard, SharedBoard | null>();

export function followingBoardEntity(board: FollowingBoard): SharedBoard | null {
  const known = followed.get(board);
  if (known !== undefined) return known;
  const entity = toFollowingEntity(board);
  followed.set(board, entity);
  return entity;
}

function toFollowingEntity(board: FollowingBoard): SharedBoard | null {
  const base = communityBoardEntity(board);
  if (!base) return null;
  const transition = CELEBRATION_TRANSITION_OPTIONS.find((option) => option.id === board.flashTransition)?.id;
  const speed = CELEBRATION_TRANSITION_SPEED_OPTIONS.find((option) => option.id === board.flashTransitionSpeed)?.id;
  return {
    ...base,
    source: "community",
    // The Friends board settings screen finds a board by this id.
    viewerMembershipId: `${COMMUNITY_MEMBERSHIP_PREFIX}${board.boardId}`,
    ownerUserId: board.ownerUserId,
    boardId: board.boardId,
    ownerHandle: board.handle,
    celebrationEnabled: board.flashEnabled,
    celebrationTransition: transition ?? DEFAULT_CELEBRATION_TRANSITION,
    celebrationTransitionSpeed: speed ?? DEFAULT_CELEBRATION_TRANSITION_SPEED,
    celebrationDwellSeconds: board.flashDwellSeconds ?? DEFAULT_CELEBRATION_DWELL_SECONDS,
  };
}
