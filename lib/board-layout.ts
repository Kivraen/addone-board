// Where a day sits on the 8x21 board, for both board modes. Pure: no imports.
//
// Simple (Docs/plans/board-recipes-design.md, "Contract (v1)"): anchor A (era
// start), today T, day d, n = d - A >= 0, bT = floor((T - A) / 8):
//   column = bT - floor(n / 8), row = n mod 8, drawn when 0 <= column <= 20.
// No status row: all 8 rows are days. Newest column on the left.
//
// Goal: the calendar-week layout the board has always had. Column 0 is the
// week holding today, column c is c weeks back; row = day of that week (0..6,
// from the board's week start); row 7 is the week's status.
//
// The board computes the same thing; the shared cases in
// tests/fixtures/board-layout/ keep the two in step.

export const BOARD_COLUMNS = 21;
export const BOARD_ROWS = 8;
export const SIMPLE_BLOCK = 8;
export const GOAL_DAYS_PER_COLUMN = 7;

export interface BoardCell {
  col: number;
  row: number;
}

const DAY_MS = 86_400_000;
const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;

function toUtcMs(localDate: string) {
  return Date.UTC(Number(localDate.slice(0, 4)), Number(localDate.slice(5, 7)) - 1, Number(localDate.slice(8, 10)));
}

export function isLocalDate(value: unknown): value is string {
  if (typeof value !== "string" || !LOCAL_DATE.test(value)) {
    return false;
  }

  const ms = toUtcMs(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string) {
  return Math.round((toUtcMs(to) - toUtcMs(from)) / DAY_MS);
}

export function addLocalDays(localDate: string, offset: number) {
  return new Date(toUtcMs(localDate) + offset * DAY_MS).toISOString().slice(0, 10);
}

/** The Simple cell for `date`, or null when it is not drawn. Days after today in today's column are drawn (unlit). */
export function simpleCellForDate(input: { anchor: string; date: string; today: string }): BoardCell | null {
  const sinceAnchorToday = daysBetween(input.anchor, input.today);
  const n = daysBetween(input.anchor, input.date);
  if (sinceAnchorToday < 0 || n < 0) {
    return null;
  }

  const todayBlock = Math.floor(sinceAnchorToday / SIMPLE_BLOCK);
  const col = todayBlock - Math.floor(n / SIMPLE_BLOCK);
  if (col < 0 || col >= BOARD_COLUMNS) {
    return null;
  }

  return { col, row: n % SIMPLE_BLOCK };
}

/** The date a Simple cell shows, or null when the cell is before the anchor or out of the grid. May be after today. */
export function simpleDateForCell(input: { anchor: string; col: number; row: number; today: string }): string | null {
  const { col, row } = input;
  if (!Number.isInteger(col) || !Number.isInteger(row) || col < 0 || col >= BOARD_COLUMNS || row < 0 || row >= SIMPLE_BLOCK) {
    return null;
  }

  const sinceAnchorToday = daysBetween(input.anchor, input.today);
  if (sinceAnchorToday < 0) {
    return null;
  }

  const block = Math.floor(sinceAnchorToday / SIMPLE_BLOCK) - col;
  if (block < 0) {
    return null;
  }

  return addLocalDays(input.anchor, block * SIMPLE_BLOCK + row);
}

/** The Goal cell for `date`, given the first day of the week holding today. Null outside the 21 weeks. */
export function goalCellForDate(input: { currentWeekStart: string; date: string }): BoardCell | null {
  const offset = daysBetween(input.currentWeekStart, input.date);
  const weeksBack = 0 - Math.floor(offset / GOAL_DAYS_PER_COLUMN) || 0;
  const row = offset - Math.floor(offset / GOAL_DAYS_PER_COLUMN) * GOAL_DAYS_PER_COLUMN;
  if (weeksBack < 0 || weeksBack >= BOARD_COLUMNS) {
    return null;
  }

  return { col: weeksBack, row };
}

export function goalDateForCell(input: { col: number; currentWeekStart: string; row: number }): string | null {
  const { col, row } = input;
  if (!Number.isInteger(col) || !Number.isInteger(row) || col < 0 || col >= BOARD_COLUMNS || row < 0 || row >= GOAL_DAYS_PER_COLUMN) {
    return null;
  }

  return addLocalDays(input.currentWeekStart, -col * GOAL_DAYS_PER_COLUMN + row);
}

/** The oldest day a Simple board still draws (the first day of column 20, never before the anchor). */
export function simpleOldestDrawnDate(input: { anchor: string; today: string }) {
  const sinceAnchorToday = daysBetween(input.anchor, input.today);
  if (sinceAnchorToday < 0) {
    return null;
  }

  const block = Math.max(0, Math.floor(sinceAnchorToday / SIMPLE_BLOCK) - (BOARD_COLUMNS - 1));
  return addLocalDays(input.anchor, block * SIMPLE_BLOCK);
}

/** The first day of the week holding `localDate` (Monday unless the board starts weeks on Sunday). */
export function weekStartOf(localDate: string, weekStart: "monday" | "sunday" = "monday") {
  const weekday = new Date(toUtcMs(localDate)).getUTCDay();
  const startDay = weekStart === "sunday" ? 0 : 1;
  return addLocalDays(localDate, -((weekday - startDay + 7) % 7));
}

/**
 * Where a day is drawn for either mode, or null when it is not drawn: out of the grid,
 * or (Simple only) before the anchor. Weekly goal draws days before the era too.
 */
export function cellForDay(input: {
  anchor: string;
  day: string;
  mode: "simple" | "goal";
  today: string;
  weekStart?: "monday" | "sunday";
}): BoardCell | null {
  if (input.mode === "simple") {
    // Simple starts at the anchor; Weekly goal draws earlier days too (only its goal judging respects the era).
    if (daysBetween(input.anchor, input.day) < 0) {
      return null;
    }
    return simpleCellForDate({ anchor: input.anchor, date: input.day, today: input.today });
  }

  return goalCellForDate({ currentWeekStart: weekStartOf(input.today, input.weekStart), date: input.day });
}
