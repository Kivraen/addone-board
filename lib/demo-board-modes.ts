// Demo boards do what a board on mode-capable firmware does when the owner
// switches mode (Docs/plans/board-recipes-design.md, "Contract (v1)"): keep every
// logged day, store the new mode, set the goal from this week on (0 for Simple,
// n for Goal) and leave past weeks as they were. Pure.

import { buildBoardCells, buildDayLookup, isSimpleBoard, resolveHabitStartLocalDate } from "@/lib/board";
import { addLocalDays } from "@/lib/board-layout";
import type { AddOneDevice, BoardMode } from "@/types/addone";

const DAY_LOG_WINDOW = 256;

function clampTarget(value: number) {
  return Math.max(1, Math.min(7, Math.round(value)));
}

/** Every day the demo board knows, as the board's day log would hold it. */
function collectDayLog(device: AddOneDevice) {
  const lookup = buildDayLookup(device);
  const dayLog: Record<string, boolean> = { ...(device.dayLog ?? {}) };
  for (let offset = 0; offset < DAY_LOG_WINDOW; offset += 1) {
    const localDate = addLocalDays(device.logicalToday, -offset);
    dayLog[localDate] = lookup(localDate);
  }

  return dayLog;
}

export function switchDemoBoardMode(
  device: AddOneDevice,
  next: { boardMode: BoardMode; weeklyTarget: number },
): AddOneDevice {
  const weeklyTarget = clampTarget(next.weeklyTarget);
  const weekCount = device.dateGrid?.length ?? device.days.length;
  const weekTargets = Array.from({ length: weekCount }, (_, weekIndex) =>
    device.weekTargets?.[weekIndex] ?? device.weeklyTarget,
  );
  weekTargets[device.today.weekIndex] = next.boardMode === "simple" ? 0 : weeklyTarget;

  const switched: AddOneDevice = {
    ...device,
    anchorDate: device.anchorDate ?? resolveHabitStartLocalDate(device) ?? device.logicalToday,
    boardMode: next.boardMode,
    dayLog: collectDayLog(device),
    weeklyTarget,
    weekTargets,
  };

  return recalculateDemoTotals(switched);
}

/** Totals as the cloud would report them after the board's next snapshot. */
export function recalculateDemoTotals(device: AddOneDevice): AddOneDevice {
  const cells = buildBoardCells(device);
  if (isSimpleBoard(device)) {
    const lookup = buildDayLookup(device);
    const anchor = device.anchorDate ?? resolveHabitStartLocalDate(device) ?? device.logicalToday;
    let recordedDaysTotal = 0;
    for (let offset = 0; offset < DAY_LOG_WINDOW; offset += 1) {
      const localDate = addLocalDays(device.logicalToday, -offset);
      if (localDate < anchor) break;
      if (lookup(localDate)) recordedDaysTotal += 1;
    }

    return { ...device, recordedDaysTotal };
  }

  return {
    ...device,
    recordedDaysTotal: cells.slice(0, 7).flat().filter((cell) => cell === "done").length,
    successfulWeeksTotal: cells[7].filter((cell) => cell === "weekSuccess").length,
  };
}
