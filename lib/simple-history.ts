// History editing for a Simple board. Pure.
//
// The grid is the board's: 21 columns of 8 days counted from the anchor, newest
// column on the left. Any day from the era start (anchor) to today can be
// toggled; there is no week goal, no status row and no moving the start date.

import { canToggleSimpleDay, isDayDoneOn, setDayDoneOn, simpleCellDate } from "@/lib/board";
import { BOARD_COLUMNS, SIMPLE_BLOCK } from "@/lib/board-layout";
import type { AddOneDevice, HistoryDraftUpdate } from "@/types/addone";

/** The 8 dates of one Simple column, top to bottom; null where the cell holds no day. */
export function simpleColumnDates(device: AddOneDevice, col: number): (string | null)[] {
  return Array.from({ length: SIMPLE_BLOCK }, (_, row) => simpleCellDate(device, row, col));
}

/** Columns that hold at least one editable day (0 = the column with today). */
export function simpleEditableColumnCount(device: AddOneDevice) {
  let count = 0;
  for (let col = 0; col < BOARD_COLUMNS; col += 1) {
    if (simpleColumnDates(device, col).some((localDate) => canToggleSimpleDay(device, localDate))) {
      count = col + 1;
    }
  }

  return Math.max(1, count);
}

/** Every editable day whose state differs between the saved board and the draft. */
export function collectSimpleHistoryUpdates(base: AddOneDevice, draft: AddOneDevice): HistoryDraftUpdate[] {
  const updates: HistoryDraftUpdate[] = [];
  for (let col = 0; col < BOARD_COLUMNS; col += 1) {
    for (const localDate of simpleColumnDates(draft, col)) {
      if (!canToggleSimpleDay(draft, localDate)) {
        continue;
      }

      const isDone = isDayDoneOn(draft, localDate);
      if (isDone !== isDayDoneOn(base, localDate)) {
        updates.push({ isDone, localDate });
      }
    }
  }

  return updates;
}

export function applySimpleHistoryUpdates(device: AddOneDevice, updates: HistoryDraftUpdate[]) {
  return updates.reduce((next, update) => setDayDoneOn(next, update.localDate, update.isDone), device);
}

/** Updates the 21x7 grid does not hold (older days), as a day-log patch for the pending mirror. */
export function simpleDayLogPatch(device: AddOneDevice, updates: HistoryDraftUpdate[]) {
  const inGrid = new Set(device.dateGrid?.flat() ?? []);
  const patch: Record<string, boolean> = {};
  for (const update of updates) {
    if (!inGrid.has(update.localDate)) {
      patch[update.localDate] = update.isDone;
    }
  }

  return Object.keys(patch).length > 0 ? patch : undefined;
}
