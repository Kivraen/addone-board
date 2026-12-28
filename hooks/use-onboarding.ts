import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useIsFocused } from "expo-router/react-navigation";
import { useEffect, useRef, useState } from "react";

import { useAuth } from "@/hooks/use-auth";
import { addOneQueryKeys } from "@/lib/addone-query-keys";
import { sessionEndsWithin } from "@/lib/device-onboarding-session";
import { markSetupFinishedInList } from "@/lib/finished-setup";
import {
  bindDeviceOnboardingSession,
  cancelDeviceOnboardingSession,
  completeDeviceOnboardingSession,
  createDeviceOnboardingSession,
  fetchDeviceOnboardingSession,
  fetchRestorableBoardBackupsForUser,
  fetchLatestActiveDeviceOnboardingSession,
  redeemDeviceOnboardingClaimForTesting,
  markDeviceOnboardingWaiting,
  refreshSupabaseAuthSession,
  restoreBoardBackupToDevice,
} from "@/lib/supabase/addone-repository";
import { useAddOneStore } from "@/store/addone-store";
import { useAppUiStore } from "@/store/app-ui-store";
import { AddOneDevice, DeviceOnboardingFlowKind, DeviceOnboardingSession } from "@/types/addone";

const ONBOARDING_POLL_INTERVAL_MS = 3000;
const DEMO_ONBOARDING_CLAIM_TOKEN = "demo-claim-token";
const DEMO_ONBOARDING_SESSION_ID = "demo-onboarding-session";
const ONBOARDING_FINALIZED_SESSION_CLEAR_GRACE_MS = 750;

function isCancelledErrorLike(error: unknown) {
  if (error instanceof Error && error.name === "CancelledError") {
    return true;
  }

  if (typeof error === "object" && error !== null && "name" in error && (error as { name?: unknown }).name === "CancelledError") {
    return true;
  }

  return typeof error === "string" && error.includes("CancelledError");
}

function ignoreCancelledError(task: () => Promise<unknown>, label: string) {
  try {
    const promise = task();
    void promise.catch((error) => {
      if (isCancelledErrorLike(error)) {
        return;
      }

      console.warn(`[use-onboarding] ${label} failed`, error);
    });
  } catch (error) {
    if (isCancelledErrorLike(error)) {
      return;
    }

    console.warn(`[use-onboarding] ${label} failed`, error);
  }
}

function buildDemoSession(input: {
  claimToken?: string | null;
  claimedAt?: string | null;
  deviceId?: string | null;
  finalizedAt?: string | null;
  flowKind?: DeviceOnboardingFlowKind;
  hardwareProfileHint?: string | null;
  id?: string;
  lastError?: string | null;
  status: DeviceOnboardingSession["status"];
  waitingForDeviceAt?: string | null;
}): DeviceOnboardingSession {
  const createdAt = new Date().toISOString();
  return {
    claimToken: input.claimToken ?? DEMO_ONBOARDING_CLAIM_TOKEN,
    claimTokenPrefix: "DEMOCL",
    claimedAt: input.claimedAt ?? null,
    createdAt,
    deviceId: input.deviceId ?? null,
    expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    finalizedAt: input.finalizedAt ?? null,
    flowKind: input.flowKind ?? "onboarding",
    hardwareProfileHint: input.hardwareProfileHint ?? "addone-v1",
    id: input.id ?? DEMO_ONBOARDING_SESSION_ID,
    isExpired: false,
    lastError: input.lastError ?? null,
    status: input.status,
    waitingForDeviceAt: input.waitingForDeviceAt ?? null,
  };
}

