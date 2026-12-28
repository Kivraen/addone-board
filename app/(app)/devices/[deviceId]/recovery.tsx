import { Stack, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";

import { plainProblem } from "@/lib/device-command-messages";
import { showDialog } from "@/lib/dialog";
import { useRoutedDevice } from "@/components/devices/device-route-context";
import { ScreenFrame } from "@/components/layout/screen-frame";
import {
  SetupActionButton as ActionButton,
  SetupFeedbackOverlay,
  SetupNumberedSteps as NumberedSteps,
  SetupProgressList,
  SetupRouteHeader,
  SetupSelectionCard as SelectionCard,
  SetupBottomActionBar,
  SetupStageLayout,
  SetupStageScene,
  SetupStepHeader as StepHeader,
} from "@/components/setup/setup-flow";
import { HomeWifiStep } from "@/components/setup/home-wifi-step";
import { HotspotPairingActionBar, HotspotPairingScene } from "@/components/setup/hotspot-pairing-scene";
import { LocalNetworkHelp } from "@/components/setup/local-network-help";
import { WifiNetworkPicker } from "@/components/ui/wifi-network-picker";
import { theme } from "@/constants/theme";
import { useDeviceActions, useDevices } from "@/hooks/use-devices";
import { useDeviceAp } from "@/hooks/use-device-ap";
import { useFinishRecovery } from "@/hooks/use-finish-recovery";
import { useIsMountedRef } from "@/hooks/use-is-mounted-ref";
import { useOnboarding } from "@/hooks/use-onboarding";
import { useSetupFlowController } from "@/hooks/use-setup-flow-controller";
import {
  canExitRecoveryFlow,
  isDeviceRecovering,
  recoveryRequiresBoardRestore,
  recoverySessionIsForDevice,
  recoverySessionNeedsFinalization,
  recoverySessionUsesReplacementDevice,
} from "@/lib/device-recovery";
import { deviceSettingsPath } from "@/lib/device-routes";
import { BOARD_CAP_MESSAGE, canAddOwnedBoard } from "@/lib/owned-boards";
import { wifiChangeWayOut } from "@/lib/setup/wifi-change-way-out";

const RECOVERY_DEVICE_REFRESH_MS = 1500;
// A board that is set up opens its own Wi-Fi only after this hold, in every firmware version.
// Never "hold it while you plug it in": from power-on, 10 seconds is the factory reset.
const HOLD_BUTTON_STEP = "Leave the board plugged in. Hold its button for about 5 seconds, until you see a blue light in the middle.";
const RECOVERY_JOIN_DEVICE_AP_STEPS =
  process.env.EXPO_OS === "android"
    ? [
        HOLD_BUTTON_STEP,
        "Open Settings > Wi‑Fi.",
        "Join the network that starts with AddOne-, then tap Stay connected if Android asks.",
        "Come back here when the phone is connected.",
      ]
    : [
        HOLD_BUTTON_STEP,
        "Open Settings > Wi‑Fi.",
        "Join the network that starts with AddOne-.",
        "Come back here when the phone is connected.",
      ];

export default function DeviceRecoveryRoute() {
  const router = useRouter();
  const routedDevice = useRoutedDevice();
  const { devices } = useDevices();
  const ownedBoardCount = devices.length;
  const device = devices.find((candidate) => candidate.id === routedDevice.id) ?? routedDevice;
  const { refreshDevices, restoreOwnedBoard, restoreRecoveringBoard } = useDeviceActions();
  const {
    cancelSession,
    claimToken,
    clearLocalOnboardingSession,
    completeSession,
    createSession,
    isBusy,
    isRestoringBoard,
    bindSession,
    markWaiting,
    refreshAuth,
    refreshSession,
    session: storedSession,
  } = useOnboarding({
    autoClearFinalizedSession: false,
    flowKind: "recovery",
    discardLocalSessionWhenExpiresSoonMs: 5 * 60_000,
  });
  const {
    checkAp,
    hotspotHttp,
    isDemo,
    scanNetworks,
    submitProvisioning,
  } = useDeviceAp();
  // An unfinished recovery of another board says nothing about this one, which starts its own.
  const session = isDemo || recoverySessionIsForDevice(device.id, storedSession) ? storedSession : null;
  const [hasRequestedAutoRestore, setHasRequestedAutoRestore] = useState(false);
  const [hasFinalizedRecoverySession, setHasFinalizedRecoverySession] = useState(false);
  const [recoveryCompletionPhase, setRecoveryCompletionPhase] = useState<"idle" | "success">("idle");
  const [recoveryRestoreError, setRecoveryRestoreError] = useState<string | null>(null);
  const [suppressInitialSceneAnimation, setSuppressInitialSceneAnimation] = useState(true);
  const isReplacementRecoveryFlow = recoverySessionUsesReplacementDevice({
    expectedDeviceId: device.id,
    session,
  });
  const replacementTargetDevice = isReplacementRecoveryFlow
    ? devices.find((candidate) => candidate.id === session?.deviceId) ?? null
    : null;
  const isMountedRef = useIsMountedRef();
  const {
    error: recoveryFinalizeError,
    isFinishing: isFinalizingRecovery,
    retry: clearRecoveryFinalizeError,
  } = useFinishRecovery({
    finish: completeSession,
    needed: recoveryCompletionPhase === "idle" && !isReplacementRecoveryFlow && recoverySessionNeedsFinalization(device, session),
    onFinished: () => {
      setHasFinalizedRecoverySession(true);
      setRecoveryCompletionPhase("success");
      setRecoveryRestoreError(null);
    },
    sessionId: session?.id ?? null,
  });
  const hasRecoveryFlowInProgress =
    !!session &&
    !session.isExpired &&
    (session.status === "awaiting_ap" ||
      session.status === "awaiting_cloud" ||
      (session.status === "claimed" &&
        (isDeviceRecovering(device) || isReplacementRecoveryFlow || hasRequestedAutoRestore || isRestoringBoard)));
  const showCompletingRecovery =
    recoveryCompletionPhase === "idle" &&
    !!session &&
    session.status === "claimed" &&
    (hasRecoveryFlowInProgress || isFinalizingRecovery || recoverySessionNeedsFinalization(device, session));
  const recoveryCompleted = canExitRecoveryFlow({
    device,
    hasFinalizedRecoverySession,
    hasRequestedAutoRestore,
    isRestoringBoard,
    session,
  });
  const controller = useSetupFlowController({
    bindSession,
    checkAp,
    claimToken,
    completionLabel: "Finishing recovery",
    flow: "recovery",
    hasCompletingPhase: showCompletingRecovery,
    hasReachedSuccess: recoveryCompletionPhase === "success" || recoveryCompleted,
    hardwareProfileHint: session?.hardwareProfileHint ?? "addone-v1",
    // Wi-Fi change on a board this account owns: the downgrade guard compares
    // /info with the cloud's record (uid; firmware version for plaintext).
    hotspotContext: {
      cloud: { firmwareVersion: device.firmwareVersion ?? null, hardwareUid: device.hardwareUid ?? null },
      kind: "owned_wifi_change",
    },
    hotspotHttp,
    isDemo,
    manageRestoreLifecycleExternally: true,
    markWaiting,
    refreshAuth,
    refreshSession,
    restoreLabel: "Restoring saved board",
    scanNetworks,
    session,
    submitProvisioning,
  });
  // After a factory reset the board has no Wi-Fi to go back to.
  const wasReset = recoveryRequiresBoardRestore(device);
  const recoveryStage =
    recoveryCompletionPhase === "success"
      ? "restoring_board"
      : recoveryRestoreError || recoveryFinalizeError
          ? "failure"
          : controller.stage === "intro"
            ? "join_device_ap"
            : controller.stage;
  const showRecoveryPairingStage =
    controller.pairing.active && (recoveryStage === "scan_home_wifi" || recoveryStage === "choose_home_wifi");
  const showRecoveryHomeWifiStage =
    !showRecoveryPairingStage && (recoveryStage === "scan_home_wifi" || recoveryStage === "choose_home_wifi");
  const selectedWifiSsid = controller.draft.wifiSsid.trim();
  const recoveryStepNumber =
    recoveryStage === "failure" || recoveryStage === "join_device_ap"
      ? 1
      : showRecoveryHomeWifiStage || showRecoveryPairingStage
        ? 2
        : recoveryStage === "reconnecting_board" || recoveryStage === "restoring_board" || recoveryStage === "success"
          ? 3
          : undefined;

  useEffect(() => {
    setSuppressInitialSceneAnimation(false);
  }, []);

  useEffect(() => {
    if (
      session?.status !== "failed" ||
      !session.lastError ||
      !/use onboarding for replacement hardware/i.test(session.lastError)
    ) {
      return;
    }

    setRecoveryRestoreError("Recovery needs to restart on the replacement device.");
  }, [session?.lastError, session?.status]);

  useEffect(() => {
    if (session?.finalizedAt) {
      setHasFinalizedRecoverySession(true);
      clearRecoveryFinalizeError();
      if (device.isLive && device.recoveryState === "ready") {
        setRecoveryCompletionPhase("success");
        setRecoveryRestoreError(null);
      }
    }
  }, [clearRecoveryFinalizeError, device.isLive, device.recoveryState, session?.finalizedAt, session?.id]);

  useEffect(() => {
    if (recoveryCompleted) {
      setRecoveryCompletionPhase("success");
      setRecoveryRestoreError(null);
    }
  }, [recoveryCompleted]);

  useEffect(() => {
    if (
      recoveryCompletionPhase === "idle" &&
      hasFinalizedRecoverySession &&
      device.isLive &&
      device.recoveryState === "ready"
    ) {
      setRecoveryCompletionPhase("success");
      setRecoveryRestoreError(null);
    }
  }, [device.isLive, device.recoveryState, hasFinalizedRecoverySession, recoveryCompletionPhase]);

  const isOpeningSessionRef = useRef(false);
  const openRecoverySession = useCallback(async () => {
    if (isOpeningSessionRef.current) {
      return;
    }

    isOpeningSessionRef.current = true;
    try {
      await createSession({
        bootstrapDayResetTime: device.resetTime ? `${device.resetTime}:00` : "00:00:00",
        bootstrapTimezone: device.timezone,
        expectedDeviceId: device.id,
        hardwareProfileHint: "addone-v1",
      });
    } catch (error) {
      if (isMountedRef.current) {
        setRecoveryRestoreError(plainProblem(error, "We couldn't start recovery."));
      }
    } finally {
      isOpeningSessionRef.current = false;
    }
  }, [createSession, device.id, device.resetTime, device.timezone, isMountedRef]);

  useEffect(() => {
    if (
      recoveryCompletionPhase !== "idle" ||
      hasFinalizedRecoverySession ||
      session ||
      isBusy ||
      controller.terminalFailure ||
      recoveryRestoreError
    ) {
      return;
    }

    void openRecoverySession();
  }, [
    controller.terminalFailure,
    isBusy,
    hasFinalizedRecoverySession,
    openRecoverySession,
    recoveryCompletionPhase,
    recoveryRestoreError,
    session,
  ]);

  useEffect(() => {
    if (
      recoveryCompletionPhase !== "idle" ||
      session?.status !== "claimed" ||
      isReplacementRecoveryFlow ||
      !isDeviceRecovering(device) ||
      isRestoringBoard ||
      // Tried again on a press only: a failure that stays would ask the server without end.
      recoveryRestoreError ||
      hasRequestedAutoRestore
    ) {
      return;
    }

    setHasRequestedAutoRestore(true);
    setRecoveryRestoreError(null);
    void (async () => {
      try {
        await restoreRecoveringBoard(device.id);
      } catch (error) {
        setRecoveryRestoreError(plainProblem(error, "We couldn't finish recovery."));
        setHasRequestedAutoRestore(false);
      }
    })().catch(() => {
      setHasRequestedAutoRestore(false);
    });
  }, [
    device,
    device.id,
    hasRequestedAutoRestore,
    isReplacementRecoveryFlow,
    isRestoringBoard,
    recoveryCompletionPhase,
    recoveryRestoreError,
    restoreRecoveringBoard,
    session?.status,
  ]);

  useEffect(() => {
    if (recoveryCompletionPhase !== "idle") {
      return;
    }

    if (session?.status !== "claimed" || (!isDeviceRecovering(device) && !isReplacementRecoveryFlow)) {
      setHasRequestedAutoRestore(false);
    }
  }, [device, isReplacementRecoveryFlow, recoveryCompletionPhase, session?.status]);

  useEffect(() => {
    if (
      recoveryCompletionPhase !== "idle" ||
      session?.status !== "claimed" ||
      !isReplacementRecoveryFlow ||
      !replacementTargetDevice ||
      !device.boardId ||
      isRestoringBoard ||
      recoveryRestoreError ||
      hasRequestedAutoRestore
    ) {
      return;
    }

    const targetDeviceId = replacementTargetDevice.id;
    const sessionId = session.id;
    setHasRequestedAutoRestore(true);
    setRecoveryRestoreError(null);
    clearRecoveryFinalizeError();

    void (async () => {
      try {
        await restoreOwnedBoard({
          sourceBoardId: device.boardId,
          sourceDeviceId: device.id,
          targetDeviceId,
        });
        if (!isMountedRef.current) {
          return;
        }
        await completeSession(sessionId);
        if (!isMountedRef.current) {
          return;
        }
        setHasFinalizedRecoverySession(true);
        setRecoveryCompletionPhase("success");
        setRecoveryRestoreError(null);
      } catch (error) {
        if (!isMountedRef.current) {
          return;
        }
        setRecoveryRestoreError(plainProblem(error, "We couldn't finish recovery."));
        setHasRequestedAutoRestore(false);
      }
    })().catch(() => {
      if (isMountedRef.current) {
        setHasRequestedAutoRestore(false);
      }
    });
  }, [
    clearRecoveryFinalizeError,
    completeSession,
    device.boardId,
    device.id,
    hasRequestedAutoRestore,
    isMountedRef,
    isReplacementRecoveryFlow,
    isRestoringBoard,
    recoveryCompletionPhase,
    recoveryRestoreError,
    replacementTargetDevice,
    restoreOwnedBoard,
    session?.id,
    session?.status,
  ]);

  useEffect(() => {
    if (recoveryCompletionPhase !== "success") {
      return;
    }

    clearLocalOnboardingSession();
    router.replace("/");
  }, [clearLocalOnboardingSession, recoveryCompletionPhase, router]);

  // A new function on every render: as a dependency, each answer would start the next read at once.
  const refreshDevicesRef = useRef(refreshDevices);
  useEffect(() => {
    refreshDevicesRef.current = refreshDevices;
  });

  useEffect(() => {
    if (recoveryStage !== "reconnecting_board" && recoveryStage !== "restoring_board") {
      return;
    }

    const probeDeviceId = replacementTargetDevice?.id ?? device.id;

    void refreshDevicesRef.current({ probeDeviceId }).catch((error) => {
      console.warn("[recovery] refreshDevices failed", error);
    });
    const intervalId = setInterval(() => {
      void refreshDevicesRef.current({ probeDeviceId }).catch((error) => {
        console.warn("[recovery] refreshDevices failed", error);
      });
    }, RECOVERY_DEVICE_REFRESH_MS);

    return () => clearInterval(intervalId);
  }, [device.id, recoveryStage, replacementTargetDevice?.id]);

  function closeRecoveryScreen() {
    clearLocalOnboardingSession();

    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace(deviceSettingsPath(device.id));
  }

  async function startRecoverySession(reason: string) {
    setRecoveryCompletionPhase("idle");
    setHasFinalizedRecoverySession(false);
    setHasRequestedAutoRestore(false);
    setRecoveryRestoreError(null);
    clearRecoveryFinalizeError();
    await openRecoverySession();
  }

  async function handleCancelRecovery() {
    controller.resetLocalAttempt("cancel_recovery");

    if (!session) {
      closeRecoveryScreen();
      return;
    }

    try {
      await cancelSession({
        reason: "Recovery cancelled from the app.",
        sessionId: session.id,
      });
    } catch {
      clearLocalOnboardingSession();
    }

    closeRecoveryScreen();
  }

  // The board is connected and only the last part failed: no need to join its Wi-Fi again.
  const canTryLastPartAgain = session?.status === "claimed" && Boolean(recoveryRestoreError || recoveryFinalizeError);
  const recoveryBottomAction =
    recoveryStage === "failure"
      ? (
          <>
            {canTryLastPartAgain ? (
              <ActionButton
                disabled={isBusy}
                label="Try again"
                onPress={() => {
                  setRecoveryRestoreError(null);
                  clearRecoveryFinalizeError();
                }}
              />
            ) : null}
            <ActionButton
              disabled={isBusy}
              label={isBusy ? "Restarting…" : "Restart recovery"}
              onPress={() => void startRecoverySession("restart_recovery")}
              secondary={canTryLastPartAgain}
            />
          </>
        )
      : recoveryStage === "join_device_ap"
          ? (
              <ActionButton
                disabled
                label={controller.isCheckingAp ? "Checking AddOne Wi‑Fi…" : "Waiting for AddOne Wi‑Fi…"}
                onPress={() => void controller.confirmJoinedDeviceAp()}
              />
            )
          : showRecoveryPairingStage
            ? (
                <HotspotPairingActionBar
                  actions={{
                    ...controller.pairing,
                    // A replacement board: recovery only works on the board it names (R2
                    // redeem refuses another), so the new board is set up in onboarding.
                    setUpAsNewBoard: () => {
                      // A new board counts toward the account's cap (C2); refuse plainly there.
                      if (!canAddOwnedBoard(ownedBoardCount)) {
                        showDialog("Board limit reached", BOARD_CAP_MESSAGE);
                        return;
                      }
                      controller.pairing.back();
                      router.replace("/onboarding");
                    },
                  }}
                  view={controller.pairing.view}
                />
              )
          : showRecoveryHomeWifiStage
            ? (
                <ActionButton
                  disabled={
                    recoveryStage === "scan_home_wifi" ||
                    controller.isCheckingAp ||
                    controller.isSubmittingProvisioning ||
                    !controller.preparedRequest
                  }
                  label={
                    recoveryStage === "scan_home_wifi"
                      ? "Scanning…"
                      : controller.isCheckingAp || controller.isSubmittingProvisioning
                        ? "Connecting…"
                        : "Connect"
                  }
                  onPress={() => void controller.submitWifiCredentials()}
                />
              )
            : null;

  return (
    <>
      <ScreenFrame
        footer={recoveryBottomAction ? <SetupBottomActionBar>{recoveryBottomAction}</SetupBottomActionBar> : undefined}
        contentContainerStyle={{ flexGrow: 1 }}
        contentMaxWidth={theme.layout.narrowContentWidth}
        header={<SetupRouteHeader onClose={closeRecoveryScreen} step={recoveryStepNumber} totalSteps={3} />}
        scroll
      >
        <SetupFeedbackOverlay
          body={controller.overlay?.body}
          onClose={controller.dismissOverlay}
          title={controller.overlay?.title ?? "Status"}
          visible={!!controller.overlay}
        />

        <WifiNetworkPicker
          isScanning={controller.isScanningNetworks}
          networks={controller.networks}
          onClose={() => controller.setPickerVisible(false)}
          onSelect={(network) => controller.selectWifiNetwork(network.ssid)}
          selectedSsid={controller.draft.wifiSsid}
          visible={controller.pickerVisible}
        />

        <View style={{ gap: 6 }}>
        {recoveryStage === "failure" ? (
            <SetupStageScene disableEnter={suppressInitialSceneAnimation} sceneKey="recovery_failure">
              <SetupStageLayout>
                <StepHeader
                  subtitle={recoveryRestoreError ?? recoveryFinalizeError ?? controller.terminalFailure?.message ?? "Check the connection and try again."}
                  title={canTryLastPartAgain ? "Couldn't finish recovery" : (controller.terminalFailure?.title ?? "Restart recovery")}
                />
              </SetupStageLayout>
            </SetupStageScene>
          ) : null}

          {recoveryStage === "join_device_ap" ? (
            <SetupStageScene disableEnter={suppressInitialSceneAnimation} sceneKey="recovery_join_device_ap">
              <SetupStageLayout>
                <StepHeader
                  subtitle={
                    device.isLive
                      ? "Your board is connected now. If you go on, it leaves your Wi‑Fi until you finish this."
                      : wasReset
                        ? "Your habit and days come back once it is on your Wi‑Fi."
                        : "Your board keeps the old Wi‑Fi until the new one works. Your days stay."
                  }
                  title={wasReset ? "Reconnect your board" : "Reset Wi‑Fi settings"}
                />
                <NumberedSteps
                  steps={RECOVERY_JOIN_DEVICE_AP_STEPS}
                />
                <LocalNetworkHelp />
                {wasReset ? null : <Text style={{ color: theme.colors.textSecondary, fontSize: 15, lineHeight: 21 }}>{wifiChangeWayOut(device.firmwareVersion)}</Text>}
              </SetupStageLayout>
            </SetupStageScene>
          ) : null}

          {showRecoveryPairingStage ? <HotspotPairingScene view={controller.pairing.view} /> : null}

          {showRecoveryHomeWifiStage ? (
            <HomeWifiStep controller={controller} disableEnter={suppressInitialSceneAnimation} scanning={recoveryStage === "scan_home_wifi"} />
          ) : null}

          {recoveryStage === "reconnecting_board" ? (
            <SetupStageScene disableEnter={suppressInitialSceneAnimation} sceneKey="recovery_reconnecting_board">
              <SetupStageLayout>
                <StepHeader
                  subtitle="Keep the board plugged in. This takes up to a minute."
                  title="Connecting your board"
                />
                <View style={{ gap: 18 }}>
                  {selectedWifiSsid ? <SelectionCard label="Wi-Fi network" value={selectedWifiSsid} /> : null}
                  <SetupProgressList steps={controller.progressRows} />
                </View>
              </SetupStageLayout>
            </SetupStageScene>
          ) : null}

          {recoveryStage === "restoring_board" ? (
            <SetupStageScene disableEnter={suppressInitialSceneAnimation} sceneKey="recovery_restoring_board">
              <SetupStageLayout>
                <StepHeader
                  subtitle="Almost done."
                  title="Restoring your board"
                />
                <View style={{ gap: 18 }}>
                  {selectedWifiSsid ? <SelectionCard label="Wi-Fi network" value={selectedWifiSsid} /> : null}
                  <SetupProgressList steps={controller.progressRows} />
                </View>
              </SetupStageLayout>
            </SetupStageScene>
          ) : null}
        </View>
      </ScreenFrame>

      <Stack.Screen
        options={{
          headerShown: false,
        }}
      />
    </>
  );
}
