import Constants from "expo-constants";
import { queryOptions, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useIsFocused } from "expo-router/react-navigation";
import { useEffect, useState } from "react";

import { useAuth } from "@/hooks/use-auth";
import { addOneQueryKeys } from "@/lib/addone-query-keys";
import { isFirmwareUpdateRunning } from "@/lib/firmware-update-view";
import { analytics } from "@/lib/observability";
import {
  beginFirmwareUpdate,
  fetchDeviceCommandStatus,
  fetchDeviceFirmwareUpdateSummary,
} from "@/lib/supabase/addone-repository";
import {
  AddOneDevice,
  DeviceFirmwareProofScenario,
  DeviceFirmwareUpdateSummary,
} from "@/types/addone";

// Follow an update closely; otherwise ask seldom, since every request counts
// against the server's data allowance (Docs/ops/hosting-costs.md).
const FIRMWARE_UPDATE_RUNNING_POLL_MS = 3_000;
const FIRMWARE_UPDATE_IDLE_POLL_MS = 60_000;
/** Where only the outcome matters, such as Profile: seldom, and never while the page is not in front. */
const OVERVIEW_FRESH_MS = 10 * 60_000;
const FIRMWARE_COMMAND_SETTLE_MS = 2_400;
const FIRMWARE_COMMAND_POLL_MS = 400;
const DEMO_RELEASE_ID = "fw-demo";
const DEMO_OLD_VERSION = "2.2.1";
const DEMO_RELEASE_VERSION = "2.2.2";
// How a real update goes, faster. Each step with the second it ends.
const DEMO_STEPS = [["requested", 3], ["downloading", 12], ["verifying", 16], ["rebooting", 22], ["pending_confirm", 30]] as const;
const demoUpdateStartedAt = new Map<string, number>();
// Several pages watch the same board; each finished update counts once.
const countedCompletions = new Set<string>();

function appVersion() {
  return Constants.expoConfig?.version?.trim() || null;
}

function nowIso() {
  return new Date().toISOString();
}

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function throwOnImmediateCommandFailure(commandId?: string | null) {
  if (!commandId) {
    return;
  }

  const startedAt = Date.now();
  while (Date.now() - startedAt < FIRMWARE_COMMAND_SETTLE_MS) {
    const command = await fetchDeviceCommandStatus(commandId);
    if (command.status === "failed" || command.status === "cancelled") {
      throw new Error(command.last_error ?? "The board rejected the firmware update request.");
    }

    await sleep(FIRMWARE_COMMAND_POLL_MS);
  }
}