export function useOnboarding(options?: {
  autoResumeLatestActiveSession?: boolean;
  discardLocalSessionWhenExpiresSoonMs?: number | null;
  flowKind?: DeviceOnboardingFlowKind;
  autoClearFinalizedSession?: boolean;
  persistLocalSession?: boolean;
  resumeStoredLocalSession?: boolean;
}) {
  const { mode, status, user } = useAuth();
  const queryClient = useQueryClient();
  const autoResumeLatestActiveSession = options?.autoResumeLatestActiveSession ?? true;
  const autoClearFinalizedSession = options?.autoClearFinalizedSession ?? true;
  const discardLocalSessionWhenExpiresSoonMs = options?.discardLocalSessionWhenExpiresSoonMs ?? null;
  const flowKind = options?.flowKind ?? "onboarding";
  const persistLocalSession = options?.persistLocalSession ?? true;
  const resumeStoredLocalSession = options?.resumeStoredLocalSession ?? true;
  const demoDeviceId = useAddOneStore((state) => state.activeDeviceId);
  const activeOnboardingClaimToken = useAppUiStore((state) => state.activeOnboardingClaimToken);
  const activeOnboardingDeviceId = useAppUiStore((state) => state.activeOnboardingDeviceId);
  const activeOnboardingFlowKind = useAppUiStore((state) => state.activeOnboardingFlowKind);
  const activeOnboardingSessionId = useAppUiStore((state) => state.activeOnboardingSessionId);
  const clearOnboardingSession = useAppUiStore((state) => state.clearOnboardingSession);
  const setActiveDeviceId = useAppUiStore((state) => state.setActiveDeviceId);
  const setActiveOnboardingSession = useAppUiStore((state) => state.setActiveOnboardingSession);
  const [demoSession, setDemoSession] = useState<DeviceOnboardingSession | null>(null);
  const [localCloudClaimToken, setLocalCloudClaimToken] = useState<string | null>(null);
  const [localCloudSessionId, setLocalCloudSessionId] = useState<string | null>(null);
  const activeOnboardingSessionQueryKey = [...addOneQueryKeys.activeOnboardingSession(user?.id), flowKind] as const;

  const latestActiveSessionQuery = useQuery({
    enabled: autoResumeLatestActiveSession && mode === "cloud" && status === "signedIn" && !!user?.id,
    queryFn: () => fetchLatestActiveDeviceOnboardingSession(user!.id, flowKind),
    queryKey: activeOnboardingSessionQueryKey,
  });
  // One that is about to run out is dropped below; resuming it here would bring it back without end.
  const latestActiveSession =
    latestActiveSessionQuery.data && !sessionEndsWithin(latestActiveSessionQuery.data, discardLocalSessionWhenExpiresSoonMs)
      ? latestActiveSessionQuery.data
      : null;

  const sessionId =
    mode === "demo"
      ? demoSession?.id ?? null
      : localCloudSessionId ??
        (resumeStoredLocalSession && activeOnboardingFlowKind === flowKind ? activeOnboardingSessionId : null) ??
        (autoResumeLatestActiveSession ? latestActiveSession?.id ?? null : null);

  useEffect(() => {
    if (!persistLocalSession) {
      return;
    }

    if (!activeOnboardingSessionId && latestActiveSession?.id) {
      setActiveOnboardingSession({
        claimToken: null,
        deviceId: null,
        flowKind,
        sessionId: latestActiveSession.id,
      });
    }
  }, [activeOnboardingSessionId, flowKind, latestActiveSession?.id, persistLocalSession, setActiveOnboardingSession]);

  const onboardingSessionQuery = useQuery({
    enabled: mode === "cloud" && status === "signedIn" && !!sessionId,
    queryFn: () => fetchDeviceOnboardingSession(sessionId!),
    queryKey: addOneQueryKeys.onboardingSession(sessionId),
    refetchInterval: (query) => {
      const session = query.state.data;

      if (!session || session.status !== "awaiting_cloud" || session.isExpired) {
        return false;
      }

      return ONBOARDING_POLL_INTERVAL_MS;
    },
  });

  const session =
    mode === "demo"
      ? demoSession
      : onboardingSessionQuery.data ?? (sessionId === latestActiveSession?.id ? latestActiveSession : null);

  useEffect(() => {
    if (!autoClearFinalizedSession) {
      return;
    }

    if (mode !== "cloud" || !activeOnboardingSessionId || !session || session.id !== activeOnboardingSessionId) {
      return;
    }

    const shouldClearTerminalSession =
      session.isExpired ||
      session.status === "expired" ||
      session.status === "cancelled";
    if (shouldClearTerminalSession) {
      queryClient.setQueryData(activeOnboardingSessionQueryKey, null);
      setLocalCloudClaimToken(null);
      setLocalCloudSessionId(null);
      clearOnboardingSession();
      return;
    }
  }, [activeOnboardingSessionId, activeOnboardingSessionQueryKey, autoClearFinalizedSession, clearOnboardingSession, mode, queryClient, session]);

  useEffect(() => {
    if (mode !== "cloud" || !activeOnboardingSessionId || !session || session.id !== activeOnboardingSessionId) {
      return;
    }

    if (!session.finalizedAt) {
      return;
    }

    const clearPersistedSession = () => {
      queryClient.setQueryData(activeOnboardingSessionQueryKey, null);
      setLocalCloudClaimToken(null);
      setLocalCloudSessionId(null);
      clearOnboardingSession();
    };

    const finalizedAtMs = new Date(session.finalizedAt).getTime();
    const elapsedMs = Number.isFinite(finalizedAtMs)
      ? Math.max(Date.now() - finalizedAtMs, 0)
      : ONBOARDING_FINALIZED_SESSION_CLEAR_GRACE_MS;
    const delayMs = Math.max(ONBOARDING_FINALIZED_SESSION_CLEAR_GRACE_MS - elapsedMs, 0);
    const timeoutId = setTimeout(clearPersistedSession, delayMs);

    return () => clearTimeout(timeoutId);
  }, [activeOnboardingSessionId, activeOnboardingSessionQueryKey, clearOnboardingSession, mode, queryClient, session]);

  useEffect(() => {
    if (
      mode !== "cloud" ||
      !activeOnboardingSessionId ||
      !session ||
      session.id !== activeOnboardingSessionId ||
      session.isExpired ||
      // One made on this page is kept: the board may be using it, and with a phone clock that is
      // ten minutes fast each new one would be dropped at once.
      session.id === localCloudSessionId ||
      !sessionEndsWithin(session, discardLocalSessionWhenExpiresSoonMs)
    ) {
      return;
    }

    setLocalCloudClaimToken(null);
    setLocalCloudSessionId(null);
    clearOnboardingSession();
  }, [
    activeOnboardingSessionId,
    clearOnboardingSession,
    discardLocalSessionWhenExpiresSoonMs,
    localCloudSessionId,
    mode,
    session,
  ]);

  const restoreCandidatesQuery = useQuery({
    enabled:
      flowKind === "onboarding" &&
      mode === "cloud" &&
      status === "signedIn" &&
      session?.status === "claimed" &&
      !!session?.deviceId,
    queryFn: () => fetchRestorableBoardBackupsForUser(session!.deviceId!),
    queryKey: addOneQueryKeys.restoreCandidates(session?.deviceId, user?.id),
  });

  useEffect(() => {
    if (mode !== "demo" || demoSession?.status !== "awaiting_cloud") {
      return;
    }

    const timeoutId = setTimeout(() => {
      setDemoSession((current) => {
        if (!current || current.status !== "awaiting_cloud") {
          return current;
        }

        return {
          ...current,
          claimedAt: new Date().toISOString(),
          deviceId: demoDeviceId,
          flowKind,
          status: "claimed",
        };
      });
    }, 600);

    return () => clearTimeout(timeoutId);
  }, [demoDeviceId, demoSession?.status, flowKind, mode]);

  // Only the page in front may change which board is on screen.
  const isInFront = useRef(false);
  const isFocused = useIsFocused();
  useEffect(() => {
    isInFront.current = isFocused;
  }, [isFocused]);

  useEffect(() => {
    if (session?.status !== "claimed" || !session.deviceId) {
      return;
    }

    if (
      activeOnboardingSessionId !== session.id ||
      activeOnboardingClaimToken !== (session.claimToken ?? null) ||
      activeOnboardingDeviceId !== session.deviceId ||
      activeOnboardingFlowKind !== session.flowKind
    ) {
      setActiveOnboardingSession({
        claimToken: session.claimToken ?? null,
        deviceId: session.deviceId,
        flowKind: session.flowKind,
        sessionId: session.id,
      });
    }

    if (isInFront.current) setActiveDeviceId(session.deviceId);
    ignoreCancelledError(
      () => queryClient.invalidateQueries({ queryKey: addOneQueryKeys.devices(user?.id) }, { cancelRefetch: false }),
      "invalidate devices",
    );
    ignoreCancelledError(
      () =>
        queryClient.invalidateQueries(
          { queryKey: addOneQueryKeys.activeOnboardingSession(user?.id) },
          { cancelRefetch: false },
        ),
      "invalidate active onboarding session",
    );
  }, [
    activeOnboardingClaimToken,
    activeOnboardingDeviceId,
    activeOnboardingFlowKind,
    activeOnboardingSessionId,
    queryClient,
    session?.claimToken,
    session?.deviceId,
    session?.flowKind,
    session?.id,
    session?.status,
    setActiveDeviceId,
    setActiveOnboardingSession,
    user?.id,
  ]);

  const createSessionMutation = useMutation({
    // Without a connection it fails, and the page says so. Else setup would wait without a word.
    networkMode: "always",
    mutationFn: async (params?: Parameters<typeof createDeviceOnboardingSession>[0]) => {
      if (mode === "demo") {
        return buildDemoSession({
          flowKind,
          hardwareProfileHint: params?.hardwareProfileHint ?? "addone-v1",
          status: "awaiting_ap",
        });
      }

      return createDeviceOnboardingSession({
        ...params,
        flowKind: params?.flowKind ?? flowKind,
      });
    },
    onSuccess: async (nextSession) => {
      if (mode === "demo") {
        setDemoSession(nextSession);
        return;
      }

      setLocalCloudClaimToken(nextSession.claimToken ?? null);
      setLocalCloudSessionId(nextSession.id);
      if (persistLocalSession) {
        setActiveOnboardingSession({
          claimToken: nextSession.claimToken ?? null,
          deviceId: nextSession.deviceId ?? null,
          flowKind: nextSession.flowKind,
          sessionId: nextSession.id,
        });
      }
      queryClient.setQueryData(addOneQueryKeys.onboardingSession(nextSession.id), nextSession);
      ignoreCancelledError(
        () =>
          queryClient.invalidateQueries(
            { queryKey: addOneQueryKeys.activeOnboardingSession(user?.id) },
            { cancelRefetch: false },
          ),
        "invalidate active onboarding session",
      );
    },
  });

  const markWaitingMutation = useMutation({
    mutationFn: async (nextSessionId: string) => {
      if (mode === "demo") {
        return buildDemoSession({
          claimToken: demoSession?.claimToken ?? DEMO_ONBOARDING_CLAIM_TOKEN,
          flowKind,
          hardwareProfileHint: demoSession?.hardwareProfileHint ?? "addone-v1",
          id: nextSessionId,
          status: "awaiting_cloud",
          waitingForDeviceAt: new Date().toISOString(),
        });
      }

      return markDeviceOnboardingWaiting(nextSessionId);
    },
    onSuccess: (nextSession) => {
      if (mode === "demo") {
        setDemoSession(nextSession);
        return;
      }

      queryClient.setQueryData(addOneQueryKeys.onboardingSession(nextSession.id), nextSession);
    },
  });

  // R2: record which board this session is for. Errors go back to the caller
  // (use-setup-flow-controller), which decides with lib/device-session-binding.
  const bindSessionMutation = useMutation({
    networkMode: "always",
    mutationFn: async (params: { hardwareUid: string; sessionId: string }) => {
      if (mode === "demo") {
        return null;
      }

      return bindDeviceOnboardingSession(params.sessionId, params.hardwareUid);
    },
    onSuccess: (nextSession) => {
      if (nextSession) {
        queryClient.setQueryData(addOneQueryKeys.onboardingSession(nextSession.id), nextSession);
      }
    },
  });

  const cancelMutation = useMutation({
    mutationFn: async (params: { reason?: string | null; sessionId: string }) => {
      if (mode === "demo") {
        return buildDemoSession({
          claimToken: demoSession?.claimToken ?? DEMO_ONBOARDING_CLAIM_TOKEN,
          flowKind,
          hardwareProfileHint: demoSession?.hardwareProfileHint ?? "addone-v1",
          id: params.sessionId,
          lastError: params.reason ?? "Cancelled from the app.",
          status: "cancelled",
        });
      }

      return cancelDeviceOnboardingSession(params.sessionId, params.reason ?? null);
    },
    onSuccess: async (nextSession) => {
      if (mode === "demo") {
        setDemoSession(null);
        clearOnboardingSession();
        return;
      }

      setLocalCloudClaimToken(null);
      setLocalCloudSessionId(null);
      queryClient.setQueryData(addOneQueryKeys.onboardingSession(nextSession.id), nextSession);
      queryClient.setQueryData(activeOnboardingSessionQueryKey, null);
      clearOnboardingSession();
      ignoreCancelledError(
        () =>
          queryClient.invalidateQueries(
            { queryKey: addOneQueryKeys.activeOnboardingSession(user?.id) },
            { cancelRefetch: false },
          ),
        "invalidate active onboarding session",
      );
    },
  });

  const completeMutation = useMutation({
    mutationFn: async (nextSessionId: string) => {
      if (mode === "demo") {
        return buildDemoSession({
          claimToken: demoSession?.claimToken ?? DEMO_ONBOARDING_CLAIM_TOKEN,
          claimedAt: demoSession?.claimedAt ?? new Date().toISOString(),
          deviceId: demoSession?.deviceId ?? demoDeviceId,
          finalizedAt: new Date().toISOString(),
          flowKind,
          hardwareProfileHint: demoSession?.hardwareProfileHint ?? "addone-v1",
          id: nextSessionId,
          status: "claimed",
        });
      }

      return completeDeviceOnboardingSession(nextSessionId);
    },
    onSuccess: async (nextSession) => {
      if (mode === "demo") {
        setDemoSession(nextSession);
        return;
      }

      queryClient.setQueryData(addOneQueryKeys.onboardingSession(nextSession.id), nextSession);
      // Home must not ask to finish this setup until the next list is here.
      await markSetupFinishedInList(queryClient, addOneQueryKeys.devices(user?.id), nextSession.id);
      ignoreCancelledError(
        () => queryClient.invalidateQueries({ queryKey: addOneQueryKeys.devices(user?.id) }, { cancelRefetch: false }),
        "invalidate devices",
      );
    },
  });

  const redeemMutation = useMutation({
    mutationFn: async (params: Parameters<typeof redeemDeviceOnboardingClaimForTesting>[0]) => {
      if (mode === "demo") {
        return buildDemoSession({
          claimToken: demoSession?.claimToken ?? DEMO_ONBOARDING_CLAIM_TOKEN,
          claimedAt: new Date().toISOString(),
          deviceId: params.hardwareUid || demoDeviceId,
          finalizedAt: null,
          flowKind,
          hardwareProfileHint: params.hardwareProfile ?? "addone-v1",
          status: "claimed",
        });
      }

      return redeemDeviceOnboardingClaimForTesting(params);
    },
    onSuccess: async (nextSession) => {
      if (mode === "demo") {
        setDemoSession(nextSession);
        return;
      }

      queryClient.setQueryData(addOneQueryKeys.onboardingSession(nextSession.id), nextSession);

      if (nextSession.deviceId) {
        setActiveDeviceId(nextSession.deviceId);
      }

      ignoreCancelledError(
        () =>
          queryClient.invalidateQueries(
            { queryKey: addOneQueryKeys.activeOnboardingSession(user?.id) },
            { cancelRefetch: false },
          ),
        "invalidate active onboarding session",
      );
      ignoreCancelledError(
        () => queryClient.invalidateQueries({ queryKey: addOneQueryKeys.devices(user?.id) }, { cancelRefetch: false }),
        "invalidate devices",
      );
    },
  });

  const restoreMutation = useMutation({
    mutationFn: async (params: { backupId: string; deviceId: string; requestId: string }) => {
      if (mode === "demo") {
        return {
          board_id: "demo-board",
          command_id: "demo-restore",
          status: "queued",
        };
      }

      return restoreBoardBackupToDevice(params);
    },
    onSuccess: async (_result, variables) => {
      if (mode === "demo") {
        return;
      }

      ignoreCancelledError(
        () => queryClient.invalidateQueries({ queryKey: addOneQueryKeys.devices(user?.id) }, { cancelRefetch: false }),
        "invalidate devices",
      );
      ignoreCancelledError(
        () =>
          queryClient.invalidateQueries(
            { queryKey: addOneQueryKeys.restoreCandidates(variables.deviceId, user?.id) },
            { cancelRefetch: false },
          ),
        "invalidate restore candidates",
      );
    },
  });

  return {
    cancelSession: cancelMutation.mutateAsync,
    claimToken:
      mode === "demo"
        ? demoSession?.claimToken ?? null
        : localCloudClaimToken ??
          (resumeStoredLocalSession && activeOnboardingFlowKind === flowKind ? activeOnboardingClaimToken : null),
    clearLocalOnboardingSession: () => {
      setLocalCloudClaimToken(null);
      setLocalCloudSessionId(null);
      clearOnboardingSession();
      setDemoSession(null);
    },
    completeSession: completeMutation.mutateAsync,
    createSession: createSessionMutation.mutateAsync,
    hasClaimToken:
      mode === "demo"
        ? Boolean(demoSession?.claimToken)
        : Boolean(localCloudClaimToken ?? (activeOnboardingFlowKind === flowKind ? activeOnboardingClaimToken : null)),
    isBusy:
      createSessionMutation.isPending ||
      markWaitingMutation.isPending ||
      cancelMutation.isPending ||
      completeMutation.isPending ||
      redeemMutation.isPending ||
      restoreMutation.isPending,
    isLoading: latestActiveSessionQuery.isLoading || onboardingSessionQuery.isLoading,
    isPolling: mode === "demo" ? session?.status === "awaiting_cloud" : onboardingSessionQuery.isFetching && session?.status === "awaiting_cloud",
    bindSession: bindSessionMutation.mutateAsync,
    refreshAuth: mode === "demo" ? async () => undefined : refreshSupabaseAuthSession,
    markWaiting: markWaitingMutation.mutateAsync,
    refreshSession: mode === "demo" ? async () => ({ data: demoSession }) : onboardingSessionQuery.refetch,
    restoreCandidates: mode === "demo" ? [] : restoreCandidatesQuery.data ?? [],
    restorePreviousBoard: restoreMutation.mutateAsync,
    session,
    sessionId,
    simulateRedeemForTesting: redeemMutation.mutateAsync,
    isRestoringBoard: restoreMutation.isPending,
  };
}
