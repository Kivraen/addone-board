import { resolveHabitStartLocalDate } from "@/lib/board";
import { startOfWeek } from "@/lib/runtime-board-projection";
import {
  AddOneDevice,
  DeviceHistoryFreshnessState,
  PendingDeviceMirrorState,
  TodayToggleSession,
} from "@/types/addone";

export interface DeviceHistoryView {
  currentWeekCompleted: number;
  currentWeekTarget: number;
  device: AddOneDevice;
  freshnessState: DeviceHistoryFreshnessState;
  habitWeeksTotal: number | null;
  isCurrentWeekSuccessful: boolean;
  recordedDaysTotal: number;
  successfulWeeksTotal: number;
  visibleFillPercentage: number;
}

function cloneDays(days: boolean[][]) {
  return days.map((week) => [...week]);
}

function cloneWeekTargets(weekTargets: number[] | null | undefined) {
  return Array.isArray(weekTargets) ? [...weekTargets] : weekTargets ?? null;
}

function weekTargetsMatch(left: number[] | null | undefined, right: number[] | null | undefined) {
  if (!Array.isArray(left) && !Array.isArray(right)) {
    return true;
  }

  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
    return false;
  }

  return left.every((value, index) => value === right[index]);
}

function daysMatch(left: boolean[][] | undefined, right: boolean[][] | undefined) {
  if (!left || !right) {
    return left === right;
  }

  if (left.length !== right.length) {
    return false;
  }

  for (let weekIndex = 0; weekIndex < left.length; weekIndex += 1) {
    if (left[weekIndex]?.length !== right[weekIndex]?.length) {
      return false;
    }

    for (let dayIndex = 0; dayIndex < left[weekIndex].length; dayIndex += 1) {
      if (left[weekIndex][dayIndex] !== right[weekIndex][dayIndex]) {
        return false;
      }
    }
  }

  return true;
}

function canApplyPendingMirror(device: AddOneDevice, pending?: PendingDeviceMirrorState | null) {
  if (!pending || hasNewerRevision(device, pending)) {
    return false;
  }

  if (!pending.currentWeekStart) {
    return true;
  }

  return device.dateGrid?.[0]?.[0] === pending.currentWeekStart;
}

export function resolveWeekTarget(
  device: Pick<AddOneDevice, "weeklyTarget" | "weekTargets">,
  weekIndex: number,
) {
  return device.weekTargets?.[weekIndex] ?? device.weeklyTarget;
}

export const resolveDeviceWeekTarget = resolveWeekTarget;

export function deviceMatchesSavedHabitMetadata(
  device: Pick<AddOneDevice, "dailyMinimum" | "name" | "today" | "weekTargets" | "weeklyTarget">,
  target: {
    dailyMinimum: string;
    name: string;
    weeklyTarget?: number;
  },
) {
  if (device.dailyMinimum !== target.dailyMinimum) {
    return false;
  }

  if (device.name !== target.name) {
    return false;
  }

  if (target.weeklyTarget === undefined) {
    return true;
  }

  return device.weeklyTarget === target.weeklyTarget;
}

function currentWeekVisibleDone(
  device: Pick<
    AddOneDevice,
    "dateGrid" | "days" | "habitStartedOnLocal" | "historyEraStartedAt" | "resetTime" | "timezone" | "today"
  >,
  dayIndex: number,
) {
  if (!device.days[device.today.weekIndex]?.[dayIndex]) {
    return false;
  }

  const habitStartLocalDate = resolveHabitStartLocalDate(device as AddOneDevice);
  const localDate = device.dateGrid?.[device.today.weekIndex]?.[dayIndex];
  return !habitStartLocalDate || !localDate || localDate >= habitStartLocalDate;
}

export function currentWeekCompletedCount(
  device: Pick<
    AddOneDevice,
    "dateGrid" | "days" | "habitStartedOnLocal" | "historyEraStartedAt" | "resetTime" | "timezone" | "today"
  >,
) {
  return device.days[device.today.weekIndex]
    .slice(0, device.today.dayIndex + 1)
    .filter((_, dayIndex) => currentWeekVisibleDone(device, dayIndex)).length;
}

export function isCurrentWeekSuccessful(
  device: Pick<
    AddOneDevice,
    | "dateGrid"
    | "days"
    | "habitStartedOnLocal"
    | "historyEraStartedAt"
    | "resetTime"
    | "timezone"
    | "today"
    | "weeklyTarget"
    | "weekTargets"
  >,
) {
  return currentWeekCompletedCount(device) >= resolveWeekTarget(device, device.today.weekIndex);
}

