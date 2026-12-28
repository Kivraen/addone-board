// The owned-device read model: "the board as displayed".
//
// Plain data in, plain data out. The hook in hooks/use-devices.ts is the adapter that feeds it
// from the query cache and the stores; nothing in here reads a store, the clock or the network.
//
// Overlay precedence (later steps see the result of earlier ones):
//
//   List level - resolveOwnedDeviceReadModel
//   1. onboarding-pending  (cloud only) a board still finalising onboarding is listed only while
//                          it is the board of the active onboarding session
//   2. hidden-while-removing (cloud only) a board being removed is not listed
//   3. conflict recovery   a ready board whose runtime revision is still the marked one shows as
//                          needs_recovery (syncing when live, offline otherwise)
//   4. connectivity issue  a board that is still ready after step 3 and whose timestamps have
//                          not moved since the mark shows as syncing while the check is young;
//                          once confirmed or older than the checking window it shows syncing
//                          only if the cloud still calls it live
//   5. last ready state    a recovering board keeps the board content it last showed while ready
//   6. active board        the selected id, else the first listed board. Boards are listed in
//                          home-page order (lib/owned-boards.ts: the person's own order, then claim date)
//
//   Board level - displayOwnedDevice
//   7. pending mirror      what the app asked the board to become, until a snapshot matches;
//                          skipped when the mirror was made for a different current week
//   8. today toggle session the optimistic (or rolled back) today cell and totals; replaces
//                          days and both totals, so it wins over the mirror for those fields;
//                          skipped when the session was made for a different local day
//
// Cleanup decisions (`stale`) say which store entries no longer apply. Steps 3 and 4 are judged
// against the listed boards before any overlay (after step 2); pending mirrors and toggle
// sessions against the listed boards after step 5. Cleanup decisions and the selected-board
// correction are made only once the list is loaded (`loaded`): before the first fetch answers,
// or when it failed with nothing cached, an empty list says nothing about which boards exist,
// and acting on it would wipe the persisted conflict marks and the selected board on every
// cold start. A loaded empty list (the account really has no boards) is still cleaned up.

import { deviceMatchesPendingMirror, deviceMatchesTodayToggleSession, DeviceHistoryView, resolveDeviceHistoryView } from "@/lib/device-history-view";
import { preserveRecoveringDeviceDisplayState } from "@/lib/device-recovery";
import { orderOwnedDevices } from "@/lib/owned-boards";
import { AddOneDevice, PendingDeviceMirrorState, SyncState, TodayToggleSession } from "@/types/addone";

export const CONNECTIVITY_CHECKING_MS = 10_000;

export type OwnedDeviceMode = "cloud" | "demo";

export type ConnectivityIssueMark = {
  lastSeenAt: string | null;
  lastSnapshotAt: string | null;
  lastSyncAt: string | null;
  markedAt: number;
  phase: "checking" | "confirmed";
};

export type OwnedDeviceOverlays = {
  /** The selected board: the demo store's id in demo mode, the UI store's id in cloud mode. */
  activeDeviceId: string | null;
  /** The order the person gave their boards (lib/owned-boards.ts, boardOrderKey). */
  boardOrder?: readonly string[];
  connectivityIssueByDevice: Record<string, ConnectivityIssueMark | undefined>;
  hiddenRemovingDeviceIds: Record<string, true | undefined>;
  /** Each board as it was last listed while active and ready (see `nextLastReadyByDevice`). */
  lastReadyByDevice: Record<string, AddOneDevice | undefined>;
  /** The setup page is open. Only then is a board listed whose setup isn't finished. */
  isSetupOpen: boolean;
  onboardingDeviceId: string | null;
  onboardingSessionId: string | null;
  pendingMirrorByDevice: Record<string, PendingDeviceMirrorState | undefined>;
  recoveryNeededRevisionByDevice: Record<string, number | undefined>;
  todayToggleSessionByDevice: Record<string, TodayToggleSession | undefined>;
};

export type OwnedDeviceReadModelInput = {
  /** The boards as fetched (cloud) or as held by the demo store (demo). */
  fetched: AddOneDevice[];
  /**
   * Whether `fetched` is a real answer: cloud mode, the device query has data (fresh or cached,
   * also after a later refetch failed); demo mode, always. False while the first fetch is in
   * flight, when it failed with nothing cached, or while signed out.
   */
  loaded: boolean;
  mode: OwnedDeviceMode;
  now: number;
  overlays: OwnedDeviceOverlays;
};

