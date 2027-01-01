import * as Linking from "expo-linking";
import Ionicons from "@expo/vector-icons/Ionicons";
import { type Href, useRouter } from "expo-router";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Pressable,
  RefreshControl,
  Text,
  View,
  useWindowDimensions,
  type ViewInstance,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Press } from "@/components/ui/press";
import { checkInProblem, isLostConnection } from "@/lib/device-command-messages";
import { showProblem } from "@/lib/problem-dialog";
import { BootScreen } from "@/components/app/boot-screen";
import { BoardCase } from "@/components/board/board-case";
import { BoardLights } from "@/components/board/board-lights";
import { BoardPhoto } from "@/components/board/board-photo";
import { SMALL_BOARD_EDGE } from "@/components/board/small-boards";
import { FriendsBadge } from "@/components/cheers/friends-badge";
import { FriendsWeek } from "@/components/cheers/friends-week";
import { BOARD_PICTURE, LiveBoard } from "@/components/board/live-board";
import { useIsFocused, useNavigation } from "expo-router/react-navigation";
import { homeBackground } from "@/constants/home-background";
import { HomeDesign, type HomeDesignProps } from "./home-designs";
import { NoteText } from "./home-note";
import { Boards, createStage, HandsIn, type Stage, useOnStage, useOnStageAll } from "./home-stage";
import { homeWidePage, StatusRow } from "./studio-home";
import { HomeBoardPager, type HomePagerPageProps } from "./home-board-pager";
import { HomeArrowKeys } from "./home-arrow-keys";
import { HomeSmallBoards } from "./home-small-boards";
import { DockAction, dockHeight, dockInset } from "@/components/app/ios-dock";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/fold";
import { RecordButton } from "@/components/ui/record-button";
import { TAB_TOP } from "@/components/layout/page-bar";
import { ScreenScrollView } from "@/components/layout/screen-frame";
import type { PrimaryActionState } from "@/components/ui/primary-action-button";
import { ADDONE_BUILD_URL } from "@/constants/external-links";
import { boardPalettes } from "@/constants/palettes";
import { theme } from "@/constants/theme";
import { useArtAfterCheckIn, useArtRun, useArtScene } from "@/hooks/use-board-art";
import { isTodayDone } from "@/hooks/use-board-today";
import { useCheerRun } from "@/hooks/use-cheer-run";
import { useClaimedBoard } from "@/hooks/use-claimed-board";
import { useDeviceActions, useDevices, useDisplayedDevice } from "@/hooks/use-devices";
import { useRefreshFriendsBoards } from "@/hooks/use-friends-boards";
import { useNudgeBlink } from "@/hooks/use-nudge-blink";
import { useSoftChange } from "@/hooks/use-soft-change";
import { useOnboarding } from "@/hooks/use-onboarding";
import { buildBoardCells, getMergedPalette, getTodayHighlight, isSimpleBoard } from "@/lib/board";
import { simpleBoardStats } from "@/lib/board-stats";
import { boardAccent } from "@/lib/device-accent";
import { AccentProvider } from "@/hooks/use-accent";
import { DEVICE_HEARTBEAT_INTERVAL_MS, latestConnectionActivityAt } from "@/lib/device-connection";
import { isDevicePendingRemoval } from "@/lib/device-removal";
import { isDeviceControlReady, isDeviceRecovering, needsDeviceRecovery } from "@/lib/device-recovery";
import {
  activeDeviceIdForSettledPage,
  ADD_BOARD_PAGE_KEY,
  buildHomePages,
  dockActionDeviceId,
  type HomePage,
  homePageIndex,
  homePageMinHeight,
} from "@/lib/owned-boards";
import { useStartBoardSetup } from "@/hooks/use-start-board-setup";
import { useMoveToBoard } from "@/hooks/use-app-habit";
import { showBoardOffline } from "@/components/devices/board-offline-sheet";
import { deviceHistoryPath, deviceRecoveryPath, deviceSettingsPath } from "@/lib/device-routes";
import { isWideWebLayout, usesDock } from "@/lib/web-layout";
import { BOARD_PHOTO_HEIGHT, BOARD_PHOTO_WIDTH } from "@/lib/board-photo";
import { announce } from "@/lib/announce";
import { cannotReachBoards, hasNoConnection } from "@/lib/home-boards";
import { homeHabitNameLabel, homeMinimumGoalLabel } from "@/lib/habit-details";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { detailsOf } from "@/lib/home-words";
import { analytics } from "@/lib/observability";
import { STARTUP_MARK_COLOR, startupMarkCells } from "@/lib/startup-mark";
import { homeLook } from "@/lib/board-art/after-checkin";
import { useBoardArtStore } from "@/store/board-art-store";
import { useAppUiStore } from "@/store/app-ui-store";
import { AddOneDevice, DeviceHistoryFreshnessState } from "@/types/addone";
import { useAuth } from "@/hooks/use-auth";

/** After this long without the boards, Home says so. The logo alone looks like a freeze. */
const BOARDS_PATIENCE_MS = 8_000;
/** So long the button must have said "Undo" before a press takes a day back. */
const NO_UNDO_FOR_MS = 500;
type HomeHeaderConnectionState =
  "online" | "no-connection" | "verifying-board" | "recovering" | "needs-recovery" | "checking-connection" | "offline" | "removing";
const EMPTY_HOME_PALETTE = { ...boardPalettes[0], dayOn: STARTUP_MARK_COLOR };

// Module-level latch: flips true the first time Home rendered with real data
// (or with a confirmed "no device" shell). Lets the cold-launch path render
// BootScreen once so the boot animation flows straight into the board, while
// any later loading state still shows the standard spinner + caption.
let HAS_RENDERED_HOME_READY = false;

function headerConnectionState(
  device: AddOneDevice,
  freshnessState: DeviceHistoryFreshnessState,
  noConnection = false,
): HomeHeaderConnectionState {
  if (noConnection) {
    return "no-connection";
  }

  if (isDevicePendingRemoval(device)) {
    return "removing";
  }

  if (needsDeviceRecovery(device)) {
    return "needs-recovery";
  }

  if (isDeviceRecovering(device)) {
    return "recovering";
  }

  if (!device.isLive) {
    // A habit in the app is only out of reach when the phone is.
    return device.syncState === "syncing" ? "checking-connection" : device.inApp ? "no-connection" : "offline";
  }

  if (device.syncState === "syncing") {
    return "checking-connection";
  }

  return freshnessState === "mirror_pending" && !device.inApp ? "verifying-board" : "online";
}

/** In a browser a page beside the one on screen can't be reached with the Tab key either. */
function useReachableOnlyWhen(active: boolean) {
  const ref = useRef<ViewInstance | null>(null);
  useLayoutEffect(() => {
    if (process.env.EXPO_OS === "web" && ref.current) (ref.current as unknown as HTMLElement).inert = !active;
  }, [active]);
  return ref;
}

