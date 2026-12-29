import { paletteById } from "@/constants/palettes";
import { daysBetween, simpleCellForDate, simpleDateForCell } from "@/lib/board-layout";
import { getLogicalToday } from "@/lib/runtime-board-projection";
import { AddOneDevice, BoardMode, BoardPalette, HighlightTarget, PixelCellState, SharedBoard } from "@/types/addone";

const BOARD_ROWS = 8;
const BOARD_COLS = 21;

export function getMergedPalette(paletteId: string, customPalette?: Partial<BoardPalette>): BoardPalette {
  return {
    ...paletteById[paletteId],
    ...customPalette,
  };
}

function emptyBoard(): PixelCellState[][] {
  return Array.from({ length: BOARD_ROWS }, () => Array.from({ length: BOARD_COLS }, () => "future" as PixelCellState));
}

function completedCount(days: boolean[], visibleDayCount: number): number {
  return days.slice(0, visibleDayCount).filter(Boolean).length;
}

/**
 * Which start-week rule the board runs. Boards with the recipe engine (firmware 2.0.0 on) judge
 * the start week from the start date; older boards (1.0.x, all production boards in 2026-12)
 * still use the first-done-day grace, so the app draws each the way its board does.
 * Delete this switch, and the first-done-day branch, once no pre-2.0.0 boards remain.
 */
export function judgesStartWeekFromStartDate(entity: { recipeCaps?: number | null }) {
  return (entity.recipeCaps ?? 0) >= 1;
}

/**
 * Whether a past week that begins before the habit start stays dark instead of red.
 * - Start-date rule (2026-12-14): judged only if the goal could still be reached from the start
 *   date (the days from the start to Sunday, start day included, reach the goal).
 * - First-done-day rule (firmware before 2.0.0, unchanged): graced when nothing was done in it,
 *   or the first done day came too late to reach the goal.
 */
function resolveFirstWeekGrace(params: {
  fromStartDate: boolean;
  inEraDone: boolean[];
  isPastWeek: boolean;
  resolvedWeeklyTarget: number;
  visibleInEraDays: number;
}) {
  const { fromStartDate, inEraDone, isPastWeek, resolvedWeeklyTarget, visibleInEraDays } = params;
  if (!isPastWeek || visibleInEraDays >= 7) {
    return false;
  }
  if (fromStartDate) {
    return visibleInEraDays < resolvedWeeklyTarget;
  }
  const latestAllowedStart = BOARD_ROWS - 1 - resolvedWeeklyTarget;
  const earliestRecordedDay = inEraDone.findIndex(Boolean);
  return earliestRecordedDay < 0 || earliestRecordedDay > latestAllowedStart;
}

export function resolveHabitStartLocalDate(entity: AddOneDevice | SharedBoard) {
  if ("habitStartedOnLocal" in entity && entity.habitStartedOnLocal) {
    return entity.habitStartedOnLocal;
  }

  if (!("historyEraStartedAt" in entity) || !entity.historyEraStartedAt) {
    return null;
  }

  return getLogicalToday(entity.timezone, entity.resetTime, new Date(entity.historyEraStartedAt));
}

// The goal this week. A week without a goal (0, a Simple stretch) falls back to the remembered goal.
export function resolveCurrentWeekTarget(
  entity: Pick<AddOneDevice | SharedBoard, "today" | "weekTargets" | "weeklyTarget">,
) {
  return entity.weekTargets?.[entity.today.weekIndex] || entity.weeklyTarget;
}

/** The mode the board confirmed. No recipe in the snapshot is Goal, drawn exactly as before. */
export function resolveBoardMode(entity: { boardMode?: BoardMode | null }): BoardMode {
  return entity.boardMode === "simple" ? "simple" : "goal";
}

export function isSimpleBoard(entity: { boardMode?: BoardMode | null }) {
  return resolveBoardMode(entity) === "simple";
}

/** The date the Simple layout counts from: the board's anchor, else the habit start, else today. */
export function resolveSimpleAnchor(entity: AddOneDevice | SharedBoard) {
  return entity.anchorDate || resolveHabitStartLocalDate(entity) || entity.logicalToday;
}

type DayEntity = Pick<AddOneDevice | SharedBoard, "dateGrid" | "dayLog" | "days">;

