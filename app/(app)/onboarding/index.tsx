import { LiveBoard } from "@/components/board/live-board";
import { Ionicons } from "@expo/vector-icons";
import { StatusBar } from "expo-status-bar";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, InteractionManager, Pressable, Text, View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";

import { ScreenFrame } from "@/components/layout/screen-frame";
import {
  SetupActionButton as ActionButton,
  SetupBodyText as BodyText,
  SetupFeedbackOverlay,
  SetupInlineButton,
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
import { OnboardingHandoffAnimation } from "@/components/setup/onboarding-handoff-animation";
import { markMoveHabitOffered } from "@/components/setup/setup-follow-up";
import { WebUsbSetupNotice } from "@/components/setup/web-usb-setup-notice";
import { PalettePreviewBoard } from "@/components/settings/palette-color-editor";
import { SettingsSwatchStrip } from "@/components/settings/device-settings-scaffold";
import { ChoicePill } from "@/components/ui/choice-pill";
import { WifiNetworkPicker } from "@/components/ui/wifi-network-picker";
import { boardPalettes } from "@/constants/palettes";
import { theme } from "@/constants/theme";
import { useBoardChoice, useCommunityActions, useCommunityMe } from "@/hooks/use-community";
import { useDeviceActions, useDevices } from "@/hooks/use-devices";
import { useDeviceAp } from "@/hooks/use-device-ap";
import { useOnboarding } from "@/hooks/use-onboarding";
import { useSetupFlowController } from "@/hooks/use-setup-flow-controller";
import { withAlpha } from "@/lib/color";
import { NEW_BOARD_SHOWN_COPY, newBoardVisibility } from "@/lib/community/rules";
import { listReplacementRestoreCandidates } from "@/lib/device-recovery";
import { STARTUP_MARK_COLOR, startupMarkCells } from "@/lib/startup-mark";
import {
  areCustomPalettesEqual,
  buildResolvedPaletteCustom,
  createSettingsDraftFromDevice,
  getDraftPalette,
  sanitizeCustomPalette,
} from "@/lib/device-settings";
import { readCurrentPhoneTimezone, resolvePhoneTimezoneForDevice } from "@/lib/device-timezone";
import { boardSupportsModes } from "@/lib/board-recipe";
import {
  DEFAULT_HABIT_NAME,
  DEFAULT_WEEKLY_TARGET,
  HABIT_NAME_MAX_LENGTH,
  MINIMUM_GOAL_MAX_LENGTH,
  normalizeMinimumGoalForSave,
} from "@/lib/habit-details";
import { analytics } from "@/lib/observability";
import { useAppUiStore } from "@/store/app-ui-store";
import { AddOneDevice, BoardMode, BoardPalette, RestoreChoice, SetupFlowStage } from "@/types/addone";

const CLAIMED_SESSION_DEVICE_GRACE_MS = 15000;
const ONBOARDING_FIELD_GAP = 16;
const ONBOARDING_DEVICE_REFRESH_MS = 1500;
const ONBOARDING_COMMAND_WAIT_TIMEOUT_MS = 30_000;
const ONBOARDING_TOTAL_STEPS = 4;
const ONBOARDING_HANDOFF_EXIT_DELAY_MS = 180;
const ONBOARDING_JOIN_DEVICE_AP_STEPS =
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

type ClaimedFlowStep = "habit" | "board" | "welcome";
const NEW_SETUP_HOTSPOT_CONTEXT = { kind: "new_setup" } as const;
type OnboardingStage = Exclude<SetupFlowStage, "success"> | "restore" | "habit" | "board" | "welcome" | "finishing_board";
type OnboardingCompletionPhase = "idle" | "finishing_board" | "welcome";

function randomHexSegment(length: number) {
  let output = "";

  while (output.length < length) {
    output += Math.floor(Math.random() * 0xffffffff)
      .toString(16)
      .padStart(8, "0");
  }

  return output.slice(0, length);
}

function makeRequestId() {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }

  return [
    randomHexSegment(8),
    randomHexSegment(4),
    `4${randomHexSegment(3)}`,
    `${(Math.floor(Math.random() * 4) + 8).toString(16)}${randomHexSegment(3)}`,
    randomHexSegment(12),
  ].join("-");
}

