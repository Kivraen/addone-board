import { useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";

import { useApProvisioning } from "@/hooks/use-ap-provisioning";
import { DeviceApClientError, mapProvisioningResponse } from "@/lib/device-ap-client";
import {
  HOTSPOT_IDLE_VIEW,
  type HotspotHttp,
  type HotspotOutcome,
  HotspotSetupController,
  type HotspotSetupContext,
  type HotspotSetupView,
} from "@/lib/setup/hotspot-pairing";
import { createAppPairingCrypto } from "@/lib/setup/pairing-native";
import {
  describeSessionRefusal,
  normalizeHardwareUid,
  planSessionBind,
  runSessionBindLoop,
} from "@/lib/device-session-binding";
import { useAppUiStore } from "@/store/app-ui-store";
import {
  buildSetupFailureState,
  buildSetupProgressRows,
  failureCodeFromApInfo,
  logSetupFlowEvent,
} from "@/lib/setup-flow";
import {
  ApProvisioningRequest,
  DeviceApNetworkScanResponse,
  DeviceApProvisioningInfo,
  DeviceApProvisioningResponse,
  DeviceApScannedNetwork,
  DeviceOnboardingSession,
  DeviceOnboardingStatus,
  SetupFlowFailureState,
  SetupFlowKind,
  SetupFlowOverlayState,
  SetupFlowProgressRow,
  SetupFlowStage,
} from "@/types/addone";

const RECONNECT_POLL_MS = 1_000;
const WIFI_RECONNECT_TIMEOUT_MS = 90_000;
const RESTORE_TIMEOUT_MS = 45_000;
const RECONNECT_AP_FAILURE_GRACE_MS = 7_000;
const AP_JOIN_AUTODETECT_POLL_MS = 1_200;
const AP_FOREGROUND_RECHECK_DELAY_MS = 700;
const WIFI_SCAN_ATTEMPTS = 3;
const WIFI_SCAN_RETRY_DELAY_MS = 1_200;

type SessionRefreshResult = { data?: DeviceOnboardingSession | null } | null;

interface UseSetupFlowControllerParams {
  bindSession?: (params: { hardwareUid: string; sessionId: string }) => Promise<unknown>;
  checkAp: () => Promise<DeviceApProvisioningInfo>;
  claimToken: string | null;
  completionLabel: string;
  flow: SetupFlowKind;
  hasCompletingPhase: boolean;
  hasReachedSuccess: boolean;
  hardwareProfileHint?: string | null;
  // Downgrade guard input (design 3.4): a new setup, or a Wi-Fi change on a
  // board this account owns with the cloud's record of it.
  hotspotContext: HotspotSetupContext;
  // The paired hotspot transport. Always given: the plaintext v1 body is
  // never a default (design 3.4).
  hotspotHttp: HotspotHttp;
  // Demo mode only: no board; the fake submit answers. Must be set on purpose.
  isDemo?: boolean;
  manageRestoreLifecycleExternally?: boolean;
  markWaiting: (sessionId: string) => Promise<unknown>;
  refreshAuth?: () => Promise<unknown>;
  refreshSession: () => Promise<SessionRefreshResult>;
  restoreLabel: string;
  scanNetworks: () => Promise<DeviceApNetworkScanResponse>;
  session: DeviceOnboardingSession | null;
  submitProvisioning: (request: ApProvisioningRequest) => Promise<DeviceApProvisioningResponse>;
}

function resettableFailureState(
  code: Parameters<typeof buildSetupFailureState>[0],
  overrides?: Partial<Pick<SetupFlowFailureState, "message" | "title">>,
) {
  return buildSetupFailureState(code, { retryable: true, ...overrides });
}

function terminalFailureFromSession(flow: SetupFlowKind, session?: DeviceOnboardingSession | null) {
  if (!session) {
    return null;
  }

  if (session.status === "failed") {
    const refusal = describeSessionRefusal(session.lastError);
    return resettableFailureState("restore_failed", {
      message: refusal?.message ?? session.lastError ?? "The setup session stopped before the device finished connecting.",
      title: refusal?.title ?? (flow === "recovery" ? "Recovery stopped" : "Setup stopped"),
    });
  }

  if (session.isExpired || session.status === "expired") {
    return resettableFailureState("session_stale", {
      message: session.lastError ?? "The setup session expired before the device finished connecting.",
      title: "Setup expired",
    });
  }

  if (session.status === "cancelled") {
    return resettableFailureState("session_stale", {
      message: session.lastError ?? "The setup session was cancelled.",
      title: "Setup cancelled",
    });
  }

  return null;
}

function sortNetworks(networks: DeviceApScannedNetwork[]) {
  return [...networks].sort((left, right) => {
    const leftRssi = left.rssi ?? -999;
    const rightRssi = right.rssi ?? -999;
    return rightRssi - leftRssi;
  });
}

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function useSetupFlowController({
  bindSession,
  checkAp,
  claimToken,
  completionLabel,
  flow,
  hasCompletingPhase,
  hasReachedSuccess,
  hardwareProfileHint = null,
  hotspotContext,
  hotspotHttp,
  isDemo = false,
  manageRestoreLifecycleExternally = false,
  markWaiting,
  refreshAuth,
  refreshSession,
  restoreLabel,
  scanNetworks,
  session,
  submitProvisioning,
}: UseSetupFlowControllerParams) {
  const storedBoard = useAppUiStore((state) => state.activeOnboardingBoard);
  const setStoredBoard = useAppUiStore((state) => state.setActiveOnboardingBoard);
  const {
    clearDraft,
    draft,
    preparedRequest,
    setWifiPassword,
    setWifiSsid,
    validation,
  } = useApProvisioning({
    claimToken,
    hardwareProfileHint,
    onboardingSessionId: session?.id ?? null,
  });
  const [hasValidatedAp, setHasValidatedAp] = useState(false);
  const [isCheckingAp, setIsCheckingAp] = useState(false);
  const [isScanningNetworks, setIsScanningNetworks] = useState(false);
  const [isSubmittingProvisioning, setIsSubmittingProvisioning] = useState(false);
  const [manualWifiEntry, setManualWifiEntry] = useState(false);
  const [overlay, setOverlay] = useState<SetupFlowOverlayState | null>(null);
  const [failureState, setFailureState] = useState<SetupFlowFailureState | null>(null);
  const [networks, setNetworks] = useState<DeviceApScannedNetwork[]>([]);
  const [networkScanComplete, setNetworkScanComplete] = useState(false);
  const [pickerVisible, setPickerVisible] = useState(false);
  const [retryFromReconnect, setRetryFromReconnect] = useState(false);
  const [showWifiPassword, setShowWifiPassword] = useState(false);
  const [terminalFailure, setTerminalFailure] = useState<SetupFlowFailureState | null>(null);
  const [localReconnectStartedAtMs, setLocalReconnectStartedAtMs] = useState<number | null>(null);
  const [lastProvisioningSubmitAtMs, setLastProvisioningSubmitAtMs] = useState<number | null>(null);
  const [localSessionStatusOverride, setLocalSessionStatusOverride] = useState<DeviceOnboardingStatus | null>(null);
  const [hasSeenActiveProvisioningSinceSubmit, setHasSeenActiveProvisioningSinceSubmit] = useState(false);
  const previousSessionIdRef = useRef<string | null>(null);
  const previousStageRef = useRef<SetupFlowStage | null>(null);
  // Board ID read from /info while the phone is on the hotspot; bound to the
  // session once the phone is back online (lib/device-session-binding).
  const boardHardwareUidRef = useRef<string | null>(null);
  const bindAttemptRef = useRef(0);
  const bindStartedForSessionRef = useRef<string | null>(null);
  const claimProgressRef = useRef({ hasCompletingPhase, hasReachedSuccess });
  claimProgressRef.current = { hasCompletingPhase, hasReachedSuccess };
  // The paired hotspot run of this setup session (lib/setup/hotspot-pairing).
  // It lives across Connect taps so failed pairings keep counting; it is
  // dropped once a session was sent, or when the setup session changes.
  const hotspotRef = useRef<HotspotSetupController | null>(null);
  const [pairingView, setPairingView] = useState<HotspotSetupView>(HOTSPOT_IDLE_VIEW);
  const hotspotContextRef = useRef(hotspotContext);
  hotspotContextRef.current = hotspotContext;
  const hotspotOutcomeRef = useRef<(outcome: HotspotOutcome) => void>(() => undefined);

  const isSessionActive =
    !!session &&
    !session.isExpired &&
    (session.status === "awaiting_ap" || session.status === "awaiting_cloud" || session.status === "claimed");
  const sessionMissingClaimContext = !!session && !session.isExpired && session.status !== "claimed" && !claimToken;
  const sessionReconnectStartedAtMs =
    session?.waitingForDeviceAt && Number.isFinite(new Date(session.waitingForDeviceAt).getTime())
      ? new Date(session.waitingForDeviceAt).getTime()
      : null;
  const reconnectStartedAtMs =
    sessionReconnectStartedAtMs !== null && localReconnectStartedAtMs !== null
      ? Math.max(sessionReconnectStartedAtMs, localReconnectStartedAtMs)
      : sessionReconnectStartedAtMs ?? localReconnectStartedAtMs;
  // Once the board is in the account, no timeout that ran out while the app was away counts any more.
  const effectiveSessionStatus = session?.status === "claimed" ? "claimed" : (localSessionStatusOverride ?? session?.status ?? null);
  const shouldRetryCredentials = retryFromReconnect && effectiveSessionStatus === "awaiting_ap";
  const stage: SetupFlowStage = useMemo(() => {
    if (terminalFailure) {
      return "failure";
    }

    if (sessionMissingClaimContext) {
      return "failure";
    }

    if (!isSessionActive) {
      return "intro";
    }

    if (localReconnectStartedAtMs && effectiveSessionStatus !== "claimed") {
      return "reconnecting_board";
    }

    if (shouldRetryCredentials) {
      if (!hasValidatedAp) {
        return "join_device_ap";
      }

      return networkScanComplete ? "choose_home_wifi" : "scan_home_wifi";
    }

    if (effectiveSessionStatus === "awaiting_ap") {
      if (!hasValidatedAp) {
        return "join_device_ap";
      }

      return networkScanComplete ? "choose_home_wifi" : "scan_home_wifi";
    }

    if (effectiveSessionStatus === "awaiting_cloud") {
      return "reconnecting_board";
    }

    if (effectiveSessionStatus === "claimed") {
      if (hasReachedSuccess) {
        return "success";
      }

      if (hasCompletingPhase) {
        return "restoring_board";
      }
    }

    return "reconnecting_board";
  }, [
    hasCompletingPhase,
    hasReachedSuccess,
    hasValidatedAp,
    isSessionActive,
    localReconnectStartedAtMs,
    networkScanComplete,
    session?.status,
    effectiveSessionStatus,
    sessionMissingClaimContext,
    shouldRetryCredentials,
    terminalFailure,
  ]);
  const progressRows = useMemo<SetupFlowProgressRow[]>(
    () =>
      buildSetupProgressRows({
        completionLabel,
        flow,
        restoreLabel,
        stage,
      }),
    [completionLabel, flow, restoreLabel, stage],
  );

  function presentOverlay(nextFailure: SetupFlowFailureState) {
    setOverlay({
      body: nextFailure.message,
      title: nextFailure.title,
      tone: "error",
    });
  }

  function clearTransientState() {
    setFailureState(null);
    setOverlay(null);
    setRetryFromReconnect(false);
    setTerminalFailure(null);
  }

  function rememberBoardIdentity(info: DeviceApProvisioningInfo) {
    const hardwareUid = normalizeHardwareUid(info.hardware_uid);
    if (!hardwareUid) {
      return;
    }

    if (hardwareUid !== boardHardwareUidRef.current) {
      boardHardwareUidRef.current = hardwareUid;
      logSetupFlowEvent(flow, "board_identity_read", { identityScheme: info.identity_scheme ?? null });
    }

    if (session?.id) {
      setStoredBoard({ hardwareUid, sessionId: session.id });
    }
  }

  function cancelSessionBind() {
    bindAttemptRef.current += 1;
  }

  // Runs after the board accepted the Wi-Fi details (or on relaunch while the
  // session waits for the board). The phone is leaving the board's hotspot, so
  // the first tries usually fail offline; lib/device-session-binding retries
  // them quietly. The board keeps asking the cloud every 3 s meanwhile.
  async function bindSessionThenMarkWaiting(sessionId: string, hardwareUidOverride?: string | null) {
    const plan = planSessionBind({ hardware_uid: hardwareUidOverride ?? boardHardwareUidRef.current });
    if (plan.kind === "skip" || !bindSession) {
      logSetupFlowEvent(flow, "session_bind_skipped", {
        reason: plan.kind === "skip" ? plan.reason : "bind_unavailable",
      });
      return;
    }

    cancelSessionBind();
    const attemptId = bindAttemptRef.current;
    bindStartedForSessionRef.current = sessionId;
    const outcome = await runSessionBindLoop(
      {
        bind: () => bindSession({ hardwareUid: plan.hardwareUid, sessionId }),
        isCancelled: () => bindAttemptRef.current !== attemptId,
        isClaimInProgress: () => claimProgressRef.current.hasCompletingPhase || claimProgressRef.current.hasReachedSuccess,
        log: (event, details) => logSetupFlowEvent(flow, event, { ...details, sessionId }),
        markWaiting: () => markWaiting(sessionId),
        now: () => Date.now(),
        refreshAuth: () => refreshAuth?.() ?? Promise.resolve(),
        refreshSession: async () => {
          const refreshed = await refreshSession();
          return refreshed?.data ? { isExpired: refreshed.data.isExpired, status: refreshed.data.status } : null;
        },
        sleep,
      },
      { flow },
    );

    if (outcome.kind !== "failed" || bindAttemptRef.current !== attemptId) {
      return;
    }

    const nextFailure = buildSetupFailureState("board_not_confirmed", {
      message: outcome.failure.message,
      title: outcome.failure.title,
    });
    if (outcome.failure.terminal) {
      setLocalReconnectStartedAtMs(null);
      setTerminalFailure(nextFailure);
      setFailureState(nextFailure);
    } else {
      handleRetryableFailure(nextFailure);
      presentOverlay(nextFailure);
    }
  }

  function getHotspotController(http: HotspotHttp) {
    if (hotspotRef.current) {
      return hotspotRef.current;
    }

    const controller = new HotspotSetupController({
      clock: {
        clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
        now: () => Date.now(),
        setTimeout: (callback, ms) => setTimeout(callback, ms),
      },
      context: hotspotContextRef.current,
      crypto: createAppPairingCrypto(),
      http,
      // Event names and enums only; the controller never passes bodies, keys or the code.
      log: (event, details) => logSetupFlowEvent(flow, event, details),
      onOutcome: (outcome) => hotspotOutcomeRef.current(outcome),
    });
    controller.subscribe(setPairingView);
    hotspotRef.current = controller;
    return controller;
  }

  function dropHotspotRun() {
    hotspotRef.current?.dispose();
    hotspotRef.current = null;
    setPairingView(HOTSPOT_IDLE_VIEW);
  }

  function resetLocalAttempt(reason: string) {
    dropHotspotRun();
    cancelSessionBind();
    bindStartedForSessionRef.current = null;
    boardHardwareUidRef.current = null;
    clearDraft();
    clearTransientState();
    setHasValidatedAp(false);
    setIsCheckingAp(false);
    setIsScanningNetworks(false);
    setIsSubmittingProvisioning(false);
    setLocalReconnectStartedAtMs(null);
    setLastProvisioningSubmitAtMs(null);
    setLocalSessionStatusOverride(null);
    setHasSeenActiveProvisioningSinceSubmit(false);
    setManualWifiEntry(false);
    setNetworkScanComplete(false);
    setNetworks([]);
    setPickerVisible(false);
    setShowWifiPassword(false);
    logSetupFlowEvent(flow, "local_reset", { reason });
  }

  function handleRetryableFailure(nextFailure: SetupFlowFailureState) {
    if (retryFromReconnect && failureState?.code === nextFailure.code) {
      return;
    }

    if (effectiveSessionStatus === "claimed" || hasCompletingPhase || hasReachedSuccess) {
      logSetupFlowEvent(flow, "retryable_failure_ignored_after_claim", {
        code: nextFailure.code,
      });
      return;
    }

    setFailureState(nextFailure);
    setLocalReconnectStartedAtMs(null);
    setLastProvisioningSubmitAtMs(null);
    setLocalSessionStatusOverride("awaiting_ap");
    setHasSeenActiveProvisioningSinceSubmit(false);
    setRetryFromReconnect(true);
    setOverlay(null);
  }

async function startWifiScan(options?: { openPickerOnSuccess?: boolean }) {
    setIsScanningNetworks(true);
    setNetworkScanComplete(false);
    setFailureState(null);
    setPickerVisible(false);
    logSetupFlowEvent(flow, "scan_start", {
      openPickerOnSuccess: options?.openPickerOnSuccess ?? true,
    });

    try {
      let nextNetworks: DeviceApScannedNetwork[] = [];

      for (let attempt = 1; attempt <= WIFI_SCAN_ATTEMPTS; attempt += 1) {
        try {
          const response = await scanNetworks();
          nextNetworks = sortNetworks(response.networks);
        } catch (error) {
          const shouldRetry = error instanceof DeviceApClientError && error.code === "ap_not_joined" && attempt < WIFI_SCAN_ATTEMPTS;
          if (!shouldRetry) {
            throw error;
          }

          logSetupFlowEvent(flow, "scan_ap_retrying", {
            attempt,
            message: error.message,
          });
          await sleep(WIFI_SCAN_RETRY_DELAY_MS);
          continue;
        }

        if (nextNetworks.length > 0) {
          if (attempt > 1) {
            logSetupFlowEvent(flow, "scan_success_after_retry", {
              attempt,
              networkCount: nextNetworks.length,
            });
          }
          break;
        }

        if (attempt < WIFI_SCAN_ATTEMPTS) {
          logSetupFlowEvent(flow, "scan_empty_retrying", { attempt });
          await sleep(WIFI_SCAN_RETRY_DELAY_MS);
        }
      }

      setNetworks(nextNetworks);
      setNetworkScanComplete(true);
      if (nextNetworks.length === 0) {
        setManualWifiEntry(true);
        setFailureState(resettableFailureState("scan_empty"));
        return;
      }

      setManualWifiEntry(false);
      if (options?.openPickerOnSuccess ?? true) {
        setPickerVisible(true);
      }
      logSetupFlowEvent(flow, "scan_success", { networkCount: nextNetworks.length });
    } catch (error) {
      setNetworkScanComplete(true);
      setManualWifiEntry(true);
      setNetworks([]);
      setFailureState(
        resettableFailureState("scan_empty", {
          message: error instanceof Error ? error.message : "The board could not scan nearby networks. Type the Wi‑Fi name manually or rescan.",
        }),
      );
      logSetupFlowEvent(flow, "scan_error", {
        message: error instanceof Error ? error.message : "unknown",
      });
    } finally {
      setIsScanningNetworks(false);
    }
  }

  async function confirmJoinedDeviceAp(options?: { silent?: boolean }) {
    setIsCheckingAp(true);
    if (!options?.silent) {
      setFailureState(null);
      setOverlay(null);
    }
    logSetupFlowEvent(flow, "confirm_ap_start", {
      mode: options?.silent ? "autodetect" : "manual",
      sessionId: session?.id ?? null,
    });

    try {
      const info = await checkAp();
      rememberBoardIdentity(info);
      setHasValidatedAp(true);
      setFailureState(null);
      setOverlay(null);
      setRetryFromReconnect(false);
      setNetworks([]);
      setNetworkScanComplete(false);
      setManualWifiEntry(false);
      setPickerVisible(false);
      setShowWifiPassword(false);
      logSetupFlowEvent(flow, "confirm_ap_success", {
        apSsid: info.device_ap_ssid,
        mode: options?.silent ? "autodetect" : "manual",
        provisioningState: info.provisioning_state,
      });
    } catch (error) {
      if (options?.silent && error instanceof DeviceApClientError && error.code === "ap_not_joined") {
        logSetupFlowEvent(flow, "confirm_ap_waiting", { sessionId: session?.id ?? null });
        return;
      }

      const nextFailure =
        error instanceof DeviceApClientError && error.code === "ap_not_joined"
          ? buildSetupFailureState("ap_not_joined")
          : buildSetupFailureState("ap_not_joined", {
              message: error instanceof Error ? error.message : "Failed to reach the AddOne network.",
            });
      setHasValidatedAp(false);
      setFailureState(nextFailure);
      if (!options?.silent) {
        presentOverlay(nextFailure);
      }
      logSetupFlowEvent(flow, "confirm_ap_error", { code: nextFailure.code, message: nextFailure.message });
    } finally {
      setIsCheckingAp(false);
    }
  }

  async function submitWifiCredentials() {
    if (isCheckingAp || isSubmittingProvisioning) {
      return;
    }

    if (!session || !preparedRequest) {
      const firstError = Object.values(validation.errors)[0];
      const nextFailure =
        !session || sessionMissingClaimContext
          ? buildSetupFailureState("session_stale")
          : buildSetupFailureState("wifi_join_failed", {
              message: firstError ?? "The Wi‑Fi details are incomplete.",
            });
      setFailureState(nextFailure);
      if (nextFailure.code === "session_stale") {
        setTerminalFailure(nextFailure);
      } else {
        presentOverlay(nextFailure);
      }
      return;
    }

    if (isDemo) {
      // Demo mode (explicit flag): no board; the fake submit answers.
      await submitPlaintextProvisioning(preparedRequest, null);
      return;
    }

    logSetupFlowEvent(flow, "submit_wifi_start", {
      path: "hotspot_guarded",
      sessionId: session.id,
      ssid: draft.wifiSsid.trim(),
    });
    setFailureState(null);
    setOverlay(null);
    // Reads /info, applies the downgrade guard, pairs, and seals the details.
    await getHotspotController(hotspotHttp).begin(preparedRequest.payload);
  }

  // Runs once the board took the Wi-Fi details (encrypted, or plaintext on
  // the guarded old-firmware path). `hardwareUid`: the exact /info string the
  // pairing used for T; the cloud bind gets the same string.
  function afterBoardAccepted(sessionId: string, hardwareUid: string | null) {
    if (hardwareUid) {
      boardHardwareUidRef.current = hardwareUid;
      setStoredBoard({ hardwareUid, sessionId });
    }
    void markWaiting(sessionId).catch((error) => {
      logSetupFlowEvent(flow, "mark_waiting_race", {
        message: error instanceof Error ? error.message : "unknown",
      });
    });
    void bindSessionThenMarkWaiting(sessionId, hardwareUid);
  }

  function startReconnectWait() {
    const startedAt = Date.now();
    setRetryFromReconnect(false);
    setTerminalFailure(null);
    setLocalReconnectStartedAtMs(startedAt);
    setLastProvisioningSubmitAtMs(startedAt);
    setLocalSessionStatusOverride("awaiting_cloud");
    setHasSeenActiveProvisioningSinceSubmit(false);
    return startedAt;
  }

  hotspotOutcomeRef.current = (outcome: HotspotOutcome) => {
    const sessionId = session?.id ?? null;
    if (outcome.kind === "send_plaintext") {
      // The person tapped Continue on the old-firmware warning (design 3.4).
      dropHotspotRun();
      if (preparedRequest && sessionId) {
        void submitPlaintextProvisioning(preparedRequest, outcome.hardwareUid);
      }
      return;
    }

    // The board's pairing is used up either way: the next Connect starts a new run.
    dropHotspotRun();
    if (outcome.kind === "accepted" && sessionId) {
      let rejectedMessage: string | null = null;
      try {
        const response = mapProvisioningResponse(outcome.response);
        rejectedMessage = response.accepted ? null : response.message ?? "The board did not accept those Wi‑Fi details.";
      } catch {
        rejectedMessage = null; // a 2xx answer: the board took the sealed session
      }
      if (!rejectedMessage) {
        startReconnectWait();
        logSetupFlowEvent(flow, "submit_wifi_accepted", { path: "paired" });
        afterBoardAccepted(sessionId, outcome.hardwareUid);
        return;
      }
      const nextFailure = buildSetupFailureState("wifi_join_failed", { message: rejectedMessage });
      handleRetryableFailure(nextFailure);
      presentOverlay(nextFailure);
      logSetupFlowEvent(flow, "submit_wifi_rejected", { path: "paired" });
      return;
    }

    // No setup session to bind: start over from the form.
    const nextFailure = buildSetupFailureState("wifi_join_failed", {
      message: "Don't press the button. Setup lost its place. Unplug the board, plug it back in, then start again.",
    });
    handleRetryableFailure(nextFailure);
    presentOverlay(nextFailure);
    logSetupFlowEvent(flow, "submit_wifi_error", { code: "no_session", path: "paired" });
  };

  // The v1 (plaintext) body: demo mode, or the downgrade guard's old-firmware
  // path after the person tapped Continue. Never reached for a new setup.
  async function submitPlaintextProvisioning(request: ApProvisioningRequest, hardwareUid: string | null) {
    if (!session) {
      return;
    }

    const optimisticReconnectStartedAt = Date.now();
    setIsSubmittingProvisioning(true);
    setFailureState(null);
    setOverlay(null);
    setRetryFromReconnect(false);
    setTerminalFailure(null);
    setLocalReconnectStartedAtMs(optimisticReconnectStartedAt);
    setLastProvisioningSubmitAtMs(optimisticReconnectStartedAt);
    setLocalSessionStatusOverride("awaiting_cloud");
    setHasSeenActiveProvisioningSinceSubmit(false);
    logSetupFlowEvent(flow, "submit_wifi_start", {
      path: "plaintext",
      sessionId: session.id,
      ssid: request.payload.wifi_ssid,
    });

    try {
      const response = await submitProvisioning(request);
      if (!response.accepted) {
        const nextFailure = buildSetupFailureState("wifi_join_failed", {
          message: response.message ?? "The board did not accept those Wi‑Fi details.",
        });
        handleRetryableFailure(nextFailure);
        presentOverlay(nextFailure);
        logSetupFlowEvent(flow, "submit_wifi_rejected", { message: nextFailure.message });
        return;
      }

      setLocalReconnectStartedAtMs(optimisticReconnectStartedAt);
      logSetupFlowEvent(flow, "submit_wifi_accepted", {
        nextStep: response.next_step,
        rebootRequired: response.reboot_required,
      });
      afterBoardAccepted(session.id, hardwareUid);
    } catch (error) {
      const nextFailure =
        error instanceof DeviceApClientError
          ? buildSetupFailureState(error.code, { message: error.message })
          : buildSetupFailureState("wifi_join_failed", {
              message: error instanceof Error ? error.message : "Failed to continue setup.",
            });
      handleRetryableFailure(nextFailure);
      presentOverlay(nextFailure);
      logSetupFlowEvent(flow, "submit_wifi_error", { code: nextFailure.code, message: nextFailure.message });
    } finally {
      setIsSubmittingProvisioning(false);
    }
  }

  function updateWifiSsid(nextValue: string, isPicked = false) {
    setOverlay(null);
    setWifiSsid(nextValue, isPicked);
    if (nextValue !== draft.wifiSsid) {
      setWifiPassword("");
    }
  }

  function updateWifiPassword(nextValue: string) {
    setOverlay(null);
    setWifiPassword(nextValue);
  }

  function selectWifiNetwork(ssid: string) {
    updateWifiSsid(ssid, true);
    setManualWifiEntry(false);
    setPickerVisible(false);
  }

  function enableManualWifiEntry() {
    setManualWifiEntry(true);
    setPickerVisible(false);
  }

  function openNetworkPicker() {
    if (networks.length > 0) {
      setPickerVisible(true);
      return;
    }

    if (!isScanningNetworks) {
      void startWifiScan({ openPickerOnSuccess: true });
    }
  }

  function dismissOverlay() {
    setOverlay(null);
  }

  useEffect(() => {
    if (!overlay) {
      return;
    }

    const timeoutId = setTimeout(() => {
      setOverlay(null);
    }, 5_000);

    return () => clearTimeout(timeoutId);
  }, [overlay]);

  useEffect(() => {
    if (stage !== "scan_home_wifi" || !hasValidatedAp || isScanningNetworks || networkScanComplete) {
      return;
    }

    void startWifiScan({ openPickerOnSuccess: true });
  }, [hasValidatedAp, isScanningNetworks, networkScanComplete, stage]);

  useEffect(() => {
    if (stage !== "join_device_ap" || hasValidatedAp || isCheckingAp) {
      return;
    }

    const timeoutId = setTimeout(() => {
      void confirmJoinedDeviceAp({ silent: true });
    }, AP_JOIN_AUTODETECT_POLL_MS);

    return () => clearTimeout(timeoutId);
  }, [hasValidatedAp, isCheckingAp, stage]);

  useEffect(() => {
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active" || stage !== "join_device_ap" || hasValidatedAp || isCheckingAp) {
        return;
      }

      timeoutId = setTimeout(() => {
        void confirmJoinedDeviceAp({ silent: true });
      }, AP_FOREGROUND_RECHECK_DELAY_MS);
    });

    return () => {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
      subscription.remove();
    };
  }, [confirmJoinedDeviceAp, hasValidatedAp, isCheckingAp, stage]);

  // Leaving the app ends an unfinished pairing (abandoned): no "Now press"
  // in the app switcher snapshot, none stale on return; the failure screen
  // says "Don't press the button." when the person comes back.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "background" || nextState === "inactive") {
        hotspotRef.current?.appBackgrounded();
      }
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    return () => {
      bindAttemptRef.current += 1;
      hotspotRef.current?.dispose();
      hotspotRef.current = null;
    };
  }, []);

  useEffect(() => {
    const nextSessionId = session?.id ?? null;
    if (previousSessionIdRef.current === nextSessionId) {
      return;
    }

    previousSessionIdRef.current = nextSessionId;
    resetLocalAttempt("session_changed");
  }, [session?.id]);

  // Declared after the session-change reset so that reset does not cancel it.
  // Relaunch while the session waits for the board: bind again from the
  // stored board ID (the in-memory one is gone).
  useEffect(() => {
    if (
      !session?.id ||
      session.isExpired ||
      session.status !== "awaiting_cloud" ||
      bindStartedForSessionRef.current === session.id ||
      storedBoard?.sessionId !== session.id
    ) {
      return;
    }

    boardHardwareUidRef.current = storedBoard.hardwareUid;
    logSetupFlowEvent(flow, "session_bind_resumed", { sessionId: session.id });
    void bindSessionThenMarkWaiting(session.id, storedBoard.hardwareUid);
  }, [flow, session?.id, session?.isExpired, session?.status, storedBoard?.hardwareUid, storedBoard?.sessionId]);

  useEffect(() => {
    const nextFailure = terminalFailureFromSession(flow, session);
    if (!nextFailure) {
      return;
    }

    setTerminalFailure((current) =>
      current?.code === nextFailure.code &&
      current.message === nextFailure.message &&
      current.title === nextFailure.title
        ? current
        : nextFailure,
    );
    setFailureState((current) =>
      current?.code === nextFailure.code &&
      current.message === nextFailure.message &&
      current.title === nextFailure.title
        ? current
        : nextFailure,
    );
  }, [flow, session]);

  useEffect(() => {
    if (!sessionMissingClaimContext) {
      if (terminalFailure?.code === "session_stale") {
        setTerminalFailure(null);
      }
      return;
    }

    const nextFailure = buildSetupFailureState("session_stale");
    setTerminalFailure(nextFailure);
    setFailureState(nextFailure);
    logSetupFlowEvent(flow, "session_stale", { sessionId: session?.id ?? null });
  }, [flow, session?.id, sessionMissingClaimContext, terminalFailure?.code]);

  useEffect(() => {
    if (stage !== "reconnecting_board") {
      return;
    }

    let active = true;
    const intervalId = setInterval(() => {
      void (async () => {
        const refreshedSession = await refreshSession().catch(() => null);
        const nextStatus = refreshedSession?.data?.status ?? session?.status ?? null;
        if (!active) {
          return;
        }

        if (nextStatus === "claimed") {
          setLocalSessionStatusOverride(nextStatus);
          setLocalReconnectStartedAtMs(null);
          setRetryFromReconnect(false);
          return;
        }

        if (nextStatus === "awaiting_cloud") {
          setLocalSessionStatusOverride(nextStatus);
        }

        try {
          const info = await checkAp();
          if (!active) {
            return;
          }

          rememberBoardIdentity(info);

          if (info.provisioning_state !== "ready") {
            setHasSeenActiveProvisioningSinceSubmit(true);
          }

          if (info.provisioning_state === "ready") {
            const reportedProvisioningFailure = Boolean(info.last_failure_reason);
            const withinFailureGraceWindow =
              !!lastProvisioningSubmitAtMs && Date.now() - lastProvisioningSubmitAtMs < RECONNECT_AP_FAILURE_GRACE_MS;
            if (withinFailureGraceWindow && !reportedProvisioningFailure) {
              logSetupFlowEvent(flow, "reconnect_ap_failure_ignored_during_grace", {
                message: info.last_failure_reason ?? null,
              });
              return;
            }

            if (!hasSeenActiveProvisioningSinceSubmit && !reportedProvisioningFailure) {
              logSetupFlowEvent(flow, "reconnect_ap_failure_ignored_before_active_attempt", {
                message: info.last_failure_reason ?? null,
              });
              return;
            }

            const failureCode = failureCodeFromApInfo(info) ?? "wifi_join_failed";
            handleRetryableFailure(
              buildSetupFailureState(failureCode, {
                message: info.last_failure_reason ?? buildSetupFailureState(failureCode).message,
              }),
            );
            logSetupFlowEvent(flow, "reconnect_failed_from_ap", {
              code: failureCode,
              message: info.last_failure_reason ?? null,
            });
          }
        } catch (error) {
          if (error instanceof DeviceApClientError && error.code === "ap_not_joined") {
            return;
          }

          logSetupFlowEvent(flow, "reconnect_ap_poll_error", {
            message: error instanceof Error ? error.message : "unknown",
          });
        }
      })();
    }, RECONNECT_POLL_MS);

    return () => {
      active = false;
      clearInterval(intervalId);
    };
  }, [checkAp, flow, hasSeenActiveProvisioningSinceSubmit, lastProvisioningSubmitAtMs, refreshSession, session?.status, stage]);

  useEffect(() => {
    if (stage !== "reconnecting_board" || !reconnectStartedAtMs) {
      return;
    }

    const remainingMs = WIFI_RECONNECT_TIMEOUT_MS - (Date.now() - reconnectStartedAtMs);
    if (remainingMs <= 0) {
      const nextFailure = buildSetupFailureState("cloud_claim_timeout");
      handleRetryableFailure(nextFailure);
      logSetupFlowEvent(flow, "reconnect_timeout", { startedAt: reconnectStartedAtMs });
      return;
    }

    const timeoutId = setTimeout(() => {
      const nextFailure = buildSetupFailureState("cloud_claim_timeout");
      handleRetryableFailure(nextFailure);
      logSetupFlowEvent(flow, "reconnect_timeout", { startedAt: reconnectStartedAtMs });
    }, remainingMs);

    return () => clearTimeout(timeoutId);
  }, [flow, reconnectStartedAtMs, stage]);

  useEffect(() => {
    if (manageRestoreLifecycleExternally) {
      return;
    }

    if (stage !== "restoring_board") {
      return;
    }

    setLocalReconnectStartedAtMs(null);
    setLastProvisioningSubmitAtMs(null);
    setLocalSessionStatusOverride(session?.status ?? null);
    setHasSeenActiveProvisioningSinceSubmit(false);
    setRetryFromReconnect(false);
    if (failureState?.code === "cloud_claim_timeout") {
      setFailureState(null);
    }
    if (terminalFailure?.code === "cloud_claim_timeout") {
      setTerminalFailure(null);
    }
    setOverlay((current) => (current?.title === "Still waiting" ? null : current));

    const timeoutId = setTimeout(() => {
      const nextFailure = buildSetupFailureState("restore_failed");
      setFailureState(nextFailure);
      setTerminalFailure(nextFailure);
      presentOverlay(nextFailure);
      logSetupFlowEvent(flow, "restore_timeout", {
        sessionId: session?.id ?? null,
      });
    }, RESTORE_TIMEOUT_MS);

    return () => clearTimeout(timeoutId);
  }, [flow, manageRestoreLifecycleExternally, session?.id, stage]);

  useEffect(() => {
    if (hasReachedSuccess) {
      setLocalReconnectStartedAtMs(null);
      setLastProvisioningSubmitAtMs(null);
      setLocalSessionStatusOverride(session?.status ?? null);
      setHasSeenActiveProvisioningSinceSubmit(false);
      setRetryFromReconnect(false);
      setFailureState(null);
      setOverlay(null);
      setTerminalFailure(null);
    }
  }, [hasReachedSuccess, session?.status]);

  useEffect(() => {
    if (previousStageRef.current === stage) {
      return;
    }

    logSetupFlowEvent(flow, "stage_change", {
      from: previousStageRef.current,
      to: stage,
      hasValidatedAp,
      networkCount: networks.length,
      retryFromReconnect,
      sessionStatus: session?.status ?? null,
    });
    previousStageRef.current = stage;
  }, [flow, hasValidatedAp, networks.length, retryFromReconnect, session?.status, stage]);

  return {
    confirmJoinedDeviceAp,
    dismissOverlay,
    draft,
    enableManualWifiEntry,
    failureState,
    hasValidatedAp,
    isCheckingAp,
    isScanningNetworks,
    isSubmittingProvisioning,
    manualWifiEntry,
    networks,
    networkScanComplete,
    openNetworkPicker,
    pairing: {
      active: pairingView.screen !== "idle",
      back: () => hotspotRef.current?.cancel(),
      confirmDigitsMatch: () => hotspotRef.current?.confirmDigitsMatch(),
      continuePlaintext: () => hotspotRef.current?.continuePlaintext(),
      digitsDoNotMatch: () => hotspotRef.current?.digitsDoNotMatch(),
      // The controller drops the details once sealed; the form still has them.
      tryAgain: () => void hotspotRef.current?.tryAgain(preparedRequest?.payload),
      view: pairingView,
    },
    overlay,
    pickerVisible,
    preparedRequest,
    progressRows,
    resetLocalAttempt,
    rescanNetworks: () => void startWifiScan({ openPickerOnSuccess: true }),
    selectWifiNetwork,
    setPickerVisible,
    setShowWifiPassword,
    setWifiPassword: updateWifiPassword,
    setWifiSsid: updateWifiSsid,
    showWifiPassword,
    stage,
    submitWifiCredentials,
    terminalFailure,
    validation,
  };
}