/** A lookup by local date: the 21x7 grid first (it carries pending edits), then the board's day log. */
export function buildDayLookup(entity: DayEntity) {
  const grid = new Map<string, boolean>();
  entity.dateGrid?.forEach((week, weekIndex) =>
    week.forEach((localDate, dayIndex) => {
      if (localDate) {
        grid.set(localDate, Boolean(entity.days[weekIndex]?.[dayIndex]));
      }
    }),
  );
  const log = entity.dayLog ?? null;
  return (localDate: string) => grid.get(localDate) ?? log?.[localDate] ?? false;
}

export function isDayDoneOn(entity: DayEntity, localDate: string) {
  return buildDayLookup(entity)(localDate);
}

/** Sets one day, in the grid when the grid holds that date, else in the day log. */
export function setDayDoneOn<T extends AddOneDevice | SharedBoard>(entity: T, localDate: string, done: boolean): T {
  for (let weekIndex = 0; weekIndex < (entity.dateGrid?.length ?? 0); weekIndex += 1) {
    const dayIndex = entity.dateGrid?.[weekIndex]?.indexOf(localDate) ?? -1;
    if (dayIndex >= 0) {
      const days = entity.days.map((week) => [...week]);
      days[weekIndex][dayIndex] = done;
      return { ...entity, days };
    }
  }

  return { ...entity, dayLog: { ...(entity.dayLog ?? {}), [localDate]: done } };
}

/** The date of a Simple cell, or null when that cell holds no day. May be after today. */
export function simpleCellDate(entity: AddOneDevice | SharedBoard, row: number, col: number) {
  return simpleDateForCell({ anchor: resolveSimpleAnchor(entity), col, row, today: entity.logicalToday });
}

function buildSimpleBoardCells(entity: AddOneDevice | SharedBoard): PixelCellState[][] {
  const cells = emptyBoard();
  const anchor = resolveSimpleAnchor(entity);
  const lookup = buildDayLookup(entity);

  for (let col = 0; col < BOARD_COLS; col += 1) {
    for (let row = 0; row < BOARD_ROWS; row += 1) {
      const localDate = simpleDateForCell({ anchor, col, row, today: entity.logicalToday });
      if (!localDate || localDate > entity.logicalToday) {
        continue;
      }

      cells[row][col] = lookup(localDate) ? "done" : "socket";
    }
  }

  return cells;
}

/** Where today's light is on the board. */
export function todayCell(entity: AddOneDevice | SharedBoard): { col: number; row: number } | null {
  if (!isSimpleBoard(entity)) {
    return { col: entity.today.weekIndex, row: entity.today.dayIndex };
  }

  const anchor = resolveSimpleAnchor(entity);
  for (let col = 0; col < BOARD_COLS; col += 1) {
    for (let row = 0; row < BOARD_ROWS; row += 1) {
      if (simpleDateForCell({ anchor, col, row, today: entity.logicalToday }) === entity.logicalToday) return { col, row };
    }
  }
  return null;
}

export function isCellBeforeHabitStart(entity: AddOneDevice | SharedBoard, row: number, col: number) {
  if (row > 6 || isSimpleBoard(entity)) {
    return false;
  }

  const habitStartLocalDate = resolveHabitStartLocalDate(entity);
  const localDate = entity.dateGrid?.[col]?.[row];
  return Boolean(habitStartLocalDate && localDate && localDate < habitStartLocalDate);
}

