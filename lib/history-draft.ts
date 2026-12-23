import { resolveHabitStartLocalDate } from "@/lib/board";
import type { AddOneDevice, HistoryDraftUpdate } from "@/types/addone";

export function collectHistoryDraftUpdates(baseDevice: AddOneDevice, draftDevice: AddOneDevice): HistoryDraftUpdate[] {
  if (!baseDevice.dateGrid || !draftDevice.dateGrid) {
    return [];
  }

  const updates: HistoryDraftUpdate[] = [];
  const habitStartLocalDate = resolveHabitStartLocalDate(draftDevice);

  for (let weekIndex = 0; weekIndex < draftDevice.dateGrid.length; weekIndex += 1) {
    for (let dayIndex = 0; dayIndex < draftDevice.dateGrid[weekIndex].length; dayIndex += 1) {
      if (draftDevice.days[weekIndex][dayIndex] === baseDevice.days[weekIndex][dayIndex]) {
        continue;
      }

      const localDate = draftDevice.dateGrid[weekIndex]?.[dayIndex];
      if (!localDate) {
        continue;
      }

      if (habitStartLocalDate && localDate < habitStartLocalDate) {
        continue;
      }

      updates.push({
        isDone: draftDevice.days[weekIndex][dayIndex],
        localDate,
      });
    }
  }

  return updates;
}

export function collectPastWeekBackfillUpdates(
  draftDevice: AddOneDevice,
  explicitUpdates: HistoryDraftUpdate[],
): HistoryDraftUpdate[] {
  if (!draftDevice.dateGrid) {
    return [];
  }

  const habitStartLocalDate = resolveHabitStartLocalDate(draftDevice);
  if (!habitStartLocalDate) {
    return [];
  }

  const explicitDates = new Set(explicitUpdates.map((update) => update.localDate));
  const updates: HistoryDraftUpdate[] = [];

  for (let weekIndex = 1; weekIndex < draftDevice.dateGrid.length; weekIndex += 1) {
    const weekDates = draftDevice.dateGrid[weekIndex] ?? [];
    const weekDays = draftDevice.days[weekIndex] ?? [];
    const weekHasAnyDone = weekDays.some(Boolean);
    if (weekHasAnyDone) {
      continue;
    }

    const weekHasExplicitUpdate = weekDates.some((localDate) => !!localDate && explicitDates.has(localDate));
    if (weekHasExplicitUpdate) {
      continue;
    }

    const representativeDate = weekDates.find((localDate) => !!localDate && localDate >= habitStartLocalDate);
    if (!representativeDate) {
      continue;
    }

    updates.push({
      isDone: false,
      localDate: representativeDate,
    });
  }

  return updates;
}

export function applyHistoryDraftUpdates(device: AddOneDevice, updates: HistoryDraftUpdate[]) {
  if (updates.length === 0 || !device.dateGrid) {
    return device;
  }

  const days = device.days.map((week) => [...week]);

  for (const update of updates) {
    for (let weekIndex = 0; weekIndex < device.dateGrid.length; weekIndex += 1) {
      const dayIndex = device.dateGrid[weekIndex]?.indexOf(update.localDate) ?? -1;
      if (dayIndex < 0) {
        continue;
      }

      days[weekIndex][dayIndex] = update.isDone;
      break;
    }
  }

  return {
    ...device,
    days,
  };
}

/**
 * What saving sends and what the board has then. The edits are measured against the board as it was
 * when editing began: measured against `current`, a day added meanwhile (a press of the button)
 * would look like one that was taken out here.
 */
export function buildHistorySave(before: AddOneDevice, draft: AddOneDevice, current: AddOneDevice) {
  const edits = collectHistoryDraftUpdates(before, draft);
  const start = resolveHabitStartLocalDate(draft);
  const saved = applyHistoryDraftUpdates(start ? { ...current, habitStartedOnLocal: start } : current, edits);
  const updates = [...edits, ...collectPastWeekBackfillUpdates(saved, edits)];
  return { saved, updates };
}