function demoFirmwareSummary(
  device: AddOneDevice,
  scenario?: DeviceFirmwareProofScenario | null,
): DeviceFirmwareUpdateSummary {
  const currentTimestamp = nowIso();
  const startedAt = demoUpdateStartedAt.get(device.id);
  const demoStep = startedAt === undefined ? undefined : DEMO_STEPS.find(([, end]) => Date.now() - startedAt < end * 1000);
  if (startedAt !== undefined) scenario = demoStep ? "in-progress" : "succeeded";
  const baseSummary: DeviceFirmwareUpdateSummary = {
    availabilityReason: "up_to_date",
    availableRelease: null,
    canRequestUpdate: false,
    confirmedReleaseId: DEMO_RELEASE_ID,
    currentFirmwareChannel: "beta",
    currentFirmwareVersion: DEMO_RELEASE_VERSION,
    currentState: null,
    deviceId: device.id,
    lastFailureCode: null,
    lastFailureDetail: null,
    lastReportedAt: currentTimestamp,
    lastRequestedAt: null,
    otaCompletedAt: null,
    otaStartedAt: null,
    reportedFirmwareVersion: DEMO_RELEASE_VERSION,
    targetReleaseId: null,
    updateAvailable: false,
  };

  if (!scenario || scenario === "no-update") {
    return baseSummary;
  }

  if (scenario === "available") {
    return {
      ...baseSummary,
      availabilityReason: "user_confirmation_required",
      availableRelease: {
        firmwareVersion: DEMO_RELEASE_VERSION,
        installPolicy: "user_triggered",
        minimumAppVersion: null,
        minimumConfirmedFirmwareVersion: DEMO_OLD_VERSION,
        releaseId: DEMO_RELEASE_ID,
      },
      canRequestUpdate: true,
      confirmedReleaseId: "fw-demo-old",
      currentFirmwareVersion: DEMO_OLD_VERSION,
      reportedFirmwareVersion: DEMO_OLD_VERSION,
      updateAvailable: true,
    };
  }

  if (scenario === "in-progress") {
    return {
      ...baseSummary,
      availabilityReason: "in_progress_recheck",
      availableRelease: {
        firmwareVersion: DEMO_RELEASE_VERSION,
        installPolicy: "user_triggered",
        minimumAppVersion: null,
        minimumConfirmedFirmwareVersion: DEMO_OLD_VERSION,
        releaseId: DEMO_RELEASE_ID,
      },
      confirmedReleaseId: "fw-demo-old",
      currentFirmwareVersion: DEMO_OLD_VERSION,
      currentState: demoStep?.[0] ?? "downloading",
      lastRequestedAt: currentTimestamp,
      otaStartedAt: currentTimestamp,
      reportedFirmwareVersion: DEMO_OLD_VERSION,
      targetReleaseId: DEMO_RELEASE_ID,
      updateAvailable: false,
    };
  }

  if (scenario === "failed") {
    return {
      ...baseSummary,
      availabilityReason: "user_confirmation_required",
      availableRelease: {
        firmwareVersion: DEMO_RELEASE_VERSION,
        installPolicy: "user_triggered",
        minimumAppVersion: null,
        minimumConfirmedFirmwareVersion: DEMO_OLD_VERSION,
        releaseId: DEMO_RELEASE_ID,
      },
      canRequestUpdate: true,
      confirmedReleaseId: "fw-demo-old",
      currentFirmwareVersion: DEMO_OLD_VERSION,
      currentState: "failed_download",
      lastFailureCode: "network_timeout",
      lastFailureDetail: "OTA artifact stream closed.",
      lastReportedAt: currentTimestamp,
      lastRequestedAt: currentTimestamp,
      otaCompletedAt: currentTimestamp,
      otaStartedAt: currentTimestamp,
      reportedFirmwareVersion: DEMO_OLD_VERSION,
      targetReleaseId: DEMO_RELEASE_ID,
      updateAvailable: true,
    };
  }

  return {
    ...baseSummary,
    currentState: "succeeded",
    lastReportedAt: currentTimestamp,
    lastRequestedAt: currentTimestamp,
    otaCompletedAt: currentTimestamp,
    otaStartedAt: currentTimestamp,
    reportedFirmwareVersion: DEMO_RELEASE_VERSION,
    targetReleaseId: DEMO_RELEASE_ID,
  };
}

function firmwareSummaryQuery(device: AddOneDevice, access: { isCloudSignedIn: boolean; isDemo: boolean }, proofScenario: DeviceFirmwareProofScenario | null = null) {
  const isSample = access.isDemo || proofScenario !== null;
  return queryOptions({
    enabled: isSample || access.isCloudSignedIn,
    queryFn: () => (isSample ? demoFirmwareSummary(device, proofScenario) : fetchDeviceFirmwareUpdateSummary({ appVersion: appVersion(), deviceId: device.id })),
    queryKey: addOneQueryKeys.deviceFirmwareUpdate(device.id, proofScenario),
  });
}

function useFirmwareAccess() {
  const { mode, status } = useAuth();
  return { isCloudSignedIn: mode === "cloud" && status === "signedIn", isDemo: mode === "demo" };
}

/** What each board runs and whether something waits for it. Not a live view: that is useDeviceFirmwareUpdate. */
export function useFirmwareOverview(boards: AddOneDevice[]) {
  const access = useFirmwareAccess();
  const focused = useIsFocused();
  return useQueries({
    queries: boards.map((board) => ({ ...firmwareSummaryQuery(board, access), staleTime: OVERVIEW_FRESH_MS })),
    subscribed: focused,
  });
}