export function buildBoardCells(entity: AddOneDevice | SharedBoard): PixelCellState[][] {
  if (isSimpleBoard(entity)) {
    return buildSimpleBoardCells(entity);
  }

  const cells = emptyBoard();
  const { today, weeklyTarget, days, weekTargets } = entity;
  const habitStartLocalDate = resolveHabitStartLocalDate(entity);
  const fromStartDate = judgesStartWeekFromStartDate(entity);

  for (let col = 0; col < BOARD_COLS; col += 1) {
    const isPastWeek = col > today.weekIndex;
    const isCurrentWeek = col === today.weekIndex;
    const visibleDays = isPastWeek ? 7 : isCurrentWeek ? today.dayIndex + 1 : 0;
    let completed = 0;
    let visibleInEraDays = 0;
    // Only days inside the era count toward the goal and the start-week rule (as on the board).
    const inEraDone = Array.from({ length: 7 }, () => false);

    for (let row = 0; row < 7; row += 1) {
      if (row >= visibleDays) {
        continue;
      }

      cells[row][col] = days[col][row] ? "done" : "socket";

      // Days before the era are drawn as the board draws them; only the goal judging skips them.
      const localDate = entity.dateGrid?.[col]?.[row];
      if (habitStartLocalDate && localDate && localDate < habitStartLocalDate) {
        continue;
      }

      visibleInEraDays += 1;
      if (days[col][row]) {
        completed += 1;
        inEraDone[row] = true;
      }
    }

    if (visibleInEraDays > 0) {
      const resolvedWeeklyTarget = weekTargets?.[col] ?? weeklyTarget;
      if (resolvedWeeklyTarget === 0) {
        // A week without a goal (the board was Simple then): its status stays dark.
        cells[7][col] = "socket";
      } else if (completed >= resolvedWeeklyTarget) {
        cells[7][col] = "weekSuccess";
      } else if (
        isPastWeek &&
        !resolveFirstWeekGrace({
          fromStartDate,
          inEraDone,
          isPastWeek,
          resolvedWeeklyTarget,
          visibleInEraDays,
        })
      ) {
        cells[7][col] = "weekFail";
      } else {
        cells[7][col] = "socket";
      }
    }
  }

  return cells;
}

export function getTodayHighlight(entity: AddOneDevice | SharedBoard): HighlightTarget {
  if (isSimpleBoard(entity)) {
    const cell = simpleCellForDate({
      anchor: resolveSimpleAnchor(entity),
      date: entity.logicalToday,
      today: entity.logicalToday,
    });
    return cell ?? { row: 0, col: 0 };
  }

  return {
    row: entity.today.dayIndex,
    col: entity.today.weekIndex,
  };
}

/** Simple history rule: any day from the era start to today can be toggled. */
/** How far back the history editor may change a Simple day: the cloud takes dates up to 167 days before today. */
export const SIMPLE_HISTORY_MAX_DAYS_BACK = 167;

export function canToggleSimpleDay(device: AddOneDevice | SharedBoard, localDate: string | null): localDate is string {
  if (!localDate || localDate > device.logicalToday || localDate < resolveSimpleAnchor(device)) {
    return false;
  }
  return daysBetween(localDate, device.logicalToday) <= SIMPLE_HISTORY_MAX_DAYS_BACK;
}

export function toggleHistoryCell(device: AddOneDevice, row: number, col: number): AddOneDevice {
  if (isSimpleBoard(device)) {
    const localDate = simpleCellDate(device, row, col);
    if (!canToggleSimpleDay(device, localDate)) {
      return device;
    }

    return setDayDoneOn(device, localDate, !isDayDoneOn(device, localDate));
  }

  if (row > 6 || col < device.today.weekIndex) {
    return device;
  }

  if (col === device.today.weekIndex && row > device.today.dayIndex) {
    return device;
  }

  if (isCellBeforeHabitStart(device, row, col)) {
    return device;
  }

  const days = device.days.map((week) => [...week]);
  days[col][row] = !days[col][row];

  return {
    ...device,
    days,
  };
}

export function toggleToday(device: AddOneDevice): AddOneDevice {
  const { dayIndex, weekIndex } = device.today;
  const days = device.days.map((week) => [...week]);
  days[weekIndex][dayIndex] = !days[weekIndex][dayIndex];

  return {
    ...device,
    days,
  };
}

export function targetStatusLabel(device: AddOneDevice | SharedBoard): string {
  const currentWeekDays = device.days[device.today.weekIndex];
  const habitStartLocalDate = resolveHabitStartLocalDate(device);
  const completed = currentWeekDays.slice(0, device.today.dayIndex + 1).filter((isDone, dayIndex) => {
    if (!isDone) {
      return false;
    }

    const localDate = device.dateGrid?.[device.today.weekIndex]?.[dayIndex];
    return !habitStartLocalDate || !localDate || localDate >= habitStartLocalDate;
  }).length;
  return `${completed}/${resolveCurrentWeekTarget(device)} this week`;
}
