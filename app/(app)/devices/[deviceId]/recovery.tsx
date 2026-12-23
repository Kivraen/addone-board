import { Stack, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Alert, Text, View } from "react-native";

import { useRoutedDevice } from "@/components/devices/device-route-context";
import { ScreenFrame } from "@/components/layout/screen-frame";
import {
  SetupActionButton as ActionButton,
  SetupFeedbackOverlay,
  SetupInlineButton,
  SetupNumberedSteps as NumberedSteps,
  SetupPasswordField as PasswordField,
  SetupProgressList,
  SetupRouteHeader,
  SetupSelectionCard as SelectionCard,
  SetupSelectionField as SelectionField,
  SetupBottomActionBar,
  SetupStageLayout,
  SetupStageScene,
  SetupStageSwap,
  SetupStepHeader as StepHeader,
  SetupTextField as TextField,
  SetupWifiScanState,
} from "@/components/setup/setup-flow";
import { HotspotPairingActionBar, HotspotPairingScene } from "@/components/setup/hotspot-pairing-scene";
import { WifiNetworkPicker } from "@/components/ui/wifi-network-picker";
import { theme } from "@/constants/theme";
import { useDeviceActions, useDevices } from "@/hooks/use-devices";
import { useDeviceAp } from "@/hooks/use-device-ap";
import { useOnboarding } from "@/hooks/use-onboarding";
import { useSetupFlowController } from "@/hooks/use-setup-flow-controller";
import {
  canExitRecoveryFlow,
  isDeviceRecovering,
  recoverySessionNeedsFinalization,
  recoverySessionUsesReplacementDevice,
} from "@/lib/device-recovery";
import { deviceSettingsPath } from "@/lib/device-routes";
import { BOARD_CAP_MESSAGE, canAddOwnedBoard } from "@/lib/owned-boards";