function Metric({ label, value, total }: { label: string; value: number; total?: number | null }) {
  const { width } = useWindowDimensions();
  return (
    <View
      accessible
      accessibilityLabel={total ? `${label}, ${value} of ${total}` : `${label}, ${value}`}
      style={{ flex: 1, alignItems: "center", gap: 4, paddingHorizontal: 3 }}
    >
      <Text
        adjustsFontSizeToFit
        numberOfLines={1}
        style={{
          color: theme.colors.textPrimary,
          fontSize: 28,
          fontWeight: "600",
          letterSpacing: -0.8,
          fontVariant: ["tabular-nums"],
        }}
      >
        {value}
        {!!total && (
          <Text style={{ fontSize: 19, fontWeight: "400", color: "#A5A7AB", letterSpacing: -0.3 }}>
            {" / " + total}
          </Text>
        )}
      </Text>
      <Text
        adjustsFontSizeToFit
        numberOfLines={1}
        // Browsers do not shrink text to fit.
        style={{ fontSize: width < 350 ? 12 : 13, letterSpacing: width < 350 ? -0.2 : 0, fontWeight: "500", color: theme.colors.textSecondary }}
      >
        {label}
      </Text>
    </View>
  );
}

/** Stays true until an answer arrives, so a new try doesn't bring the logo back. */
function useHasGivenUp({ isAnswered, isError }: { isAnswered: boolean; isError: boolean }) {
  const [hasGivenUp, setHasGivenUp] = useState(false);

  useEffect(() => {
    if (isAnswered || isError) {
      setHasGivenUp(isError);
      return;
    }

    const timer = setTimeout(() => setHasGivenUp(true), BOARDS_PATIENCE_MS);
    return () => clearTimeout(timer);
  }, [isAnswered, isError]);

  return hasGivenUp;
}

function DeviceFetchErrorScreen({ onRetry }: { onRetry: (() => Promise<unknown>) | null }) {
  const [isRetrying, setIsRetrying] = useState(false);

  async function handleRetry() {
    if (!onRetry || isRetrying) return;
    setIsRetrying(true);
    try {
      await onRetry();
    } finally {
      setIsRetrying(false);
    }
  }

  return (
    <ScreenScrollView
      bottomInset={theme.layout.tabScrollBottom}
      contentContainerStyle={{ flexGrow: 1, justifyContent: "center" }}
    >
      <View style={{ alignItems: "center", gap: 16, paddingHorizontal: 32, paddingVertical: 36 }}>
        <Text
          style={{
            color: theme.colors.textPrimary,
            fontFamily: theme.typography.title.fontFamily,
            fontSize: theme.typography.title.fontSize,
            lineHeight: theme.typography.title.lineHeight,
            textAlign: "center",
          }}
        >
          Couldn't reach AddOne
        </Text>
        <Text
          style={{
            color: theme.colors.textSecondary,
            fontFamily: theme.typography.body.fontFamily,
            fontSize: theme.typography.body.fontSize,
            lineHeight: theme.typography.body.lineHeight,
            textAlign: "center",
          }}
        >
          Check your internet connection, then try again.
        </Text>
        <Press
          accessibilityRole="button"
          accessibilityLabel="Try again"
          accessibilityState={{ disabled: !onRetry || isRetrying, busy: isRetrying }}
          disabled={!onRetry || isRetrying}
          onPress={() => void handleRetry()}
          style={{
            alignItems: "center",
            backgroundColor: theme.colors.bgElevated,
            borderRadius: 999,
            flexDirection: "row",
            gap: 10,
            opacity: !onRetry || isRetrying ? 0.6 : 1,
            paddingHorizontal: 24,
            paddingVertical: 12,
          }}
        >
          {isRetrying ? <ActivityIndicator color={theme.colors.textPrimary} size="small" /> : null}
          <Text
            style={{
              color: theme.colors.textPrimary,
              fontFamily: theme.typography.body.fontFamily,
              fontSize: theme.typography.body.fontSize,
              lineHeight: theme.typography.body.lineHeight,
            }}
          >
            {isRetrying ? "Trying…" : "Try again"}
          </Text>
        </Press>
      </View>
    </ScreenScrollView>
  );
}

