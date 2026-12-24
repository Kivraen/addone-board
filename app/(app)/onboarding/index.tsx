import { showDialog } from "@/lib/dialog";
import { LiveBoard } from "@/components/board/live-board";
import { StatusBar } from "expo-status-bar";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";

import { ScreenFrame } from "@/components/layout/screen-frame";
import {
  SetupActionButton as ActionButton,
  SetupBodyText,
  SetupBottomActionBar,
  SetupError,
  SetupFeedbackOverlay,
  SetupNumberedSteps,
  SetupProgressList,
  SetupRouteHeader,
  SetupSelectionCard as SelectionCard,
  SetupStageLayout,
  SetupStageScene,
  SetupStepHeader as StepHeader,
} from "@/components/setup/setup-flow";
import { HomeWifiStep } from "@/components/setup/home-wifi-step";
import { HotspotPairingActionBar, HotspotPairingScene } from "@/components/setup/hotspot-pairing-scene";
import { OnboardingHandoffAnimation } from "@/components/setup/onboarding-handoff-animation";
import { markMoveHabitOffered } from "@/components/setup/setup-follow-up";
import { WebUsbSetupNotice } from "@/components/setup/web-usb-setup-notice";
import { PalettePreviewBoard } from "@/components/settings/palette-color-editor";
import { SettingsChoiceRow, SettingsGroup, SettingsNote, SettingsSwatchStrip } from "@/components/settings/device-settings-scaffold";
import { GoalPicker } from "@/components/settings/goal-picker";
import { HabitFields } from "@/components/settings/habit-fields";
import { WifiNetworkPicker } from "@/components/ui/wifi-network-picker";
import { boardPalettes } from "@/constants/palettes";
import { theme } from "@/constants/theme";
import { useBoardChoice, useCommunityActions, useCommunityMe } from "@/hooks/use-community";
import { useSocialProfile } from "@/hooks/use-social-profile";
import { useDeviceActions, useDevices } from "@/hooks/use-devices";
import { useDeviceAp } from "@/hooks/use-device-ap";
import { useOnboarding } from "@/hooks/use-onboarding";
import { useSetupFlowController } from "@/hooks/use-setup-flow-controller";
import { newBoardShownCopy, newBoardVisibility } from "@/lib/community/rules";
import { plainProblem } from "@/lib/device-command-messages";
import { listReplacementRestoreCandidates } from "@/lib/device-recovery";
import { STARTUP_MARK_COLOR, startupMarkCells } from "@/lib/startup-mark";
import {
  areCustomPalettesEqual,
  buildResolvedPaletteCustom,
  createSettingsDraftFromDevice,
  getDraftPalette,
  sanitizeCustomPalette,
} from "@/lib/device-settings";
import { zoneCheckFor } from "@/lib/board-time-zones";
import { readCurrentPhoneTimezone, resolvePhoneTimezoneForDevice } from "@/lib/device-timezone";
import { boardSupportsModes } from "@/lib/board-recipe";
import {
  DEFAULT_HABIT_NAME,
  DEFAULT_WEEKLY_TARGET,
  normalizeMinimumGoalForSave,
} from "@/lib/habit-details";
import { analytics } from "@/lib/observability";
import { whenIdle } from "@/lib/when-idle";
import { useAppUiStore } from "@/store/app-ui-store";
import { AddOneDevice, BoardMode, BoardPalette, RestoreChoice, SetupFlowStage } from "@/types/addone";

