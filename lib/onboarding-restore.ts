import { encodeDayLog, recipeForMode } from "@/lib/board-recipe";
import { sanitizeCustomPalette } from "@/lib/device-settings";
import { AddOneDevice, OnboardingRestoreSource } from "@/types/addone";

export function captureOnboardingRestoreSource(device: AddOneDevice): OnboardingRestoreSource {
  return {
    boardId: device.boardId,
    capturedAt: new Date().toISOString(),
    dateGrid: device.dateGrid?.map((week) => [...week]),
    days: device.days.map((week) => [...week]),
    habitStartedOnLocal: device.habitStartedOnLocal,
    logicalToday: device.logicalToday,
    recordedDaysTotal: device.recordedDaysTotal,
    sourceRuntimeRevision: device.runtimeRevision,
    successfulWeeksTotal: device.successfulWeeksTotal,
    today: { ...device.today },
    weekTargets: device.weekTargets ? [...device.weekTargets] : null,
    ...(device.recipeCaps && device.recipeCaps >= 1
      ? {
          anchorDate: device.anchorDate ?? null,
          boardMode: device.boardMode ?? "goal",
          recipeCaps: device.recipeCaps,
        }
      : {}),
    ...(device.dayLog ? { dayLog: { ...device.dayLog } } : {}),
    settings: {
      autoBrightness: device.autoBrightness,
      brightness: device.brightness,
      customPalette: sanitizeCustomPalette(device.customPalette),
      dailyMinimum: device.dailyMinimum,
      name: device.name,
      paletteId: device.paletteId,
      resetTime: device.resetTime,
      rewardEnabled: device.rewardEnabled,
      rewardTrigger: device.rewardTrigger,
      rewardType: device.rewardType,
      timezone: device.timezone,
      weeklyTarget: device.weeklyTarget,
    },
    sourceDeviceId: device.id,
    sourceDeviceName: device.name,
  };
}

export function buildRestoreSnapshotSettings(source: OnboardingRestoreSource) {
  return {
    // The receiving board keeps its own light sensor choice: it may not have a sensor. With automatic
    // brightness the number was the sensor's upper limit, not a level the owner chose.
    ...(source.settings.autoBrightness ? {} : { brightness: source.settings.brightness }),
    day_reset_time: `${source.settings.resetTime}:00`,
    name: source.settings.name,
    palette_custom: sanitizeCustomPalette(source.settings.customPalette),
    palette_preset: source.settings.paletteId,
    reward_enabled: source.settings.rewardEnabled,
    reward_trigger: source.settings.rewardTrigger,
    reward_type: source.settings.rewardType,
    timezone: source.settings.timezone.trim(),
    weekly_target: source.settings.weeklyTarget,
    // A board that can run modes reported its recipe and era start; they go back as they came.
    ...(source.boardMode ? { recipe: recipeForMode(source.boardMode) } : {}),
    ...(source.boardMode && source.anchorDate ? { anchor_date: source.anchorDate } : {}),
  };
}

/** The snapshot's day log, for restore_board_snapshot_to_device_from_app's p_day_log (null for old boards). */
export function buildRestoreSnapshotDayLog(source: OnboardingRestoreSource) {
  if (!source.dayLog) {
    return null;
  }

  // The 21x7 grid wins over the log for the days it holds, as on the board.
  const days: Record<string, boolean> = { ...source.dayLog };
  source.dateGrid?.forEach((week, col) =>
    week.forEach((localDate, row) => {
      if (localDate && localDate <= source.logicalToday) {
        days[localDate] = Boolean(source.days[col]?.[row]);
      }
    }),
  );
  return encodeDayLog({ days, end: source.logicalToday });
}

export function buildRestoreSnapshotCommand(source: OnboardingRestoreSource) {
  const currentWeekStart = source.dateGrid?.[0]?.[0] ?? null;
  if (!currentWeekStart) {
    throw new Error("The saved board is missing its current week start.");
  }

  return {
    boardDays: source.days.map((week) => [...week]),
    boardId: source.boardId,
    currentWeekStart,
    dayLog: buildRestoreSnapshotDayLog(source),
    habitStartedOnLocal: source.habitStartedOnLocal,
    settings: buildRestoreSnapshotSettings(source),
    sourceRuntimeRevision: source.sourceRuntimeRevision,
    todayRow: source.today.dayIndex,
    weekTargets: source.weekTargets ? [...source.weekTargets] : null,
  };
}