export function HomeScreen({ openBoardId }: { /** Chosen on another page: a link, a widget, Your boards. */ openBoardId?: string }) {
  const router = useRouter();
  const { height, width: windowWidth } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const ownedDevices = useDevices();
  const {
    activeDevice,
    devices,
    hasLoaded,
    isAsking,
    isCutOff,
    lastAnswerAt,
    isError,
    refetch: refetchDevices,
    setActiveDevice,
    unfinishedSetup,
  } = ownedDevices;
  // Boards kept from the last time are shown while the newest ones are on their way.
  const isLoading = !hasLoaded && !isError && devices.length === 0;
  const isAnswered = hasLoaded && !isAsking;
  const hasGivenUp = useHasGivenUp({ isAnswered, isError });
  const noConnection = hasNoConnection({ hasGivenUp, hasLoaded, isCutOff, isError });
  const { isReviewerPreview, mode, signOut } = useAuth();
  const { clearLocalOnboardingSession, isLoading: isOnboardingLoading, session: onboardingSession } = useOnboarding();
  const { refreshDevices, refreshRuntimeSnapshot, toggleToday } = useDeviceActions();
  const refreshFriendsBoards = useRefreshFriendsBoards();
  const [friends, setFriends] = useState(0);
  const { view: historyView } = useDisplayedDevice(activeDevice);
  const pendingBoardEditorOpen = useAppUiStore((state) => state.pendingBoardEditorOpen);
  const clearBoardEditorOpen = useAppUiStore((state) => state.clearBoardEditorOpen);
  const lastOnboardingCompletedAt = useAppUiStore((state) => state.lastOnboardingCompletedAt);
  const [manualRefreshInFlight, setManualRefreshInFlight] = useState(false);
  const [manualRefreshPulling, setManualRefreshPulling] = useState(false);
  // The board whose stale snapshot is being refreshed, so only its page shows it (C2).
  const [staleRefreshDeviceIds, setStaleRefreshDeviceIds] = useState<Record<string, true | undefined>>({});
  // The page the user last came to rest on (a board id or the add page), and whether a swipe
  // is under way. While it is, the dock's check-in is held so a tap cannot reach the wrong board.
  const [visiblePageKey, setVisiblePageKey] = useState<string | null>(null);
  // Whose board stands still on the screen; null while one slides. A check-in counts only for that one.
  const [standingKey, setStandingKey] = useState<string | null>(null);
  const [stage] = useState(createStage);
  const hasTrackedNoDeviceViewRef = useRef(false);
  // The last stale-snapshot refresh asked for, per board, so swiping away and back does not
  // ask again for the same snapshot.
  const staleRefreshKeyByDeviceRef = useRef<Record<string, string | undefined>>({});
  const reachabilityProbeKeyRef = useRef<string | null>(null);
  const activeDeviceIdRef = useRef<string | null>(activeDevice?.id ?? null);

  // The selected board changed from outside the pager (a new board was set up, a board was
  // removed, a route opened another board): show its page.
  useEffect(() => {
    const activeDeviceId = activeDevice?.id ?? null;
    if (activeDeviceIdRef.current === activeDeviceId) {
      return;
    }

    activeDeviceIdRef.current = activeDeviceId;
    setVisiblePageKey(activeDeviceId);
  }, [activeDevice?.id]);

  // Also when it is the one selected already, and "Add a board" is on the screen.
  useEffect(() => {
    if (openBoardId && hasLoaded && devices.some((device) => device.id === openBoardId)) setVisiblePageKey(openBoardId);
  }, [devices, hasLoaded, openBoardId]);

  useEffect(() => {
    if (!pendingBoardEditorOpen || !activeDevice || !isDeviceControlReady(activeDevice)) {
      return;
    }

    clearBoardEditorOpen();
    router.push(deviceHistoryPath(activeDevice.id));
  }, [activeDevice, clearBoardEditorOpen, pendingBoardEditorOpen, router]);

  const effectiveDevice = historyView?.device ?? null;
  const headerStatusState = effectiveDevice
    ? headerConnectionState(effectiveDevice, historyView?.freshnessState ?? "fully_settled", noConnection)
    : null;
  const claimedBoard = useClaimedBoard(onboardingSession, ownedDevices, { onGone: clearLocalOnboardingSession });

  // Snapshot upkeep runs for the selected board only, as it always has: off-screen pages add no
  // requests or timers.
  // Not for a board kept from the last time either: what it says about itself may be old.
  useEffect(() => {
    if (!activeDevice || !hasLoaded) {
      return;
    }

    const deviceId = activeDevice.id;
    if (!isDeviceControlReady(activeDevice) || !activeDevice.needsSnapshotRefresh) {
      delete staleRefreshKeyByDeviceRef.current[deviceId];
      return;
    }

    const refreshKey = `${activeDevice.id}:${activeDevice.logicalToday}:${activeDevice.lastSnapshotAt ?? ""}:${activeDevice.runtimeRevision}`;
    if (staleRefreshKeyByDeviceRef.current[deviceId] === refreshKey) {
      return;
    }

    staleRefreshKeyByDeviceRef.current[deviceId] = refreshKey;
    setStaleRefreshDeviceIds((current) => ({ ...current, [deviceId]: true }));

    void refreshRuntimeSnapshot(deviceId)
      .catch((error) => {
        console.warn("Failed to refresh stale runtime snapshot on home", error);
      })
      .finally(() => {
        setStaleRefreshDeviceIds((current) => {
          const next = { ...current };
          delete next[deviceId];
          return next;
        });
      });
  }, [activeDevice, hasLoaded, refreshRuntimeSnapshot]);

  const activeStaleRefreshInFlight = !!activeDevice && !!staleRefreshDeviceIds[activeDevice.id];

  useEffect(() => {
    if (
      !activeDevice ||
      !hasLoaded ||
      !isDeviceControlReady(activeDevice) ||
      headerStatusState !== "checking-connection" ||
      manualRefreshInFlight ||
      activeStaleRefreshInFlight
    ) {
      reachabilityProbeKeyRef.current = null;
      return;
    }

    const lastActivityAt = latestConnectionActivityAt(activeDevice);
    if (!lastActivityAt || Date.now() - lastActivityAt < DEVICE_HEARTBEAT_INTERVAL_MS) {
      reachabilityProbeKeyRef.current = null;
      return;
    }

    const probeKey = `${activeDevice.id}:${activeDevice.lastSeenAt ?? ""}:${activeDevice.lastSyncAt ?? ""}:${activeDevice.lastSnapshotAt ?? ""}`;
    if (reachabilityProbeKeyRef.current === probeKey) {
      return;
    }

    reachabilityProbeKeyRef.current = probeKey;

    void refreshRuntimeSnapshot(activeDevice.id, {
      errorMessage: "The board did not answer the connection check in time.",
      timeoutMs: 6_500,
    }).catch((error) => {
      console.warn("Failed to confirm device reachability from home", error);
    });
  }, [activeDevice, activeStaleRefreshInFlight, hasLoaded, headerStatusState, manualRefreshInFlight, refreshRuntimeSnapshot]);

  // While the setup page is open, it says so itself.
  const isSetupOpen = useAppUiStore((state) => state.openSetupPages > 0);
  const setupToFinishId = isSetupOpen ? null : (unfinishedSetup?.deviceId ?? null);
  const pages = useMemo(() => buildHomePages(devices, setupToFinishId !== null), [devices, setupToFinishId]);
  // Home opens on it, also when setup was closed before its end. From there everyone goes where they
  // want. Once setup is open or done, Home is back at the selected board.
  useEffect(() => {
    if (!setupToFinishId) return;
    setVisiblePageKey(ADD_BOARD_PAGE_KEY);
    return () => setVisiblePageKey(null);
  }, [setupToFinishId]);
  const pageIndex = homePageIndex(pages, visiblePageKey, activeDevice?.id ?? null);

  async function handleManualRefresh() {
    if (manualRefreshInFlight) {
      return;
    }

    void refreshFriendsBoards();

    setManualRefreshPulling(false);
    setManualRefreshInFlight(true);
    try {
      const refreshResult = await refreshDevices({
        probeDeviceId: activeDevice?.id ?? null,
      });
      const probeDevice = refreshResult.probeDevice;

      if (probeDevice && probeDevice.accountRemovalState === "active" && probeDevice.recoveryState === "ready") {
        try {
          await refreshRuntimeSnapshot(probeDevice.id, {
            connectivityIssuePhase: "confirmed",
            errorMessage: "The board did not answer the refresh check in time.",
            timeoutMs: 6_500,
          });
        } catch (error) {
          console.warn("Failed to refresh device reachability from home", error);
        }
      }
    } finally {
      setManualRefreshInFlight(false);
    }
  }

  const isDragging = useRef(false);
  const handleRefreshPullStart = () => {
    isDragging.current = true;
  };

  const handleRefreshPullScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (manualRefreshInFlight) {
      return;
    }

    // Also a flick back up swings past the top: only a finger pulls.
    const isPullingPastTop = isDragging.current && event.nativeEvent.contentOffset.y < -10;
    setManualRefreshPulling((current) => (current === isPullingPastTop ? current : isPullingPastTop));
  };

  const handleRefreshPullEnd = () => {
    isDragging.current = false;
    if (!manualRefreshInFlight) {
      setManualRefreshPulling(false);
    }
  };

  const homeRefreshControl = (
    <RefreshControl
      colors={["transparent"]}
      onRefresh={() => {
        void handleManualRefresh();
      }}
      progressBackgroundColor="transparent"
      progressViewOffset={Math.max(insets.top - 6, 0)}
      refreshing={false}
      tintColor="transparent"
    />
  );
  const openExternalUrl = (url: string) => {
    void Linking.openURL(url).catch((error) => {
      console.warn(`Failed to open external AddOne URL: ${url}`, error);
    });
  };
  // The empty state starts setup exactly as it always has.
  const startFirstBoardSetup = () => {
    clearLocalOnboardingSession();
    router.push("/onboarding?auto=1");
  };
  // "Add a board": finishes a claimed board that is still being set up rather than clearing its
  // session (which would hide it), and refuses at the cap.
  const startBoardSetup = useStartBoardSetup({ clearLocal: clearLocalOnboardingSession });

  // Post-claim handoff flicker guard. completeOnboardingRouteHome fires
  // router.replace("/") BEFORE the local session clear lands (via
  // runAfterInteractions) and before the devices query refetches with the
  // new claim. If Home renders the no-device state in that <200ms window,
  // the user sees a flash of "Set up my board" right after they already
  // set it up. We gate on specifically the "claimed but device not yet
  // visible" window — NOT on any active session in general, because an
  // awaiting_ap/awaiting_cloud session (abandoned onboarding) should let
  // Home render its no-device CTA so the user can resume setup manually.
  // Once the list has the board, Home shows it or asks to finish its setup.
  const hasActiveOnboardingSession = claimedBoard === "load" && !effectiveDevice;

  // Belt for the handoff flicker: onboarding writes a timestamp to
  // app-ui-store the instant `completeOnboardingRouteHome` fires. For
  // the next HANDOFF_GRACE_MS the Home loader stays up even if the local
  // session was already cleared + devices query hasn't refetched yet.
  // Prevents the brief "Set up my board" flash at end-of-onboarding
  // that the user flagged in the last round.
  const isInOnboardingHandoffGrace =
    !effectiveDevice && lastOnboardingCompletedAt !== null && Date.now() - lastOnboardingCompletedAt < 2500;

  useEffect(() => {
    if (!isLoading) {
      HAS_RENDERED_HOME_READY = true;
    }
  }, [isLoading]);

  useEffect(() => {
    const isNoDeviceStateVisible =
      !isLoading &&
      !effectiveDevice &&
      !isOnboardingLoading &&
      !hasActiveOnboardingSession &&
      !isInOnboardingHandoffGrace;
    if (!isNoDeviceStateVisible) {
      hasTrackedNoDeviceViewRef.current = false;
      return;
    }

    if (hasTrackedNoDeviceViewRef.current) {
      return;
    }

    hasTrackedNoDeviceViewRef.current = true;
    analytics.trackNoDeviceStateViewed({
      entry_point: "home",
      is_reviewer_preview: isReviewerPreview,
    });
  }, [
    effectiveDevice,
    hasActiveOnboardingSession,
    isInOnboardingHandoffGrace,
    isLoading,
    isOnboardingLoading,
    isReviewerPreview,
  ]);

  if (cannotReachBoards({ hasBoard: !!effectiveDevice, hasGivenUp, isAnswered, isError })) {
    return <DeviceFetchErrorScreen onRetry={refetchDevices} />;
  }

  if (
    isLoading ||
    (!effectiveDevice && (isOnboardingLoading || hasActiveOnboardingSession || isInOnboardingHandoffGrace))
  ) {
    // Cold-launch path: drop the spinner in favor of the BootScreen's lit mark
    // so the cold-launch animation flows straight into the board. For any
    // subsequent loading state (query invalidation, navigation back into Home
    // after GC, etc.) keep the original spinner so the user gets clear "we're
    // working" feedback rather than a static mark that looks like a freeze.
    if (!HAS_RENDERED_HOME_READY) {
      return <BootScreen />;
    }
    return (
      <ScreenScrollView
        pullsShort
        bottomInset={theme.layout.tabScrollBottom}
        contentContainerStyle={{ flexGrow: 1, justifyContent: "center" }}
        onScroll={handleRefreshPullScroll}
        onScrollBeginDrag={handleRefreshPullStart}
        onScrollEndDrag={handleRefreshPullEnd}
        refreshControl={homeRefreshControl}
        scrollEventThrottle={16}
      >
        <View style={{ alignItems: "center", gap: 14, paddingVertical: 36 }}>
          <ActivityIndicator color={theme.colors.textPrimary} />
          <Text
            style={{
              color: theme.colors.textSecondary,
              fontFamily: theme.typography.body.fontFamily,
              fontSize: theme.typography.body.fontSize,
              lineHeight: theme.typography.body.lineHeight,
            }}
          >
            {effectiveDevice ? "Loading your board…" : "Checking your AddOne…"}
          </Text>
        </View>
      </ScreenScrollView>
    );
  }

  if (!effectiveDevice || !headerStatusState || pages.length === 0) {
    const emptyHomeBottomInset =
      usesDock(windowWidth)
        ? dockHeight + dockInset(insets.bottom) + 16
        : Math.max(insets.bottom + 20, theme.layout.scrollBottom);
    return (
      <ScreenScrollView
        pullsShort
        bottomInset={emptyHomeBottomInset}
        contentContainerStyle={{ flexGrow: 1 }}
        contentMaxWidth={theme.layout.narrowContentWidth}
        onScroll={handleRefreshPullScroll}
        onScrollBeginDrag={handleRefreshPullStart}
        onScrollEndDrag={handleRefreshPullEnd}
        refreshControl={homeRefreshControl}
        scrollEventThrottle={16}
      >
        <View style={{ minHeight: height - insets.top - emptyHomeBottomInset - theme.layout.scrollTop, justifyContent: "center", gap: 34, paddingVertical: 16 }}>
          <BoardPhoto cells={startupMarkCells} palette={EMPTY_HOME_PALETTE} reflection />
          <View style={{ gap: 10 }}>
            <Text accessibilityRole="header" style={{ color: theme.colors.textPrimary, fontSize: 34, lineHeight: 40, fontWeight: "600", letterSpacing: -1.2 }}>
              {unfinishedSetup ? "Finish your setup" : "Start your habit"}
            </Text>
            <Text style={{ color: theme.colors.textSecondary, fontSize: 17, lineHeight: 25, letterSpacing: -0.2 }}>
              {unfinishedSetup
                ? "The board is in your account. Choose its habit to start using it."
                : "AddOne is a board of lights you build yourself. No board yet? Start in the app, and your days move onto it later."}
            </Text>
          </View>
          <View style={{ gap: 12 }}>
            {unfinishedSetup ? (
              <Button label="Finish setup" onPress={() => void startBoardSetup()} />
            ) : (
              <>
                <Button label="Start in the app" onPress={() => router.push("/start-habit" as Href)} />
                <Button label="Set up my board" onPress={startFirstBoardSetup} tone="secondary" />
              </>
            )}
            <Button
              label="See how to build one"
              onPress={() => {
                analytics.trackLearnMoreCtaTapped({ destination_url: ADDONE_BUILD_URL, entry_point: "home_no_device" });
                openExternalUrl(ADDONE_BUILD_URL);
              }}
              tone="secondary"
            />
          </View>
          {mode === "cloud" ? (
            <Text style={{ color: theme.colors.textTertiary, fontSize: 14, lineHeight: 20 }}>
              Board missing? It is in the account it was set up with. Sign out in Profile, then use that email.
            </Text>
          ) : null}
        </View>
      </ScreenScrollView>
    );
  }

  const hasDock = usesDock(windowWidth);
  const wide = isWideWebLayout(windowWidth);
  const spaceAboveTabs = wide ? 0 : hasDock ? dockHeight + dockInset(insets.bottom) : Math.max(insets.bottom, 84);
  const pageMinHeight = homePageMinHeight({
    windowHeight: height,
    topInset: insets.top,
    spaceAboveTabs,
    reviewerPreview: isReviewerPreview,
  });
  const activeShowsPullRefresh = manualRefreshPulling || manualRefreshInFlight;

  const dockDeviceId = dockActionDeviceId(pages[pageIndex]);
  // On "Add a board" what is there of the board before stays, out of sight.
  const boardPage = pages[pageIndex]?.kind === "board" ? pages[pageIndex] : (pages.find((page) => page.kind === "board" && page.deviceId === activeDevice?.id) ?? pages.find((page) => page.kind === "board"));
  const goToPage = (index: number) => {
    const page = pages[index];
    if (!page) {
      return;
    }

    setVisiblePageKey(page.key);
    const nextActiveDeviceId = activeDeviceIdForSettledPage(page, activeDevice?.id ?? null);
    if (nextActiveDeviceId && nextActiveDeviceId !== activeDevice?.id) {
      activeDeviceIdRef.current = nextActiveDeviceId;
      setActiveDevice(nextActiveDeviceId);
    }
  };
  const isPaging = standingKey !== pages[pageIndex]?.key;
  // One page that stays, except in an app without the dock, where each board has a page of its own.
  const hasStage = hasDock || wide;
  const smallBoards =
    pages.length > 1 ? <HomeSmallBoards active devices={devices} index={pageIndex} inset={wide ? SMALL_BOARD_EDGE : homeSide(windowWidth, hasDock)} onGo={goToPage} pages={pages} /> : null;
  const finishesSetup = pages.some((page) => page.kind === "add" && page.finishes === true);
  const addsBoard = {
    detail: finishesSetup ? "The board is in your account. Finish its setup to start using it." : "Each board keeps its own habit.",
    label: finishesSetup ? "Finish setup" : "Set up a board",
    name: finishesSetup ? "Finish your setup" : "Add a board",
    onPress: () => void startBoardSetup(),
  };
  const renderHomePage = ({ active, near, page }: HomePagerPageProps) => {
    if (page.kind === "add") return active && !hasStage ? <HomeAddBoardPage {...addsBoard} minHeight={pageMinHeight} smallBoards={smallBoards} /> : null;
    const device = devices.find((candidate) => candidate.id === page.deviceId);
    return device ? (
      // Pages are drawn before they are selected: each has its own board's color, also while it slides in.
      <AccentProvider color={boardAccent(device)}>
        <HomeBoardPage
          accent={boardAccent(device)}
          active={active}
          device={device}
          hasDock={hasDock}
          isPaging={isPaging}
          minHeight={pageMinHeight}
          near={near}
          lastAnswerAt={lastAnswerAt}
          noConnection={noConnection}
          ownsDock={dockDeviceId === device.id}
          leavesDock={dockDeviceId === null && page === boardPage}
          pullRefreshing={active && activeShowsPullRefresh}
          pageKey={page.key}
          smallBoards={smallBoards}
          stage={stage}
          staleRefreshInFlight={!!staleRefreshDeviceIds[device.id]}
          toggleToday={toggleToday}
        />
      </AccentProvider>
    ) : null;
  };

  return (
    <ScreenScrollView
      fadesInto={hasDock || wide ? homeBackground : undefined}
      pullsShort
      refreshControl={homeRefreshControl}
      onScroll={handleRefreshPullScroll}
      onScrollBeginDrag={handleRefreshPullStart}
      onScrollEndDrag={handleRefreshPullEnd}
      scrollEventThrottle={16}
      contentMaxWidth={wide ? 1720 : 520}
      backgroundLayer={hasDock || wide ? <View style={{ flex: 1, backgroundColor: homeBackground }} /> : undefined}
      safeAreaEdges={hasDock ? ["top", "left", "right"] : undefined}
      contentInsetAdjustmentBehavior={hasDock ? "never" : "automatic"}
      contentContainerStyle={{
        paddingTop: TAB_TOP,
        paddingHorizontal: 0,
        paddingBottom: hasDock ? spaceAboveTabs + 20 : 12,
      }}
    >
      <HomeBoardPager index={pageIndex} onSettle={goToPage} onStand={setStandingKey} pages={pages} renderPage={renderHomePage}>
        {hasStage ? (
          <HomeOnStage
            addsBoard={addsBoard}
            isAdding={pages[pageIndex]?.kind === "add"}
            friends={friends}
            minHeight={pageMinHeight}
            page={boardPage?.key ?? ""}
            pages={pages}
            smallBoards={smallBoards}
            stage={stage}
          />
        ) : null}
      </HomeBoardPager>
      {/* It begins where my own page ends, and nothing of mine moves when it arrives. */}
      <View style={wide ? { width: homeWidePage(windowWidth, pageMinHeight, pages.length > 1), alignSelf: "center", paddingBottom: 40 } : { paddingHorizontal: homeSide(windowWidth, hasDock) }}>
        <FriendsWeek covered={spaceAboveTabs} onHeight={setFriends} />
      </View>
      <HomeArrowKeys index={pageIndex} onGo={goToPage} pageCount={pages.length} />
      {isReviewerPreview && (
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push("/review-preview")}
          style={{ minHeight: 44, justifyContent: "center", alignItems: "center" }}
        >
          <Text
            style={{ fontSize: 13, color: theme.colors.textSecondary }}
          >
            Sample board, nothing is saved · Leave
          </Text>
        </Pressable>
      )}
    </ScreenScrollView>
  );
}