/** The time, moving on while `ticking`, so that a page notices when nothing happens. */
export function useNow(ticking: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    if (!ticking) return;
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

export function useDeviceFirmwareUpdate(
  device: AddOneDevice,
  proofScenario?: DeviceFirmwareProofScenario | null,
) {
  const access = useFirmwareAccess();
  const { isCloudSignedIn, isDemo } = access;
  const queryClient = useQueryClient();
  const isSample = isDemo || proofScenario != null;
  // The settings stay open under the board's update page. Only the page in front asks.
  const focused = useIsFocused();

  const summaryQuery = useQuery({
    ...firmwareSummaryQuery(device, access, proofScenario),
    refetchInterval: (query) => {
      const isRunning = isFirmwareUpdateRunning(query.state.data?.currentState);
      if (isSample) return isRunning ? 1_000 : false;
      if (!isCloudSignedIn) return false;
      return isRunning ? FIRMWARE_UPDATE_RUNNING_POLL_MS : FIRMWARE_UPDATE_IDLE_POLL_MS;
    },
    refetchIntervalInBackground: false,
    refetchOnMount: "always",
    refetchOnReconnect: true,
    refetchOnWindowFocus: true,
    subscribed: focused,
  });

  const startUpdateMutation = useMutation({
    networkMode: "always",
    mutationFn: async () => {
      const summary = summaryQuery.data;
      const releaseId = summary?.availableRelease?.releaseId;

      if (!releaseId) {
        throw new Error("No eligible firmware release is available for this board.");
      }

      if (isSample) {
        demoUpdateStartedAt.set(device.id, Date.now());
        return {
          command_id: "demo-command",
          command_status: "queued",
          release_id: releaseId,
          request_id: "demo-request",
          request_status: "requested",
          requested_at: nowIso(),
        };
      }

      const result = await beginFirmwareUpdate({
        deviceId: device.id,
        releaseId,
      });
      await throwOnImmediateCommandFailure(result.command_id);
      return result;
    },
    onSuccess: async (result) => {
      analytics.trackFirmwareUpdateStarted({
        device_id: device.id,
        from_version: summaryQuery.data?.currentFirmwareVersion ?? device.firmwareVersion,
        release_id: result.release_id,
        to_version: summaryQuery.data?.availableRelease?.firmwareVersion ?? result.release_id,
      });
      await queryClient.invalidateQueries({
        queryKey: addOneQueryKeys.deviceFirmwareUpdate(device.id, proofScenario ?? null),
      });
      await queryClient.invalidateQueries({
        predicate: (query) => Array.isArray(query.queryKey) && query.queryKey[0] === "addone" && query.queryKey[1] === "devices",
      });
    },
  });

  const resolvedSummary = summaryQuery.data ?? (isSample ? demoFirmwareSummary(device, proofScenario) : null);

  useEffect(() => {
    if (!resolvedSummary || resolvedSummary.currentState !== "succeeded") {
      return;
    }

    const releaseId = resolvedSummary.targetReleaseId ?? resolvedSummary.confirmedReleaseId;
    if (!releaseId) {
      return;
    }

    const completionKey = `${resolvedSummary.deviceId}:${releaseId}:${resolvedSummary.otaCompletedAt ?? resolvedSummary.lastReportedAt}`;
    if (countedCompletions.has(completionKey)) {
      return;
    }

    countedCompletions.add(completionKey);
    analytics.trackFirmwareUpdateCompleted({
      completed_at: resolvedSummary.otaCompletedAt ?? resolvedSummary.lastReportedAt,
      device_id: resolvedSummary.deviceId,
      release_id: releaseId,
      reported_firmware_version: resolvedSummary.reportedFirmwareVersion,
      to_version: resolvedSummary.currentFirmwareVersion,
    });
  }, [resolvedSummary]);

  return {
    error: summaryQuery.error,
    isLoading: summaryQuery.isLoading,
    isRefreshing: summaryQuery.isFetching,
    isStartingUpdate: startUpdateMutation.isPending,
    refresh: summaryQuery.refetch,
    startUpdate: startUpdateMutation.mutateAsync,
    summary: resolvedSummary,
  };
}
