import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";

import { BoardPhoto } from "@/components/board/board-photo";
import { CommunityScreen, LoadingCard, StateCard } from "@/components/community/community-ui";
import { SettingsGroup, SettingsRow, SettingsSwitchRow } from "@/components/settings/device-settings-scaffold";
import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { useDeviceActions, useDevices } from "@/hooks/use-devices";
import { useFriends } from "@/hooks/use-friends";
import { buildBoardCells, getMergedPalette } from "@/lib/board";
import {
  CELEBRATION_DWELL_OPTIONS,
  CELEBRATION_TRANSITION_SPEED_OPTIONS,
  CELEBRATION_TRANSITION_OPTIONS,
  DEFAULT_CELEBRATION_DWELL_SECONDS,
  DEFAULT_CELEBRATION_TRANSITION_SPEED,
  getCelebrationPreviewPlaybackMs,
  getCelebrationTransitionSpeedOption,
} from "@/lib/celebration-transitions";
import { showDialog, showMenu } from "@/lib/dialog";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { CelebrationTransitionSpeed, CelebrationTransitionStyle, SharedBoard } from "@/types/addone";

function firstNameFromOwnerName(name: string) {
  return name.trim().split(/\s+/)[0] ?? "Friend";
}

export function FriendsBoardSettingsScreen() {
  const { membershipId } = useLocalSearchParams<{ membershipId?: string }>();
  const { activeDevice } = useDevices();
  const { isPreviewingCelebration, previewCelebration } = useDeviceActions();
  const {
    isLoadingViewerBoards,
    isUpdatingSharedBoardCelebration,
    refreshViewerBoards,
    setSharedBoardCelebrationEnabled,
    sharedBoards,
  } = useFriends();
  const [activeTransitionId, setActiveTransitionId] = useState<CelebrationTransitionStyle | null>(null);
  const [timingUpdateBusy, setTimingUpdateBusy] = useState(false);
  const previewLockTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const board = useMemo(
    () => sharedBoards.find((item) => item.viewerMembershipId === membershipId) ?? null,
    [membershipId, sharedBoards],
  );

  const speedSummary = board
    ? getCelebrationTransitionSpeedOption(board.celebrationTransitionSpeed ?? DEFAULT_CELEBRATION_TRANSITION_SPEED)
    : null;
  const previewLocked = activeTransitionId !== null || isPreviewingCelebration;
  const interactionLocked = timingUpdateBusy || isUpdatingSharedBoardCelebration || previewLocked;

  useEffect(() => {
    return () => {
      if (previewLockTimeoutRef.current) {
        clearTimeout(previewLockTimeoutRef.current);
      }
    };
  }, []);

  const beginPreviewLock = (
    transitionStyle: CelebrationTransitionStyle,
    transitionSpeed: CelebrationTransitionSpeed,
    dwellSeconds: number,
  ) => {
    if (previewLockTimeoutRef.current) {
      clearTimeout(previewLockTimeoutRef.current);
    }

    setActiveTransitionId(transitionStyle);
    previewLockTimeoutRef.current = setTimeout(() => {
      setActiveTransitionId((current) => (current === transitionStyle ? null : current));
      previewLockTimeoutRef.current = null;
    }, getCelebrationPreviewPlaybackMs(transitionSpeed, dwellSeconds) + 400);
  };

  const clearPreviewLock = () => {
    if (previewLockTimeoutRef.current) {
      clearTimeout(previewLockTimeoutRef.current);
      previewLockTimeoutRef.current = null;
    }
    setActiveTransitionId(null);
  };

  const previewBoard = async (
    targetBoard: SharedBoard,
    transitionStyle: CelebrationTransitionStyle = targetBoard.celebrationTransition,
    transitionSpeed: CelebrationTransitionSpeed = targetBoard.celebrationTransitionSpeed,
    dwellSeconds: number = targetBoard.celebrationDwellSeconds,
  ) => {
    beginPreviewLock(transitionStyle, transitionSpeed, dwellSeconds);
    try {
      await previewCelebration({
        deviceId: activeDevice?.id,
        boardDays: targetBoard.days,
        currentWeekStart: targetBoard.dateGrid?.[0]?.[0] ?? null,
        dwellSeconds,
        habitStartedOnLocal: targetBoard.habitStartedOnLocal,
        paletteCustom: targetBoard.customPalette,
        palettePreset: targetBoard.paletteId,
        // A community board has no device id (its id is a board id): send
        // none, so the payload says "preview" as for any other preview.
        sourceDeviceId: targetBoard.source === "community" ? undefined : targetBoard.id,
        transitionSpeed,
        transitionStyle,
        weeklyTarget: targetBoard.weeklyTarget,
        weekTargets: targetBoard.weekTargets,
      });
      triggerPrimaryActionSuccessHaptic();
    } catch (error) {
      triggerPrimaryActionFailureHaptic();
      showDialog(
        "Preview failed",
        error instanceof Error ? error.message : "The celebration preview could not be started.",
      );
      clearPreviewLock();
    }
  };

  const savePreferences = async (
    targetBoard: SharedBoard,
    patch: {
      dwellSeconds?: number;
      enabled?: boolean;
      transition?: CelebrationTransitionStyle;
      transitionSpeed?: CelebrationTransitionSpeed;
    },
  ) => {
    await setSharedBoardCelebrationEnabled({
      deviceId: targetBoard.id,
      dwellSeconds: patch.dwellSeconds,
      enabled: patch.enabled,
      membershipId: targetBoard.viewerMembershipId,
      transition: patch.transition,
      transitionSpeed: patch.transitionSpeed,
    });
  };

  const updateCelebrationEnabled = async (targetBoard: SharedBoard, enabled: boolean) => {
    try {
      await savePreferences(targetBoard, { enabled });
      triggerPrimaryActionSuccessHaptic();
    } catch (error) {
      triggerPrimaryActionFailureHaptic();
      showDialog(
        "Couldn't update board reveal",
        error instanceof Error ? error.message : "Try again.",
      );
    }
  };

  const updateTransition = async (targetBoard: SharedBoard, transitionStyle: CelebrationTransitionStyle) => {
    try {
      await savePreferences(targetBoard, { transition: transitionStyle });
      await previewBoard(targetBoard, transitionStyle, targetBoard.celebrationTransitionSpeed, targetBoard.celebrationDwellSeconds);
    } catch (error) {
      triggerPrimaryActionFailureHaptic();
      showDialog(
        "Couldn't save transition",
        error instanceof Error ? error.message : "Try again.",
      );
    }
  };

  const updateTiming = async (
    targetBoard: SharedBoard,
    patch: {
      dwellSeconds?: number;
      transitionSpeed?: CelebrationTransitionSpeed;
    },
  ) => {
    setTimingUpdateBusy(true);
    try {
      await savePreferences(targetBoard, patch);
      triggerPrimaryActionSuccessHaptic();
    } catch (error) {
      triggerPrimaryActionFailureHaptic();
      showDialog(
        "Couldn't save timing",
        error instanceof Error ? error.message : "Try again.",
      );
    } finally {
      setTimingUpdateBusy(false);
    }
  };

  return (
    <CommunityScreen
      board={board ? <BoardPhoto cells={buildBoardCells(board)} dimmed={!board.celebrationEnabled} palette={getMergedPalette(board.paletteId, board.customPalette)} /> : undefined}
      fallbackHref="/friends-arrange"
      title={board ? firstNameFromOwnerName(board.ownerName) : "Board reveal"}
    >
      {isLoadingViewerBoards && !board ? <LoadingCard label="Loading…" /> : null}
      {!isLoadingViewerBoards && !board ? (
        <StateCard actionLabel="Refresh" body="It may have been removed." icon="grid" onAction={() => void refreshViewerBoards()} title="This board isn’t here any more" />
      ) : null}
      {board ? (
        <>
          <SettingsGroup>
            <SettingsSwitchRow
              detail={`When ${firstNameFromOwnerName(board.ownerName)} completes a day, this board shows on yours for a moment.`}
              disabled={interactionLocked}
              onChange={(value) => void updateCelebrationEnabled(board, value)}
              title="Show on my board"
              value={board.celebrationEnabled}
            />
            <SettingsRow
              onPress={
                interactionLocked
                  ? undefined
                  : () =>
                      showMenu(
                        "Speed",
                        CELEBRATION_TRANSITION_SPEED_OPTIONS.map((option) => ({
                          label: option.label,
                          onPress: () => {
                            if (option.id !== board.celebrationTransitionSpeed) void updateTiming(board, { transitionSpeed: option.id });
                          },
                        })),
                      )
              }
              title="Speed"
              value={speedSummary?.label ?? "Balanced"}
            />
            <SettingsRow
              onPress={
                interactionLocked
                  ? undefined
                  : () =>
                      showMenu(
                        "How long it stays",
                        CELEBRATION_DWELL_OPTIONS.map((option) => ({
                          label: option.label,
                          onPress: () => {
                            if (option.seconds !== board.celebrationDwellSeconds) void updateTiming(board, { dwellSeconds: option.seconds });
                          },
                        })),
                      )
              }
              title="How long it stays"
              value={`${board.celebrationDwellSeconds ?? DEFAULT_CELEBRATION_DWELL_SECONDS}s`}
            />
          </SettingsGroup>
          <SettingsGroup footer="Choosing one plays it on your board." title="Effect">
            {CELEBRATION_TRANSITION_OPTIONS.map((option) => (
              <SettingsRow
                key={option.id}
                busy={activeTransitionId === option.id}
                onPress={interactionLocked ? undefined : () => void updateTransition(board, option.id)}
                plain
                title={option.label}
                trailing={
                  board.celebrationTransition === option.id && activeTransitionId !== option.id ? (
                    <Icon color={theme.colors.textPrimary} name="check" size={16} weight="semibold" />
                  ) : null
                }
              />
            ))}
          </SettingsGroup>
        </>
      ) : null}
    </CommunityScreen>
  );
}