// One home page per board, without a picture of its own: home-stage.tsx shows the selected one. Everything that is per board lives here, keyed by the board's id:
// the check-in lock, the in-flight flag and the error note. A page acts only
// on its own board, and only the page on screen owns the dock's check-in.
function HomeBoardPage({
  accent,
  active,
  device: listedDevice,
  hasDock,
  isPaging,
  minHeight,
  near,
  lastAnswerAt,
  leavesDock,
  noConnection,
  ownsDock,
  pageKey,
  pullRefreshing,
  smallBoards,
  stage,
  staleRefreshInFlight,
  toggleToday,
}: {
  accent: string;
  active: boolean;
  device: AddOneDevice;
  hasDock: boolean;
  isPaging: boolean;
  minHeight: number;
  near: boolean;
  /** When AddOne last answered with the boards. */
  lastAnswerAt: number;
  noConnection: boolean;
  /** "Add a board" is selected: its check-in button gives way, nobody can press it. */
  leavesDock: boolean;
  /** This page's board owns the dock's check-in (it is the board page on screen). */
  ownsDock: boolean;
  pageKey: string;
  pullRefreshing: boolean;
  /** All my boards below this one, from two boards on. */
  smallBoards: ReactNode;
  stage: Stage;
  staleRefreshInFlight: boolean;
  toggleToday: (deviceId: string) => Promise<void>;
}) {
  const pageRef = useReachableOnlyWhen(active);
  const homeNavigation = useNavigation();
  const { isStillSignedIn, user } = useAuth();
  const isFocused = useIsFocused();
  const router = useRouter();
  const { width, height } = useWindowDimensions();
  const { todayTogglePhase: activeTodayTogglePhase, view: historyView } = useDisplayedDevice(listedDevice);
  const todayActionLockRef = useRef(false);
  // Whether this page is on screen now (not at the tap): a result that lands after a swipe away
  // is reported by name, so it is never a stray haptic on another board's page.
  const activeRef = useRef(active);
  activeRef.current = active;
  const [todayActionInFlight, setTodayActionInFlight] = useState(false);
  const [todayToggleError, setTodayToggleError] = useState<string | null>(null);
  // Set for a check-in that failed without a connection. The next answer shows whether it was saved.
  const lostConnectionAtRef = useRef<number | null>(null);
  useEffect(() => {
    if (lostConnectionAtRef.current !== null && lastAnswerAt > lostConnectionAtRef.current) {
      lostConnectionAtRef.current = null;
      setTodayToggleError(null);
    }
  }, [lastAnswerAt]);

  // As before, an error note does not follow the user to another board and back.
  useEffect(() => {
    if (!active) {
      setTodayToggleError(null);
    }
  }, [active]);

  useEffect(() => {
    if (activeTodayTogglePhase === "confirmed") {
      setTodayToggleError(null);
    }
  }, [activeTodayTogglePhase]);

  const device = historyView?.device ?? listedDevice;
  const headerStatusState = headerConnectionState(device, historyView?.freshnessState ?? "fully_settled", noConnection);
  const palette = useMemo(() => getMergedPalette(device.paletteId, device.customPalette), [device]);
  const cells = useMemo(() => buildBoardCells(device), [device]);
  // The board's animation and art after a check-in, played here beside it.
  useArtAfterCheckIn(device, cells);
  const run = useBoardArtStore((state) => state.runs[device.id]);
  const scene = useArtScene(device);
  const art = useArtRun(useMemo(() => (run ? homeLook(run) : null), [run]), scene);
  // New cheers, once; a check-in's animation goes first.
  const cheerDraw = useCheerRun(device, cells, active && isFocused && !isPaging && !art);
  const nudgeDraw = useNudgeBlink(device, cells, active && isFocused && !isPaging && !art && !cheerDraw);
  const lights = useSoftChange({
    // A check-in is on the board the moment it is made.
    atOnce: art?.phase === "animation" || art?.phase === "look",
    days: scene.habit,
    daysLight: art?.daysLight,
    draw: art?.draw ?? cheerDraw ?? nudgeDraw,
    // Back to the days before the time: a press ended it.
    quick: !art && !cheerDraw && !nudgeDraw,
    source: art ? `art ${art.run.startedAt}` : cheerDraw ? "cheer" : nudgeDraw ? "nudge" : null,
  });
  const drawn = lights?.draw ?? null;
  const simple = isSimpleBoard(device);
  const simpleStats = useMemo(() => (simple ? simpleBoardStats(device) : null), [device, simple]);
  const boardToday = useMemo(() => {
    const cell = getTodayHighlight(device);
    return { weekIndex: cell.col, dayIndex: cell.row };
  }, [device]);

  const currentWeekCompleted = historyView?.currentWeekCompleted ?? 0;
  const currentWeekTarget = historyView?.currentWeekTarget ?? device.weeklyTarget;
  const habitWeeksTotal = historyView?.habitWeeksTotal ?? null;
  const isTodayApplying =
    todayActionInFlight || activeTodayTogglePhase === "applying" || activeTodayTogglePhase === "awaiting_confirmation";
  const hasActiveTodayToggleSession = activeTodayTogglePhase !== null;
  const isTodayToggleLocked = staleRefreshInFlight || todayActionInFlight || hasActiveTodayToggleSession;
  const canCheckIn = isDeviceControlReady(device) && !noConnection;
  const doneToday = isTodayDone(device, canCheckIn);
  // A day that is done looks done, also while it can't be changed.
  const todayState: PrimaryActionState = isTodayApplying
    ? "applying"
    : doneToday
      ? "done"
      : canCheckIn && !staleRefreshInFlight
        ? "notDone"
        : "disabled";
  // Since when the button here says "Undo": a finger on its way to "Check in" on this board or the one before takes nothing back.
  const undoShownAt = useRef<number | null>(null);
  if (!active || isPaging || todayState !== "done") undoShownAt.current = null;
  else undoShownAt.current ??= Date.now();
  const isCheckInLocked = isTodayToggleLocked || !canCheckIn;
  // A board that is away explains itself behind its "Offline" label. Only a board that was reset needs a step on the page.
  const offline = headerStatusState === "offline";
  const recovery = ["needs-recovery", "recovering"].includes(headerStatusState);
  const moveToBoard = useMoveToBoard();
  const openStatus =
    device.inApp && headerStatusState === "online"
      ? moveToBoard
      : offline
        ? () => showBoardOffline(() => router.push(deviceRecoveryPath(device.id)))
        : undefined;
  const note =
    todayToggleError ||
    (activeTodayTogglePhase === "awaiting_confirmation"
      ? device.inApp
        ? "Saving your check-in."
        : "Waiting for your board to confirm."
      : headerStatusState === "removing"
        ? "Waiting for the board to confirm removal."
        : headerStatusState === "recovering"
          ? "Restoring your board. Controls will return after it syncs."
          : headerStatusState === "no-connection"
            ? "Can't reach AddOne. Showing your last days."
            : recovery
              ? "Showing your last synced history."
              : null);
  const showInlineRefreshStatus =
    (pullRefreshing || staleRefreshInFlight) &&
    headerStatusState !== "offline" &&
    headerStatusState !== "no-connection" &&
    headerStatusState !== "needs-recovery" &&
    headerStatusState !== "recovering" &&
    headerStatusState !== "removing";
  const headerContextMessage = homeMinimumGoalLabel(device.dailyMinimum);
  const handlePrimaryActionPress = () => {
    if (todayActionLockRef.current || isCheckInLocked) {
      return;
    }

    todayActionLockRef.current = true;
    setTodayActionInFlight(true);
    setTodayToggleError(null);

    // The id of this page's board, fixed at the tap: a swipe during the round trip cannot move it.
    const deviceId = device.id;
    const userId = user?.id ?? null;
    const habitName = homeHabitNameLabel(device.name);
    const wasDone = todayState === "done";
    void toggleToday(deviceId)
      .then(() => {
        if (activeRef.current) {
          triggerPrimaryActionSuccessHaptic();
          // On every page the button in the dock shows it.
          announce(wasDone ? "Check-in undone" : "Checked in");
        }
      })
      .catch((error) => {
        // TanStack Query's CancelledError fires when a query is cancelled
        // mid-flight by a new invalidate/refetch (e.g. realtime event
        // arrives while the toggle is resolving). It is NOT a user-facing
        // failure — the subsequent refetch succeeds. Previously leaked
        // into the board note as the literal string "CancelledError".
        const errorName = error instanceof Error ? error.name : "";
        const errorMessage = error instanceof Error ? error.message : String(error);
        const isCancelled =
          errorName === "CancelledError" ||
          (typeof errorMessage === "string" && errorMessage.includes("CancelledError"));
        if (isCancelled) {
          console.warn("[home] toggleToday cancelled by queryClient; ignoring (refetch will heal)");
          return;
        }
        // Signed out meanwhile: the sign-in page is no place for it, and the next person has nothing to do with it.
        if (!isStillSignedIn(userId)) return;

        const message = checkInProblem(error, { isUndo: wasDone });
        // The haptic only while this board is on screen; with another tab or another board on
        // screen, an alert names the board this was about.
        if (activeRef.current) {
          triggerPrimaryActionFailureHaptic();
        }
        lostConnectionAtRef.current = isLostConnection(error) ? Date.now() : null;
        setTodayToggleError(message);
        if (!homeNavigation.isFocused() || !activeRef.current) showProblem("Couldn’t update "+habitName,message,error);
        else announce(message);
        console.warn("Failed to toggle today from app", error);
      })
      .finally(() => {
        todayActionLockRef.current = false;
        setTodayActionInFlight(false);
      });
  };

  // Pressed while the board that was tapped still slides in: done once it stands there. A swipe by hand
  // that ends on another board takes the button away from this one, and the press with it.
  const waitingPress = useRef<PrimaryActionState | null>(null);
  const press = () => {
    // The button of the board before, in the moment until this one's takes its place.
    if (!activeRef.current) return;
    // Never an undo: the button may still have said "Check in", for the board before, when the finger came down.
    if (isPaging) waitingPress.current = todayState === "notDone" ? todayState : null;
    else if (todayState !== "done" || Date.now() - (undoShownAt.current ?? Date.now()) > NO_UNDO_FOR_MS) handlePrimaryActionPress();
  };
  useEffect(() => {
    if (isPaging) return;
    const pressed = waitingPress.current;
    waitingPress.current = null;
    if (pressed === todayState && active && ownsDock) handlePrimaryActionPress();
    // Only when the slide ends: what the button said then is what counts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPaging]);

  const contentWidth = Math.min(width, 520);
  const side = homeSide(width, false);
  const compact = height < 770;
  // The smallest phones: trim the empty space around the board so the check-in stays in view.
  const tiny = width < 350 && height < 600;
  const wide = isWideWebLayout(width);
  const metricDivider = <View style={{ width: 1, backgroundColor: "#313235", height: 34 }} />;
  const status = showInlineRefreshStatus
    ? "Refreshing"
    : {
        online: device.inApp ? "In the app" : "Connected",
        offline: "Offline",
        "no-connection": "No connection",
        removing: "Removing",
        recovering: "Restoring",
        "needs-recovery": "Recovery",
        "checking-connection": "Connecting",
        "verifying-board": "Verifying",
      }[headerStatusState];
  const openHistory = () => router.push(deviceHistoryPath(device.id));
  const date = new Date(device.logicalToday + "T12:00:00Z").toLocaleDateString("en-US", {
    timeZone: "UTC",
    weekday: "long",
    // "Wednesday, December 23" does not fit beside History on the smallest phones.
    month: !hasDock && width < 350 ? "short" : "long",
    day: "numeric",
  });
  // Off-screen pages two or more away keep their place without a live board view.
  // A computer shows the board alone, on Home's own stage.
  const board = wide ? (
    near ? drawn ? <BoardLights changing={lights?.changing} draw={drawn} moving={active} /> : <BoardPhoto cells={cells} palette={palette} /> : <View style={{ width: "100%", aspectRatio: BOARD_PHOTO_WIDTH / BOARD_PHOTO_HEIGHT }} />
  ) : near ? (
    <LiveBoard key={device.id} active={active} art={drawn} cells={cells} changing={lights?.changing} daysLight={lights?.daysLight} palette={palette} simple={simple} slides={!!smallBoards} today={boardToday} />
  ) : (
    <View style={{ width: "100%", aspectRatio: 4 / 3 }} />
  );

  const pageHeader = (
    <View style={{ zIndex: 1, paddingHorizontal: side, flexDirection: "row", alignItems: "center", gap: 12 }}>
      <Image
        source={require("../../assets/branding/logos/ao_white_h.png")}
        resizeMode="contain"
        style={{ width: Math.min(112, contentWidth * 0.27), height: 28 }}
      />
      <View style={{ flex: 1 }} />
      <StatusRow data={{ onSettings: () => router.push(deviceSettingsPath(device.id)), onStatus: openStatus, refreshing: showInlineRefreshStatus, status, statusWarns: offline }} />
    </View>
  );
  const details = (
    <>
      <View style={{ paddingHorizontal: side, gap: 5 }}>
        <FriendsBadge active={active && isFocused} boardId={device.boardId ?? null} isDone={doneToday} />
        <Text
          accessibilityRole="header"
          numberOfLines={process.env.EXPO_OS === "web" ? 3 : 2}
          adjustsFontSizeToFit
          minimumFontScale={0.75}
          style={{
            color: theme.colors.textPrimary,
            // Browsers do not shrink text to fit, so the longest names start smaller.
            fontSize: process.env.EXPO_OS === "web" && device.name.length > 35 ? (tiny ? 26 : 30) : compact ? 34 : 38,
            letterSpacing: -1.15,
            fontWeight: "600",
          }}
        >
          {homeHabitNameLabel(device.name)}
        </Text>
        {!!headerContextMessage && (
          <Text style={{ fontSize: 17, lineHeight: 23, color: theme.colors.textSecondary }}>
            {headerContextMessage}
          </Text>
        )}
      </View>
      <Press
        onPress={openHistory}
        accessibilityRole="button"
        feedback="sink"
        style={{
          marginHorizontal: side,
          marginVertical: tiny ? 10 : compact ? 14 : 22,
          borderRadius: 24,
          borderCurve: "continuous",
          backgroundColor: "#18191C",
          borderWidth: 1,
          borderColor: "#25272A",
        }}
      >
        <View
          style={{
            marginHorizontal: 18,
            minHeight: compact ? 44 : 50,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            borderBottomWidth: 1,
            borderBottomColor: "#2C2D30",
            gap: 8,
          }}
        >
          <Text style={{ color: theme.colors.textPrimary, fontSize: 15, fontWeight: "500", flexShrink: 1 }}>
            {date}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
            <Text style={{ fontSize: 15, fontWeight: "500", color: theme.colors.textSecondary }}>History</Text>
            <Ionicons name="chevron-forward" color={theme.colors.textTertiary} size={15} />
          </View>
        </View>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            paddingVertical: compact ? 12 : 18,
            paddingHorizontal: 4,
          }}
        >
          {simpleStats ? (
            <>
              <Metric label="Streak" value={simpleStats.streak} />
              {metricDivider}
              <Metric label="Days logged" value={simpleStats.daysLogged} />
              {metricDivider}
              <Metric label="Last 30 days" value={simpleStats.last30} total={30} />
            </>
          ) : (
            <>
              <Metric label="This week" value={currentWeekCompleted} total={currentWeekTarget} />
              {metricDivider}
              <Metric
                label="Weeks at goal"
                value={historyView?.successfulWeeksTotal ?? device.successfulWeeksTotal}
                total={habitWeeksTotal}
              />
              {metricDivider}
              <Metric label="Days logged" value={historyView?.recordedDaysTotal ?? device.recordedDaysTotal} />
            </>
          )}
        </View>
      </Press>

      <View style={{ paddingHorizontal: side, gap: 12 }}>
        <Fold calm gap={12}>{note ? <NoteText note={{ isError: !!todayToggleError, text: note }} /> : null}</Fold>
        {recovery ? (
          <Button
            label={headerStatusState === "recovering" ? "View recovery" : "Reconnect board"}
            tone="secondary"
            onPress={() => router.push(deviceRecoveryPath(device.id))}
          />
        ) : (
          <RecordButton
            state={todayState}
            locked={isCheckInLocked}
            reached={!simple && currentWeekCompleted >= currentWeekTarget}
            onPress={handlePrimaryActionPress}
          />
        )}
      </View>
    </>
  );

  const home: HomeDesignProps = {
    boardId: device.id,
    action: wide ? (
      <RecordButton
        state={todayState}
        locked={isCheckInLocked}
        reached={!simple && currentWeekCompleted >= currentWeekTarget}
        onPress={press}
      />
    ) : undefined,
    board: <BoardCase device={device}>{board}</BoardCase>,
    boards: smallBoards,
    cheersBadge: <FriendsBadge active={active && isFocused} boardId={device.boardId ?? null} isDone={doneToday} />,
    count: currentWeekCompleted,
    date,
    days: historyView?.recordedDaysTotal ?? device.recordedDaysTotal,
    error: !!todayToggleError,
    isDone: doneToday,
    minHeight,
    name: homeHabitNameLabel(device.name),
    note,
    onHistory: openHistory,
    onRecovery: () => router.push(deviceRecoveryPath(device.id)),
    onSettings: () => router.push(deviceSettingsPath(device.id)),
    onStatus: openStatus,
    recovery,
    refreshing: showInlineRefreshStatus,
    simple: simpleStats,
    state: todayState,
    status,
    statusWarns: offline,
    subtitle: headerContextMessage ?? "",
    successful: historyView?.successfulWeeksTotal ?? device.successfulWeeksTotal,
    target: currentWeekTarget,
    trend: Array.from(
      { length: 16 },
      (_, i) =>
        cells
          .slice(0, simple ? 8 : 7)
          .filter((row) => row[(simple ? 0 : device.today.weekIndex) + 15 - i] === "done").length,
    ),
    weeks: habitWeeksTotal,
  };

  return (
    <View ref={pageRef} accessibilityElementsHidden={!active} importantForAccessibility={active ? "auto" : "no-hide-descendants"}>
      {hasDock && (ownsDock || leavesDock) && (
        <DockAction
          isAway={leavesDock}
          habit={homeHabitNameLabel(device.name)}
          doneToday={doneToday}
          state={!canCheckIn && !(isTodayApplying && !recovery && !offline) ? "disabled" : todayState}
          locked={isCheckInLocked}
          onPress={press}
        />
      )}
      {hasDock || wide ? (
        <HandsIn page={pageKey} shows={{ accent, home }} stage={stage} />
      ) : active ? (
        <View style={{ minHeight, justifyContent: "space-between" }}>
          <View>
            {pageHeader}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open history"
              onPress={openHistory}
              style={{ marginTop: tiny ? -46 : compact ? -32 : -14, marginBottom: tiny ? -44 : compact ? -30 : -12 }}
            >
              {board}
            </Pressable>
            {smallBoards}
          </View>
          {details}
        </View>
      ) : null}
    </View>
  );
}

