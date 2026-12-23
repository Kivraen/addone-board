import * as Linking from "expo-linking";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Alert,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Pressable,
  RefreshControl,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { BootScreen } from "@/components/app/boot-screen";
import { LiveBoard } from "@/components/board/live-board";
import { useNavigation } from "@react-navigation/native";
import { Alert as DockAlert } from "react-native";
import { HomeDesign, homeBackground } from "./home-designs";
import { HomeBoardPager, type HomePagerPageProps } from "./home-board-pager";
import { HOME_PAGER_NAV_HEIGHT, HomePagerNav } from "./home-pager-nav";
import { DockFeedback, DockAction, dockHeight, dockInset } from "@/components/app/ios-dock";
import { RecordButton } from "@/components/ui/record-button";
import { ScreenScrollView } from "@/components/layout/screen-frame";
import type { PrimaryActionState } from "@/components/ui/primary-action-button";
import { ADDONE_LEARN_MORE_URL } from "@/constants/external-links";
import { theme } from "@/constants/theme";
import { useDeviceActions, useDevices, useDisplayedDevice } from "@/hooks/use-devices";
import { useOnboarding } from "@/hooks/use-onboarding";
import { buildBoardCells, getMergedPalette, getTodayHighlight, isSimpleBoard } from "@/lib/board";
import { simpleBoardStats } from "@/lib/board-stats";
import { withAlpha } from "@/lib/color";
import { DEVICE_HEARTBEAT_INTERVAL_MS, latestConnectionActivityAt } from "@/lib/device-connection";
import { isDevicePendingRemoval } from "@/lib/device-removal";
import { isDeviceControlReady, isDeviceRecovering, needsDeviceRecovery } from "@/lib/device-recovery";
import {
  activeDeviceIdForSettledPage,
  buildHomePages,
  dockActionDeviceId,
  homeDesignMinHeight,
  homePageIndex,
  homePageMinHeight,
  showsHomePageDots,
} from "@/lib/owned-boards";
import { useStartBoardSetup } from "@/hooks/use-start-board-setup";
import { deviceHistoryPath, deviceRecoveryPath, deviceSettingsPath } from "@/lib/device-routes";
import { isWideWebLayout } from "@/lib/web-layout";
import { homeHabitNameLabel, homeMinimumGoalLabel } from "@/lib/habit-details";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { analytics } from "@/lib/observability";
import { useAppUiStore } from "@/store/app-ui-store";
import { AddOneDevice, DeviceHistoryFreshnessState } from "@/types/addone";
import { useAuth } from "@/hooks/use-auth";

const CLAIMED_SESSION_DEVICE_GRACE_MS = 15_000;
type HomeHeaderConnectionState =
  "online" | "verifying-board" | "recovering" | "needs-recovery" | "checking-connection" | "offline" | "removing";
type CompanionButtonTone = "primary" | "secondary" | "tertiary";
const BOTTOM_GRID_BACKGROUND = require("../../assets/branding/no-device-dots2-v2.jpg");

// Module-level latch: flips true the first time Home rendered with real data
// (or with a confirmed "no device" shell). Lets the cold-launch path render
// BootScreen once so the boot animation flows straight into the board, while
// any later loading state still shows the standard spinner + caption.
let HAS_RENDERED_HOME_READY = false;

