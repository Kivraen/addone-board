import { resolveHabitStartLocalDate } from "@/lib/board";
import { resolveDeviceWeekTarget } from "@/lib/device-history-view";
import { AddOneDevice } from "@/types/addone";

export function resolveEditorWeekTargets(device: AddOneDevice) {
  const weekCount = device.dateGrid?.length ?? device.days.length;
  return Array.from({ length: weekCount }, (_, weekIndex) => resolveDeviceWeekTarget(device, weekIndex));
}

export function preserveCurrentWeekTarget(device: AddOneDevice, weekTargets: number[] | null) {
  if (!Array.isArray(weekTargets) || weekTargets.length === 0) {
    return weekTargets;
  }

  const nextWeekTargets = [...weekTargets];
  // This week always has a goal; the server refuses 0 for it.
  nextWeekTargets[0] = resolveDeviceWeekTarget(device, 0) || device.weeklyTarget;
  return nextWeekTargets;
}

export function applyBackdatedHabitStartTarget(
  device: AddOneDevice,
  habitStartedOnLocal: string,
  weeklyTarget: number,
  previousHabitStartLocalDateOverride?: string | null,
) {
  const previousHabitStartLocalDate = previousHabitStartLocalDateOverride ?? resolveHabitStartLocalDate(device);
  const nextDevice: AddOneDevice = {
    ...device,
    habitStartedOnLocal,
  };

  if (
    !previousHabitStartLocalDate ||
    habitStartedOnLocal >= previousHabitStartLocalDate ||
    !device.dateGrid
  ) {
    return nextDevice;
  }

  const nextWeekTargets = resolveEditorWeekTargets(device);

  for (let weekIndex = 1; weekIndex < device.dateGrid.length; weekIndex += 1) {
    const weekDates = device.dateGrid[weekIndex] ?? [];
    const hadVisibleHistoryInWeek = weekDates.some((localDate) => localDate >= previousHabitStartLocalDate);
    const hasVisibleHistoryInWeek = weekDates.some((localDate) => localDate >= habitStartedOnLocal);
    const exposesOnlyNewWeek = !hadVisibleHistoryInWeek && hasVisibleHistoryInWeek;

    if (exposesOnlyNewWeek) {
      nextWeekTargets[weekIndex] = weeklyTarget;
    }
  }

  return {
    ...nextDevice,
    weekTargets: preserveCurrentWeekTarget(device, nextWeekTargets),
  };
}

/**
 * The goals to save, for the weeks `current` shows. The two can be a week apart: a draft from Sunday
 * saved after midnight belongs to the board of the new week, so goals are matched by date.
 */
export function finalizeHistoryDraftWeekTargetsForSave(
  current: AddOneDevice,
  draft: Pick<AddOneDevice, "dateGrid" | "days" | "weekTargets">,
) {
  const drafted = draft.weekTargets;
  if (!Array.isArray(drafted) || drafted.length !== draft.days.length) {
    return null;
  }

  const draftedByWeek = new Map(draft.dateGrid?.map((week, weekIndex) => [week[0], drafted[weekIndex]]));
  const weekTargets =
    current.dateGrid && draft.dateGrid
      ? current.dateGrid.map((week, weekIndex) => draftedByWeek.get(week[0]) ?? resolveDeviceWeekTarget(current, weekIndex))
      : [...drafted];
  return preserveCurrentWeekTarget(current, weekTargets);
}