/** From the edge of a phone's page to its texts. */
function homeSide(width: number, hasDock: boolean) {
  return Math.round(Math.min(width, 520) * (hasDock ? 0.062 : 0.06));
}

/** What is seen of Home: the selected board's page on the stage, or "Add a board" in its place. */
function HomeOnStage({ addsBoard, friends, isAdding, minHeight, page, pages, smallBoards, stage }: {
  addsBoard: { detail: string; label: string; name: string; onPress: () => void };
  /** About how high "Friends this week" is. */
  friends: number;
  /** "Add a board" is selected. */
  isAdding: boolean;
  minHeight: number;
  /** The key of the page whose board is selected. */
  page: string;
  pages: HomePage[];
  smallBoards: ReactNode;
  stage: Stage;
}) {
  const shown = useOnStage(stage, page);
  const add = isAdding ? addsBoard : undefined;
  const hasAdd = pages.some(({ kind }) => kind === "add");
  const words = useOnStageAll(stage, pages.map(({ key }) => key), (all) => JSON.stringify(all.map(({ home }) => ({ details: detailsOf(home), name: home.name }))));
  const { width } = useWindowDimensions();
  const wide = isWideWebLayout(width);
  const addBoard = (
    <View style={wide ? null : BOARD_PICTURE}>
      <BoardPhoto cells={startupMarkCells} palette={EMPTY_HOME_PALETTE} reflection={!wide} />
    </View>
  );
  if (!shown) return add ? <HomeAddBoardPage {...add} minHeight={minHeight} smallBoards={smallBoards} /> : <View style={{ minHeight }} />;
  const instead = add && { add, error: false, minHeight, name: add.name, note: null, recovery: false, state: "disabled" as const, subtitle: add.detail };
  return (
    <AccentProvider color={shown.accent}>
      <HomeDesign {...shown.home} {...instead} friends={friends} words={[...JSON.parse(words), ...(hasAdd ? [{ details: [addsBoard.detail], name: addsBoard.name }] : [])]} board={<Boards addBoard={addBoard} air={wide ? 80 : 0} pages={pages} stage={stage} />} boards={smallBoards} />
    </AccentProvider>
  );
}

