import { boardLabels } from "@/lib/owned-boards";
import { AddOneDevice, DeviceOnboardingSession } from "@/types/addone";

export function preferredRecoveryRestoreStrategy(params: {
  hasCurrentBoardRestore: boolean;
  hasLocalRestoreSource: boolean;
}) {
  const { hasCurrentBoardRestore, hasLocalRestoreSource } = params;

  if (hasCurrentBoardRestore) {
    return "current_board";
  }

  if (hasLocalRestoreSource) {
    return "local";
  }

  return "none";
}

export interface ReplacementRestoreCandidate {
  boardId: string;
  boardName: string;
  deviceId: string;
  deviceName: string;
  /** The habit was kept in the app until now: no old board leaves the account. */
  inApp: boolean;
}

export function listReplacementRestoreCandidates(devices: AddOneDevice[], targetDeviceId?: string | null) {
  if (!targetDeviceId) {
    return [] as ReplacementRestoreCandidate[];
  }

  // Two boards can have the same habit, and picking the wrong one here loses days.
  const labels = boardLabels(devices);
  const candidates = new Map<string, ReplacementRestoreCandidate>();

  for (const device of devices) {
    if (device.id === targetDeviceId || device.accountRemovalState !== "active" || !device.boardId) {
      continue;
    }

    if (candidates.has(device.boardId)) {
      continue;
    }

    candidates.set(device.boardId, {
      boardId: device.boardId,
      boardName: labels[device.id],
      deviceId: device.id,
      deviceName: device.name,
      inApp: device.inApp === true,
    });
  }

  return Array.from(candidates.values());
}

export function isDeviceControlReady(device: Pick<AddOneDevice, "accountRemovalState" | "isLive" | "recoveryState">) {
  return device.accountRemovalState === "active" && device.isLive && device.recoveryState === "ready";
}

export function isDeviceRecovering(device: Pick<AddOneDevice, "recoveryState">) {
  return device.recoveryState === "recovering";
}

export function needsDeviceRecovery(device: Pick<AddOneDevice, "recoveryState">) {
  return device.recoveryState === "needs_recovery";
}

export function recoveryRequiresBoardRestore(device: Pick<AddOneDevice, "recoveryState">) {
  return device.recoveryState === "needs_recovery" || device.recoveryState === "recovering";
}

export function preserveRecoveringDeviceDisplayState(
  device: AddOneDevice,
  stableDevice?: AddOneDevice | null,
) {
  if (!stableDevice || device.accountRemovalState !== "active" || device.recoveryState !== "recovering") {
    return device;
  }

  return {
    ...device,
    customPalette: stableDevice.customPalette,
    dailyMinimum: stableDevice.dailyMinimum,
    dateGrid: stableDevice.dateGrid,
    days: stableDevice.days,
    habitStartedOnLocal: stableDevice.habitStartedOnLocal,
    isProjectedBeyondSnapshot: stableDevice.isProjectedBeyondSnapshot,
    lastSnapshotAt: stableDevice.lastSnapshotAt,
    logicalToday: stableDevice.logicalToday,
    name: stableDevice.name,
    needsSnapshotRefresh: stableDevice.needsSnapshotRefresh,
    paletteId: stableDevice.paletteId,
    recordedDaysTotal: stableDevice.recordedDaysTotal,
    successfulWeeksTotal: stableDevice.successfulWeeksTotal,
    today: stableDevice.today,
    weekTargets: stableDevice.weekTargets,
    weeklyTarget: stableDevice.weeklyTarget,
  };
}

/** A session names its board once it is claimed. One for new hardware (`onboarding`) is handled by recoverySessionUsesReplacementDevice. */
export function recoverySessionIsForDevice(
  deviceId: string,
  session?: Pick<DeviceOnboardingSession, "deviceId" | "flowKind"> | null,
) {
  return !session?.deviceId || session.flowKind !== "recovery" || session.deviceId === deviceId;
}

export function recoverySessionNeedsFinalization(
  device: Pick<AddOneDevice, "isLive" | "recoveryState">,
  session?: Pick<DeviceOnboardingSession, "finalizedAt" | "status"> | null,
) {
  return !!session && session.status === "claimed" && !session.finalizedAt && device.isLive && device.recoveryState === "ready";
}

export function recoverySessionUsesReplacementDevice(params: {
  expectedDeviceId: string;
  session?: Pick<DeviceOnboardingSession, "deviceId" | "flowKind" | "status"> | null;
}) {
  const { expectedDeviceId, session } = params;

  if (!session || session.flowKind !== "onboarding") {
    return false;
  }

  if (!(session.status === "awaiting_cloud" || session.status === "claimed")) {
    return false;
  }

  return !!session.deviceId && session.deviceId !== expectedDeviceId;
}

export function canExitRecoveryFlow(params: {
  device: Pick<AddOneDevice, "isLive" | "recoveryState">;
  session?: Pick<DeviceOnboardingSession, "finalizedAt" | "status"> | null;
  hasRequestedAutoRestore: boolean;
  isRestoringBoard: boolean;
  hasFinalizedRecoverySession: boolean;
}) {
  const { device, hasFinalizedRecoverySession, hasRequestedAutoRestore, isRestoringBoard, session } = params;

  if (!device.isLive || device.recoveryState !== "ready") {
    return false;
  }

  if (!(session?.status === "claimed" || session?.status === "awaiting_cloud" || hasRequestedAutoRestore || isRestoringBoard)) {
    return false;
  }

  return Boolean(session?.finalizedAt || hasFinalizedRecoverySession);
}