export type OwnedDeviceReadModel = {
  activeDevice: AddOneDevice | null;
  /** Cloud mode only: the id the UI store should hold instead of the current one, if it is wrong. */
  activeDeviceIdCorrection: { deviceId: string | null } | null;
  allDevices: AddOneDevice[];
  /** The listed boards after steps 1 to 5. Board-level overlays (7, 8) are applied per board. */
  devices: AddOneDevice[];
  /** What to pass as `lastReadyByDevice` next time. */
  nextLastReadyByDevice: Record<string, AddOneDevice>;
  /** Store entries that no longer apply, by device id. */
  stale: {
    conflictRecoveryMarks: string[];
    connectivityIssues: string[];
    /** Boards that were being removed and have joined the account again. */
    hiddenRemovals: string[];
    pendingMirrors: string[];
    todayToggleSessions: string[];
  };
};

export type DisplayedDeviceOverlays = {
  pendingMirror?: PendingDeviceMirrorState | null;
  todayToggleSession?: TodayToggleSession | null;
};

function isReadyAndActive(device: AddOneDevice) {
  return device.accountRemovalState === "active" && device.recoveryState === "ready";
}

function connectivityTimestampsChanged(device: AddOneDevice, issue: ConnectivityIssueMark) {
  return (
    (device.lastSeenAt ?? null) !== issue.lastSeenAt ||
    (device.lastSnapshotAt ?? null) !== issue.lastSnapshotAt ||
    (device.lastSyncAt ?? null) !== issue.lastSyncAt
  );
}

function applyConflictRecovery(device: AddOneDevice, markedRevision: number | undefined): AddOneDevice {
  if (markedRevision === undefined || !isReadyAndActive(device) || device.runtimeRevision !== markedRevision) {
    return device;
  }

  const syncState: SyncState = device.isLive ? "syncing" : "offline";
  return { ...device, recoveryState: "needs_recovery" as const, syncState };
}

function applyConnectivityIssue(device: AddOneDevice, issue: ConnectivityIssueMark | undefined, now: number): AddOneDevice {
  if (!issue || device.inApp || !isReadyAndActive(device) || connectivityTimestampsChanged(device, issue)) {
    return device;
  }

  const syncState: SyncState =
    issue.phase === "confirmed" || now - issue.markedAt >= CONNECTIVITY_CHECKING_MS
      ? device.isLive
        ? "syncing"
        : device.syncState
      : "syncing";

  return { ...device, syncState };
}

function todayLocalDate(device: AddOneDevice) {
  return device.dateGrid?.[device.today.weekIndex]?.[device.today.dayIndex];
}