// Behind the last small board while there are two or more boards and fewer than MAX_OWNED_BOARDS, and alone while only a
// setup is to be finished. Its button lives in the page only: the dock shows no action here (dockActionDeviceId), so no
// tab ever shows an add action. On the web build /onboarding is the USB setup notice.
function HomeAddBoardPage({ detail, label, minHeight, name, onPress, smallBoards }: { detail: string; label: string; minHeight: number; name: string; onPress: () => void; smallBoards: ReactNode }) {
  const { width } = useWindowDimensions();
  const side = homeSide(width, usesDock(width));
  return (
    <View style={{ minHeight, width: "100%", maxWidth: 520, alignSelf: "center", justifyContent: "center", paddingHorizontal: side, gap: 28 }}>
      <View style={{ gap: 16 }}>
        <BoardPhoto cells={startupMarkCells} palette={EMPTY_HOME_PALETTE} reflection={!smallBoards} />
        {smallBoards ? <View style={{ marginHorizontal: -side }}>{smallBoards}</View> : null}
      </View>
      <View style={{ gap: 6 }}>
        <Text accessibilityRole="header" style={{ color: theme.colors.textPrimary, fontSize: 34, letterSpacing: -1.1, fontWeight: "600" }}>
          {name}
        </Text>
        <Text style={{ color: theme.colors.textSecondary, fontSize: 17, lineHeight: 23 }}>{detail}</Text>
      </View>
      <Button label={label} onPress={onPress} />
    </View>
  );
}