function normalizeOnboardingText(value?: string | null) {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

function OnboardingPaletteOption({
  active,
  colors,
  label,
  onPress,
}: {
  active: boolean;
  colors: string[];
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={{
        // Compact enough that all four palettes sit above "Finish setup" on a 6.1" phone.
        minHeight: 46,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 14,
        borderRadius: theme.radius.card,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: active ? withAlpha(theme.colors.textPrimary, 0.16) : withAlpha(theme.colors.textPrimary, 0.06),
        backgroundColor: active ? withAlpha(theme.colors.textPrimary, 0.08) : withAlpha(theme.colors.bgBase, 0.42),
        paddingHorizontal: 15,
        paddingVertical: 10,
      }}
    >
      <Text
        style={{
          flex: 1,
          color: theme.colors.textPrimary,
          fontFamily: active ? theme.typography.label.fontFamily : theme.typography.body.fontFamily,
          fontSize: theme.typography.label.fontSize,
          lineHeight: theme.typography.label.lineHeight,
        }}
      >
        {label}
      </Text>

      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <SettingsSwatchStrip colors={colors} />
      </View>
    </Pressable>
  );
}

/**
 * Browsers cannot join the board's own Wi-Fi hotspot, so connecting a board goes over USB on the
 * setup page. Once the board is in the account, the rest of setup is the same screen as on the phone.
 */
export default function OnboardingRoute() {
  const hasClaimedBoard = useAppUiStore(
    (state) => state.activeOnboardingSessionId !== null && state.activeOnboardingDeviceId !== null,
  );
  const { unfinishedSetup } = useDevices();
  // Finishing clears the session; keep this screen until it has left for Home.
  const [finishing, setFinishing] = useState(hasClaimedBoard);
  if (hasClaimedBoard && !finishing) {
    setFinishing(true);
  }
  const deviceId = unfinishedSetup?.deviceId ?? null;
  useEffect(() => {
    if (finishing && deviceId) {
      markMoveHabitOffered(deviceId);
    }
  }, [deviceId, finishing]);

  return process.env.EXPO_OS === "web" && !finishing ? <WebUsbSetupNotice kind="add" /> : <OnboardingScreen />;
}

function OnboardingScreen() {
  const params = useLocalSearchParams<{ auto?: string | string[] }>();
  const autoStartRequested = useMemo(() => {
    const auto = params.auto;
    const resolvedValue = Array.isArray(auto) ? auto[0] : auto;
    return resolvedValue === "1";
  }, [params.auto]);
  const router = useRouter();
  const markOnboardingCompleted = useAppUiStore((state) => state.markOnboardingCompleted);
  const { activeDevice, devices, isLoading: areDevicesLoading } = useDevices();
  const { me: communityMe } = useCommunityMe();
  const { choice: boardChoice } = useBoardChoice(communityMe?.available === true);
  const { setBoardsShown } = useCommunityActions();
  const {
    isBusy: isDeviceActionBusy,
    isRefreshingRuntimeSnapshot,
    isSavingSettings,
    refreshDevices,
    refreshRuntimeSnapshot,
    restoreOwnedBoard,
    saveSettingsDraft,
  } = useDeviceActions();
  const {
    cancelSession,
    claimToken,
    clearLocalOnboardingSession,
    completeSession,
    createSession,
    hasClaimToken,
    isBusy,
    isLoading: isOnboardingLoading,
    bindSession,
    markWaiting,
    refreshAuth,
    refreshSession,
    session,
  } = useOnboarding({
    autoResumeLatestActiveSession: !autoStartRequested,
    resumeStoredLocalSession: !autoStartRequested,
  });
  const {
    checkAp,
    hotspotHttp,
    isDemo,
    scanNetworks,
    submitProvisioning,
  } = useDeviceAp();
  const phoneTimezone = useMemo(() => readCurrentPhoneTimezone(), []);
  const phoneTimezoneResolution = useMemo(() => resolvePhoneTimezoneForDevice(phoneTimezone), [phoneTimezone]);

  const [setupError, setSetupError] = useState<string | null>(null);
  const [claimedFlowStep, setClaimedFlowStep] = useState<ClaimedFlowStep>("habit");
  const [isFinishingSetup, setIsFinishingSetup] = useState(false);
  const [habitNameInput, setHabitNameInput] = useState(DEFAULT_HABIT_NAME);
  const [minimumGoalInput, setMinimumGoalInput] = useState("");
  const [weeklyTarget, setWeeklyTarget] = useState(DEFAULT_WEEKLY_TARGET);
  // Goal comes first, as in the first App Store version; Simple is a choice.
  const [habitModeChoice, setHabitModeChoice] = useState<BoardMode>("goal");
  const [timezoneInput, setTimezoneInput] = useState(phoneTimezoneResolution.resolvedValue);
  const [paletteId, setPaletteId] = useState("classic");
  const [customPalette, setCustomPalette] = useState<Partial<BoardPalette>>(sanitizeCustomPalette());
  const [restoreChoice, setRestoreChoice] = useState<RestoreChoice | null>(null);
  const [selectedRestoreBoardId, setSelectedRestoreBoardId] = useState<string | null>(null);
  const [autoStartPending, setAutoStartPending] = useState(false);
  const hasTrackedOnboardingStartRef = useRef(false);
  const [hasEditedSetupDraft, setHasEditedSetupDraft] = useState(false);
  const [hasAttemptedHabitContinue, setHasAttemptedHabitContinue] = useState(false);
  const [suppressInitialSceneAnimation, setSuppressInitialSceneAnimation] = useState(true);
  const [isBoardHandoffSettled, setIsBoardHandoffSettled] = useState(false);
  const [completionPhase, setCompletionPhase] = useState<OnboardingCompletionPhase>("idle");
  const [transientFeedback, setTransientFeedback] = useState<{
    body: string;
    title: string;
    tone: "error" | "neutral" | "success";
  } | null>(null);
  const normalizedHabitName = normalizeOnboardingText(habitNameInput);
  const boardCanUseSimple = !activeDevice || boardSupportsModes(activeDevice);
  const habitMode: BoardMode = boardCanUseSimple ? habitModeChoice : "goal";
  const normalizedMinimumGoal = normalizeMinimumGoalForSave(minimumGoalInput);
  const savedMinimumGoal = normalizedMinimumGoal;
  const isHabitStepReady = normalizedHabitName.length > 0 && normalizedMinimumGoal.length > 0;
  const habitNameInvalid = hasAttemptedHabitContinue && normalizedHabitName.length === 0;
  const minimumGoalInvalid = hasAttemptedHabitContinue && normalizedMinimumGoal.length === 0;

  function resetOnboardingDraftInputs() {
    setHabitNameInput(DEFAULT_HABIT_NAME);
    setMinimumGoalInput("");
    setWeeklyTarget(DEFAULT_WEEKLY_TARGET);
    setHabitModeChoice("goal");
    setTimezoneInput(phoneTimezoneResolution.resolvedValue);
    setPaletteId("classic");
    setCustomPalette(sanitizeCustomPalette());
  }

  useEffect(() => {
    setSuppressInitialSceneAnimation(false);
  }, []);

  useEffect(() => {
    if (autoStartRequested) {
      setAutoStartPending(true);
    }
  }, [autoStartRequested]);

  useEffect(() => {
    if (hasTrackedOnboardingStartRef.current) {
      return;
    }

    hasTrackedOnboardingStartRef.current = true;
    analytics.trackOnboardingStarted({
      auto_start_requested: autoStartRequested,
    });
  }, [autoStartRequested]);

  useEffect(() => {
    if (completionPhase !== "idle") {
      return;
    }

    resetOnboardingDraftInputs();
    setRestoreChoice(null);
    setClaimedFlowStep("habit");
    setIsFinishingSetup(false);
    setHasEditedSetupDraft(false);
    setHasAttemptedHabitContinue(false);
    setIsBoardHandoffSettled(false);
    setSelectedRestoreBoardId(null);
  }, [completionPhase, session?.id]);

  useEffect(() => {
    if (session?.status !== "claimed" || areDevicesLoading) {
      return;
    }

    if (session.deviceId && activeDevice?.id === session.deviceId) {
      return;
    }

    const claimedAtMs = session.claimedAt ? new Date(session.claimedAt).getTime() : 0;
    if (claimedAtMs && Date.now() - claimedAtMs < CLAIMED_SESSION_DEVICE_GRACE_MS) {
      return;
    }

    setAutoStartPending(autoStartRequested);
    if (!session.deviceId || !activeDevice || activeDevice.id !== session.deviceId) {
      clearLocalOnboardingSession();
    }
  }, [activeDevice, areDevicesLoading, autoStartRequested, clearLocalOnboardingSession, session?.claimedAt, session?.deviceId, session?.status]);

  useEffect(() => {
    if (!autoStartPending || session || isBusy || isOnboardingLoading) {
      return;
    }

    let cancelled = false;
    const interaction = InteractionManager.runAfterInteractions(() => {
      if (cancelled) {
        return;
      }

      setAutoStartPending(false);
      void handleStartSession();
    });

    return () => {
      cancelled = true;
      interaction.cancel();
    };
  }, [autoStartPending, isBusy, isOnboardingLoading, session]);

  const claimedDeviceReady = session?.status === "claimed" && !!activeDevice && activeDevice.id === session.deviceId;
  const replacementRestoreCandidates = claimedDeviceReady
    ? listReplacementRestoreCandidates(devices, activeDevice.id)
    : [];
  const showsNewBoard =
    newBoardVisibility({ choice: boardChoice, hadEarlierBoard: devices.length > 1 || replacementRestoreCandidates.length > 0 }) === "shown";
  const selectedRestoreCandidate =
    replacementRestoreCandidates.find((candidate) => candidate.boardId === selectedRestoreBoardId) ??
    replacementRestoreCandidates[0] ??
    null;
  // A board used before the account keeps its habit and colours: the form starts from them.
  const usedDeviceId = claimedDeviceReady && activeDevice && activeDevice.recordedDaysTotal > 0 ? activeDevice.id : null;
  useEffect(() => {
    if (!usedDeviceId || !activeDevice || hasEditedSetupDraft) {
      return;
    }

    const draft = createSettingsDraftFromDevice(activeDevice);
    setHabitNameInput(draft.habitName);
    setMinimumGoalInput(draft.minimumGoal ?? "");
    setWeeklyTarget(draft.weeklyTarget);
    setHabitModeChoice(draft.boardMode);
    setPaletteId(draft.paletteId);
    setCustomPalette(draft.customPalette);
    // Once for each board; later reads must not undo what is typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usedDeviceId]);

  const needsRestoreChoice =
    claimedDeviceReady &&
    !!activeDevice &&
    restoreChoice === null &&
    // A board used before the account already has days: a move would replace them.
    activeDevice.recordedDaysTotal === 0 &&
    replacementRestoreCandidates.length > 0;
  const isRestoreDecisionBusy = isDeviceActionBusy || isRefreshingRuntimeSnapshot || isSavingSettings;

  useEffect(() => {
    if (!selectedRestoreCandidate && replacementRestoreCandidates.length > 0) {
      setSelectedRestoreBoardId(replacementRestoreCandidates[0]?.boardId ?? null);
      return;
    }

    if (
      selectedRestoreBoardId &&
      !replacementRestoreCandidates.some((candidate) => candidate.boardId === selectedRestoreBoardId)
    ) {
      setSelectedRestoreBoardId(replacementRestoreCandidates[0]?.boardId ?? null);
    }
  }, [replacementRestoreCandidates, selectedRestoreBoardId, selectedRestoreCandidate]);

  const onboardingPaletteDraft = useMemo(() => {
    if (!activeDevice) {
      return null;
    }

    return {
      ...createSettingsDraftFromDevice(activeDevice, savedMinimumGoal),
      boardMode: habitMode,
      customPalette: sanitizeCustomPalette(customPalette),
      habitName: normalizedHabitName,
      minimumGoal: savedMinimumGoal,
      paletteId,
      timezone: timezoneInput,
      weeklyTarget,
    };
  }, [activeDevice, customPalette, habitMode, normalizedHabitName, paletteId, savedMinimumGoal, timezoneInput, weeklyTarget]);
  const resolvedPaletteCustom = useMemo(
    () => buildResolvedPaletteCustom(paletteId, onboardingPaletteDraft?.customPalette ?? customPalette),
    [customPalette, onboardingPaletteDraft?.customPalette, paletteId],
  );
  const onboardingPreviewDevice = useMemo<AddOneDevice | null>(() => {
    if (!activeDevice) {
      return null;
    }

    return {
      ...activeDevice,
      boardMode: habitMode,
      customPalette: resolvedPaletteCustom,
      name: normalizedHabitName,
      paletteId,
      timezone: timezoneInput,
      weeklyTarget,
    };
  }, [activeDevice, habitMode, normalizedHabitName, paletteId, resolvedPaletteCustom, timezoneInput, weeklyTarget]);
  const previewPalette = useMemo(
    () => (onboardingPaletteDraft ? getDraftPalette(onboardingPaletteDraft) : null),
    [onboardingPaletteDraft],
  );
  const onboardingPatch =
    claimedDeviceReady && activeDevice
      ? {
          ...(
            paletteId !== activeDevice.paletteId || !areCustomPalettesEqual(activeDevice.customPalette, resolvedPaletteCustom)
              ? {
                  palette_custom: resolvedPaletteCustom,
                  palette_preset: paletteId,
                }
              : {}
          ),
          ...(timezoneInput.trim() !== activeDevice.timezone ? { timezone: timezoneInput.trim() } : {}),
        }
      : null;
  const controller = useSetupFlowController({
    bindSession,
    checkAp,
    claimToken,
    completionLabel: "Finishing setup",
    flow: "onboarding",
    hasCompletingPhase: completionPhase !== "idle" || (session?.status === "claimed" && !claimedDeviceReady),
    hasReachedSuccess: completionPhase !== "idle" || claimedDeviceReady,
    hardwareProfileHint: session?.hardwareProfileHint ?? "addone-v1",
    // Onboarding is always a new setup for the downgrade guard: no plaintext.
    hotspotContext: NEW_SETUP_HOTSPOT_CONTEXT,
    hotspotHttp,
    isDemo,
    markWaiting,
    refreshAuth,
    refreshSession,
    restoreLabel: "Loading your board",
    scanNetworks,
    session,
    submitProvisioning,
  });
  const activeStage: OnboardingStage =
    completionPhase !== "idle"
      ? completionPhase
      : controller.stage === "success"
      ? needsRestoreChoice
        ? "restore"
        : claimedFlowStep
      : controller.stage;
  const showImmediateJoinApStage = activeStage === "intro" && autoStartRequested && !setupError;
  const showPairingStage =
    controller.pairing.active && (activeStage === "scan_home_wifi" || activeStage === "choose_home_wifi");
  const showHomeWifiStage = !showPairingStage && (activeStage === "scan_home_wifi" || activeStage === "choose_home_wifi");
  const selectedWifiSsid = controller.draft.wifiSsid.trim();
  const homeWifiStageState =
    activeStage === "scan_home_wifi"
      ? "loading"
      : controller.manualWifiEntry || controller.networks.length === 0
        ? "manual"
        : "picker";
  // The intro is the overview before the steps start, so it shows no step count; joining the
  // board's Wi-Fi is step 1. (Both used to say "Step 1 of 4".)
  const onboardingHeaderStepLabel =
    activeStage === "failure" || activeStage === "join_device_ap" || showImmediateJoinApStage
      ? `Step 1 of ${ONBOARDING_TOTAL_STEPS}`
      : showHomeWifiStage || showPairingStage || activeStage === "reconnecting_board" || activeStage === "restoring_board"
        ? `Step 2 of ${ONBOARDING_TOTAL_STEPS}`
        : activeStage === "restore" || activeStage === "habit"
          ? `Step 3 of ${ONBOARDING_TOTAL_STEPS}`
          : activeStage === "board"
            ? `Step 4 of ${ONBOARDING_TOTAL_STEPS}`
            : undefined;

  useEffect(() => {
    if (controller.stage !== "reconnecting_board" && controller.stage !== "restoring_board") {
      return;
    }

    const probeDeviceId = session?.deviceId ?? activeDevice?.id ?? null;
    void refreshDevices({ probeDeviceId }).catch((error) => {
      console.warn("[onboarding] refreshDevices failed", error);
    });
    const intervalId = setInterval(() => {
      void refreshDevices({ probeDeviceId }).catch((error) => {
        console.warn("[onboarding] refreshDevices failed", error);
      });
    }, ONBOARDING_DEVICE_REFRESH_MS);

    return () => clearInterval(intervalId);
  }, [activeDevice?.id, controller.stage, refreshDevices, session?.deviceId]);

  async function handleStartSession() {
    try {
      setSetupError(null);
      await createSession({
        bootstrapDayResetTime: "00:00:00",
        bootstrapTimezone: phoneTimezoneResolution.resolvedValue,
        hardwareProfileHint: "addone-v1",
      });
    } catch (error) {
      setSetupError(error instanceof Error ? error.message : "Failed to start setup.");
    }
  }

  function handleSelectPalettePreset(nextPaletteId: string) {
    setHasEditedSetupDraft(true);
    setPaletteId(nextPaletteId);
    setCustomPalette(buildResolvedPaletteCustom(nextPaletteId));
  }

  function dismissBoardOnboardingVisual(deviceId?: string | null) {
    if (!deviceId) {
      return;
    }

    void refreshRuntimeSnapshot(deviceId, {
      errorMessage: "The board did not leave onboarding mode in time.",
      timeoutMs: 6500,
    }).catch((error) => {
      console.warn("[onboarding] dismissBoardOnboardingVisual failed", error);
    });
  }

  function completeOnboardingRouteHome() {
    // Mark the onboarding as just-completed BEFORE clearing + navigating.
    // Home reads `lastOnboardingCompletedAt` from app-ui-store and treats a
    // recent timestamp (≤ HANDOFF grace window) as "don't show the no-device
    // state, keep the loader" so the user never glimpses "Set up my AddOne"
    // between the welcome overlay fading out and the devices query
    // refetching the just-claimed device.
    markOnboardingCompleted();
    // Clear the local onboarding session BEFORE navigating so home mounts
    // with consistent state. The prior order (navigate → runAfterInteractions
    // clear) caused a visible flash on the home screen: the transition
    // animation + runAfterInteractions callback order meant home would
    // briefly paint in one state, then re-render after the session cleared,
    // producing a noticeable "another screen below" flicker.
    clearLocalOnboardingSession();
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/");
    }
  }

  async function handleFinishSetup() {
    if (!claimedDeviceReady || !activeDevice) {
      return;
    }

    try {
      setSetupError(null);
      setIsFinishingSetup(true);
      setCompletionPhase("finishing_board");
      await saveSettingsDraft(
        {
          boardMode: habitMode,
          dailyMinimum: savedMinimumGoal,
          deviceId: activeDevice.id,
          habitName: normalizedHabitName,
          settingsPatch: onboardingPatch,
          weeklyTarget,
        },
        {
          allowPendingConnectivity: true,
          recordFirstHabitEmailLifecycle: true,
          timeoutMs: ONBOARDING_COMMAND_WAIT_TIMEOUT_MS,
        },
      );
      if (showsNewBoard && !boardChoice?.answered) {
        // Setup is done either way: if this fails, People asks later.
        await setBoardsShown.mutateAsync({ shown: true, displayName: null }).catch((error) => {
          console.warn("[onboarding] showing the new board failed", error);
        });
      }
      setIsBoardHandoffSettled(false);
      const handoffRefresh = refreshRuntimeSnapshot(activeDevice.id, {
        errorMessage: "The board did not leave onboarding mode in time.",
        timeoutMs: ONBOARDING_COMMAND_WAIT_TIMEOUT_MS,
      }).catch((error) => {
        console.warn("[onboarding] finish handoff refresh failed", error);
      });
      if (session?.id) {
        await completeSession(session.id);
      }
      await handoffRefresh;
      analytics.trackOnboardingCompleted({
        completion_path: "new_setup",
        device_id: activeDevice.id,
      });
      analytics.trackDeviceConnected({
        connection_path: "new_setup",
        device_id: activeDevice.id,
      });
      setIsFinishingSetup(false);
      setCompletionPhase("welcome");
      setIsBoardHandoffSettled(true);
    } catch (error) {
      setCompletionPhase("idle");
      setIsFinishingSetup(false);
      setSetupError(error instanceof Error ? error.message : "Failed to finish setup.");
    }
  }

  useEffect(() => {
    if (activeStage !== "welcome" || !isBoardHandoffSettled) {
      return;
    }

    const timeoutId = setTimeout(() => {
      completeOnboardingRouteHome();
    }, ONBOARDING_HANDOFF_EXIT_DELAY_MS);

    return () => clearTimeout(timeoutId);
  }, [activeStage, isBoardHandoffSettled]);

  async function handleRestorePreviousBoard() {
    if (!claimedDeviceReady || !activeDevice || !selectedRestoreCandidate) {
      return;
    }

    try {
      setSetupError(null);
      setCompletionPhase("finishing_board");
      await restoreOwnedBoard({
        sourceBoardId: selectedRestoreCandidate.boardId,
        sourceDeviceId: selectedRestoreCandidate.deviceId,
        targetDeviceId: activeDevice.id,
      });
      if (session?.id) {
        await completeSession(session.id);
      }
      await refreshDevices({ probeDeviceId: activeDevice.id });
      analytics.trackOnboardingCompleted({
        completion_path: "restore_previous",
        device_id: activeDevice.id,
      });
      analytics.trackDeviceConnected({
        connection_path: "restore_previous",
        device_id: activeDevice.id,
      });
      completeOnboardingRouteHome();
    } catch (error) {
      setCompletionPhase("idle");
      setSetupError(error instanceof Error ? error.message : "We couldn't restore the previous board.");
    }
  }

  function confirmReplaceBoard() {
    if (!selectedRestoreCandidate) {
      return;
    }
    Alert.alert(
      `Replace ${selectedRestoreCandidate.boardName}?`,
      "Its habit and days move to this new board. The old board leaves your account.",
      [
        { style: "cancel", text: "Cancel" },
        { style: "destructive", text: "Replace", onPress: () => void handleRestorePreviousBoard() },
      ],
    );
  }

  function handleStartFresh() {
    setRestoreChoice("fresh");
    setSetupError(null);
    setClaimedFlowStep("habit");
    setHasEditedSetupDraft(false);
    setHasAttemptedHabitContinue(false);
  }

  function handleContinueFromHabitStep() {
    if (!isHabitStepReady) {
      setHasAttemptedHabitContinue(true);
      return;
    }

    setHasAttemptedHabitContinue(false);
    setSetupError(null);
    setTransientFeedback(null);
    setClaimedFlowStep("board");
  }

  async function handleCloseOnboarding() {
    setAutoStartPending(false);
    setSetupError(null);

    if (session?.status === "claimed" && activeDevice?.id === session.deviceId) {
      dismissBoardOnboardingVisual(activeDevice.id);
    }

    const shouldClearTerminalSession =
      activeStage === "welcome" ||
      !session ||
      session.isExpired ||
      session.status === "cancelled" ||
      session.status === "expired" ||
      session.status === "failed";

    if (session?.status === "awaiting_ap") {
      controller.resetLocalAttempt("dismiss_onboarding_before_provisioning");

      try {
        await cancelSession({
          reason: "Setup dismissed before device provisioning started.",
          sessionId: session.id,
        });
      } catch {
        clearLocalOnboardingSession();
      }
    }

    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/");
    }

    if (shouldClearTerminalSession) {
      InteractionManager.runAfterInteractions(() => {
        clearLocalOnboardingSession();
      });
    }
  }

  const onboardingBottomAction =
    activeStage === "intro" && !showImmediateJoinApStage
      ? setupError || !autoStartRequested
        ? <ActionButton disabled={isBusy} label={isBusy ? "Starting…" : "Start setup"} onPress={() => void handleStartSession()} />
        : null
      : activeStage === "failure"
        ? <ActionButton disabled={isBusy} label={isBusy ? "Restarting…" : "Restart setup"} onPress={() => void handleStartSession()} />
        : activeStage === "join_device_ap" || showImmediateJoinApStage
          ? <ActionButton disabled label="Waiting for AddOne Wi‑Fi…" onPress={() => void controller.confirmJoinedDeviceAp()} />
        : showPairingStage
          ? <HotspotPairingActionBar actions={controller.pairing} view={controller.pairing.view} />
        : showHomeWifiStage
            ? (
                <ActionButton
                  disabled={
                    activeStage === "scan_home_wifi" ||
                    controller.isCheckingAp ||
                    controller.isSubmittingProvisioning ||
                    !controller.preparedRequest
                  }
                  label={
                    activeStage === "scan_home_wifi"
                      ? "Scanning…"
                      : controller.isCheckingAp || controller.isSubmittingProvisioning
                        ? "Connecting…"
                        : "Connect"
                  }
                  onPress={() => void controller.submitWifiCredentials()}
                />
              )
            : activeStage === "restore" && selectedRestoreCandidate
              ? (
                  <View style={{ gap: 12 }}>
                    <ActionButton disabled={isRestoreDecisionBusy} label="Keep both boards" onPress={handleStartFresh} />
                    <ActionButton
                      disabled={isRestoreDecisionBusy}
                      label={isRestoreDecisionBusy ? "Moving…" : `Replace ${selectedRestoreCandidate.boardName}`}
                      onPress={confirmReplaceBoard}
                      secondary
                    />
                  </View>
                )
              : activeStage === "habit"
                ? (
                    <ActionButton
                      disabled={isSavingSettings}
                      label="Continue"
                      onPress={handleContinueFromHabitStep}
                    />
                  )
                : activeStage === "board"
                  ? (
                      <View style={{ gap: 12 }}>
                        {showsNewBoard ? (
                          <Text style={{ color: theme.colors.textSecondary, fontSize: 13, lineHeight: 18, textAlign: "center" }}>
                            {NEW_BOARD_SHOWN_COPY}
                          </Text>
                        ) : null}
                        <ActionButton
                          disabled={isSavingSettings || needsRestoreChoice || isFinishingSetup}
                          label={isSavingSettings ? "Finishing…" : "Finish setup"}
                          onPress={() => void handleFinishSetup()}
                        />
                      </View>
                    )
                  : null;
  const showHandoffOverlay = activeStage === "finishing_board" || activeStage === "welcome";

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bgBase }}>
      <StatusBar style="light" />
      <ScreenFrame
        // A footer, not an overlay: the action button used to float over the step, hiding the
        // last palette on the style step behind "Finish setup".
        footer={onboardingBottomAction ? <SetupBottomActionBar>{onboardingBottomAction}</SetupBottomActionBar> : undefined}
        contentContainerStyle={{ flexGrow: 1 }}
        contentMaxWidth={theme.layout.narrowContentWidth}
        header={<SetupRouteHeader onClose={() => void handleCloseOnboarding()} stepLabel={onboardingHeaderStepLabel} />}
        scroll
      >
        <SetupFeedbackOverlay
          body={controller.overlay?.body ?? transientFeedback?.body}
          dismissible
          onClose={() => {
            controller.dismissOverlay();
            setTransientFeedback(null);
          }}
          title={controller.overlay?.title ?? transientFeedback?.title ?? "Status"}
          tone={controller.overlay?.tone ?? transientFeedback?.tone ?? "neutral"}
          visible={!!controller.overlay || !!transientFeedback}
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
        {activeStage === "intro" && !showImmediateJoinApStage ? (
          <SetupStageScene disableEnter={suppressInitialSceneAnimation} sceneKey="intro">
            <SetupStageLayout>
              <StepHeader
                hideTitle
                subtitle={
                  setupError
                    ? "The onboarding session couldn’t start. Try again from this phone."
                    : autoStartRequested
                      ? "Starting a fresh setup session now."
                      : "Keep your board plugged in and your home Wi‑Fi password handy."
                }
                title={setupError ? "Couldn’t start setup" : isBusy ? "Preparing setup" : "Set up your AddOne"}
              />
              {!setupError && !isBusy && (
                <View accessible={false} style={{ marginHorizontal: -theme.layout.pagePadding, alignSelf: "stretch" }}>
                  <LiveBoard cells={startupMarkCells} palette={{ ...boardPalettes[0], dayOn: STARTUP_MARK_COLOR }} today={{ weekIndex: 21, dayIndex: 0 }} />
                </View>
              )}
              {setupError || !isBusy ? null : (
                <View style={{ alignItems: "center", gap: 10, paddingVertical: 4 }}>
                  <ActivityIndicator color={theme.colors.textPrimary} />
                  <BodyText>Preparing the AddOne setup…</BodyText>
                </View>
              )}
            </SetupStageLayout>
          </SetupStageScene>
        ) : null}

        {activeStage === "failure" ? (
          <SetupStageScene disableEnter={suppressInitialSceneAnimation} sceneKey="failure">
            <SetupStageLayout>
              <StepHeader
                hideTitle
                totalSteps={ONBOARDING_TOTAL_STEPS}
                step={1}
                subtitle={controller.terminalFailure?.message ?? "Keep your board plugged in and your home Wi‑Fi password handy."}
                title={controller.terminalFailure?.title ?? "Restart setup"}
              />
            </SetupStageLayout>
          </SetupStageScene>
        ) : null}

        {activeStage === "join_device_ap" || showImmediateJoinApStage ? (
          <SetupStageScene disableEnter={suppressInitialSceneAnimation} sceneKey="join_device_ap">
            <SetupStageLayout>
              <StepHeader
                hideTitle
                step={1}
                subtitle="Join the temporary AddOne network on this phone. This screen continues automatically once the phone is connected."
                title="Join AddOne Wi‑Fi"
                totalSteps={ONBOARDING_TOTAL_STEPS}
              />
              <View style={{ gap: 18 }}>
                {ONBOARDING_JOIN_DEVICE_AP_STEPS.map((step, index) => (
                  <View key={`${index + 1}-${step}`} style={{ alignItems: "flex-start", flexDirection: "row", gap: 14 }}>
                    <View
                      style={{
                        alignItems: "center",
                        justifyContent: "center",
                        width: 26,
                        height: 26,
                        borderRadius: theme.radius.full,
                        backgroundColor: "rgba(255,255,255,0.08)",
                        borderWidth: 1,
                        borderColor: "rgba(255,255,255,0.08)",
                        marginTop: 1,
                      }}
                    >
                      <Text
                        style={{
                          color: theme.colors.textPrimary,
                          fontFamily: theme.typography.label.fontFamily,
                          fontSize: 12,
                          lineHeight: 14,
                        }}
                      >
                        {index + 1}
                      </Text>
                    </View>
                    <Text
                      style={{
                        color: theme.colors.textPrimary,
                        flex: 1,
                        fontFamily: theme.typography.body.fontFamily,
                        fontSize: 16,
                        lineHeight: 24,
                      }}
                    >
                      {step}
                    </Text>
                  </View>
                ))}
              </View>
            </SetupStageLayout>
          </SetupStageScene>
        ) : null}

        {showPairingStage ? <HotspotPairingScene view={controller.pairing.view} /> : null}

        {showHomeWifiStage ? (
          <SetupStageScene disableEnter={suppressInitialSceneAnimation} sceneKey="home_wifi">
            <SetupStageLayout>
              <StepHeader
                hideTitle
                step={2}
                subtitle="Choose the Wi‑Fi network your board should use."
                title="Choose Wi‑Fi"
                totalSteps={ONBOARDING_TOTAL_STEPS}
              />

              <SetupStageSwap gap={ONBOARDING_FIELD_GAP} swapKey={`home_wifi_${homeWifiStageState}`}>
                {activeStage === "scan_home_wifi" ? (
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
                          onPress={() => controller.setPickerVisible(true)}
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

        {activeStage === "reconnecting_board" ? (
          <SetupStageScene disableEnter={suppressInitialSceneAnimation} sceneKey="reconnecting_board">
            <SetupStageLayout>
              <StepHeader
                hideTitle
                step={2}
                subtitle="Hold here while the board reconnects."
                title="Connecting your board"
                totalSteps={ONBOARDING_TOTAL_STEPS}
              />
              <View style={{ gap: 18 }}>
                {selectedWifiSsid ? <SelectionCard label="Wi-Fi network" value={selectedWifiSsid} /> : null}
                <SetupProgressList steps={controller.progressRows} />
              </View>
            </SetupStageLayout>
          </SetupStageScene>
        ) : null}

        {activeStage === "restoring_board" ? (
          <SetupStageScene disableEnter={suppressInitialSceneAnimation} sceneKey="restoring_board">
            <SetupStageLayout>
              <StepHeader
                hideTitle
                step={2}
                subtitle="Hold here while setup finishes."
                title="Loading your board"
                totalSteps={ONBOARDING_TOTAL_STEPS}
              />
              <View style={{ gap: 18 }}>
                {selectedWifiSsid ? <SelectionCard label="Wi-Fi network" value={selectedWifiSsid} /> : null}
                <SetupProgressList steps={controller.progressRows} />
              </View>
            </SetupStageLayout>
          </SetupStageScene>
        ) : null}

        {activeStage === "restore" && selectedRestoreCandidate ? (
          <SetupStageScene disableEnter={suppressInitialSceneAnimation} sceneKey="restore">
            <SetupStageLayout>
              <StepHeader
                hideTitle
                step={3}
                subtitle="Keep both, and this board gets its own habit. Or replace a board you no longer use: its habit and days move here."
                title="Add this board, or replace one?"
                totalSteps={ONBOARDING_TOTAL_STEPS}
              />
              <View style={{ gap: 12 }}>
                {replacementRestoreCandidates.map((candidate) => {
                  const selected = candidate.boardId === selectedRestoreCandidate.boardId;

                  return (
                    <Pressable
                      key={candidate.boardId}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: selected }}
                      onPress={() => setSelectedRestoreBoardId(candidate.boardId)}
                      style={{
                        gap: 4,
                        borderRadius: theme.radius.card,
                        borderCurve: "continuous",
                        borderWidth: 1,
                        borderColor: withAlpha(theme.colors.textPrimary, selected ? 0.18 : 0.08),
                        backgroundColor: withAlpha(theme.colors.bgBase, selected ? 0.74 : 0.62),
                        paddingHorizontal: 14,
                        paddingVertical: 14,
                      }}
                    >
                      <Text
                        style={{
                          color: theme.colors.textTertiary,
                          fontFamily: theme.typography.micro.fontFamily,
                          fontSize: theme.typography.micro.fontSize,
                          lineHeight: theme.typography.micro.lineHeight,
                          letterSpacing: theme.typography.micro.letterSpacing,
                          textTransform: "uppercase",
                        }}
                      >
                        Your board
                      </Text>
                      <Text
                        style={{
                          color: theme.colors.textPrimary,
                          fontFamily: theme.typography.title.fontFamily,
                          fontSize: 18,
                          lineHeight: 22,
                          letterSpacing: -0.2,
                        }}
                      >
                        {candidate.boardName}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </SetupStageLayout>
          </SetupStageScene>
        ) : null}

        {activeStage === "habit" ? (
          <SetupStageScene
            disableEnter={suppressInitialSceneAnimation}
            sceneKey={`habit_${session?.id ?? "none"}_${restoreChoice ?? "fresh"}`}
          >
            <SetupStageLayout>
              <StepHeader hideTitle step={3} title="Set up your habit" totalSteps={ONBOARDING_TOTAL_STEPS} />

              <View style={{ gap: 28 }}>
                <View style={{ gap: 14 }}>
                  <TextField
                    autoCapitalize="words"
                    disabled={isSavingSettings}
                    invalid={habitNameInvalid}
                    multiline
                    maxLength={HABIT_NAME_MAX_LENGTH}
                    onChangeText={(value) => {
                      setHasEditedSetupDraft(true);
                      setHabitNameInput(value);
                      if (hasAttemptedHabitContinue && normalizeOnboardingText(value).length > 0) {
                        setHasAttemptedHabitContinue(normalizedMinimumGoal.length === 0);
                      }
                    }}
                    placeholder="Habit Name"
                    value={habitNameInput}
                  />

                  <View style={{ gap: 12 }}>
                    <TextField
                      autoCapitalize="sentences"
                      disabled={isSavingSettings}
                      invalid={minimumGoalInvalid}
                      multiline
                      maxLength={MINIMUM_GOAL_MAX_LENGTH}
                      onChangeText={(value) => {
                        setHasEditedSetupDraft(true);
                        setMinimumGoalInput(value);
                        if (hasAttemptedHabitContinue && normalizeMinimumGoalForSave(value).length > 0) {
                          setHasAttemptedHabitContinue(normalizedHabitName.length === 0);
                        }
                      }}
                      placeholder="15 minutes exercise a day"
                      trailingAccessory={
                        <Pressable
                          disabled={isSavingSettings}
                          onPress={() =>
                            setTransientFeedback({
                              body: "Smaller goals are easier to repeat. Pick the minimum action that still counts, because consistency grows faster when the bar is simple enough to clear every day.",
                              title: "Make it easy to win",
                              tone: "neutral",
                            })
                          }
                          style={({ pressed }) => ({
                            alignItems: "center",
                            justifyContent: "center",
                            width: 34,
                            height: 34,
                            borderRadius: 17,
                            borderWidth: 1,
                            borderColor: withAlpha(theme.colors.textPrimary, 0.1),
                            backgroundColor: withAlpha(theme.colors.textPrimary, pressed ? 0.12 : 0.06),
                          })}
                        >
                          <Ionicons color={theme.colors.textPrimary} name="information-circle-outline" size={17} />
                        </Pressable>
                      }
                      value={minimumGoalInput}
                    />
                    <Text
                      style={{
                        color:
                          habitNameInvalid || minimumGoalInvalid ? theme.colors.statusErrorMuted : theme.colors.textSecondary,
                        fontFamily: theme.typography.body.fontFamily,
                        fontSize: 15,
                        lineHeight: 22,
                        textAlign: "center",
                      }}
                    >
                      {habitNameInvalid
                        ? "Give your habit a name to continue."
                        : minimumGoalInvalid
                          ? "Add a small daily goal to continue."
                          : "Create a goal that is so small it can't fail."}
                    </Text>
                  </View>
                </View>

                <View
                  style={{
                    height: 1,
                    backgroundColor: withAlpha(theme.colors.textPrimary, 0.06),
                  }}
                />

                <View style={{ alignItems: "center", gap: 14, paddingTop: 2 }}>
                  <View
                    accessibilityRole="radiogroup"
                    style={{ flexDirection: "row", gap: 8, justifyContent: "center" }}
                  >
                    <ChoicePill
                      disabled={isSavingSettings || !boardCanUseSimple}
                      label="Simple"
                      onPress={() => {
                        setHasEditedSetupDraft(true);
                        setHabitModeChoice("simple");
                      }}
                      selected={habitMode === "simple"}
                    />
                    <ChoicePill
                      disabled={isSavingSettings}
                      label="Goal"
                      onPress={() => {
                        setHasEditedSetupDraft(true);
                        setHabitModeChoice("goal");
                      }}
                      selected={habitMode === "goal"}
                    />
                  </View>
                  <Text
                    style={{
                      color: theme.colors.textSecondary,
                      fontFamily: theme.typography.body.fontFamily,
                      fontSize: theme.typography.body.fontSize,
                      lineHeight: theme.typography.body.lineHeight,
                      textAlign: "center",
                    }}
                  >
                    {habitMode === "simple"
                      ? "One pixel for every day you do it."
                      : "How many days count as a good week?"}
                  </Text>
                  {habitMode === "goal" ? (
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "center" }}>
                      {Array.from({ length: 7 }, (_, index) => index + 1).map((target) => (
                        <ChoicePill
                          key={`weekly-target-${target}`}
                          disabled={isSavingSettings}
                          label={String(target)}
                          onPress={() => {
                            setHasEditedSetupDraft(true);
                            setWeeklyTarget(target);
                          }}
                          selected={weeklyTarget === target}
                        />
                      ))}
                    </View>
                  ) : null}
                  <Text
                    style={{
                      color: theme.colors.textMuted,
                      fontFamily: theme.typography.micro.fontFamily,
                      fontSize: 12,
                      lineHeight: 18,
                      letterSpacing: 0.2,
                      textAlign: "center",
                    }}
                  >
                    {boardCanUseSimple ? "You can change this later in Settings." : "Update the board to use Simple."}
                  </Text>
                </View>
              </View>
            </SetupStageLayout>
          </SetupStageScene>
        ) : null}

        {activeStage === "board" ? (
          <SetupStageScene disableEnter={suppressInitialSceneAnimation} sceneKey="board">
            <SetupStageLayout>
              <StepHeader
                hideTitle
                step={4}
                subtitle="Pick the colors that feel right for your board."
                title="Choose your style"
                totalSteps={ONBOARDING_TOTAL_STEPS}
              />

              {onboardingPaletteDraft && onboardingPreviewDevice && previewPalette ? (
                <View style={{ gap: ONBOARDING_FIELD_GAP + 2 }}>
                  <PalettePreviewBoard device={onboardingPreviewDevice} palette={previewPalette} title="" />

                  <View style={{ gap: 10 }}>
                    {boardPalettes.map((palette) => {
                      const isActive = paletteId === palette.id;
                      const optionPalette = getDraftPalette({
                        ...onboardingPaletteDraft,
                        customPalette: isActive ? resolvedPaletteCustom : buildResolvedPaletteCustom(palette.id),
                        paletteId: palette.id,
                      });

                      return (
                        <OnboardingPaletteOption
                          key={palette.id}
                          active={isActive}
                          colors={[optionPalette.dayOn, optionPalette.weekSuccess, optionPalette.weekFail]}
                          label={palette.name}
                          onPress={() => handleSelectPalettePreset(palette.id)}
                        />
                      );
                    })}
                  </View>
                </View>
              ) : null}
            </SetupStageLayout>
          </SetupStageScene>
        ) : null}

        </View>
      </ScreenFrame>

      {showHandoffOverlay ? (
        <Animated.View
          entering={FadeIn.duration(240)}
          exiting={FadeOut.duration(180)}
          pointerEvents="auto"
          style={{
            position: "absolute",
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: "#000000",
          }}
        >
          <OnboardingHandoffAnimation />
        </Animated.View>
      ) : null}
    </View>
  );
}