function currentLocalDate(device: Pick<AddOneDevice, "dateGrid" | "today">) {
  return device.dateGrid?.[device.today.weekIndex]?.[device.today.dayIndex] ?? null;
}

/** Starting a new habit begins a new history. A missing start time says nothing, so it passes. */
export function isSameHabit(
  before: Pick<AddOneDevice, "historyEraStartedAt">,
  current: Pick<AddOneDevice, "historyEraStartedAt">,
) {
  if (!before.historyEraStartedAt || !current.historyEraStartedAt) return true;
  return Date.parse(before.historyEraStartedAt) === Date.parse(current.historyEraStartedAt);
}

export function createTodayToggleSession(
  device: AddOneDevice,
  params: {
    desiredState: boolean;
    localDate: string;
    startedAt?: number;
  },
): TodayToggleSession {
  const wasDone = device.days[device.today.weekIndex]?.[device.today.dayIndex] ?? false;
  const optimisticDevice = applyPendingTodayState(device, params.desiredState);
  const recordedDelta = params.desiredState === wasDone ? 0 : params.desiredState ? 1 : -1;
  const successfulWeeksDelta =
    isCurrentWeekSuccessful(optimisticDevice) === isCurrentWeekSuccessful(device)
      ? 0
      : isCurrentWeekSuccessful(optimisticDevice)
        ? 1
        : -1;

  return {
    desiredState: params.desiredState,
    localDate: params.localDate,
    phase: "applying",
    startedAt: params.startedAt ?? Date.now(),
    confirmedAt: null,
    optimisticSnapshot: {
      days: cloneDays(optimisticDevice.days),
      recordedDaysTotal: Math.max(0, device.recordedDaysTotal + recordedDelta),
      successfulWeeksTotal: Math.max(0, device.successfulWeeksTotal + successfulWeeksDelta),
    },
    rollbackSnapshot: {
      days: cloneDays(device.days),
      recordedDaysTotal: device.recordedDaysTotal,
      successfulWeeksTotal: device.successfulWeeksTotal,
    },
  };
}

export function applyPendingTodayState(device: AddOneDevice, pendingTodayState?: boolean): AddOneDevice {
  if (pendingTodayState === undefined) {
    return device;
  }

  const currentState = device.days[device.today.weekIndex]?.[device.today.dayIndex];
  if (currentState === undefined || currentState === pendingTodayState) {
    return device;
  }

  const days = cloneDays(device.days);
  days[device.today.weekIndex][device.today.dayIndex] = pendingTodayState;

  return {
    ...device,
    days,
  };
}

function canApplyTodayToggleSession(device: AddOneDevice, session?: TodayToggleSession | null) {
  if (!session) {
    return false;
  }

  return currentLocalDate(device) === session.localDate;
}

function resolveTodayToggleSnapshot(session: TodayToggleSession) {
  return session.phase === "reverting" ? session.rollbackSnapshot : session.optimisticSnapshot;
}

export function applyTodayToggleSession(device: AddOneDevice, session?: TodayToggleSession | null): AddOneDevice {
  if (!session || !canApplyTodayToggleSession(device, session)) {
    return device;
  }

  const snapshot = resolveTodayToggleSnapshot(session);

  return {
    ...device,
    days: cloneDays(snapshot.days),
    recordedDaysTotal: snapshot.recordedDaysTotal,
    successfulWeeksTotal: snapshot.successfulWeeksTotal,
  };
}

export function getDayStateByLocalDate(
  device: Pick<AddOneDevice, "dateGrid" | "days" | "dayLog">,
  localDate: string,
) {
  for (let weekIndex = 0; weekIndex < (device.dateGrid?.length ?? 0); weekIndex += 1) {
    const week = device.dateGrid?.[weekIndex];
    if (!week) {
      continue;
    }

    for (let dayIndex = 0; dayIndex < week.length; dayIndex += 1) {
      if (week[dayIndex] === localDate) {
        return device.days[weekIndex]?.[dayIndex];
      }
    }
  }

  // Older days of a Simple board live only in the board's day log.
  return device.dayLog?.[localDate];
}