export function resolveOwnedDeviceReadModel(input: OwnedDeviceReadModelInput): OwnedDeviceReadModel {
  const { fetched, loaded, mode, now, overlays } = input;
  const isCloud = mode === "cloud";

  // 1, 2: which boards are listed at all, in home-page order.
  const listed = orderOwnedDevices(isCloud
    ? fetched.filter(
        (device) =>
          (!device.pendingOnboardingFinalization ||
            (overlays.isSetupOpen && overlays.onboardingSessionId !== null && overlays.onboardingDeviceId === device.id)) &&
          !overlays.hiddenRemovingDeviceIds[device.id],
      )
    : fetched, overlays.boardOrder);

  // 3, 4: sync and recovery state.
  const withConnectionState = listed.map((device) =>
    applyConnectivityIssue(
      applyConflictRecovery(device, overlays.recoveryNeededRevisionByDevice[device.id]),
      overlays.connectivityIssueByDevice[device.id],
      now,
    ),
  );

  // 5: a recovering board keeps what it last showed while ready.
  const devices = withConnectionState.map((device) =>
    preserveRecoveringDeviceDisplayState(device, overlays.lastReadyByDevice[device.id]),
  );

  const nextLastReadyByDevice: Record<string, AddOneDevice> = {};
  for (const device of withConnectionState) {
    const previous = overlays.lastReadyByDevice[device.id];
    if (isReadyAndActive(device)) {
      nextLastReadyByDevice[device.id] = device;
    } else if (previous) {
      nextLastReadyByDevice[device.id] = previous;
    }
  }

  // 6: the active board.
  const activeDevice = devices.find((device) => device.id === overlays.activeDeviceId) ?? devices[0] ?? null;

  const stale: OwnedDeviceReadModel["stale"] = {
    conflictRecoveryMarks: [],
    connectivityIssues: [],
    hiddenRemovals: [],
    pendingMirrors: [],
    todayToggleSessions: [],
  };

  if (isCloud && loaded) {
    // Only a board that joined again waits for its setup to be finished.
    stale.hiddenRemovals = fetched
      .filter(
        (device) =>
          overlays.hiddenRemovingDeviceIds[device.id] && device.pendingOnboardingFinalization && device.accountRemovalState === "active",
      )
      .map((device) => device.id);

    for (const [deviceId, markedRevision] of Object.entries(overlays.recoveryNeededRevisionByDevice)) {
      const device = listed.find((candidate) => candidate.id === deviceId);
      if (!device || !isReadyAndActive(device) || device.runtimeRevision !== markedRevision) {
        stale.conflictRecoveryMarks.push(deviceId);
      }
    }

    for (const [deviceId, issue] of Object.entries(overlays.connectivityIssueByDevice)) {
      const device = listed.find((candidate) => candidate.id === deviceId);
      if (!device || !issue || !isReadyAndActive(device) || connectivityTimestampsChanged(device, issue)) {
        stale.connectivityIssues.push(deviceId);
      }
    }

    for (const [deviceId, pendingMirror] of Object.entries(overlays.pendingMirrorByDevice)) {
      const device = devices.find((candidate) => candidate.id === deviceId);
      if (!device || !pendingMirror) {
        stale.pendingMirrors.push(deviceId);
        continue;
      }

      const madeForAnotherWeek =
        !!pendingMirror.currentWeekStart &&
        !!device.dateGrid?.[0]?.[0] &&
        device.dateGrid[0][0] !== pendingMirror.currentWeekStart;
      if (madeForAnotherWeek || deviceMatchesPendingMirror(device, pendingMirror)) {
        stale.pendingMirrors.push(deviceId);
      }
    }
  }

  // Toggle sessions are judged in both modes, as they always were.
  for (const [deviceId, session] of Object.entries(overlays.todayToggleSessionByDevice)) {
    if (!session || !loaded) {
      continue;
    }

    const device = devices.find((candidate) => candidate.id === deviceId);
    if (!device) {
      stale.todayToggleSessions.push(deviceId);
      continue;
    }

    const localDate = todayLocalDate(device);
    if (!localDate || localDate !== session.localDate || deviceMatchesTodayToggleSession(device, session)) {
      stale.todayToggleSessions.push(deviceId);
    }
  }

  let activeDeviceIdCorrection: OwnedDeviceReadModel["activeDeviceIdCorrection"] = null;
  // A board being set up is selected before it is listed. Keep that selection; the active board
  // falls back for display.
  const isSetupSelected =
    overlays.activeDeviceId !== null && overlays.onboardingSessionId !== null && overlays.onboardingDeviceId === overlays.activeDeviceId;
  if (isCloud && loaded && !isSetupSelected && !devices.some((device) => device.id === overlays.activeDeviceId)) {
    const deviceId = devices[0]?.id ?? null;
    if (deviceId !== overlays.activeDeviceId) {
      activeDeviceIdCorrection = { deviceId };
    }
  }

  return {
    activeDevice,
    activeDeviceIdCorrection,
    allDevices: fetched,
    devices,
    nextLastReadyByDevice,
    stale,
  };
}

/**
 * Steps 7 and 8 for one board: the board as displayed, with the week and total figures that go
 * with it. A caller that wants step 8 left out passes no toggle session (the history editor
 * edits the mirrored board, not the optimistic today cell).
 */
export function displayOwnedDevice(device: AddOneDevice, overlays: DisplayedDeviceOverlays): DeviceHistoryView {
  return resolveDeviceHistoryView(device, {
    pendingMirror: overlays.pendingMirror,
    todayToggleSession: overlays.todayToggleSession,
  });
}

/**
 * A listed board by id. With no id, the active board. With an id that is not listed, the active
 * board only when `fallbackToActive` is not false: a command aimed at one board must never land
 * on another just because its own board left the list (several boards per account, C2).
 */
export function selectOwnedDevice(
  list: Pick<OwnedDeviceReadModel, "activeDevice" | "devices">,
  deviceId?: string | null,
  options?: { fallbackToActive?: boolean },
): AddOneDevice | null {
  const listed = deviceId ? list.devices.find((candidate) => candidate.id === deviceId) : undefined;
  if (listed) {
    return listed;
  }

  if (deviceId && options?.fallbackToActive === false) {
    return null;
  }

  return list.activeDevice ?? null;
}

/**
 * The displayed board for an id out of a resolved list: the listed board with that id, else the
 * active board (see selectOwnedDevice for `fallbackToActive`), with its own pending mirror and
 * toggle session applied.
 */
export function displayOwnedDeviceById(
  list: Pick<OwnedDeviceReadModel, "activeDevice" | "devices">,
  overlays: Pick<OwnedDeviceOverlays, "pendingMirrorByDevice" | "todayToggleSessionByDevice">,
  deviceId?: string | null,
  options?: { fallbackToActive?: boolean },
): DeviceHistoryView | null {
  const device = selectOwnedDevice(list, deviceId, options);
  if (!device) {
    return null;
  }

  return displayOwnedDevice(device, {
    pendingMirror: overlays.pendingMirrorByDevice[device.id],
    todayToggleSession: overlays.todayToggleSessionByDevice[device.id],
  });
}