const CLAIMED_SESSION_DEVICE_GRACE_MS = 15000;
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
  const { isProfileKnown, profile } = useSocialProfile();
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
  // The claim is made before the board has said what it knows; what is saved with the habit comes after.
  const timezoneInput = useMemo(
    () => resolvePhoneTimezoneForDevice(phoneTimezone, new Date(), zoneCheckFor(activeDevice)).resolvedValue,
    [activeDevice, phoneTimezone],
  );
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
  const normalizedHabitName = normalizeOnboardingText(habitNameInput);
  const boardCanUseSimple = !activeDevice || boardSupportsModes(activeDevice);
  const habitMode: BoardMode = boardCanUseSimple ? habitModeChoice : "goal";
  const normalizedMinimumGoal = normalizeMinimumGoalForSave(minimumGoalInput);
  const savedMinimumGoal = normalizedMinimumGoal;
  const isHabitStepReady = normalizedHabitName.length > 0 && normalizedMinimumGoal.length > 0;

  function resetOnboardingDraftInputs() {
    setHabitNameInput(DEFAULT_HABIT_NAME);
    setMinimumGoalInput("");
    setWeeklyTarget(DEFAULT_WEEKLY_TARGET);
    setHabitModeChoice("goal");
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
    const callOff = whenIdle(() => {
      if (cancelled) {
        return;
      }

      setAutoStartPending(false);
      void handleStartSession();
    });

    return () => {
      cancelled = true;
      callOff();
    };
  }, [autoStartPending, isBusy, isOnboardingLoading, session]);

  const claimedDeviceReady = session?.status === "claimed" && !!activeDevice && activeDevice.id === session.deviceId;
  const replacementRestoreCandidates = claimedDeviceReady
    ? listReplacementRestoreCandidates(devices, activeDevice.id)
    : [];
  // Not before the real name is known: it is said here first. Otherwise People asks later.
  const showsNewBoard =
    isProfileKnown &&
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
  // The intro is the overview before the steps start, so it shows no step count; joining the
  // board's Wi-Fi is step 1. (Both used to say "Step 1 of 4".)
  const onboardingStep =
    activeStage === "failure" || activeStage === "join_device_ap" || showImmediateJoinApStage
      ? 1
      : showHomeWifiStage || showPairingStage || activeStage === "reconnecting_board" || activeStage === "restoring_board"
        ? 2
        : activeStage === "restore" || activeStage === "habit"
          ? 3
          : activeStage === "board"
            ? 4
            : undefined;

  // A new function on every render: as a dependency, each answer would start the next read at once.
  const refreshDevicesRef = useRef(refreshDevices);
  useEffect(() => {
    refreshDevicesRef.current = refreshDevices;
  });

  useEffect(() => {
    if (controller.stage !== "reconnecting_board" && controller.stage !== "restoring_board") {
      return;
    }

    const probeDeviceId = session?.deviceId ?? activeDevice?.id ?? null;
    void refreshDevicesRef.current({ probeDeviceId }).catch((error) => {
      console.warn("[onboarding] refreshDevices failed", error);
    });
    const intervalId = setInterval(() => {
      void refreshDevicesRef.current({ probeDeviceId }).catch((error) => {
        console.warn("[onboarding] refreshDevices failed", error);
      });
    }, ONBOARDING_DEVICE_REFRESH_MS);

    return () => clearInterval(intervalId);
  }, [activeDevice?.id, controller.stage, session?.deviceId]);

  async function handleStartSession() {
    try {
      setSetupError(null);
      await createSession({
        bootstrapDayResetTime: "00:00:00",
        bootstrapTimezone: phoneTimezoneResolution.resolvedValue,
        hardwareProfileHint: "addone-v1",
      });
    } catch (error) {
      setSetupError(plainProblem(error, "Failed to start setup."));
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
    // state, keep the loader" so the user never glimpses "Set up my board"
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
      setSetupError(plainProblem(error, "Failed to finish setup."));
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
      setSetupError(plainProblem(error, "We couldn't restore the previous board."));
    }
  }

  function confirmReplaceBoard() {
    if (!selectedRestoreCandidate) {
      return;
    }
    showDialog(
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
      whenIdle(() => {
        clearLocalOnboardingSession();
      });
    }
  }

  const onboardingBottomAction =
    activeStage === "intro" && !showImmediateJoinApStage
      ? setupError || !autoStartRequested
        ? <ActionButton busy={isBusy} label="Start setup" onPress={() => void handleStartSession()} />
        : null
      : activeStage === "failure"
        ? <ActionButton busy={isBusy} label="Restart setup" onPress={() => void handleStartSession()} />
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
                          <SettingsNote>{newBoardShownCopy(profile.displayName)}</SettingsNote>
                        ) : null}
                        <ActionButton
                          busy={isSavingSettings || isFinishingSetup}
                          disabled={needsRestoreChoice}
                          label="Finish setup"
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
        header={<SetupRouteHeader onClose={() => void handleCloseOnboarding()} step={onboardingStep} totalSteps={ONBOARDING_TOTAL_STEPS} />}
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
        {activeStage === "intro" && !showImmediateJoinApStage ? (
          <SetupStageScene disableEnter={suppressInitialSceneAnimation} sceneKey="intro">
            <SetupStageLayout>
              <StepHeader
                subtitle={
                  setupError
                    ? "Check the connection and try again."
                    : autoStartRequested
                      ? "One moment."
                      : "Keep your board plugged in and your home Wi‑Fi password handy."
                }
                title={setupError ? "Couldn’t start setup" : isBusy ? "Starting setup" : "Set up your AddOne"}
              />
              {!setupError && !isBusy && (
                <View accessible={false} style={{ marginHorizontal: -theme.layout.pagePadding, alignSelf: "stretch" }}>
                  <LiveBoard cells={startupMarkCells} palette={{ ...boardPalettes[0], dayOn: STARTUP_MARK_COLOR }} today={{ weekIndex: 21, dayIndex: 0 }} />
                </View>
              )}
              {setupError || !isBusy ? null : (
                <ActivityIndicator accessibilityLabel="Starting" color={theme.colors.textPrimary} style={{ alignSelf: "flex-start" }} />
              )}
            </SetupStageLayout>
          </SetupStageScene>
        ) : null}

        {activeStage === "failure" ? (
          <SetupStageScene disableEnter={suppressInitialSceneAnimation} sceneKey="failure">
            <SetupStageLayout>
              <StepHeader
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
                subtitle="The board has its own Wi‑Fi for setup. This page goes on by itself once the phone has joined it."
                title="Join AddOne Wi‑Fi"
              />
              <SetupNumberedSteps steps={ONBOARDING_JOIN_DEVICE_AP_STEPS} />
              <SetupBodyText>No AddOne- network? Unplug the board, plug it back in and wait half a minute.</SetupBodyText>
            </SetupStageLayout>
          </SetupStageScene>
        ) : null}

        {showPairingStage ? <HotspotPairingScene view={controller.pairing.view} /> : null}

        {showHomeWifiStage ? (
          <HomeWifiStep controller={controller} disableEnter={suppressInitialSceneAnimation} scanning={activeStage === "scan_home_wifi"} />
        ) : null}

        {activeStage === "reconnecting_board" ? (
          <SetupStageScene disableEnter={suppressInitialSceneAnimation} sceneKey="reconnecting_board">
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

        {activeStage === "restoring_board" ? (
          <SetupStageScene disableEnter={suppressInitialSceneAnimation} sceneKey="restoring_board">
            <SetupStageLayout>
              <StepHeader
                subtitle="Almost done."
                title="Loading your board"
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
                subtitle="Keep both, and this board gets its own habit. Or replace a board you no longer use: its habit and days move here."
                title="Add this board, or replace one?"
              />
              <View accessibilityRole="radiogroup">
                <SettingsGroup title={replacementRestoreCandidates.length > 1 ? "Board to replace" : "Your other board"}>
                  {replacementRestoreCandidates.map((candidate) => (
                    <SettingsChoiceRow
                      holdsName
                      key={candidate.boardId}
                      onPress={() => setSelectedRestoreBoardId(candidate.boardId)}
                      selected={candidate.boardId === selectedRestoreCandidate.boardId}
                      title={candidate.boardName}
                    />
                  ))}
                </SettingsGroup>
              </View>
              {setupError ? <SetupError>{setupError}</SetupError> : null}
            </SetupStageLayout>
          </SetupStageScene>
        ) : null}

        {activeStage === "habit" ? (
          <SetupStageScene
            disableEnter={suppressInitialSceneAnimation}
            sceneKey={`habit_${session?.id ?? "none"}_${restoreChoice ?? "fresh"}`}
          >
            <SetupStageLayout>
              <StepHeader title="Your habit" />

              <HabitFields
                disabled={isSavingSettings}
                errors={{
                  minimum: normalizedMinimumGoal ? null : "Add a daily minimum",
                  name: normalizedHabitName ? null : "Give it a name",
                }}
                key={hasAttemptedHabitContinue ? "tried" : "first"}
                namePlaceholder={DEFAULT_HABIT_NAME}
                onChange={(patch) => {
                  setHasEditedSetupDraft(true);
                  if (patch.name !== undefined) setHabitNameInput(patch.name);
                  if (patch.minimum !== undefined) setMinimumGoalInput(patch.minimum);
                }}
                showErrorsAtOnce={hasAttemptedHabitContinue}
                value={{ minimum: minimumGoalInput, name: habitNameInput }}
              />
              <GoalPicker
                canUseSimple={boardCanUseSimple}
                disabled={isSavingSettings}
                footer="You can change this later in the board’s settings."
                mode={habitMode}
                onChange={(next) => {
                  setHasEditedSetupDraft(true);
                  setHabitModeChoice(next.mode);
                  setWeeklyTarget(next.target);
                }}
                target={weeklyTarget}
              />
            </SetupStageLayout>
          </SetupStageScene>
        ) : null}

        {activeStage === "board" ? (
          <SetupStageScene disableEnter={suppressInitialSceneAnimation} sceneKey="board">
            <SetupStageLayout>
              <StepHeader title="Choose the colors" />

              {onboardingPaletteDraft && onboardingPreviewDevice && previewPalette ? (
                <View style={{ gap: 24 }}>
                  <PalettePreviewBoard device={onboardingPreviewDevice} palette={previewPalette} />
                  <View accessibilityRole="radiogroup">
                    <SettingsGroup>
                      {boardPalettes.map((palette) => {
                        const isActive = paletteId === palette.id;
                        const colors = getDraftPalette({
                          ...onboardingPaletteDraft,
                          customPalette: isActive ? resolvedPaletteCustom : buildResolvedPaletteCustom(palette.id),
                          paletteId: palette.id,
                        });
                        return (
                          <SettingsChoiceRow
                            key={palette.id}
                            onPress={() => handleSelectPalettePreset(palette.id)}
                            selected={isActive}
                            title={palette.name}
                            trailing={<SettingsSwatchStrip colors={[colors.dayOn, colors.weekSuccess, colors.weekFail]} />}
                          />
                        );
                      })}
                    </SettingsGroup>
                  </View>
                  {setupError ? <SetupError>{setupError}</SetupError> : null}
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
            backgroundColor: theme.colors.bgBase,
          }}
        >
          <OnboardingHandoffAnimation />
        </Animated.View>
      ) : null}
    </View>
  );
}