export function deviceMatchesTodayToggleSession(device: AddOneDevice, session?: TodayToggleSession | null) {
  if (!session || !canApplyTodayToggleSession(device, session)) {
    return false;
  }

  const snapshot = resolveTodayToggleSnapshot(session);
  const expectedDayState = snapshot.days[device.today.weekIndex]?.[device.today.dayIndex];

  return (
    getDayStateByLocalDate(device, session.localDate) === expectedDayState &&
    device.recordedDaysTotal === snapshot.recordedDaysTotal &&
    device.successfulWeeksTotal === snapshot.successfulWeeksTotal
  );
}

export function applyPendingMirrorState(device: AddOneDevice, pending?: PendingDeviceMirrorState | null): AddOneDevice {
  if (!canApplyPendingMirror(device, pending)) {
    return device;
  }

  const next: AddOneDevice = {
    ...device,
  };

  if (pending?.days && !daysMatch(device.days, pending.days)) {
    next.days = cloneDays(pending.days);
  }

  if (pending?.boardMode !== undefined && (device.boardMode ?? "goal") !== pending.boardMode) {
    next.boardMode = pending.boardMode;
  }

  if (pending?.dayLog && Object.entries(pending.dayLog).some(([localDate, done]) => device.dayLog?.[localDate] !== done)) {
    next.dayLog = { ...(device.dayLog ?? {}), ...pending.dayLog };
  }

  if (pending?.name !== undefined && pending.name !== device.name) {
    next.name = pending.name;
  }

  if (pending?.dailyMinimum !== undefined && pending.dailyMinimum !== device.dailyMinimum) {
    next.dailyMinimum = pending.dailyMinimum;
  }

  if (pending?.habitStartedOnLocal !== undefined && pending.habitStartedOnLocal !== device.habitStartedOnLocal) {
    next.habitStartedOnLocal = pending.habitStartedOnLocal;
  }

  if (pending?.recordedDaysTotal !== undefined && pending.recordedDaysTotal !== device.recordedDaysTotal) {
    next.recordedDaysTotal = pending.recordedDaysTotal;
  }

  if (
    pending?.successfulWeeksTotal !== undefined &&
    pending.successfulWeeksTotal !== device.successfulWeeksTotal
  ) {
    next.successfulWeeksTotal = pending.successfulWeeksTotal;
  }

  if (pending?.weeklyTarget !== undefined && pending.weeklyTarget !== device.weeklyTarget) {
    next.weeklyTarget = pending.weeklyTarget;
  }

  if (pending?.weekTargets !== undefined && !weekTargetsMatch(device.weekTargets, pending.weekTargets)) {
    next.weekTargets = cloneWeekTargets(pending.weekTargets);
  } else if (
    pending?.weeklyTarget !== undefined &&
    pending?.weekTargets === undefined &&
    Array.isArray(device.weekTargets) &&
    device.weekTargets[device.today.weekIndex] !== pending.weeklyTarget
  ) {
    const nextWeekTargets = cloneWeekTargets(device.weekTargets);
    if (nextWeekTargets) {
      nextWeekTargets[device.today.weekIndex] = pending.weeklyTarget;
      next.weekTargets = nextWeekTargets;
    }
  }

  return next;
}

export const overlayPendingDeviceMirror = applyPendingMirrorState;

function hasNewerRevision(device: Pick<AddOneDevice, "runtimeRevision">, pending: PendingDeviceMirrorState) {
  return pending.madeOnRevision !== undefined && device.runtimeRevision > pending.madeOnRevision;
}

