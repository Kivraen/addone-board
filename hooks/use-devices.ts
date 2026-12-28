import { onlineManager, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  applyDeviceSettingsFromApp,
  applyHistoryDraftFromApp,
  boardsFromKeptRows,
  enterWifiRecoveryFromApp,
  fetchDeviceCommandStatus,
  fetchOwnedDevices,
  lastOwnedBoardRows,
  moveAppHabitToBoardFromApp,
  queueFriendCelebrationPreviewFromApp,
  recordFirstHabitCreatedForEmailLifecycle,
  removeDeviceFromAccountFromApp,
  resetDeviceHistoryFromApp,
  restoreOwnedBoardToDeviceFromApp,
  restoreBoardSnapshotToDeviceFromApp,
  RESTORE_ALREADY_DONE,
  restoreRecoveringBoardToDeviceFromApp,
  requestDeviceFactoryResetFromApp,
  requestRuntimeSnapshotFromApp,
  saveActiveHabitMetadataFromApp,
  setActiveHabitStartDateFromApp,
  setDayStateFromApp,
} from "@/lib/supabase/addone-repository";
import { type AppHabitMove, isMoveAskedAgain } from "@/lib/app-habit";
import { addOneQueryKeys } from "@/lib/addone-query-keys";
import { connectionGraceState, DEVICE_OFFLINE_CONFIRMATION_MS, latestConnectionActivityAt } from "@/lib/device-connection";
import { resolveBoardMode, resolveCurrentWeekTarget } from "@/lib/board";
import { boardFollowsZone } from "@/lib/board-time-zones";
import { recipeIdForMode } from "@/lib/board-recipe";
import {
  createDeviceCommandLanes,
  createDeviceCommandRunner,
  DEVICE_COMMAND_WAIT_TIMEOUT_MS,
  LIVE_WAIT_CACHE_POLL_MS,
  LIVE_WAIT_REFRESH_MS,
} from "@/lib/device-command-roundtrip";
import {
  DEVICE_OFFLINE_MESSAGE,
  NO_ACTIVE_DEVICE_MESSAGE,
  PlainError,
  requireConfirmed as requireConfirmedOutcome,
  requireRestored as requireRestoredOutcome,
  SNAPSHOT_REFRESH_TIMEOUT_MESSAGE,
} from "@/lib/device-command-messages";
import {
  deviceMatchesSavedHabitMetadata,
  deviceMatchesPendingMirror,
  getDayStateByLocalDate,
} from "@/lib/device-history-view";
import { keptBoards } from "@/lib/kept-boards-storage";
import { areCustomPalettesEqual, sanitizeCustomPalette } from "@/lib/device-settings";
import { type HistorySave, requireSameHabit } from "@/lib/history-save";
import { analytics, failures } from "@/lib/observability";
import { withReadLimit } from "@/lib/read-limit";
import { findUnfinishedSetup } from "@/lib/owned-boards";
import {
  displayOwnedDevice,
  displayOwnedDeviceById,
  resolveOwnedDeviceReadModel,
  selectOwnedDevice,
} from "@/lib/owned-device-read-model";
import { buildRestoreSnapshotCommand } from "@/lib/onboarding-restore";
import { useAuth } from "@/hooks/use-auth";
import { demoTransport, useAddOneStore } from "@/store/addone-store";
import { ConnectivityIssuePhase, useAppUiStore } from "@/store/app-ui-store";
import { useBoardOrder } from "@/store/board-order";
import { useDeviceHistorySyncStore } from "@/store/device-history-sync-store";
import {
  AddOneDevice,
  BoardMode,
  CelebrationTransitionSpeed,
  CelebrationTransitionStyle,
  DeviceSettingsPatch,
  HistoryDraftUpdate,
  OnboardingRestoreSource,
  PendingDeviceMirrorState,
} from "@/types/addone";

type DeviceRemovalProgressState = "idle" | "removing_offline" | "sending_reset" | "waiting_for_board";

// The board can refuse a command, or not answer, after its request went through. No
// query or mutation fails then, so it is noted here for Sentry and "Report a problem".
const requireConfirmed: typeof requireConfirmedOutcome = (outcome, messages) => {
  try {
    return requireConfirmedOutcome(outcome, messages);
  } catch (error) {
    failures.note(error, "board");
    throw error;
  }
};

const requireRestored: typeof requireRestoredOutcome = (outcome, messages) => {
  try {
    return requireRestoredOutcome(outcome, messages);
  } catch (error) {
    failures.note(error, "board");
    throw error;
  }
};

function randomHexSegment(length: number) {
  let output = "";

  while (output.length < length) {
    output += Math.floor(Math.random() * 0xffffffff)
      .toString(16)
      .padStart(8, "0");
  }

  return output.slice(0, length);
}

function makeClientEventId() {
  return [
    randomHexSegment(8),
    randomHexSegment(4),
    `4${randomHexSegment(3)}`,
    `${(Math.floor(Math.random() * 4) + 8).toString(16)}${randomHexSegment(3)}`,
    randomHexSegment(12),
  ].join("-");
}

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

const DEVICE_SNAPSHOT_SELF_HEAL_MS = 30_000;
/** So long an answer is good enough to send a check-in on: the list is read again that often anyway. */
const RECENT_ANSWER_MS = DEVICE_SNAPSHOT_SELF_HEAL_MS + 5_000;
const ONBOARDING_DEVICE_COMMAND_WAIT_TIMEOUT_MS = 30_000;

// One lane per device, shared by every useDeviceActions instance, so today toggles for a
// device run one after another no matter which screen issued them.
const deviceCommandLanes = createDeviceCommandLanes();

type LoadedDevicesResult = {
  devices: AddOneDevice[];
  source: "cache" | "network";
};

function logTodayToggleTrace(traceId: string, startedAt: number, stage: string) {
  if (!__DEV__) {
    return;
  }

  console.info(`[home-toggle-trace:${traceId}] ${stage} +${Date.now() - startedAt}ms`);
}

function isTransientNetworkFailureMessage(message: string) {
  // CancelledError: a newer refresh of the same data replaced this one, so the cache is about to be current.
  return /network request failed|network request timed out|timed out|failed to fetch|load failed|cancellederror/i.test(message);
}

function deviceMatchesHistory(device: AddOneDevice, updates: HistoryDraftUpdate[]) {
  return updates.every((update) => getDayStateByLocalDate(device, update.localDate) === update.isDone);
}

function deviceMatchesWeekTargets(device: AddOneDevice, weekTargets?: number[] | null) {
  if (!Array.isArray(weekTargets)) {
    return true;
  }

  if (!Array.isArray(device.weekTargets) || device.weekTargets.length !== weekTargets.length) {
    return false;
  }

  return weekTargets.every((target, weekIndex) => device.weekTargets?.[weekIndex] === target);
}

function deviceMatchesSettingsPatch(device: AddOneDevice, patch: DeviceSettingsPatch) {
  if (patch.ambient_auto !== undefined && device.autoBrightness !== patch.ambient_auto) {
    return false;
  }
  if (patch.brightness !== undefined && device.brightness !== patch.brightness) {
    return false;
  }
  if (patch.day_reset_time !== undefined && device.resetTime !== patch.day_reset_time.slice(0, 5)) {
    return false;
  }
  if (patch.name !== undefined && device.name !== patch.name) {
    return false;
  }
  if (patch.palette_preset !== undefined && device.paletteId !== patch.palette_preset) {
    return false;
  }
  if (patch.palette_custom !== undefined && !areCustomPalettesEqual(device.customPalette, sanitizeCustomPalette(patch.palette_custom))) {
    return false;
  }
  if (patch.timezone !== undefined && device.timezone !== patch.timezone) {
    return false;
  }
  if (patch.weekly_target !== undefined && device.weeklyTarget !== patch.weekly_target) {
    return false;
  }

  return true;
}

function deviceMatchesRestoreMirror(
  device: AddOneDevice,
  pending: PendingDeviceMirrorState,
  options?: {
    requireRecoveryReady?: boolean;
    requireSettledTotals?: boolean;
  },
) {
  if (options?.requireRecoveryReady && device.recoveryState !== "ready") {
    return false;
  }

  const confirmationMirror = options?.requireSettledTotals
    ? pending
    : {
        ...pending,
        recordedDaysTotal: undefined,
        successfulWeeksTotal: undefined,
      };

  return deviceMatchesPendingMirror(device, confirmationMirror);
}