const RECOVERY_FIELD_GAP = 16;
const RECOVERY_DEVICE_REFRESH_MS = 1500;
const RECOVERY_JOIN_DEVICE_AP_STEPS =
  process.env.EXPO_OS === "android"
    ? [
        "Open Settings > Wi‑Fi.",
        "Join the network that starts with AddOne-, then tap Stay connected if Android asks.",
        "Come back here when the phone is connected.",
      ]
    : [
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
    session,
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
  const [hasRequestedAutoRestore, setHasRequestedAutoRestore] = useState(false);
  const [hasFinalizedRecoverySession, setHasFinalizedRecoverySession] = useState(false);
  const [recoveryCompletionPhase, setRecoveryCompletionPhase] = useState<"idle" | "success">("idle");
  const [isFinalizingRecovery, setIsFinalizingRecovery] = useState(false);
  const [recoveryFinalizeError, setRecoveryFinalizeError] = useState<string | null>(null);
  const [recoveryRestoreError, setRecoveryRestoreError] = useState<string | null>(null);
  const [suppressInitialSceneAnimation, setSuppressInitialSceneAnimation] = useState(true);
  const isReplacementRecoveryFlow = recoverySessionUsesReplacementDevice({
    expectedDeviceId: device.id,
    session,
  });
  const replacementTargetDevice = isReplacementRecoveryFlow
    ? devices.find((candidate) => candidate.id === session?.deviceId) ?? null
    : null;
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
  const recoveryStage =
    recoveryCompletionPhase === "success"
      ? "restoring_board"
      : recoveryRestoreError
          ? "failure"
          : controller.stage === "intro"
            ? "join_device_ap"
            : controller.stage;
  const showRecoveryPairingStage =
    controller.pairing.active && (recoveryStage === "scan_home_wifi" || recoveryStage === "choose_home_wifi");
  const showRecoveryHomeWifiStage =
    !showRecoveryPairingStage && (recoveryStage === "scan_home_wifi" || recoveryStage === "choose_home_wifi");
  const selectedWifiSsid = controller.draft.wifiSsid.trim();
  const recoveryHomeWifiStageState =
    recoveryStage === "scan_home_wifi"
      ? "loading"
      : controller.manualWifiEntry || controller.networks.length === 0
        ? "manual"
        : "picker";
  const recoveryHeaderStepLabel =
    recoveryStage === "failure" || recoveryStage === "join_device_ap"
      ? "Step 1 of 3"
      : showRecoveryHomeWifiStage || showRecoveryPairingStage
        ? "Step 2 of 3"
        : recoveryStage === "reconnecting_board" || recoveryStage === "restoring_board" || recoveryStage === "success"
          ? "Step 3 of 3"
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
      setRecoveryFinalizeError(null);
      if (device.isLive && device.recoveryState === "ready") {
        setRecoveryCompletionPhase("success");
        setRecoveryRestoreError(null);
      }
    }
  }, [device.isLive, device.recoveryState, session?.finalizedAt, session?.id]);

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

    void createSession({
      bootstrapDayResetTime: device.resetTime ? `${device.resetTime}:00` : "00:00:00",
      bootstrapTimezone: device.timezone,
      expectedDeviceId: device.id,
      hardwareProfileHint: "addone-v1",
    });
  }, [
    controller.terminalFailure,
    createSession,
    device,
    device.resetTime,
    device.timezone,
    isBusy,
    hasFinalizedRecoverySession,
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
        setRecoveryRestoreError(error instanceof Error ? error.message : "We couldn't finish recovery.");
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
      hasRequestedAutoRestore
    ) {
      return;
    }

    const targetDeviceId = replacementTargetDevice.id;
    const sessionId = session.id;
    let cancelled = false;
    setHasRequestedAutoRestore(true);
    setRecoveryRestoreError(null);
    setRecoveryFinalizeError(null);

    void (async () => {
      try {
        await restoreOwnedBoard({
          sourceBoardId: device.boardId,
          sourceDeviceId: device.id,
          targetDeviceId,
        });
        if (cancelled) {
          return;
        }
        await completeSession(sessionId);
        if (cancelled) {
          return;
        }
        setHasFinalizedRecoverySession(true);
        setRecoveryCompletionPhase("success");
        setRecoveryRestoreError(null);
      } catch (error) {
        if (cancelled) {
          return;
        }
        setRecoveryRestoreError(error instanceof Error ? error.message : "We couldn't finish recovery.");
        setHasRequestedAutoRestore(false);
      }
    })().catch(() => {
      if (!cancelled) {
        setHasRequestedAutoRestore(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [
    completeSession,
    device.boardId,
    hasRequestedAutoRestore,
    isReplacementRecoveryFlow,
    isRestoringBoard,
    recoveryCompletionPhase,
    replacementTargetDevice,
    restoreOwnedBoard,
    session?.id,
    session?.status,
  ]);

  useEffect(() => {
    if (
      recoveryCompletionPhase !== "idle" ||
      !session ||
      isReplacementRecoveryFlow ||
      !recoverySessionNeedsFinalization(device, session) ||
      isFinalizingRecovery
    ) {
      return;
    }

    const sessionId = session.id;
    let cancelled = false;
    setIsFinalizingRecovery(true);
    setRecoveryFinalizeError(null);

    void completeSession(sessionId)
      .then(() => {
        if (cancelled) {
          return;
        }

        setHasFinalizedRecoverySession(true);
        setRecoveryCompletionPhase("success");
        setRecoveryRestoreError(null);
      })
      .catch((error) => {
        if (cancelled) {
          return;
        }

        setRecoveryFinalizeError(error instanceof Error ? error.message : "We couldn't finish recovery.");
      })
      .finally(() => {
        if (cancelled) {
          return;
        }

        setIsFinalizingRecovery(false);
      });

    return () => {
      cancelled = true;
    };
  }, [completeSession, device, isFinalizingRecovery, isReplacementRecoveryFlow, recoveryCompletionPhase, session]);

  useEffect(() => {
    if (recoveryCompletionPhase !== "success") {
      return;
    }

    clearLocalOnboardingSession();
    router.replace("/");
  }, [clearLocalOnboardingSession, recoveryCompletionPhase, router]);

  useEffect(() => {
    if (controller.stage !== "reconnecting_board" && controller.stage !== "restoring_board") {
      return;
    }

    const probeDeviceId = replacementTargetDevice?.id ?? device.id;

    void refreshDevices({ probeDeviceId }).catch((error) => {
      console.warn("[recovery] refreshDevices failed", error);
    });
    const intervalId = setInterval(() => {
      void refreshDevices({ probeDeviceId }).catch((error) => {
        console.warn("[recovery] refreshDevices failed", error);
      });
    }, RECOVERY_DEVICE_REFRESH_MS);

    return () => clearInterval(intervalId);
  }, [controller.stage, device.id, refreshDevices, replacementTargetDevice?.id]);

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
    setRecoveryFinalizeError(null);
    await createSession({
      bootstrapDayResetTime: device.resetTime ? `${device.resetTime}:00` : "00:00:00",
      bootstrapTimezone: device.timezone,
      expectedDeviceId: device.id,
      hardwareProfileHint: "addone-v1",
    });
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

  const recoveryBottomAction =
    recoveryStage === "failure"
      ? (
          <ActionButton
            disabled={isBusy}
            label={isBusy ? "Restarting…" : "Restart recovery"}
            onPress={() => void startRecoverySession("restart_recovery")}
          />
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
                        Alert.alert("Board limit reached", BOARD_CAP_MESSAGE);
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
        bottomOverlay={recoveryBottomAction ? <SetupBottomActionBar>{recoveryBottomAction}</SetupBottomActionBar> : undefined}
        contentContainerStyle={{ flexGrow: 1 }}
        contentMaxWidth={theme.layout.narrowContentWidth}
        header={<SetupRouteHeader onClose={closeRecoveryScreen} stepLabel={recoveryHeaderStepLabel} />}
        scroll
      >
        <SetupFeedbackOverlay
          body={controller.overlay?.body ?? recoveryFinalizeError}
          dismissible
          onClose={() => {
            controller.dismissOverlay();
            setRecoveryFinalizeError(null);
          }}
          title={controller.overlay?.title ?? (recoveryFinalizeError ? "Couldn't finish recovery" : "Status")}
          tone={controller.overlay?.tone ?? (recoveryFinalizeError ? "error" : "neutral")}
          visible={!!controller.overlay || !!recoveryFinalizeError}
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
                  step={1}
                  subtitle={recoveryRestoreError ?? controller.terminalFailure?.message ?? "Start a fresh recovery session on this phone."}
                  title={controller.terminalFailure?.title ?? "Restart recovery"}
                />
              </SetupStageLayout>
            </SetupStageScene>
          ) : null}

          {recoveryStage === "join_device_ap" ? (
            <SetupStageScene disableEnter={suppressInitialSceneAnimation} sceneKey="recovery_join_device_ap">
              <SetupStageLayout>
                <StepHeader
                  step={1}
                  subtitle="Join the temporary AddOne network on this phone. This screen continues automatically once the phone is connected."
                  title="Join AddOne Wi‑Fi"
                />
                <NumberedSteps
                  steps={RECOVERY_JOIN_DEVICE_AP_STEPS}
                />
              </SetupStageLayout>
            </SetupStageScene>
          ) : null}

          {showRecoveryPairingStage ? <HotspotPairingScene view={controller.pairing.view} /> : null}

          {showRecoveryHomeWifiStage ? (
            <SetupStageScene disableEnter={suppressInitialSceneAnimation} sceneKey="recovery_home_wifi">
              <SetupStageLayout>
                <StepHeader step={2} subtitle="Choose the Wi‑Fi network your board should use." title="Choose Wi‑Fi" />
                <SetupStageSwap gap={RECOVERY_FIELD_GAP} swapKey={`recovery_home_wifi_${recoveryHomeWifiStageState}`}>
                  {recoveryStage === "scan_home_wifi" ? (
                    <SetupWifiScanState />
                  ) : (
                    <>
                      {controller.manualWifiEntry || controller.networks.length === 0 ? (
                        <TextField
                          disabled={controller.isSubmittingProvisioning}
                          onChangeText={controller.setWifiSsid}
                          placeholder="Wi‑Fi name"
                          value={controller.draft.wifiSsid}
                        />
                      ) : (
                        <SelectionField
                          disabled={controller.isSubmittingProvisioning}
                          onPress={controller.openNetworkPicker}
                          placeholder="Choose Wi‑Fi"
                          value={controller.draft.wifiSsid.trim()}
                        />
                      )}

                      <PasswordField
                        disabled={controller.isSubmittingProvisioning || !controller.draft.wifiSsid.trim()}
                        onChangeText={controller.setWifiPassword}
                        onToggleReveal={() => controller.setShowWifiPassword(!controller.showWifiPassword)}
                        placeholder="Password"
                        revealed={controller.showWifiPassword}
                        value={controller.draft.wifiPassword}
                      />

                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, justifyContent: "center" }}>
                        <SetupInlineButton
                          disabled={controller.isSubmittingProvisioning || controller.isScanningNetworks}
                          label={controller.isScanningNetworks ? "Scanning…" : "Rescan"}
                          onPress={() => void controller.rescanNetworks()}
                        />
                        {controller.manualWifiEntry && controller.networks.length > 0 ? (
                          <SetupInlineButton
                            disabled={controller.isSubmittingProvisioning}
                            label="Choose from list"
                            onPress={() => {
                              controller.setPickerVisible(true);
                            }}
                          />
                        ) : !controller.manualWifiEntry ? (
                          <SetupInlineButton
                            disabled={controller.isSubmittingProvisioning}
                            label="Type manually"
                            onPress={controller.enableManualWifiEntry}
                          />
                        ) : null}
                        {!controller.manualWifiEntry && controller.networks.length > 6 ? (
                          <SetupInlineButton
                            disabled={controller.isSubmittingProvisioning}
                            label="All networks"
                            onPress={controller.openNetworkPicker}
                          />
                        ) : null}
                      </View>

                      {controller.failureState?.retryable ? (
                        <Text
                          style={{
                            color: theme.colors.statusErrorMuted,
                            fontFamily: theme.typography.body.fontFamily,
                            fontSize: 13,
                            lineHeight: 18,
                          }}
                        >
                          {controller.failureState.message}
                        </Text>
                      ) : null}
                    </>
                  )}
                </SetupStageSwap>
              </SetupStageLayout>
            </SetupStageScene>
          ) : null}

          {recoveryStage === "reconnecting_board" ? (
            <SetupStageScene disableEnter={suppressInitialSceneAnimation} sceneKey="recovery_reconnecting_board">
              <SetupStageLayout>
                <StepHeader
                  step={3}
                  subtitle="Hold here while the board reconnects."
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
                  step={3}
                  subtitle="Hold here while recovery finishes."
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