/** Whether the pending state is done with: the board shows it, or has moved on from it. */
export function deviceMatchesPendingMirrorState(device: AddOneDevice, pending?: PendingDeviceMirrorState | null) {
  if (!pending || hasNewerRevision(device, pending)) {
    return true;
  }

  if (pending.currentWeekStart && device.dateGrid?.[0]?.[0] !== pending.currentWeekStart) {
    return false;
  }

  if (pending.days && !daysMatch(device.days, pending.days)) {
    return false;
  }

  if (pending.boardMode !== undefined && (device.boardMode ?? "goal") !== pending.boardMode) {
    return false;
  }

  if (pending.dayLog && Object.entries(pending.dayLog).some(([localDate, done]) => getDayStateByLocalDate(device, localDate) !== done)) {
    return false;
  }

  if (pending.name !== undefined && device.name !== pending.name) {
    return false;
  }

  if (pending.dailyMinimum !== undefined && device.dailyMinimum !== pending.dailyMinimum) {
    return false;
  }

  if (
    pending.habitStartedOnLocal !== undefined &&
    device.habitStartedOnLocal !== pending.habitStartedOnLocal
  ) {
    return false;
  }

  if (
    pending.recordedDaysTotal !== undefined &&
    device.recordedDaysTotal !== pending.recordedDaysTotal
  ) {
    return false;
  }

  if (
    pending.successfulWeeksTotal !== undefined &&
    device.successfulWeeksTotal !== pending.successfulWeeksTotal
  ) {
    return false;
  }

  if (pending.weeklyTarget !== undefined && device.weeklyTarget !== pending.weeklyTarget) {
    return false;
  }

  if (pending.weekTargets !== undefined && !weekTargetsMatch(device.weekTargets, pending.weekTargets)) {
    return false;
  }

  if (
    pending.weekTargets === undefined &&
    pending.weeklyTarget !== undefined &&
    resolveWeekTarget(device, device.today.weekIndex) !== pending.weeklyTarget
  ) {
    return false;
  }

  return true;
}

export const deviceMatchesPendingMirror = deviceMatchesPendingMirrorState;

function visibleBoardFillPercentage(device: AddOneDevice) {
  const habitStartLocalDate = resolveHabitStartLocalDate(device);
  let visibleCompleted = 0;
  let visibleDays = 0;

  for (let weekIndex = 0; weekIndex < device.days.length; weekIndex += 1) {
    const isPastWeek = weekIndex > device.today.weekIndex;
    const isCurrentWeek = weekIndex === device.today.weekIndex;
    const visibleRows = isPastWeek ? 7 : isCurrentWeek ? device.today.dayIndex + 1 : 0;

    for (let dayIndex = 0; dayIndex < visibleRows; dayIndex += 1) {
      const localDate = device.dateGrid?.[weekIndex]?.[dayIndex];
      if (habitStartLocalDate && localDate && localDate < habitStartLocalDate) {
        continue;
      }

      visibleDays += 1;
      if (device.days[weekIndex]?.[dayIndex]) {
        visibleCompleted += 1;
      }
    }
  }

  return visibleDays === 0 ? 0 : Math.round((visibleCompleted / visibleDays) * 100);
}

function totalHabitWeeks(device: AddOneDevice) {
  const habitStartLocalDate = resolveHabitStartLocalDate(device);
  if (!habitStartLocalDate) {
    return null;
  }

  const habitStartWeek = startOfWeek(habitStartLocalDate, device.weekStart);
  const currentWeek = startOfWeek(device.logicalToday, device.weekStart);
  const daysBetween = Math.round(
    (new Date(`${currentWeek}T00:00:00.000Z`).getTime() -
      new Date(`${habitStartWeek}T00:00:00.000Z`).getTime()) /
      86_400_000,
  );
  const elapsedWeeks = Math.floor(Math.max(daysBetween, 0) / 7) + 1;
  return Math.max(elapsedWeeks, device.successfulWeeksTotal);
}

export function resolveDeviceHistoryView(
  device: AddOneDevice,
  options?: {
    pendingMirror?: PendingDeviceMirrorState | null;
    todayToggleSession?: TodayToggleSession | null;
  },
): DeviceHistoryView {
  const mirroredDevice = applyPendingMirrorState(device, options?.pendingMirror);
  const projectedDevice = applyTodayToggleSession(mirroredDevice, options?.todayToggleSession);
  const currentWeekCompleted = currentWeekCompletedCount(projectedDevice);
  const currentWeekTarget = resolveWeekTarget(projectedDevice, projectedDevice.today.weekIndex);

  return {
    currentWeekCompleted,
    currentWeekTarget,
    device: projectedDevice,
    freshnessState: options?.pendingMirror ? "mirror_pending" : device.needsSnapshotRefresh ? "projected_stale" : "fully_settled",
    habitWeeksTotal: totalHabitWeeks(mirroredDevice),
    isCurrentWeekSuccessful: currentWeekCompleted >= currentWeekTarget,
    recordedDaysTotal: projectedDevice.recordedDaysTotal,
    successfulWeeksTotal: projectedDevice.successfulWeeksTotal,
    visibleFillPercentage: visibleBoardFillPercentage(projectedDevice),
  };
}

export const buildDeviceHistoryView = resolveDeviceHistoryView;