function CompanionActionButton({
  label,
  onPress,
  tone,
  leadingIcon,
  accessibilityLabel,
  accessibilityHint,
}: {
  label: string;
  onPress: () => void;
  tone: CompanionButtonTone;
  leadingIcon?: keyof typeof Ionicons.glyphMap;
  accessibilityLabel?: string;
  accessibilityHint?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      onPress={onPress}
      style={({ pressed }) => ({
        alignItems: "center",
        borderRadius: tone === "primary" ? theme.radius.hero : theme.radius.sheet,
        borderWidth: tone === "tertiary" ? 0 : 1,
        borderColor:
          tone === "primary"
            ? "transparent"
            : tone === "secondary"
              ? withAlpha(theme.colors.textPrimary, pressed ? 0.2 : 0.14)
              : "transparent",
        backgroundColor:
          tone === "primary"
            ? withAlpha(theme.colors.textPrimary, pressed ? 0.94 : 1)
            : tone === "secondary"
              ? withAlpha(theme.colors.textPrimary, pressed ? 0.08 : 0.03)
              : "transparent",
        flexDirection: "row",
        justifyContent: tone === "primary" ? "flex-start" : "center",
        minHeight: tone === "primary" ? 92 : 56,
        paddingHorizontal: 18,
        paddingVertical: tone === "primary" ? 14 : 0,
        transform: [{ scale: pressed ? 0.99 : 1 }],
        boxShadow: tone === "primary" ? theme.shadows.panel : undefined,
      })}
    >
      {tone === "primary" && leadingIcon ? (
        <View
          style={{
            alignItems: "center",
            justifyContent: "center",
            width: 44,
            height: 44,
            borderRadius: theme.radius.full,
            backgroundColor: theme.colors.bgBase,
            marginRight: 12,
          }}
        >
          <Ionicons color={theme.colors.textPrimary} name={leadingIcon} size={20} />
        </View>
      ) : null}
      <View style={{ alignItems: tone === "primary" ? "flex-start" : "center", flex: tone === "primary" ? 1 : undefined, flexShrink: 1 }}>
        <Text
          style={{
            color:
              tone === "primary"
                ? theme.colors.textInverse
                : tone === "secondary"
                  ? theme.colors.textPrimary
                  : theme.colors.textSecondary,
            fontFamily: theme.typography.label.fontFamily,
            fontSize: tone === "tertiary" ? 16 : 18,
            lineHeight: tone === "tertiary" ? 20 : 22,
            textAlign: tone === "primary" ? "left" : "center",
          }}
        >
          {label}
        </Text>
      </View>
    </Pressable>
  );
}

function CompanionInlineLink({
  label,
  onPress,
  tone = "default",
}: {
  label: string;
  onPress: () => void;
  tone?: "default" | "destructive";
}) {
  const color = tone === "destructive" ? theme.colors.statusErrorMuted : theme.colors.textSecondary;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => ({
        alignItems: "center",
        flex: 1,
        justifyContent: "center",
        minHeight: 40,
        opacity: pressed ? 0.7 : 1,
        paddingHorizontal: 8,
      })}
    >
      <Text
        style={{
          color,
          fontFamily: theme.typography.label.fontFamily,
          fontSize: 15,
          lineHeight: 20,
          textDecorationLine: "underline",
          textDecorationColor: withAlpha(color, 0.72),
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function headerConnectionState(
  device: AddOneDevice,
  freshnessState: DeviceHistoryFreshnessState,
): HomeHeaderConnectionState {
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
    return device.syncState === "syncing" ? "checking-connection" : "offline";
  }

  if (device.syncState === "syncing") {
    return "checking-connection";
  }

  return freshnessState === "mirror_pending" ? "verifying-board" : "online";
}

function boardButtonState(
  device: AddOneDevice,
  options?: {
    isApplying?: boolean;
    isLocked?: boolean;
  },
): PrimaryActionState {
  if (options?.isApplying) {
    return "applying";
  }

  if (options?.isLocked || !isDeviceControlReady(device)) {
    return "disabled";
  }

  return device.days[device.today.weekIndex][device.today.dayIndex] ? "done" : "notDone";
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
      alwaysBounceVertical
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
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Try again"
          accessibilityState={{ disabled: !onRetry || isRetrying, busy: isRetrying }}
          disabled={!onRetry || isRetrying}
          onPress={() => void handleRetry()}
          style={({ pressed }) => ({
            alignItems: "center",
            backgroundColor: theme.colors.bgElevated,
            borderRadius: 999,
            flexDirection: "row",
            gap: 10,
            opacity: !onRetry || isRetrying ? 0.6 : pressed ? 0.7 : 1,
            paddingHorizontal: 24,
            paddingVertical: 12,
          })}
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
        </Pressable>
      </View>
    </ScreenScrollView>
  );
}