function buildExpectedRestoreMirrorFromDevice(device: AddOneDevice): PendingDeviceMirrorState {
  return {
    currentWeekStart: device.dateGrid?.[0]?.[0] ?? null,
    dailyMinimum: device.dailyMinimum,
    days: device.days.map((week) => [...week]),
    habitStartedOnLocal: device.habitStartedOnLocal,
    name: device.name,
    recordedDaysTotal: device.recordedDaysTotal,
    successfulWeeksTotal: device.successfulWeeksTotal,
    weeklyTarget: device.weeklyTarget,
    weekTargets: device.weekTargets ? [...device.weekTargets] : null,
  };
}

function normalizeSettingsPatch(patch?: DeviceSettingsPatch | null) {
  return Object.fromEntries(
    Object.entries(patch ?? {}).filter(([, value]) => value !== undefined),
  ) as DeviceSettingsPatch;
}

function settingsPatchHasFields(patch?: DeviceSettingsPatch | null) {
  return Object.keys(patch ?? {}).length > 0;
}

function restoreSettle(expectedMirror: PendingDeviceMirrorState) {
  return {
    settle: (device: AddOneDevice) =>
      deviceMatchesRestoreMirror(device, expectedMirror, {
        requireRecoveryReady: true,
        requireSettledTotals: true,
      }),
    timeoutMs: ONBOARDING_DEVICE_COMMAND_WAIT_TIMEOUT_MS,
  };
}

function buildCelebrationPreviewBoard(device: AddOneDevice) {
  return Array.from({ length: 21 }, (_, weekIndex) =>
    Array.from({ length: 7 }, (_, dayIndex) => {
      if (weekIndex === 0) {
        return dayIndex <= Math.min(device.today.dayIndex, 6);
      }

      if (weekIndex < 6) {
        return dayIndex === (weekIndex % 7) || dayIndex === (6 - (weekIndex % 7));
      }

      if (weekIndex < 12) {
        return dayIndex <= 2 || (weekIndex % 2 === 0 && dayIndex === 6);
      }

      if (weekIndex < 18) {
        return dayIndex >= 4;
      }

      return (weekIndex + dayIndex) % 3 === 0;
    }),
  );
}

type CelebrationPreviewRequest = {
  boardDays?: boolean[][];
  currentWeekStart?: string | null;
  dwellSeconds?: number;
  deviceId?: string;
  habitStartedOnLocal?: string | null;
  paletteCustom?: Record<string, string>;
  palettePreset?: string;
  sourceDeviceId?: string;
  transitionSpeed?: CelebrationTransitionSpeed;
  transitionStyle?: CelebrationTransitionStyle;
  weeklyTarget?: number;
  weekTargets?: number[] | null;
};

// The adapter for the owned-device read model (lib/owned-device-read-model.ts): gathers the
// fetched boards and the overlay state from the stores, and lets the module decide what is
// displayed. Each caller keeps its own last-ready cache, as each hook mount always has.
function useOwnedDeviceReadModel() {
  const lastReadyByDeviceRef = useRef<Record<string, AddOneDevice>>({});
  const { isAuthenticated, mode, status, user } = useAuth();
  const demoDevices = useAddOneStore((state) => state.devices);
  const demoActiveDeviceId = useAddOneStore((state) => state.activeDeviceId);
  const setDemoActiveDevice = useAddOneStore((state) => state.setActiveDevice);
  const cloudActiveDeviceId = useAppUiStore((state) => state.activeDeviceId);
  const isSetupOpen = useAppUiStore((state) => state.openSetupPages > 0);
  const activeOnboardingSessionId = useAppUiStore((state) => state.activeOnboardingSessionId);
  const activeOnboardingDeviceId = useAppUiStore((state) => state.activeOnboardingDeviceId);
  const hiddenRemovingDeviceIds = useAppUiStore((state) => state.hiddenRemovingDeviceIds);
  const todayToggleSessionByDevice = useAppUiStore((state) => state.todayToggleSessionByDevice);
  const connectivityIssueByDevice = useAppUiStore((state) => state.connectivityIssueByDevice);
  const recoveryNeededRevisionByDevice = useAppUiStore((state) => state.recoveryNeededRevisionByDevice);
  const setCloudActiveDeviceId = useAppUiStore((state) => state.setActiveDeviceId);
  const boardOrder = useBoardOrder((state) => state.order);
  const pendingMirrorByDevice = useDeviceHistorySyncStore((state) => state.pendingMirrorByDevice);

  const devicesQuery = useQuery({
    enabled: mode === "cloud" && status === "signedIn" && !!user?.id,
    queryFn: () => withReadLimit(fetchOwnedDevices({ userId: user!.id })),
    queryKey: addOneQueryKeys.devices(user?.id),
    // Realtime invalidates on changes; this is a self-heal in case a realtime event is missed.
    refetchInterval: mode === "cloud" && status === "signedIn" ? DEVICE_SNAPSHOT_SELF_HEAL_MS : false,
    // A forgotten browser tab must not poll for ever; coming back refetches.
    refetchIntervalInBackground: false,
    // Trust the cache across mounts as long as it's fresh; refetch only when stale.
    refetchOnMount: true,
    refetchOnReconnect: true,
    refetchOnWindowFocus: true,
    staleTime: 30_000,
    gcTime: 5 * 60_000,
  });

  // Boards kept from the last time (useOwnedDeviceListOwner) have no time of an answer.
  const hasAnswer = devicesQuery.data !== undefined && devicesQuery.dataUpdatedAt > 0;
  const isKept = devicesQuery.data !== undefined && !hasAnswer;
  const isCheckingKept = isKept && devicesQuery.fetchStatus === "fetching";
  // The phone has no connection: what it last heard says nothing about now.
  const isCutOff = devicesQuery.fetchStatus === "paused";
  // Whether a kept board is connected isn't known: "checking" until the answer, "offline" when none comes.
  const cloudDevices = useMemo(() => {
    const known = devicesQuery.data ?? [];
    return isKept || isCutOff ? known.map((device): AddOneDevice => ({ ...device, isLive: isCheckingKept, syncState: isCheckingKept ? "syncing" : "offline" })) : known;
  }, [devicesQuery.data, isCheckingKept, isCutOff, isKept]);

  const model = resolveOwnedDeviceReadModel({
    fetched: mode === "demo" ? demoDevices : cloudDevices,
    // Data, not status: a failed refetch keeps the cached list (still loaded); a first fetch
    // that is pending or failed has none (not loaded, so nothing is cleaned up or corrected).
    loaded: mode === "demo" || hasAnswer,
    mode,
    now: Date.now(),
    overlays: {
      activeDeviceId: mode === "demo" ? demoActiveDeviceId : cloudActiveDeviceId,
      boardOrder,
      connectivityIssueByDevice,
      hiddenRemovingDeviceIds,
      isSetupOpen,
      lastReadyByDevice: lastReadyByDeviceRef.current,
      onboardingDeviceId: activeOnboardingDeviceId,
      onboardingSessionId: activeOnboardingSessionId,
      pendingMirrorByDevice,
      recoveryNeededRevisionByDevice,
      todayToggleSessionByDevice,
    },
  });

  // After every render, like the list it is derived from: the next render reads what this one saw.
  useEffect(() => {
    lastReadyByDeviceRef.current = model.nextLastReadyByDevice;
  });

  return {
    model,
    result: {
      activeDevice: model.activeDevice,
      activeDeviceId: model.activeDevice?.id ?? null,
      allDevices: model.allDevices,
      devices: model.devices,
      // False until a first list arrived, also while a phone without a connection isn't even asking,
      // and while `devices` are those kept from the last time.
      hasLoaded: mode !== "cloud" || hasAnswer,
      // Asking again, or waiting for a connection to do so: the list shown is the last known one.
      isAsking: mode === "cloud" && devicesQuery.fetchStatus !== "idle",
      isAuthenticated,
      // The phone itself has no internet.
      isCutOff: mode === "cloud" && isCutOff,
      lastAnswerAt: devicesQuery.dataUpdatedAt,
      isError: mode === "cloud" ? devicesQuery.isError : false,
      error: mode === "cloud" ? devicesQuery.error : null,
      isLoading: mode === "cloud" ? devicesQuery.isLoading : false,
      refetch: mode === "cloud" ? devicesQuery.refetch : null,
      mode,
      setActiveDevice: mode === "demo" ? setDemoActiveDevice : setCloudActiveDeviceId,
      unfinishedSetup: mode === "cloud" && hasAnswer ? findUnfinishedSetup(devicesQuery.data ?? []) : null,
    },
  };
}

export function useDevices() {
  return useOwnedDeviceReadModel().result;
}

/** Opens the app with the boards of the last time, and keeps the newest ones for the next time. */
function useKeptBoards() {
  const { mode, status, user } = useAuth();
  const queryClient = useQueryClient();
  const userId = mode === "cloud" && status === "signedIn" ? user?.id : undefined;
  const { data, dataUpdatedAt } = useQuery<AddOneDevice[]>({
    // Only reads what useDevices fetched. Without a function of its own, a development build shows a red bar.
    enabled: false,
    queryFn: () => withReadLimit(fetchOwnedDevices({ userId: userId! })),
    queryKey: addOneQueryKeys.devices(userId),
  });

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    void (async () => {
      const rows = await keptBoards.read(userId);
      if (!rows || cancelled) return;
      const key = addOneQueryKeys.devices(userId);
      if (queryClient.getQueryData(key) !== undefined) return;
      // The read already under way goes on: "never answered" stays true until it does.
      queryClient.setQueryData(key, boardsFromKeptRows(userId, rows), { updatedAt: 0 });
    })().catch((error) => failures.note(error, "kept boards"));
    return () => {
      cancelled = true;
    };
  }, [queryClient, userId]);

  useEffect(() => {
    if (!userId || !data || dataUpdatedAt === 0) return;
    const rows = lastOwnedBoardRows(userId);
    void (rows ? keptBoards.keep(userId, rows) : keptBoards.forget()).catch((error) => failures.note(error, "kept boards"));
  }, [data, dataUpdatedAt, userId]);
}

/**
 * useDevices plus the upkeep the device list needs exactly once in the app: dropping store
 * entries the read model reports as stale and correcting the selected board. Mounted by
 * CloudRealtimeProvider only; every other caller uses useDevices.
 */
export function useOwnedDeviceListOwner() {
  const { model, result } = useOwnedDeviceReadModel();
  useKeptBoards();
  const clearTodayToggleSession = useAppUiStore((state) => state.clearTodayToggleSession);
  const clearConnectivityIssue = useAppUiStore((state) => state.clearConnectivityIssue);
  const clearHiddenRemovingDevice = useAppUiStore((state) => state.clearHiddenRemovingDevice);
  const clearRuntimeConflictRecovery = useAppUiStore((state) => state.clearRuntimeConflictRecovery);
  const setCloudActiveDeviceId = useAppUiStore((state) => state.setActiveDeviceId);
  const clearPendingMirror = useDeviceHistorySyncStore((state) => state.clearPendingMirror);

  // Runs after every render of the owner, as the per-mount effects it replaces did (their
  // dependencies were lists rebuilt on each render). Every call is a no-op once nothing is stale.
  useEffect(() => {
    for (const deviceId of model.stale.conflictRecoveryMarks) {
      clearRuntimeConflictRecovery(deviceId);
    }
    for (const deviceId of model.stale.connectivityIssues) {
      clearConnectivityIssue(deviceId);
    }
    for (const deviceId of model.stale.hiddenRemovals) {
      clearHiddenRemovingDevice(deviceId);
    }
    for (const deviceId of model.stale.pendingMirrors) {
      clearPendingMirror(deviceId);
    }
    if (model.activeDeviceIdCorrection) {
      setCloudActiveDeviceId(model.activeDeviceIdCorrection.deviceId);
    }
    for (const deviceId of model.stale.todayToggleSessions) {
      clearTodayToggleSession(deviceId);
    }
  });

  return result;
}

/**
 * The board as displayed: the given board with its pending mirror and today toggle session on
 * top, plus the week and total figures that go with it. Screens use this instead of reading the
 * overlay stores. `todayToggleSession: false` leaves the optimistic today cell out.
 */
export function useDisplayedDevice(device: AddOneDevice | null, options?: { todayToggleSession?: boolean }) {
  const deviceId = device?.id ?? null;
  const includeTodayToggleSession = options?.todayToggleSession !== false;
  const pendingMirror = useDeviceHistorySyncStore((state) => (deviceId ? state.pendingMirrorByDevice[deviceId] : undefined));
  const todayToggleSession = useAppUiStore((state) =>
    deviceId && includeTodayToggleSession ? state.todayToggleSessionByDevice[deviceId] : undefined,
  );
  const view = useMemo(
    () => (device ? displayOwnedDevice(device, { pendingMirror, todayToggleSession }) : null),
    [device, pendingMirror, todayToggleSession],
  );

  return {
    todayTogglePhase: todayToggleSession?.phase ?? null,
    view,
  };
}