export function HomeScreen() {
  const router = useRouter();
  const { height, width: windowWidth } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const {
    activeDevice,
    devices,
    isError,
    isLoading,
    refetch: refetchDevices,
    setActiveDevice,
    unfinishedSetup,
  } = useDevices();
  const { isReviewerPreview, mode, signOut } = useAuth();
  const { clearLocalOnboardingSession, isLoading: isOnboardingLoading, session: onboardingSession } = useOnboarding();
  const { refreshDevices, refreshRuntimeSnapshot, toggleToday } = useDeviceActions();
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
  const [pagerMoving, setPagerMoving] = useState(false);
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

  useEffect(() => {
    if (!pendingBoardEditorOpen || !activeDevice || !isDeviceControlReady(activeDevice)) {
      return;
    }

    clearBoardEditorOpen();
    router.push(deviceHistoryPath(activeDevice.id));
  }, [activeDevice, clearBoardEditorOpen, pendingBoardEditorOpen, router]);

  const effectiveDevice = historyView?.device ?? null;
  const headerStatusState = effectiveDevice
    ? headerConnectionState(effectiveDevice, historyView?.freshnessState ?? "fully_settled")
    : null;
  const claimedSessionIsFresh = useMemo(() => {
    if (onboardingSession?.status !== "claimed" || !onboardingSession.claimedAt) {
      return false;
    }

    const claimedAtMs = new Date(onboardingSession.claimedAt).getTime();
    return Number.isFinite(claimedAtMs) && Date.now() - claimedAtMs < CLAIMED_SESSION_DEVICE_GRACE_MS;
  }, [onboardingSession?.claimedAt, onboardingSession?.status]);
  useEffect(() => {
    if (effectiveDevice || onboardingSession?.status !== "claimed" || claimedSessionIsFresh) {
      return;
    }

    clearLocalOnboardingSession();
  }, [claimedSessionIsFresh, clearLocalOnboardingSession, effectiveDevice, onboardingSession?.status]);

  // Snapshot upkeep runs for the selected board only, as it always has: off-screen pages add no
  // requests or timers.
  useEffect(() => {
    if (!activeDevice) {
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
  }, [activeDevice, refreshRuntimeSnapshot]);

  const activeStaleRefreshInFlight = !!activeDevice && !!staleRefreshDeviceIds[activeDevice.id];

  useEffect(() => {
    if (
      !activeDevice ||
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
  }, [activeDevice, activeStaleRefreshInFlight, headerStatusState, manualRefreshInFlight, refreshRuntimeSnapshot]);

  const pages = useMemo(() => buildHomePages(devices.map((device) => device.id)), [devices]);
  const pageIndex = homePageIndex(pages, visiblePageKey, activeDevice?.id ?? null);
  const showPagerNav = showsHomePageDots(pages);

  async function handleManualRefresh() {
    if (manualRefreshInFlight) {
      return;
    }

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

  const handleRefreshPullScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (manualRefreshInFlight) {
      return;
    }

    const isPullingPastTop = event.nativeEvent.contentOffset.y < -10;
    setManualRefreshPulling((current) => (current === isPullingPastTop ? current : isPullingPastTop));
  };

  const handleRefreshPullEnd = () => {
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
  // the user sees a flash of "Set up my AddOne" right after they already
  // set it up. We gate on specifically the "claimed but device not yet
  // visible" window — NOT on any active session in general, because an
  // awaiting_ap/awaiting_cloud session (abandoned onboarding) should let
  // Home render its no-device CTA so the user can resume setup manually.
  const hasActiveOnboardingSession = onboardingSession?.status === "claimed" && !effectiveDevice;

  // Belt for the handoff flicker: onboarding writes a timestamp to
  // app-ui-store the instant `completeOnboardingRouteHome` fires. For
  // the next HANDOFF_GRACE_MS the Home loader stays up even if the local
  // session was already cleared + devices query hasn't refetched yet.
  // Prevents the brief "Set up my AddOne" flash at end-of-onboarding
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

  if (isError && !effectiveDevice) {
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
        alwaysBounceVertical
        bottomInset={theme.layout.tabScrollBottom}
        contentContainerStyle={{ flexGrow: 1, justifyContent: "center" }}
        onScroll={handleRefreshPullScroll}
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
      process.env.EXPO_OS === "ios"
        ? dockHeight + dockInset(insets.bottom) + 16
        : Math.max(insets.bottom + 20, theme.layout.scrollBottom);
    return (
      <ScreenScrollView
        alwaysBounceVertical
        backgroundLayer={
          <View style={{ flex: 1 }}>
            <Image
              resizeMode="cover"
              source={BOTTOM_GRID_BACKGROUND}
              style={{
                width: "100%",
                height: "106%",
                alignSelf: "center",
                opacity: 0.14,
              }}
            />
          </View>
        }
        bottomInset={emptyHomeBottomInset}
        contentContainerStyle={{ flexGrow: 1 }}
        onScroll={handleRefreshPullScroll}
        onScrollEndDrag={handleRefreshPullEnd}
        refreshControl={homeRefreshControl}
        scrollEventThrottle={16}
      >
        <View
          style={{
            flex: 1,
            // No fixed floor: on a small iPhone it pushed the last lines under the menu.
            minHeight:
              height -
              insets.top -
              emptyHomeBottomInset -
              theme.layout.scrollTop -
              // The browser's bottom tabs take their own space; the iPhone's dock is in the inset.
              (process.env.EXPO_OS === "web" && !isWideWebLayout(windowWidth) ? 60 : 0),
            justifyContent: "space-between",
            paddingTop: 24,
            paddingBottom: Math.max(insets.bottom + 8, 18),
          }}
        >
          <View
            style={{
              width: "100%",
              maxWidth: theme.layout.narrowContentWidth,
              alignSelf: "center",
              flex: 1,
              justifyContent: "space-between",
              gap: 24,
            }}
          >
            <View
              style={{
                gap: 14,
                paddingTop: 8,
                paddingBottom: 28,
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
                Hardware companion
              </Text>

              <Text
                style={{
                  color: theme.colors.textPrimary,
                  fontFamily: theme.typography.title.fontFamily,
                  fontSize: theme.typography.title.fontSize,
                  lineHeight: theme.typography.title.lineHeight,
                }}
              >
                {unfinishedSetup ? "Your board’s setup isn’t finished." : "This app works with the AddOne board."}
              </Text>

              <Text
                style={{
                  color: theme.colors.textSecondary,
                  fontFamily: theme.typography.body.fontFamily,
                  fontSize: theme.typography.body.fontSize,
                  lineHeight: theme.typography.body.lineHeight,
                }}
              >
                {unfinishedSetup
                  ? "The board is in your account. Choose its habit to start using it."
                  : "Set up your device, adjust habit settings, correct history, and share progress right here in the app."}
              </Text>

              <CompanionActionButton
                label={unfinishedSetup ? "Finish setup" : "Set up my AddOne"}
                leadingIcon={unfinishedSetup ? undefined : "add"}
                onPress={unfinishedSetup ? () => void startBoardSetup() : startFirstBoardSetup}
                tone="primary"
              />
            </View>

            <View
              style={{
                gap: 18,
                paddingTop: 28,
                borderTopWidth: 1,
                borderTopColor: withAlpha(theme.colors.textPrimary, 0.08),
              }}
            >
              <Text
                style={{
                  color: theme.colors.textPrimary,
                  fontFamily: theme.typography.title.fontFamily,
                  fontSize: theme.typography.title.fontSize,
                  lineHeight: theme.typography.title.lineHeight,
                }}
              >
                {unfinishedSetup ? "Looking for another board?" : "No board yet?"}
              </Text>

              <Text
                style={{
                  color: theme.colors.textSecondary,
                  fontFamily: theme.typography.body.fontFamily,
                  fontSize: theme.typography.body.fontSize,
                  lineHeight: theme.typography.body.lineHeight,
                }}
              >
                {unfinishedSetup
                  ? "Sign out, then sign in with the email you used for it."
                  : "AddOne check-ins happen on the board itself. Get yours, then come back here to finish setup."}
              </Text>

              <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                <CompanionInlineLink
                  label="Learn more"
                  onPress={() => {
                    analytics.trackLearnMoreCtaTapped({
                      destination_url: ADDONE_LEARN_MORE_URL,
                      entry_point: "home_no_device",
                    });
                    openExternalUrl(ADDONE_LEARN_MORE_URL);
                  }}
                />
                {mode === "cloud" ? (
                  <>
                    <View
                      style={{
                        width: 1,
                        alignSelf: "stretch",
                        backgroundColor: withAlpha(theme.colors.textPrimary, 0.08),
                      }}
                    />
                    <CompanionInlineLink
                      label="Sign out"
                      tone="destructive"
                      onPress={() => {
                        // TODO(post-launch): fold into a menu anchored to the
                        // top-right gear icon once this screen gains an
                        // account-action menu (Theme 10 follow-up).
                        Alert.alert("Sign out?", "You'll need to sign in again to manage your AddOne boards.", [
                          { style: "cancel", text: "Cancel" },
                          {
                            style: "destructive",
                            text: "Sign out",
                            onPress: () => {
                              void signOut().then(() => {
                                router.replace("/sign-in");
                              });
                            },
                          },
                        ]);
                      }}
                    />
                  </>
                ) : null}
              </View>
            </View>
          </View>
        </View>
      </ScreenScrollView>
    );
  }

  const hasDock = process.env.EXPO_OS === "ios";
  const wide = isWideWebLayout(windowWidth);
  const spaceAboveTabs = wide ? 0 : hasDock ? dockHeight + dockInset(insets.bottom) : Math.max(insets.bottom, 84);
  // In a browser the board switcher sits under the page: a desktop page makes room for all of it,
  // a phone page already has 44 points and gives the gap above it.
  const webNavSpace = hasDock || !showPagerNav ? 0 : wide ? HOME_PAGER_NAV_HEIGHT : Math.max(0, HOME_PAGER_NAV_HEIGHT - 44);
  const pageMinHeight = homePageMinHeight({
    windowHeight: height - webNavSpace,
    topInset: insets.top,
    spaceAboveTabs,
    reviewerPreview: isReviewerPreview,
  });
  // In the dock layout the dots sit in the gap above the dock, so the page keeps its height.
  const dockGapBelowContent = showPagerNav ? Math.max(0, 20 - HOME_PAGER_NAV_HEIGHT) : 20;
  const activeShowsPullRefresh = manualRefreshPulling || manualRefreshInFlight;

  const dockDeviceId = dockActionDeviceId(pages[pageIndex]);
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
  const renderHomePage = ({ active, near, page }: HomePagerPageProps) => {
    if (page.kind === "add") {
      return (
        <HomeAddBoardPage
          active={active}
          hasDock={hasDock}
          locked={pagerMoving}
          minHeight={pageMinHeight}
          onAdd={() => {
            startBoardSetup();
          }}
        />
      );
    }

    const device = devices.find((candidate) => candidate.id === page.deviceId);
    return device ? (
      <HomeBoardPage
        active={active}
        device={device}
        hasDock={hasDock}
        isPaging={pagerMoving}
        minHeight={pageMinHeight}
        near={near}
        ownsDock={dockDeviceId === device.id}
        pullRefreshing={active && activeShowsPullRefresh}
        staleRefreshInFlight={!!staleRefreshDeviceIds[device.id]}
        toggleToday={toggleToday}
      />
    ) : null;
  };

  return (
    <ScreenScrollView
      alwaysBounceVertical
      refreshControl={homeRefreshControl}
      onScroll={handleRefreshPullScroll}
      onScrollEndDrag={handleRefreshPullEnd}
      scrollEventThrottle={16}
      contentMaxWidth={wide ? 1180 : 520}
      backgroundLayer={hasDock ? <View style={{ flex: 1, backgroundColor: homeBackground }} /> : undefined}
      safeAreaEdges={hasDock ? ["top", "left", "right"] : undefined}
      contentInsetAdjustmentBehavior={hasDock ? "never" : "automatic"}
      contentContainerStyle={{
        paddingTop: 4,
        paddingHorizontal: 0,
        paddingBottom: hasDock ? spaceAboveTabs + dockGapBelowContent : 12,
      }}
    >
      {pages.length === 1 ? (
        // One board: no pager at all, the screen is exactly what it was before several boards.
        renderHomePage({ active: true, index: 0, near: true, page: pages[0], width: 0 })
      ) : (
        <HomeBoardPager
          pages={pages}
          index={pageIndex}
          onMovingChange={setPagerMoving}
          onSettle={goToPage}
          renderPage={renderHomePage}
        />
      )}
      <HomePagerNav pages={pages} index={pageIndex} onGo={goToPage} />
      {isReviewerPreview && (
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push("/review-preview")}
          style={{ minHeight: 44, justifyContent: "center", alignItems: "center" }}
        >
          <Text
            style={{ fontSize: 13, color: theme.colors.textSecondary }}
          >
            Sample board · Preview details and exit
          </Text>
        </Pressable>
      )}
    </ScreenScrollView>
  );
}

// One home page per board. Everything that is per board lives here, keyed by the board's id:
// the check-in lock, the in-flight flag, the error note and the dock feedback. A page acts only
// on its own board, and only the page on screen owns the dock's check-in.
function HomeBoardPage({
  active,
  device: listedDevice,
  hasDock,
  isPaging,
  minHeight,
  near,
  ownsDock,
  pullRefreshing,
  staleRefreshInFlight,
  toggleToday,
}: {
  active: boolean;
  device: AddOneDevice;
  hasDock: boolean;
  isPaging: boolean;
  minHeight: number;
  near: boolean;
  /** This page's board owns the dock's check-in (it is the board page on screen). */
  ownsDock: boolean;
  pullRefreshing: boolean;
  staleRefreshInFlight: boolean;
  toggleToday: (deviceId: string) => Promise<void>;
}) {
  const homeNavigation = useNavigation();
  const router = useRouter();
  const { width, height } = useWindowDimensions();
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(""), 2200);
    return () => clearTimeout(timer);
  }, [feedback]);
  const { todayTogglePhase: activeTodayTogglePhase, view: historyView } = useDisplayedDevice(listedDevice);
  const todayActionLockRef = useRef(false);
  // Whether this page is on screen now (not at the tap): a result that lands after a swipe away
  // is reported by name, so it is never a stray haptic on another board's page.
  const activeRef = useRef(active);
  activeRef.current = active;
  const [todayActionInFlight, setTodayActionInFlight] = useState(false);
  const [todayToggleError, setTodayToggleError] = useState<string | null>(null);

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
  const headerStatusState = headerConnectionState(device, historyView?.freshnessState ?? "fully_settled");
  const palette = useMemo(() => getMergedPalette(device.paletteId, device.customPalette), [device]);
  const cells = useMemo(() => buildBoardCells(device), [device]);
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
  const todayState = boardButtonState(device, {
    isApplying: isTodayApplying,
    isLocked: staleRefreshInFlight,
  });
  const recovery = ["offline", "needs-recovery", "recovering"].includes(headerStatusState);
  const note =
    todayToggleError ||
    (activeTodayTogglePhase === "awaiting_confirmation"
      ? "Waiting for confirmation. Your board may already show this check-in."
      : headerStatusState === "removing"
        ? "Waiting for the board to confirm removal."
        : headerStatusState === "recovering"
          ? "Restoring your board. Controls will return after it syncs."
          : recovery
            ? "Showing your last synced history. Reconnect to make changes."
            : null);
  const headerStatusColor =
    headerStatusState === "online"
      ? theme.colors.accentSuccess
      : headerStatusState === "checking-connection" || headerStatusState === "offline"
        ? theme.colors.textMuted
        : theme.colors.accentAmber;
  const showInlineRefreshStatus =
    (pullRefreshing || staleRefreshInFlight) &&
    headerStatusState !== "offline" &&
    headerStatusState !== "needs-recovery" &&
    headerStatusState !== "recovering" &&
    headerStatusState !== "removing";
  const headerContextMessage = homeMinimumGoalLabel(device.dailyMinimum);
  const handlePrimaryActionPress = () => {
    if (todayActionLockRef.current || isTodayToggleLocked) {
      return;
    }

    todayActionLockRef.current = true;
    setFeedback("");
    setTodayActionInFlight(true);
    setTodayToggleError(null);

    // The id of this page's board, fixed at the tap: a swipe during the round trip cannot move it.
    const deviceId = device.id;
    const habitName = homeHabitNameLabel(device.name);
    const wasDone = todayState === "done";
    void toggleToday(deviceId)
      .then(() => {
        if (activeRef.current) {
          triggerPrimaryActionSuccessHaptic();
        }
        if (hasDock && !homeNavigation.isFocused()) {
          setFeedback(habitName + (wasDone ? " · Check-in undone" : " · Checked in"));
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

        const message = error instanceof Error ? error.message : "Failed to update the device.";
        // The haptic only while this board is on screen; with another tab or another board on
        // screen, an alert names the board this was about.
        if (activeRef.current) {
          triggerPrimaryActionFailureHaptic();
        }
        setTodayToggleError(message);
        if (!homeNavigation.isFocused() || !activeRef.current) DockAlert.alert("Couldn’t update "+habitName,message);
        console.warn("Failed to toggle today from app", error);
      })
      .finally(() => {
        todayActionLockRef.current = false;
        setTodayActionInFlight(false);
      });
  };

  const contentWidth = Math.min(width, 520);
  const side = Math.round(contentWidth * 0.06);
  const compact = height < 770;
  // The smallest phones: trim the empty space around the board so the check-in stays in view.
  const tiny = width < 350 && height < 600;
  const wide = isWideWebLayout(width);
  const metricDivider = <View style={{ width: 1, backgroundColor: "#313235", height: 34 }} />;
  const status = showInlineRefreshStatus
    ? "Refreshing"
    : {
        online: "Connected",
        offline: "Offline",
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
  const board = near ? (
    <LiveBoard key={device.id} active={active} cells={cells} palette={palette} simple={simple} today={boardToday} />
  ) : (
    <View style={{ width: "100%", aspectRatio: 4 / 3 }} />
  );

  const pageHeader = (
    <View style={{ zIndex: 1, paddingHorizontal: side, flexDirection: "row", alignItems: "center", gap: 12 }}>
      {wide ? null : (
        <Image
          source={require("../../assets/branding/logos/ao_white_h.png")}
          resizeMode="contain"
          style={{ width: Math.min(112, contentWidth * 0.27), height: 28 }}
        />
      )}
      <View style={{ flex: 1 }} />
      <View style={{ flexDirection: "row", gap: 7, alignItems: "center" }}>
        {showInlineRefreshStatus ? (
          <ActivityIndicator size="small" />
        ) : (
          <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: headerStatusColor }} />
        )}
        <Text style={{ color: theme.colors.textSecondary, fontSize: 14, fontWeight: "500" }}>{status}</Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Board settings"
        onPress={() => router.push(deviceSettingsPath(device.id))}
        style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center", marginRight: -10 }}
      >
        <Ionicons name="settings-outline" size={23} color={theme.colors.textPrimary} />
      </Pressable>
    </View>
  );
  const details = (
    <>
      <View style={{ paddingHorizontal: side, gap: 5 }}>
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
      <Pressable
        onPress={openHistory}
        accessibilityRole="button"
        style={({ pressed }) => ({
          marginHorizontal: side,
          marginVertical: tiny ? 10 : compact ? 14 : 22,
          borderRadius: 24,
          borderCurve: "continuous",
          backgroundColor: pressed ? "#222427" : "#18191C",
          borderWidth: 1,
          borderColor: "#25272A",
        })}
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
      </Pressable>

      <View style={{ paddingHorizontal: side, gap: 12 }}>
        {note && (
          <Text
            accessibilityRole="alert"
            style={{
              color: todayToggleError ? theme.colors.statusErrorMuted : theme.colors.textSecondary,
              fontSize: 15,
              lineHeight: 21,
            }}
          >
            {note}
          </Text>
        )}
        {recovery ? (
          <CompanionActionButton
            label={headerStatusState === "recovering" ? "View recovery" : "Reconnect board"}
            tone="secondary"
            onPress={() => router.push(deviceRecoveryPath(device.id))}
          />
        ) : (
          <RecordButton
            state={todayState}
            locked={isTodayToggleLocked}
            reached={!simple && currentWeekCompleted >= currentWeekTarget}
            onPress={handlePrimaryActionPress}
          />
        )}
      </View>
    </>
  );

  return (
    <View accessibilityElementsHidden={!active} importantForAccessibility={active ? "auto" : "no-hide-descendants"}>
      {hasDock && ownsDock && !!feedback && <DockFeedback message={feedback} />}
      {hasDock && ownsDock && (
        <DockAction
          habit={homeHabitNameLabel(device.name)}
          state={recovery ? "disabled" : todayState}
          locked={isTodayToggleLocked || recovery || isPaging}
          onPress={handlePrimaryActionPress}
        />
      )}
      {hasDock ? (
        <HomeDesign
          trend={Array.from(
            { length: 16 },
            (_, i) =>
              cells
                .slice(0, simple ? 8 : 7)
                .filter((row) => row[(simple ? 0 : device.today.weekIndex) + 15 - i] === "done").length,
          )}
          simple={simpleStats}
          name={homeHabitNameLabel(device.name)}
          subtitle={headerContextMessage ?? ""}
          date={date}
          status={status}
          statusColor={headerStatusColor}
          refreshing={showInlineRefreshStatus}
          count={currentWeekCompleted}
          target={currentWeekTarget}
          successful={historyView?.successfulWeeksTotal ?? device.successfulWeeksTotal}
          weeks={habitWeeksTotal}
          days={historyView?.recordedDaysTotal ?? device.recordedDaysTotal}
          state={todayState}
          note={note}
          error={!!todayToggleError}
          recovery={recovery}
          onSettings={() => router.push(deviceSettingsPath(device.id))}
          onHistory={openHistory}
          onRecovery={() => router.push(deviceRecoveryPath(device.id))}
          board={board}
          minHeight={homeDesignMinHeight(minHeight, recovery)}
        />
      ) : (
        <View
          style={
            wide
              ? { minHeight, flexDirection: "row", alignItems: "center", paddingHorizontal: 24, gap: 24 }
              : { minHeight, justifyContent: "space-between" }
          }
        >
          <View style={wide ? { flex: 1.35 } : undefined}>
            {wide ? null : pageHeader}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open board history"
              onPress={openHistory}
              style={wide ? undefined : { marginTop: tiny ? -46 : compact ? -32 : -14, marginBottom: tiny ? -44 : compact ? -30 : -12 }}
            >
              {board}
            </Pressable>
          </View>
          {wide ? (
            <View style={{ flex: 1, maxWidth: 460 }}>
              {pageHeader}
              {details}
            </View>
          ) : (
            details
          )}
        </View>
      )}
    </View>
  );
}

// The last home page while there are two or more boards and fewer than MAX_OWNED_BOARDS. Its
// button lives in the page only: the dock shows no action here (dockActionDeviceId), so no tab
// ever shows an add action. On the web build /onboarding is the USB setup notice.
function HomeAddBoardPage({
  active,
  hasDock,
  locked,
  minHeight,
  onAdd,
}: {
  active: boolean;
  hasDock: boolean;
  locked: boolean;
  minHeight: number;
  onAdd: () => void;
}) {
  const { width } = useWindowDimensions();
  const wide = isWideWebLayout(width);
  const contentWidth = Math.min(width, 520);
  const side = Math.round(contentWidth * (hasDock ? 0.062 : 0.06));
  return (
    <View
      accessibilityElementsHidden={!active}
      importantForAccessibility={active ? "auto" : "no-hide-descendants"}
      style={wide ? { minHeight, width: "100%", maxWidth: 520, alignSelf: "center" } : { minHeight }}
    >
      {wide ? null : (
      <View style={{ paddingHorizontal: side, flexDirection: "row", alignItems: "center", minHeight: 44 }}>
        <Image
          source={require("../../assets/branding/logos/ao_white_h.png")}
          resizeMode="contain"
          style={
            hasDock
              ? { width: Math.min(width * 0.29, 122), height: 31 }
              : { width: Math.min(112, contentWidth * 0.27), height: 28 }
          }
        />
      </View>
      )}
      <View style={{ flex: 1, justifyContent: "center", paddingHorizontal: side, gap: 28 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Add a board"
          disabled={locked}
          onPress={onAdd}
          style={({ pressed }) => ({
            alignSelf: "stretch",
            aspectRatio: 21 / 8,
            borderRadius: theme.radius.hero,
            borderCurve: "continuous",
            borderWidth: 1,
            borderStyle: "dashed",
            borderColor: withAlpha(theme.colors.textPrimary, pressed ? 0.28 : 0.16),
            backgroundColor: withAlpha(theme.colors.textPrimary, pressed ? 0.06 : 0.025),
            alignItems: "center",
            justifyContent: "center",
            transform: [{ scale: pressed ? 0.99 : 1 }],
          })}
        >
          <View
            style={{
              width: 64,
              height: 64,
              borderRadius: 32,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: theme.colors.control,
              boxShadow: theme.shadows.panel,
            }}
          >
            <Ionicons name="add" size={34} color={theme.colors.textInverse} />
          </View>
        </Pressable>
        <View style={{ gap: 6 }}>
          <Text
            accessibilityRole="header"
            style={{ color: theme.colors.textPrimary, fontSize: 34, letterSpacing: -1.1, fontWeight: "600" }}
          >
            Add a board
          </Text>
          <Text style={{ color: theme.colors.textSecondary, fontSize: 17, lineHeight: 23 }}>
            Each board keeps its own habit.
          </Text>
        </View>
        <CompanionActionButton label="Set up a board" leadingIcon="add" onPress={() => !locked && onAdd()} tone="primary" />
      </View>
    </View>
  );
}