export function useDeviceActions() {
  const { activeDevice, devices } = useDevices();
  const latestRenderRef = useRef({ activeDevice, devices });
  latestRenderRef.current = { activeDevice, devices };
  const { mode, user } = useAuth();
  const queryClient = useQueryClient();
  const clearConnectivityIssue = useAppUiStore((state) => state.clearConnectivityIssue);
  const clearHiddenRemovingDevice = useAppUiStore((state) => state.clearHiddenRemovingDevice);
  const clearTodayToggleSession = useAppUiStore((state) => state.clearTodayToggleSession);
  const clearRuntimeConflictRecovery = useAppUiStore((state) => state.clearRuntimeConflictRecovery);
  const hideRemovingDevice = useAppUiStore((state) => state.hideRemovingDevice);
  const markConnectivityIssue = useAppUiStore((state) => state.markConnectivityIssue);
  const markTodayToggleSessionAwaitingConfirmation = useAppUiStore(
    (state) => state.markTodayToggleSessionAwaitingConfirmation,
  );
  const markTodayToggleSessionConfirmed = useAppUiStore((state) => state.markTodayToggleSessionConfirmed);
  const markRuntimeConflictRecovery = useAppUiStore((state) => state.markRuntimeConflictRecovery);
  const setActiveOnboardingRestoreSource = useAppUiStore((state) => state.setActiveOnboardingRestoreSource);
  const setTodayToggleSession = useAppUiStore((state) => state.setTodayToggleSession);
  const setActiveDeviceId = useAppUiStore((state) => state.setActiveDeviceId);
  const todayToggleSessionByDevice = useAppUiStore((state) => state.todayToggleSessionByDevice);
  const clearPendingMirror = useDeviceHistorySyncStore((state) => state.clearPendingMirror);
  const setPendingMirror = useDeviceHistorySyncStore((state) => state.setPendingMirror);
  const [isAwaitingSettingsConfirmation, setIsAwaitingSettingsConfirmation] = useState(false);
  const [deviceRemovalState, setDeviceRemovalState] = useState<{
    deadlineAt: string | null;
    deviceId: string | null;
    phase: DeviceRemovalProgressState;
  }>({
    deadlineAt: null,
    deviceId: null,
    phase: "idle",
  });

  const demoActions = {
    removeDemoAppHabit: useAddOneStore((state) => state.removeDemoAppHabit),
    saveDemoHabit: useAddOneStore((state) => state.saveDemoHabit),
    setAutoBrightness: useAddOneStore((state) => state.setAutoBrightness),
    setPalette: useAddOneStore((state) => state.setPalette),
    setResetTime: useAddOneStore((state) => state.setResetTime),
    setTimezone: useAddOneStore((state) => state.setTimezone),
    setWeeklyTarget: useAddOneStore((state) => state.setWeeklyTarget),
    toggleHistoryCell: useAddOneStore((state) => state.toggleHistoryCell),
    toggleToday: useAddOneStore((state) => state.toggleToday),
  };

  const loadLatestDevices = async (): Promise<LoadedDevicesResult> => {
    if (!user?.id) {
      return {
        devices: [] as AddOneDevice[],
        source: "network",
      };
    }

    // A read asked for without a connection would wait until it is back, and the check-in with it.
    if (!onlineManager.isOnline()) {
      return { devices: getCachedDevices(), source: "cache" };
    }

    try {
      const devices = await queryClient.fetchQuery({
        queryFn: () => withReadLimit(fetchOwnedDevices({ userId: user.id })),
        queryKey: addOneQueryKeys.devices(user.id),
        staleTime: 0,
      });

      return {
        devices,
        source: "network",
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (isTransientNetworkFailureMessage(message)) {
        return {
          devices: queryClient.getQueryData<AddOneDevice[]>(addOneQueryKeys.devices(user.id)) ?? [],
          source: "cache",
        };
      }

      throw error;
    }
  };

  const getCachedDevices = () => {
    if (!user?.id) {
      return [] as AddOneDevice[];
    }

    return queryClient.getQueryData<AddOneDevice[]>(addOneQueryKeys.devices(user.id)) ?? [];
  };

  const invalidateCloudDevices = async () => {
    if (!user?.id) {
      return;
    }

    await queryClient.invalidateQueries({ queryKey: addOneQueryKeys.devices(user.id) }, { cancelRefetch: false });
  };

  const refreshDevices = async (options?: { probeDeviceId?: string | null }) => {
    if (mode !== "cloud") {
      return {
        markedConnectivityIssue: false,
        probeDevice: null as AddOneDevice | null,
      };
    }

    const probeDeviceId = options?.probeDeviceId ?? null;
    const previousProbeDevice = probeDeviceId ? resolveDevice(probeDeviceId) : null;
    const latestDevicesResult = await loadLatestDevices();
    const latestDevices = latestDevicesResult.devices;
    const probeDevice = probeDeviceId ? latestDevices.find((device) => device.id === probeDeviceId) ?? null : null;

    // Cached query data is enough to keep rendering, but not enough to downgrade
    // connectivity. Treat transient client fetch failures as unknown, not offline.
    if (latestDevicesResult.source !== "network") {
      return {
        markedConnectivityIssue: false,
        probeDevice,
      };
    }

    if (!probeDevice) {
      if (probeDeviceId) {
        clearConnectivityIssue(probeDeviceId);
      }

      return {
        markedConnectivityIssue: false,
        probeDevice: null as AddOneDevice | null,
      };
    }

    const didAdvanceTimestamps =
      !!previousProbeDevice &&
      (
        (probeDevice.lastSeenAt ?? null) !== (previousProbeDevice.lastSeenAt ?? null) ||
        (probeDevice.lastSnapshotAt ?? null) !== (previousProbeDevice.lastSnapshotAt ?? null) ||
        (probeDevice.lastSyncAt ?? null) !== (previousProbeDevice.lastSyncAt ?? null)
      );
    const latestActivityAt = latestConnectionActivityAt(probeDevice) ?? 0;
    const latestActivityAgeMs = latestActivityAt > 0 ? Date.now() - latestActivityAt : Number.POSITIVE_INFINITY;
    const shouldMarkConnectivityIssue =
      !probeDevice.inApp &&
      probeDevice.accountRemovalState === "active" &&
      probeDevice.recoveryState === "ready" &&
      !didAdvanceTimestamps &&
      latestActivityAgeMs >= DEVICE_OFFLINE_CONFIRMATION_MS;

    if (shouldMarkConnectivityIssue) {
      markConnectivityIssue(probeDevice.id, {
        lastSeenAt: probeDevice.lastSeenAt ?? null,
        lastSnapshotAt: probeDevice.lastSnapshotAt ?? null,
        lastSyncAt: probeDevice.lastSyncAt ?? null,
      });
    } else {
      clearConnectivityIssue(probeDevice.id);
    }

    return {
      markedConnectivityIssue: shouldMarkConnectivityIssue,
      probeDevice,
    };
  };

  // A named board resolves to that board or to nothing, never to another board: with several
  // boards per account, a command for board A must not fall through to the active board B.
  const resolveDevice = (deviceId?: string | null) =>
    selectOwnedDevice({ activeDevice, devices }, deviceId, { fallbackToActive: false });

  const resolveFreshDevice = async (deviceId?: string | null) => {
    const current = resolveDevice(deviceId);

    if (mode !== "cloud") {
      return current;
    }

    const latestDevices = await loadLatestDevices();
    return latestDevices.devices.find((device) => device.id === (deviceId ?? current?.id)) ?? current;
  };

  const resolveFreshLiveDevice = async (deviceId?: string | null) => {
    return requireLiveDevice(await resolveFreshDevice(deviceId));
  };

  const requireLiveDevice = (device: AddOneDevice | null) => {
    if (!device) {
      throw new Error(NO_ACTIVE_DEVICE_MESSAGE);
    }

    if (!device.isLive) {
      throw new Error(DEVICE_OFFLINE_MESSAGE);
    }

    return device;
  };

  const readCommandFailure = async (commandId?: string | null) => {
    if (!commandId) {
      return null;
    }

    try {
      const command = await fetchDeviceCommandStatus(commandId);
      if (command.status === "failed" || command.status === "cancelled") {
        return command.last_error ?? "The device rejected the requested change.";
      }
    } catch {
      // Command row visibility is not the runtime source of truth. Ignore lookup misses here.
    }

    return null;
  };

  const refreshRuntimeMutation = useMutation({
    networkMode: "always",
    mutationFn: requestRuntimeSnapshotFromApp,
  });

  const setDayStateMutation = useMutation({
    networkMode: "always",
    mutationFn: setDayStateFromApp,
  });

  const historyDraftMutation = useMutation({
    networkMode: "always",
    mutationFn: applyHistoryDraftFromApp,
  });
  const restoreBoardSnapshotMutation = useMutation({
    networkMode: "always",
    mutationFn: restoreBoardSnapshotToDeviceFromApp,
  });
  const restoreRecoveringBoardMutation = useMutation({
    networkMode: "always",
    mutationFn: restoreRecoveringBoardToDeviceFromApp,
  });
  const restoreOwnedBoardMutation = useMutation({
    networkMode: "always",
    mutationFn: ({ appHabit, ...params }: Parameters<typeof restoreOwnedBoardToDeviceFromApp>[0] & { appHabit?: AppHabitMove }) =>
      appHabit && params.sourceBoardId
        ? moveAppHabitToBoardFromApp({ ...params, replacesDays: appHabit.replacesDays, sourceBoardId: params.sourceBoardId })
        : restoreOwnedBoardToDeviceFromApp(params),
  });

  const applySettingsMutation = useMutation({
    networkMode: "always",
    mutationFn: ({ deviceId, patch }: { deviceId: string; patch: DeviceSettingsPatch }) =>
      applyDeviceSettingsFromApp(deviceId, patch),
  });
  const wifiRecoveryMutation = useMutation({
    networkMode: "always",
    mutationFn: enterWifiRecoveryFromApp,
  });
  const factoryResetMutation = useMutation({
    networkMode: "always",
    mutationFn: requestDeviceFactoryResetFromApp,
  });
  const resetHistoryMutation = useMutation({
    networkMode: "always",
    mutationFn: resetDeviceHistoryFromApp,
  });
  const saveHabitMetadataMutation = useMutation({
    networkMode: "always",
    mutationFn: saveActiveHabitMetadataFromApp,
  });
  const setHabitStartDateMutation = useMutation({
    networkMode: "always",
    mutationFn: setActiveHabitStartDateFromApp,
  });
  const removeFromAppMutation = useMutation({
    networkMode: "always",
    mutationFn: removeDeviceFromAccountFromApp,
  });
  const celebrationPreviewMutation = useMutation({
    networkMode: "always",
    mutationFn: queueFriendCelebrationPreviewFromApp,
  });

  // Adapters for the command round-trip module (lib/device-command-roundtrip.ts). Device reads
  // use the latest render and the stores directly, so a command that waited its turn never acts
  // on a stale closure. The connectivity / conflict marks keep the baseline of the render the
  // action was issued from, as they always have.
  const resolveLatestDevice = (deviceId?: string | null) =>
    selectOwnedDevice(latestRenderRef.current, deviceId, { fallbackToActive: false });

  const commands = createDeviceCommandRunner(
    {
      clock: {
        now: () => Date.now(),
        sleep: async (ms) => {
          await sleep(ms);
        },
      },
      commands: {
        fetchStatus: fetchDeviceCommandStatus,
        requestSnapshot: async (deviceId) => {
          const result = await refreshRuntimeMutation.mutateAsync({ deviceId, requestId: makeClientEventId() });
          return { commandId: result.command_id ?? null };
        },
      },
      devices: {
        displayed: (deviceId) => {
          return (
            displayOwnedDeviceById(
              latestRenderRef.current,
              {
                pendingMirrorByDevice: useDeviceHistorySyncStore.getState().pendingMirrorByDevice,
                todayToggleSessionByDevice: useAppUiStore.getState().todayToggleSessionByDevice,
              },
              deviceId,
              { fallbackToActive: false },
            )?.device ?? null
          );
        },
        fetch: async (deviceId) => (await loadLatestDevices()).devices.find((device) => device.id === deviceId) ?? null,
        invalidate: invalidateCloudDevices,
        recent: (deviceId) => {
          const state = user?.id ? queryClient.getQueryState<AddOneDevice[]>(addOneQueryKeys.devices(user.id)) : undefined;
          if (mode !== "cloud" || !state?.data || state.status !== "success" || state.isInvalidated || state.fetchFailureCount > 0) {
            return null;
          }
          if (Date.now() - state.dataUpdatedAt > RECENT_ANSWER_MS) {
            return null;
          }
          const id = deviceId ?? resolveLatestDevice(deviceId)?.id;
          const device = state.data.find((candidate) => candidate.id === id);
          return device?.isLive && connectionGraceState(device) !== "offline" ? device : null;
        },
        peek: (deviceId) => getCachedDevices().find((device) => device.id === deviceId) ?? null,
        resolve: async (deviceId, { fresh }) => {
          const current = resolveLatestDevice(deviceId);
          if (!fresh || mode !== "cloud") {
            return current;
          }

          const latestDevices = await loadLatestDevices();
          return latestDevices.devices.find((device) => device.id === (deviceId ?? current?.id)) ?? current;
        },
      },
      newId: makeClientEventId,
      overlay: {
        clearConflictRecovery: clearRuntimeConflictRecovery,
        clearConnectivityIssue,
        clearPendingMirror,
        clearToggleSession: clearTodayToggleSession,
        markConflictRecovery: (deviceId, runtimeRevision) => {
          markRuntimeConflictRecovery(deviceId, {
            runtimeRevision: runtimeRevision ?? resolveDevice(deviceId)?.runtimeRevision ?? 0,
          });
        },
        markConnectivityIssue: (deviceId, phase = "checking") => {
          const device = resolveDevice(deviceId);
          if (!device) {
            return;
          }

          markConnectivityIssue(deviceId, {
            lastSeenAt: device.lastSeenAt ?? null,
            lastSnapshotAt: device.lastSnapshotAt ?? null,
            lastSyncAt: device.lastSyncAt ?? null,
            phase,
          });
        },
        markToggleSessionAwaitingConfirmation: markTodayToggleSessionAwaitingConfirmation,
        markToggleSessionConfirmed: (deviceId, confirmedAt) => {
          markTodayToggleSessionConfirmed(deviceId, { confirmedAt });
        },
        setPendingMirror,
        setToggleSession: setTodayToggleSession,
      },
      trace: logTodayToggleTrace,
      warn: (message, detail) => {
        console.warn(message, detail);
      },
    },
    deviceCommandLanes,
  );

  const refreshRuntimeSnapshot = async (
    deviceId?: string,
    options?: {
      connectivityIssuePhase?: ConnectivityIssuePhase;
      errorMessage?: string;
      timeoutMs?: number;
    },
  ) => {
    const timeoutMessage = options?.errorMessage ?? SNAPSHOT_REFRESH_TIMEOUT_MESSAGE;
    requireConfirmedOutcome(
      await commands.refreshSnapshot({
        connectivityIssuePhase: options?.connectivityIssuePhase,
        deviceId,
        timeoutMs: options?.timeoutMs,
      }),
      { refreshTimeout: timeoutMessage, timeout: timeoutMessage },
    );
  };

  const saveHabitMetadataWithOptionalSettings = async (
    params: {
      /** The mode to keep or switch to. Left out: the board keeps the mode it has. */
      boardMode?: BoardMode;
      dailyMinimum: string;
      deviceId?: string;
      habitName: string;
      settingsPatch?: DeviceSettingsPatch | null;
      weeklyTarget: number;
    },
    options?: {
      allowPendingConnectivity?: boolean;
      errorMessage?: string;
      recordFirstHabitEmailLifecycle?: boolean;
      timeoutMs?: number;
    },
  ) => {
    const normalizedSettingsPatch = normalizeSettingsPatch(params.settingsPatch);
    const hasSettingsPatch = settingsPatchHasFields(normalizedSettingsPatch);
    const allowPendingConnectivity = options?.allowPendingConnectivity ?? false;
    const weeklyTargetEditedOn = (device: AddOneDevice) => params.weeklyTarget !== resolveCurrentWeekTarget(device);

    const outcome = requireConfirmed(
      await commands.run<Awaited<ReturnType<typeof saveActiveHabitMetadataFromApp>>>({
        plan: (targetDevice) => {
          // Chosen before the board went back to older software. During setup the board hasn't said yet what it knows.
          const { timezone } = normalizedSettingsPatch;
          if (timezone && !allowPendingConnectivity && !boardFollowsZone(targetDevice, timezone)) {
            throw new PlainError("This board’s software doesn’t know that time zone. Choose another one, then try again.");
          }
          const desiredMode = params.boardMode ?? resolveBoardMode(targetDevice);
          const modeChanged = desiredMode !== resolveBoardMode(targetDevice);
          // Simple has no goal on the board; Goal confirms the goal it was given.
          const weeklyTarget =
            desiredMode === "simple"
              ? undefined
              : weeklyTargetEditedOn(targetDevice) || modeChanged
                ? params.weeklyTarget
                : undefined;

          return {
            confirm: {
              connectivityIssuePhase: allowPendingConnectivity ? "checking" : undefined,
              matches: (device) =>
                deviceMatchesSavedHabitMetadata(device, {
                  dailyMinimum: params.dailyMinimum,
                  name: params.habitName,
                  weeklyTarget,
                }) &&
                resolveBoardMode(device) === desiredMode &&
                (!hasSettingsPatch || deviceMatchesSettingsPatch(device, normalizedSettingsPatch)),
              // Nothing was queued for the board, or the board is offline: the cloud save is the result.
              required: (sent) => Boolean(sent.commandId) && (targetDevice.isLive || allowPendingConnectivity),
              signals: "snapshot_or_command",
              timeoutMs: options?.timeoutMs ?? DEVICE_COMMAND_WAIT_TIMEOUT_MS,
            },
            mirror: {
              state: {
                boardMode: modeChanged ? desiredMode : undefined,
                currentWeekStart: targetDevice.dateGrid?.[0]?.[0] ?? null,
                dailyMinimum: params.dailyMinimum,
                name: params.habitName,
                weeklyTarget,
              },
            },
            send: async ({ deviceId }) => {
              const result = await saveHabitMetadataMutation.mutateAsync({
                dailyMinimum: params.dailyMinimum,
                deviceId,
                habitName: params.habitName,
                // The cloud (Docs/plans/board-recipes-design.md, "Cloud: as built"): null = Simple; 1..7 sets
                // the goal but keeps the mode, so a switch names the recipe in the settings patch too.
                settingsPatch:
                  desiredMode === "simple" || modeChanged
                    ? { ...normalizedSettingsPatch, recipe_id: recipeIdForMode(desiredMode) }
                    : normalizedSettingsPatch,
                weeklyTarget: desiredMode === "simple" ? null : params.weeklyTarget,
              });
              return { commandId: result.command_id, receipt: result };
            },
          };
        },
        target: {
          deviceId: params.deviceId,
          fresh: "unless_recent",
          // Only edits the board has to apply need a live board.
          requireLive: (device) =>
            !allowPendingConnectivity &&
            (hasSettingsPatch ||
              params.habitName !== device.name ||
              (params.boardMode !== undefined && params.boardMode !== resolveBoardMode(device)) ||
              ((params.boardMode ?? resolveBoardMode(device)) === "goal" && weeklyTargetEditedOn(device))),
        },
      }),
      { timeout: options?.errorMessage ?? "The device did not confirm the updated settings in time." },
    );

    if (outcome.confirmedBy === "snapshot" && outcome.fallbackFrom === "command") {
      void refreshRuntimeSnapshot(outcome.deviceId, {
        errorMessage: "The settings saved, but the refreshed snapshot did not arrive in time.",
        timeoutMs: 12_000,
      }).catch((refreshError) => {
        console.warn("Settings applied before the runtime snapshot caught up", refreshError);
      });
    }

    if (options?.recordFirstHabitEmailLifecycle) {
      try {
        await recordFirstHabitCreatedForEmailLifecycle({
          deviceId: outcome.receipt.device_id,
          habitStartedOnLocal: outcome.receipt.habit_started_on_local,
          historyEra: outcome.receipt.history_era,
        });
      } catch (emailLifecycleError) {
        console.warn("First habit email lifecycle was not recorded", emailLifecycleError);
      }
    }

    void invalidateCloudDevices();
  };

  const isBusy =
    refreshRuntimeMutation.isPending ||
    setDayStateMutation.isPending ||
    historyDraftMutation.isPending ||
    restoreBoardSnapshotMutation.isPending ||
    restoreRecoveringBoardMutation.isPending ||
    restoreOwnedBoardMutation.isPending ||
    applySettingsMutation.isPending ||
    isAwaitingSettingsConfirmation ||
    wifiRecoveryMutation.isPending ||
    factoryResetMutation.isPending ||
    resetHistoryMutation.isPending ||
    setHabitStartDateMutation.isPending ||
    celebrationPreviewMutation.isPending ||
    removeFromAppMutation.isPending ||
    deviceRemovalState.phase !== "idle";

  const waitForDeviceAbsence = async (
    deviceId: string,
    options: {
      commandId?: string | null;
      errorMessage?: string;
      timeoutMs?: number;
    },
  ) => {
    const timeoutMs = options.timeoutMs ?? 20_000;
    const startedAt = Date.now();

    while (Date.now() - startedAt < timeoutMs) {
      try {
        if (!user?.id) {
          return;
        }

        const latestDevices = await fetchOwnedDevices({ userId: user.id });
        if (!latestDevices.some((device) => device.id === deviceId)) {
          return;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!isTransientNetworkFailureMessage(message)) {
          throw error;
        }
      }

      await sleep(LIVE_WAIT_REFRESH_MS);
    }

    try {
      if (!user?.id) {
        return;
      }

      const finalDevices = await fetchOwnedDevices({ userId: user.id });
      if (!finalDevices.some((device) => device.id === deviceId)) {
        return;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!isTransientNetworkFailureMessage(message)) {
        throw error;
      }
    }

    const failure = await readCommandFailure(options.commandId);
    if (failure) {
      throw new Error(failure);
    }

    throw new Error(options.errorMessage ?? "The device is still attached to this account.");
  };

  const waitForCommandApplied = async (
    commandId: string,
    options?: {
      errorMessage?: string;
      timeoutMs?: number;
    },
  ) => {
    const timeoutMs = options?.timeoutMs ?? 12_000;
    const startedAt = Date.now();

    try {
      while (Date.now() - startedAt < timeoutMs) {
        const command = await fetchDeviceCommandStatus(commandId);
        if (command.status === "applied") {
          return command;
        }

        if (command.status === "failed" || command.status === "cancelled") {
          throw new Error(command.last_error ?? options?.errorMessage ?? "The device rejected the test celebration.");
        }

        await sleep(LIVE_WAIT_CACHE_POLL_MS);
      }

      throw new Error(options?.errorMessage ?? "The device did not start the test celebration in time.");
    } catch (error) {
      failures.note(error, "board");
      throw error;
    }
  };

  const applySettingsPatch = async (
    patch: DeviceSettingsPatch,
    deviceId?: string,
    options?: {
      allowPendingConnectivity?: boolean;
      timeoutMs?: number;
    },
  ) => {
    requireConfirmed(
      await commands.run({
        plan: () => ({
          confirm: {
            connectivityIssuePhase: options?.allowPendingConnectivity ? "checking" : undefined,
            matches: (device) => deviceMatchesSettingsPatch(device, patch),
            timeoutMs: options?.timeoutMs ?? DEVICE_COMMAND_WAIT_TIMEOUT_MS,
          },
          send: async ({ deviceId: targetDeviceId }) => {
            const result = await applySettingsMutation.mutateAsync({ deviceId: targetDeviceId, patch });
            return { commandId: result.command_id ?? null, receipt: result };
          },
        }),
        // Onboarding can reach the final step before MQTT is ready. Queue first, then
        // wait through that reconnect window instead of rejecting the write immediately.
        target: { deviceId, fresh: "unless_recent", requireLive: !options?.allowPendingConnectivity },
      }),
      { timeout: "The device did not confirm the updated settings in time." },
    );
  };

  const applySettingsDraft = async (
    patch: DeviceSettingsPatch,
    deviceId?: string,
    options?: {
      allowPendingConnectivity?: boolean;
      timeoutMs?: number;
    },
  ) => {
    const normalizedPatch = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    ) as DeviceSettingsPatch;

    if (Object.keys(normalizedPatch).length === 0) {
      return;
    }

    if (mode === "demo") {
      if (demoTransport) return demoTransport.send("settings", { settingsPatch: normalizedPatch });
      if (normalizedPatch.weekly_target !== undefined) {
        demoActions.setWeeklyTarget(normalizedPatch.weekly_target);
      }
      if (normalizedPatch.timezone !== undefined) {
        demoActions.setTimezone(normalizedPatch.timezone);
      }
      if (normalizedPatch.day_reset_time !== undefined) {
        demoActions.setResetTime(normalizedPatch.day_reset_time.slice(0, 5));
      }
      if (normalizedPatch.palette_preset !== undefined) {
        demoActions.setPalette(normalizedPatch.palette_preset);
      }
      if (normalizedPatch.ambient_auto !== undefined) {
        demoActions.setAutoBrightness(normalizedPatch.ambient_auto);
      }
      return;
    }

    setIsAwaitingSettingsConfirmation(true);
    try {
      await applySettingsPatch(normalizedPatch, deviceId, options);
    } finally {
      setIsAwaitingSettingsConfirmation(false);
    }
  };

  const restoreBoardFromSnapshot = async (source: OnboardingRestoreSource, deviceId?: string) => {
    const restoreCommand = buildRestoreSnapshotCommand(source);
    if (!restoreCommand.boardId) {
      throw new Error("The saved board is missing its board identity.");
    }
    const boardId = restoreCommand.boardId;
    const expectedMirror: PendingDeviceMirrorState = {
      currentWeekStart: restoreCommand.currentWeekStart,
      dailyMinimum: source.settings.dailyMinimum,
      days: source.days,
      habitStartedOnLocal: source.habitStartedOnLocal,
      name: source.settings.name,
      recordedDaysTotal: source.recordedDaysTotal,
      successfulWeeksTotal: source.successfulWeeksTotal,
      weeklyTarget: source.settings.weeklyTarget,
      weekTargets: restoreCommand.weekTargets ? [...restoreCommand.weekTargets] : restoreCommand.weekTargets,
    };

    requireConfirmed(
      await commands.run({
        plan: () => ({
          confirm: {
            matches: (device) =>
              deviceMatchesRestoreMirror(device, expectedMirror, {
                requireRecoveryReady: true,
                requireSettledTotals: false,
              }),
            timeoutMs: ONBOARDING_DEVICE_COMMAND_WAIT_TIMEOUT_MS,
          },
          mirror: {
            release: restoreSettle(expectedMirror),
            state: expectedMirror,
          },
          send: async ({ deviceId: targetDeviceId }) => {
            const result = await restoreBoardSnapshotMutation.mutateAsync({
              ...restoreCommand,
              boardId,
              deviceId: targetDeviceId,
              requestId: makeClientEventId(),
            });
            return { commandId: result.command_id ?? null, receipt: result };
          },
        }),
        target: { deviceId, requireLive: true },
      }),
      { timeout: "The device did not confirm the restored board in time." },
    );
  };

  const restoreRecoveringBoard = async (deviceId?: string) => {
    requireRestored(
      await commands.run<Awaited<ReturnType<typeof restoreRecoveringBoardToDeviceFromApp>>>({
        plan: () => ({
          confirm: {
            matches: (device) => device.recoveryState === "ready",
            required: (sent) => sent.receipt.status !== RESTORE_ALREADY_DONE,
            timeoutMs: ONBOARDING_DEVICE_COMMAND_WAIT_TIMEOUT_MS,
          },
          send: async ({ deviceId: targetDeviceId }) => {
            const result = await restoreRecoveringBoardMutation.mutateAsync({
              deviceId: targetDeviceId,
              requestId: makeClientEventId(),
            });
            return { commandId: result.command_id ?? null, receipt: result };
          },
        }),
        target: { deviceId, requireLive: true },
      }),
      { timeout: "The device did not finish recovering in time." },
    );
  };

  const restoreOwnedBoard = async (params: {
    /** Set when the habit comes from the app: then it moves only from there. */
    appHabit?: AppHabitMove;
    sourceDeviceId?: string | null;
    sourceBoardId?: string | null;
    targetDeviceId?: string;
  }) => {
    const outcome = requireRestored(
      await commands.run<Awaited<ReturnType<typeof restoreOwnedBoardToDeviceFromApp>>>({
        plan: (targetDevice) => {
          const mirrorSourceDevice =
            (params.sourceDeviceId ? devices.find((device) => device.id === params.sourceDeviceId) : undefined) ??
            (params.sourceBoardId
              ? devices.find((device) => device.boardId === params.sourceBoardId && device.id !== targetDevice.id)
              : undefined) ??
            null;
          const isAskedAgain = isMoveAskedAgain(targetDevice, params.sourceBoardId, params.appHabit);
          const expectedMirror = mirrorSourceDevice && !isAskedAgain ? buildExpectedRestoreMirrorFromDevice(mirrorSourceDevice) : null;

          return {
            confirm: {
              matches: (device, sent) => device.boardId === sent.receipt.board_id && device.recoveryState === "ready",
              // Asked again after a lost answer: the board already has the habit and its days.
              required: (sent) => !(params.appHabit && sent.receipt.status === "applied"),
              signals: isAskedAgain ? "snapshot_or_command" : "snapshot",
              timeoutMs: ONBOARDING_DEVICE_COMMAND_WAIT_TIMEOUT_MS,
            },
            mirror: {
              release: expectedMirror ? restoreSettle(expectedMirror) : "on_confirm",
              state: expectedMirror,
            },
            send: async ({ deviceId: targetDeviceId }) => {
              const result = await restoreOwnedBoardMutation.mutateAsync({
                appHabit: params.appHabit,
                requestId: makeClientEventId(),
                sourceBoardId: params.sourceBoardId ?? null,
                targetDeviceId,
              });
              return { commandId: result.command_id ?? null, receipt: result };
            },
          };
        },
        target: { deviceId: params.targetDeviceId, requireLive: true },
      }),
      { timeout: "The device did not finish restoring the selected board in time." },
    );

    setActiveDeviceId(outcome.deviceId);
    await invalidateCloudDevices();
    return outcome.receipt;
  };

  if (mode === "demo") {
    return {
      applySettingsDraft,
      commitHistoryDraft: async () => undefined,
      isApplyingToday: false,
      isBusy,
      isRefreshingRuntimeSnapshot: false,
      isSavingHistoryDraft: false,
      isSavingSettings: false,
      isRemovingDeviceFromApp: false,
      isResettingHistory: false,
      isPreviewingCelebration: false,
      isStartingFactoryReset: false,
      isStartingWifiRecovery: false,
      removalDeadlineAt: null as string | null,
      removalPhase: "idle" as DeviceRemovalProgressState,
      factoryResetAndRemove: async (deviceId: string, _confirmed: { reset: boolean }) => {
        if (devices.some((device) => device.id === deviceId && device.inApp)) return demoActions.removeDemoAppHabit();
        return demoTransport?.send("factory");
      },
      previewCelebration: async (_params?: CelebrationPreviewRequest | string) => undefined,
      resetHistory: async (_params?: {
        boardMode?: BoardMode;
        dailyMinimum: string;
        deviceId?: string;
        habitName: string;
        weeklyTarget: number;
      }) => demoTransport?.send("reset", _params),
      requestFactoryReset: async (_deviceId?: string) => demoTransport?.send("factory"),
      requestWifiRecovery: async (_deviceId?: string) => demoTransport?.send("recovery"),
      refreshDevices: async () => ({
        markedConnectivityIssue: false,
        probeDevice: null as AddOneDevice | null,
      }),
      refreshRuntimeSnapshot: async () => undefined,
      // Demo boards take habit and mode edits at once, keeping every logged day.
      saveSettingsDraft: async (params: {
        boardMode?: BoardMode;
        dailyMinimum: string;
        deviceId?: string;
        habitName: string;
        settingsPatch?: DeviceSettingsPatch | null;
        weeklyTarget: number;
      }, _options?: { allowPendingConnectivity?: boolean; recordFirstHabitEmailLifecycle?: boolean; timeoutMs?: number }) => {
        if (demoTransport) return demoTransport.send("settings", params);
        demoActions.saveDemoHabit({
          boardMode: params.boardMode,
          dailyMinimum: params.dailyMinimum,
          deviceId: params.deviceId,
          habitName: params.habitName,
          weeklyTarget: params.weeklyTarget,
        });
        if (params.settingsPatch) {
          await applySettingsDraft(params.settingsPatch, params.deviceId);
        }
      },
      saveActiveHabitMetadata: async (
        _params: {
          boardMode?: BoardMode;
          dailyMinimum: string;
          deviceId?: string;
          habitName: string;
          settingsPatch?: DeviceSettingsPatch | null;
          weeklyTarget: number;
        },
        _options?: {
          allowPendingConnectivity?: boolean;
          timeoutMs?: number;
        },
      ) => undefined,
      setActiveHabitStartDate: async (_habitStartedOnLocal: string, _draftedOn: Pick<AddOneDevice, "historyEraStartedAt" | "id">) => null as AddOneDevice | null,
      isUpdatingHabitStartDate: false,
      restoreBoardFromSnapshot: async (_source: OnboardingRestoreSource, _deviceId?: string) => undefined,
      restoreOwnedBoard: async (_params?: { appHabit?: AppHabitMove; sourceBoardId?: string | null; sourceDeviceId?: string | null; targetDeviceId?: string }) => undefined,
      restoreRecoveringBoard: async (_deviceId?: string) => undefined,
      toggleHistoryCell: demoActions.toggleHistoryCell,
      toggleToday: async (deviceId?: string) => {
        if (demoTransport) return demoTransport.send("today", { revision: useAddOneStore.getState().activeDevice().runtimeRevision });
        demoActions.toggleToday(deviceId);
      },
    };
  }

  return {
    applySettingsDraft,
    /** `rebuild` makes the save again for a board that changed meanwhile, so nothing done there is undone. */
    commitHistoryDraft: async (
      draft: HistorySave,
      baseRevision: number,
      deviceId?: string,
      rebuild?: (board: AddOneDevice) => HistorySave,
    ) => {
      const targetDevice = requireLiveDevice(resolveDevice(deviceId));
      if (draft.updates.length === 0 && !draft.weekTargets) {
        return;
      }

      requireConfirmed(
        await commands.run<HistorySave>({
          plan: () => ({
            // The editor's revision, not the device's: the draft was built against it.
            baseRevision,
            confirm: {
              matches: (device, { receipt }) => deviceMatchesHistory(device, receipt.updates) && deviceMatchesWeekTargets(device, receipt.weekTargets),
              signals: "snapshot_or_command",
            },
            // Shown only once the board has applied the draft and the snapshot is still catching up.
            mirror: { showFrom: "command_confirmed", state: draft.pendingMirror },
            retryOnConflict: true,
            send: async ({ baseRevision: revision, deviceId: targetDeviceId, refreshed }) => {
              const save = (refreshed && rebuild?.(refreshed)) ?? draft;
              const result = await historyDraftMutation.mutateAsync({
                baseRevision: revision,
                currentWeekStart: save.currentWeekStart,
                deviceId: targetDeviceId,
                draftId: makeClientEventId(),
                updates: save.updates,
                weekTargets: save.weekTargets,
              });
              return { commandId: result.command_id ?? null, mirrorState: save.pendingMirror, receipt: save };
            },
          }),
          target: { deviceId: targetDevice.id, fresh: false, requireLive: true },
        }),
        { timeout: "The device did not confirm the saved history draft in time." },
      );
    },
    isApplyingToday:
      setDayStateMutation.isPending ||
      Object.values(todayToggleSessionByDevice).some((session) => session?.phase === "applying"),
    isBusy,
    isRefreshingRuntimeSnapshot: refreshRuntimeMutation.isPending,
    isSavingHistoryDraft: historyDraftMutation.isPending,
    isSavingSettings: applySettingsMutation.isPending || saveHabitMetadataMutation.isPending || isAwaitingSettingsConfirmation,
    isUpdatingHabitStartDate: setHabitStartDateMutation.isPending,
    isRemovingDeviceFromApp: removeFromAppMutation.isPending || deviceRemovalState.phase !== "idle",
    isResettingHistory: resetHistoryMutation.isPending,
    isPreviewingCelebration: celebrationPreviewMutation.isPending,
    isStartingFactoryReset: factoryResetMutation.isPending,
    isStartingWifiRecovery: wifiRecoveryMutation.isPending,
    removalDeadlineAt: deviceRemovalState.deadlineAt,
    removalPhase: deviceRemovalState.phase,
    factoryResetAndRemove: async (deviceId: string, confirmed: { reset: boolean }) => {
      const targetDevice = await resolveFreshDevice(deviceId);
      if (!targetDevice) {
        throw new Error(NO_ACTIVE_DEVICE_MESSAGE);
      }

      if (targetDevice.accountRemovalState === "pending_device_reset") {
        throw new PlainError("Removal is already in progress for this board.");
      }

      const remoteReset = targetDevice.isLive;
      // The question said whether the board is reset. If that changed since, it is asked again.
      if (remoteReset !== confirmed.reset) {
        throw new PlainError(
          remoteReset
            ? "It came back online just now. Remove it again, and it is reset too."
            : "It went offline just now, so it can’t be reset. Try again.",
        );
      }
      const nextActiveDeviceId = devices.find((device) => device.id !== targetDevice.id)?.id ?? null;

      hideRemovingDevice(targetDevice.id);
      clearConnectivityIssue(targetDevice.id);
      clearPendingMirror(targetDevice.id);
      clearTodayToggleSession(targetDevice.id);
      clearRuntimeConflictRecovery(targetDevice.id);
      setActiveDeviceId(nextActiveDeviceId);
      setDeviceRemovalState({
        deadlineAt: null,
        deviceId: targetDevice.id,
        phase: remoteReset ? "sending_reset" : "removing_offline",
      });

      try {
        const result = await removeFromAppMutation.mutateAsync({
          deviceId: targetDevice.id,
          remoteReset,
          requestId: makeClientEventId(),
        });

        useAppUiStore.getState().clearOnboardingSession();

        void (async () => {
          try {
            if (result.mode === "remote_reset_remove") {
              setDeviceRemovalState({
                deadlineAt: result.removal_deadline_at,
                deviceId: targetDevice.id,
                phase: "waiting_for_board",
              });
            }

            await waitForDeviceAbsence(targetDevice.id, {
              commandId: result.command_id ?? null,
              errorMessage: remoteReset
                ? "The device did not leave this account in time."
                : "The device is still attached to this account.",
              timeoutMs: remoteReset ? 40_000 : 8_000,
            });
            clearHiddenRemovingDevice(targetDevice.id);
            await invalidateCloudDevices();
          } catch (error) {
            console.warn("Device removal confirmation is still pending", error);
          } finally {
            setDeviceRemovalState({
              deadlineAt: null,
              deviceId: null,
              phase: "idle",
            });
          }
        })();
      } catch (error) {
        clearHiddenRemovingDevice(targetDevice.id);
        void invalidateCloudDevices();
        setDeviceRemovalState({
          deadlineAt: null,
          deviceId: null,
          phase: "idle",
        });
        throw error;
      }
    },
    previewCelebration: async (params?: CelebrationPreviewRequest | string) => {
      const normalizedParams =
        typeof params === "string" || params === undefined ? { deviceId: params } : params;
      const targetDevice = await resolveFreshLiveDevice(normalizedParams.deviceId);
      const result = await celebrationPreviewMutation.mutateAsync({
        boardDays: normalizedParams.boardDays ?? buildCelebrationPreviewBoard(targetDevice),
        currentWeekStart: normalizedParams.currentWeekStart ?? targetDevice.dateGrid?.[0]?.[0] ?? null,
        dwellSeconds: normalizedParams.dwellSeconds,
        deviceId: targetDevice.id,
        habitStartedOnLocal: normalizedParams.habitStartedOnLocal,
        paletteCustom:
          normalizedParams.paletteCustom ??
          (sanitizeCustomPalette(targetDevice.customPalette) as Record<string, string>),
        palettePreset: normalizedParams.palettePreset ?? targetDevice.paletteId,
        requestId: makeClientEventId(),
        sourceDeviceId: normalizedParams.sourceDeviceId,
        transitionSpeed: normalizedParams.transitionSpeed,
        transitionStyle: normalizedParams.transitionStyle,
        weeklyTarget: normalizedParams.weeklyTarget ?? resolveCurrentWeekTarget(targetDevice),
        weekTargets: normalizedParams.weekTargets ?? targetDevice.weekTargets,
      });

      await waitForCommandApplied(result.id, {
        errorMessage: "The device did not start the celebration preview in time.",
      });
    },
    resetHistory: async (params?: {
      /** The new habit's mode. Left out: the board keeps the mode it has. */
      boardMode?: BoardMode;
      dailyMinimum: string;
      deviceId?: string;
      habitName: string;
      weeklyTarget: number;
    }) => {
      const outcome = requireConfirmed(
        await commands.run({
          plan: (targetDevice) => {
            const habitName = params?.habitName ?? targetDevice.name;
            const dailyMinimum = params?.dailyMinimum ?? targetDevice.dailyMinimum;
            const nextWeeklyTarget = params?.weeklyTarget ?? resolveCurrentWeekTarget(targetDevice);
            const nextMode = params?.boardMode ?? resolveBoardMode(targetDevice);
            // Simple has no week goals to confirm: the cloud keeps the remembered goal.
            const resetWeekTargets =
              nextMode === "simple" ? null : Array.from({ length: targetDevice.days.length }, () => nextWeeklyTarget);
            clearTodayToggleSession(targetDevice.id);

            return {
              confirm: {
                matches: (device) =>
                  device.recordedDaysTotal === 0 &&
                  device.successfulWeeksTotal === 0 &&
                  device.days.every((week) => week.every((day) => !day)) &&
                  device.name === habitName &&
                  device.dailyMinimum === dailyMinimum &&
                  resolveBoardMode(device) === nextMode &&
                  (nextMode === "simple" || device.weeklyTarget === nextWeeklyTarget) &&
                  deviceMatchesWeekTargets(device, resetWeekTargets),
                timeoutMs: 20_000,
              },
              mirror: {
                // Stays until the device list sees a snapshot that matches it.
                release: "by_read_model",
                state: {
                  currentWeekStart: targetDevice.dateGrid?.[0]?.[0] ?? null,
                  dailyMinimum,
                  days: targetDevice.days.map((week) => week.map(() => false)),
                  habitStartedOnLocal: targetDevice.logicalToday,
                  name: habitName,
                  recordedDaysTotal: 0,
                  successfulWeeksTotal: 0,
                  weeklyTarget: nextMode === "simple" ? undefined : nextWeeklyTarget,
                  weekTargets: resetWeekTargets ?? undefined,
                },
              },
              send: async ({ deviceId }) => {
                const result = await resetHistoryMutation.mutateAsync({
                  dailyMinimum,
                  deviceId,
                  habitName,
                  requestId: makeClientEventId(),
                  weeklyTarget: nextMode === "simple" ? null : nextWeeklyTarget,
                });
                return { commandId: result.command_id ?? null, receipt: result };
              },
            };
          },
          target: { deviceId: params?.deviceId, requireLive: true },
        }),
        { timeout: "The device did not clear its history in time." },
      );
      clearTodayToggleSession(outcome.deviceId);
    },
    requestFactoryReset: async (deviceId?: string) => {
      const targetDevice = await resolveFreshLiveDevice(deviceId);
      setActiveOnboardingRestoreSource(null);
      await factoryResetMutation.mutateAsync({
        deviceId: targetDevice.id,
        requestId: makeClientEventId(),
      });
    },
    requestWifiRecovery: async (deviceId?: string) => {
      const targetDevice = await resolveFreshLiveDevice(deviceId);
      setActiveOnboardingRestoreSource(null);
      await wifiRecoveryMutation.mutateAsync({
        deviceId: targetDevice.id,
        requestId: makeClientEventId(),
      });
    },
    refreshDevices,
    refreshRuntimeSnapshot,
    saveSettingsDraft: async (
      params: {
        boardMode?: BoardMode;
        dailyMinimum: string;
        deviceId?: string;
        habitName: string;
        settingsPatch?: DeviceSettingsPatch | null;
        weeklyTarget: number;
      },
      options?: {
        allowPendingConnectivity?: boolean;
        recordFirstHabitEmailLifecycle?: boolean;
        timeoutMs?: number;
      },
    ) =>
      saveHabitMetadataWithOptionalSettings(params, {
        ...options,
        errorMessage: "The device did not confirm the updated settings in time.",
      }),
    saveActiveHabitMetadata: async (
      params: {
        boardMode?: BoardMode;
        dailyMinimum: string;
        deviceId?: string;
        habitName: string;
        settingsPatch?: DeviceSettingsPatch | null;
        weeklyTarget: number;
      },
      options?: {
        allowPendingConnectivity?: boolean;
        recordFirstHabitEmailLifecycle?: boolean;
        timeoutMs?: number;
      },
    ) => saveHabitMetadataWithOptionalSettings(params, options),
    setActiveHabitStartDate: async (habitStartedOnLocal: string, draftedOn: Pick<AddOneDevice, "historyEraStartedAt" | "id">) => {
      const targetDevice = await resolveFreshLiveDevice(draftedOn.id);
      // A start can only be moved back, so a new habit must not get the old one's.
      requireSameHabit(draftedOn, targetDevice);
      clearPendingMirror(targetDevice.id);
      const result = await setHabitStartDateMutation.mutateAsync({
        deviceId: targetDevice.id,
        habitStartedOnLocal,
      });
      // A board with modes gets the new start day as a command of its own, and
      // refuses earlier days until it has it. The days are sent next, and the
      // two can arrive in either order, so wait for the board first.
      if (result.recipe_command_id) {
        await waitForCommandApplied(result.recipe_command_id, {
          errorMessage: "Your board didn't confirm the new start day. Try saving again.",
          timeoutMs: 20_000,
        });
      }
      await invalidateCloudDevices();
      return resolveFreshLiveDevice(targetDevice.id);
    },
    restoreBoardFromSnapshot,
    restoreOwnedBoard,
    restoreRecoveringBoard,
    toggleHistoryCell: async () => undefined,
    toggleToday: async (deviceId?: string) => {
      requireConfirmed(
        await commands.toggleToday({
          deviceId,
          onConfirmed: (confirmed) => {
            analytics.trackDayToggle({
              device_id: confirmed.deviceId,
              local_date: confirmed.localDate,
              next_state: confirmed.desiredState ? "done" : "undone",
            });
          },
          send: async (command) => {
            const result = await setDayStateMutation.mutateAsync({
              baseRevision: command.baseRevision,
              clientEventId: command.clientEventId,
              deviceId: command.deviceId,
              isDone: command.desiredState,
              localDate: command.localDate,
            });
            return { commandId: result.command_id ?? null };
          },
        }),
        { timeout: "The device did not confirm today's state in time." },
      );
    },
  };
}
