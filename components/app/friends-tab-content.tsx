import { StudioTitle } from "./studio-controls";
import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect, useIsFocused } from "@react-navigation/native";
import { Image as ExpoImage } from "expo-image";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import { type Href, useLocalSearchParams, useRouter } from "expo-router";
import { memo, ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Image as RNImage, Keyboard, Platform, Pressable, RefreshControl, type ScrollView, Share, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { captureRef, releaseCapture } from "react-native-view-shot";

import { DeviceBoardStage } from "@/components/board/device-board-stage";
import { Body, Button, Notice, ProblemCard, SectionLabel, Segmented, StateCard } from "@/components/community/community-ui";
import { BoardCardHeader, BoardMetrics, BoardsLoading } from "@/components/community/community-board-card";
import { EveryonePanel } from "@/components/community/everyone-panel";
import { FollowButton } from "@/components/community/follow-button";
import { ShowBoardCard } from "@/components/community/show-board-card";
import { ScreenScrollView, ScreenSection } from "@/components/layout/screen-frame";
import { ReportUserOverflow } from "@/components/app/report-user-overflow";
import { GlassCard } from "@/components/ui/glass-card";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";
import { useBoardChoice, useCommunityActions, useCommunityMe, useFollowers, useFollowing, useFollowingBoards } from "@/hooks/use-community";
import { useFriendsBoardOrder } from "@/hooks/use-friends-board-order";
import { useFriendsRequestNotifications } from "@/hooks/use-friends-request-notifications";
import { useFriends, formatFriendsError } from "@/hooks/use-friends";
import { useIsMountedRef } from "@/hooks/use-is-mounted-ref";
import { buildBoardCells, getMergedPalette, resolveCurrentWeekTarget } from "@/lib/board";
import { boardStatsForMode } from "@/lib/board-stats";
import { personRoute } from "@/lib/community/links";
import { withAlpha } from "@/lib/color";
import { classifyCommunityError, handleForSharedBoard, memberNotice, onePerPerson, shouldAskToShow } from "@/lib/community/rules";
import { shouldHoldFriendsEmptyState } from "@/lib/friends-state";
import {
  triggerNavigationHaptic,
  triggerPrimaryActionFailureHaptic,
  triggerPrimaryActionSuccessHaptic,
} from "@/lib/haptics";
import { shareViewAsImage } from "@/lib/share-image";
import { DeviceShareRequest, SharedBoard } from "@/types/addone";

type PeopleTab = "following" | "everyone";

interface FriendsTabContentProps {
  bottomInset?: number;
}

const REQUEST_APPROVE_COLOR = "#B2F06D";
const REQUEST_REJECT_COLOR = "#E47A6D";
const SHARED_BOARDS_EMPTY_CONFIRM_DELAY_MS = 3_500;

function BodyCopy({ children, tone = "default" }: { children: ReactNode; tone?: "default" | "error" | "success" }) {
  return (
    <Text
      selectable
      style={{
        color:
          tone === "error"
            ? theme.colors.statusErrorMuted
            : tone === "success"
              ? theme.colors.accentSuccess
              : theme.colors.textSecondary,
        fontFamily: theme.typography.body.fontFamily,
        fontSize: theme.typography.body.fontSize,
        lineHeight: theme.typography.body.lineHeight,
      }}
    >
      {children}
    </Text>
  );
}

function CompactIconAction(props: {
  accessibilityLabel?: string;
  backgroundAlpha?: number;
  borderAlpha?: number;
  color?: string;
  disabled?: boolean;
  icon: keyof typeof Ionicons.glyphMap;
  iconSize?: number;
  iconTone?: string;
  loading?: boolean;
  onPress: () => void;
  shadowAlpha?: number;
}) {
  return (
    <Pressable
      accessibilityLabel={props.accessibilityLabel}
      accessibilityRole="button"
      disabled={props.disabled || props.loading}
      onPress={props.onPress}
      style={{
        alignItems: "center",
        justifyContent: "center",
        width: 36,
        height: 36,
        borderRadius: theme.radius.full,
        borderWidth: 1,
        borderColor: withAlpha(props.color ?? theme.colors.textPrimary, props.borderAlpha ?? 0.18),
        backgroundColor: withAlpha(props.color ?? theme.colors.bgElevated, props.backgroundAlpha ?? 0.12),
        boxShadow: `0px 10px 24px ${withAlpha(props.color ?? theme.colors.bgBase, props.shadowAlpha ?? 0)}`,
        opacity: props.disabled ? 0.46 : 1,
      }}
    >
      {props.loading ? (
        <ActivityIndicator color={props.iconTone ?? props.color ?? theme.colors.textPrimary} />
      ) : (
        <Ionicons
          color={props.iconTone ?? props.color ?? theme.colors.textPrimary}
          name={props.icon}
          size={props.iconSize ?? 18}
        />
      )}
    </Pressable>
  );
}

function initialsForName(value: string) {
  const initials = value
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");

  return initials || "A";
}

function AvatarChip(props: { avatarUrl?: string | null; label: string; size?: number }) {
  const size = props.size ?? 38;
  if (props.avatarUrl) {
    return (
      <ExpoImage
        source={{ uri: props.avatarUrl }}
        style={{
          width: size,
          height: size,
          borderRadius: theme.radius.full,
          backgroundColor: withAlpha(theme.colors.textPrimary, 0.08),
        }}
      />
    );
  }

  return (
    <View
      style={{
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        borderRadius: theme.radius.full,
        backgroundColor: withAlpha(theme.colors.textPrimary, 0.08),
      }}
    >
      <Text
        style={{
          color: theme.colors.textPrimary,
          fontFamily: theme.typography.label.fontFamily,
          fontSize: Math.max(14, Math.round(size * 0.36)),
          lineHeight: Math.max(18, Math.round(size * 0.42)),
        }}
      >
        {initialsForName(props.label)}
      </Text>
    </View>
  );
}

function waitForMs(durationMs: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, durationMs);
  });
}

function waitForNextFrame() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve(undefined));
  });
}

function toShareableFileUri(uri: string) {
  return uri.startsWith("file://") ? uri : `file://${uri}`;
}

async function createShareableCaptureFile(uri: string) {
  if (!FileSystem.cacheDirectory) {
    return toShareableFileUri(uri);
  }

  const sourceUri = toShareableFileUri(uri);
  const targetUri = `${FileSystem.cacheDirectory}shared-board-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`;

  await FileSystem.copyAsync({
    from: sourceUri,
    to: targetUri,
  });
  releaseCapture(uri);
  return targetUri;
}

function formatRelativeTimestamp(value: string | null | undefined) {
  if (!value) {
    return "No update";
  }

  const diffMs = Date.now() - new Date(value).getTime();
  if (!Number.isFinite(diffMs)) {
    return "No update";
  }

  const diffMinutes = Math.max(0, Math.round(diffMs / 60000));
  if (diffMinutes < 1) {
    return "Just now";
  }
  if (diffMinutes < 60) {
    return `${diffMinutes}m ago`;
  }

  const diffHours = Math.round(diffMinutes / 60);
  if (diffHours < 24) {
    return `${diffHours}h ago`;
  }

  const diffDays = Math.round(diffHours / 24);
  return `${diffDays}d ago`;
}

function sharedBoardStats(board: SharedBoard) {
  const currentWeekCompleted = board.days[board.today.weekIndex].slice(0, board.today.dayIndex + 1).filter(Boolean).length;

  return {
    completed: board.recordedDaysTotal,
    currentWeekCompleted,
    successfulWeeks: board.successfulWeeksTotal,
  };
}

function ShareSnapshotMetric({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ alignItems: "center", flex: 1, gap: 6, justifyContent: "center", paddingHorizontal: 2 }}>
      <Text
        style={{
          color: withAlpha(theme.colors.textInverse, 0.62),
          fontFamily: theme.typography.micro.fontFamily,
          fontSize: theme.typography.micro.fontSize,
          lineHeight: theme.typography.micro.lineHeight,
          letterSpacing: theme.typography.micro.letterSpacing,
          textAlign: "center",
          textTransform: "uppercase",
        }}
      >
        {label}
      </Text>
      <Text
        style={{
          color: theme.colors.textInverse,
          fontFamily: theme.typography.title.fontFamily,
          fontSize: 20,
          lineHeight: 24,
          fontVariant: ["tabular-nums"],
          textAlign: "center",
        }}
      >
        {value}
      </Text>
    </View>
  );
}

function ShareSnapshotAvatar(props: {
  avatarUrl?: string | null;
  label: string;
  onLoad?: () => void;
  onError?: () => void;
}) {
  const size = 54;

  if (props.avatarUrl) {
    return (
      <RNImage
        onError={props.onError}
        onLoad={props.onLoad}
        source={{ uri: props.avatarUrl }}
        style={{
          width: size,
          height: size,
          borderRadius: theme.radius.full,
          backgroundColor: withAlpha(theme.colors.textInverse, 0.08),
        }}
        resizeMode="cover"
      />
    );
  }

  return (
    <View
      style={{
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        borderRadius: theme.radius.full,
        backgroundColor: withAlpha(theme.colors.textInverse, 0.08),
      }}
    >
      <Text
        style={{
          color: theme.colors.textInverse,
          fontFamily: theme.typography.label.fontFamily,
          fontSize: 20,
          lineHeight: 24,
        }}
      >
        {initialsForName(props.label)}
      </Text>
    </View>
  );
}

function SharedBoardShareSnapshot(props: {
  board: SharedBoard;
  avatarUrl?: string | null;
  boardWidth: number;
  cells: ReturnType<typeof buildBoardCells>;
  palette: ReturnType<typeof getMergedPalette>;
  stats: ReturnType<typeof sharedBoardStats>;
  onAvatarLoad?: () => void;
  onAvatarLoadError?: () => void;
  useLiveAvatar?: boolean;
}) {
  const currentWeekTarget = resolveCurrentWeekTarget(props.board);

  return (
    <View
      style={{
        width: Math.min(440, props.boardWidth + 84),
        borderRadius: 30,
        backgroundColor: "#F7F4EE",
        paddingHorizontal: 24,
        paddingTop: 24,
        paddingBottom: 22,
        gap: 18,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
        {props.useLiveAvatar ? (
          <AvatarChip avatarUrl={props.avatarUrl ?? props.board.ownerAvatarUrl} label={props.board.ownerName} size={54} />
        ) : (
          <ShareSnapshotAvatar
            avatarUrl={props.avatarUrl ?? props.board.ownerAvatarUrl}
            label={props.board.ownerName}
            onLoad={props.onAvatarLoad}
            onError={props.onAvatarLoadError}
          />
        )}
        <View style={{ flex: 1, gap: 4 }}>
          <Text
            numberOfLines={2}
            ellipsizeMode="tail"
            style={{
              color: theme.colors.textInverse,
              fontFamily: theme.typography.display.fontFamily,
              fontSize: 28,
              lineHeight: 32,
            }}
          >
            {props.board.ownerName}
          </Text>
          <Text
            numberOfLines={1}
            style={{
              color: withAlpha(theme.colors.textInverse, 0.68),
              fontFamily: theme.typography.label.fontFamily,
              fontSize: 15,
              lineHeight: 20,
              flexShrink: 1,
            }}
          >
            {props.board.habitName}
          </Text>
        </View>
      </View>

      <DeviceBoardStage
        accentColor={props.palette.dayOn}
        cells={props.cells}
        maxGridWidth={props.boardWidth}
        palette={props.palette}
      />

      <View style={{ flexDirection: "row", alignItems: "stretch" }}>
        <ShareSnapshotMetric label="This week" value={`${props.stats.currentWeekCompleted}/${currentWeekTarget}`} />
        <View style={{ width: 1, backgroundColor: withAlpha(theme.colors.textInverse, 0.12), marginHorizontal: 10 }} />
        <ShareSnapshotMetric label="Weeks" value={`${props.stats.successfulWeeks}`} />
        <View style={{ width: 1, backgroundColor: withAlpha(theme.colors.textInverse, 0.12), marginHorizontal: 10 }} />
        <ShareSnapshotMetric label="Recorded" value={`${props.stats.completed}d`} />
      </View>
    </View>
  );
}

const SharedBoardCard = memo(function SharedBoardCard({
  board,
  canFollow,
  personHandle,
  width,
}: {
  board: SharedBoard;
  /** The community is on: the card has the same Following button as in Everyone. */
  canFollow: boolean;
  /** The owner's community handle, when they have one: the name opens their page. */
  personHandle?: string | null;
  width: number;
}) {
  const router = useRouter();
  const modeStats = useMemo(() => boardStatsForMode(board), [board]);
  const cells = useMemo(() => buildBoardCells(board), [board]);
  const palette = getMergedPalette(board.paletteId, board.customPalette);
  const boardWidth = Math.max(300, Math.min(width - 12, 460));
  const stats = useMemo(() => sharedBoardStats(board), [board]);
  const shareSnapshotRef = useRef<View>(null);
  const shareSnapshotVisibleRef = useRef<View>(null);
  const isMountedRef = useIsMountedRef();
  const shareSnapshotLoadResolverRef = useRef<(() => void) | null>(null);
  const shareSnapshotLayoutResolverRef = useRef<(() => void) | null>(null);
  const [isSharingCard, setIsSharingCard] = useState(false);
  const [isShareCaptureVisible, setIsShareCaptureVisible] = useState(false);
  const [shareSnapshotAvatarUrl, setShareSnapshotAvatarUrl] = useState(board.ownerAvatarUrl ?? null);
  const [isShareSnapshotAvatarReady, setIsShareSnapshotAvatarReady] = useState(!board.ownerAvatarUrl);

  useEffect(() => {
    if (!board.ownerAvatarUrl) {
      setShareSnapshotAvatarUrl(null);
      setIsShareSnapshotAvatarReady(true);
      if (shareSnapshotLoadResolverRef.current) {
        shareSnapshotLoadResolverRef.current();
        shareSnapshotLoadResolverRef.current = null;
      }
      return;
    }

    setShareSnapshotAvatarUrl(board.ownerAvatarUrl);
    setIsShareSnapshotAvatarReady(false);
  }, [board.ownerAvatarUrl]);

  const resolvePendingShareSnapshotLoad = useCallback(() => {
    setIsShareSnapshotAvatarReady(true);
    if (shareSnapshotLoadResolverRef.current) {
      shareSnapshotLoadResolverRef.current();
      shareSnapshotLoadResolverRef.current = null;
    }
  }, []);

  const resolvePendingShareSnapshotLayout = useCallback(() => {
    if (shareSnapshotLayoutResolverRef.current) {
      shareSnapshotLayoutResolverRef.current();
      shareSnapshotLayoutResolverRef.current = null;
    }
  }, []);

  const waitForShareSnapshotAvatarReady = useCallback(async () => {
    if (!board.ownerAvatarUrl || isShareSnapshotAvatarReady) {
      await waitForNextFrame();
      await waitForNextFrame();
      return;
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) {
          return;
        }
        settled = true;
        shareSnapshotLoadResolverRef.current = null;
        resolve();
      };

      shareSnapshotLoadResolverRef.current = finish;
      setTimeout(finish, 1500);
    });

    await waitForNextFrame();
    await waitForNextFrame();
  }, [board.ownerAvatarUrl, isShareSnapshotAvatarReady]);

  const prepareShareSnapshotAvatar = useCallback(async () => {
    if (!board.ownerAvatarUrl) {
      setShareSnapshotAvatarUrl(null);
      setIsShareSnapshotAvatarReady(true);
      return;
    }

    let targetAvatarUrl = board.ownerAvatarUrl;

    if (Platform.OS === "ios") {
      try {
        const prefetched = await ExpoImage.prefetch(board.ownerAvatarUrl);
        if (prefetched) {
          const cachePath = await ExpoImage.getCachePathAsync(board.ownerAvatarUrl);
          if (cachePath) {
            targetAvatarUrl = toShareableFileUri(cachePath);
          }
        }
      } catch {
        // Keep the original remote URL fallback available if cache lookup fails.
      }
    } else {
      try {
        await RNImage.prefetch(board.ownerAvatarUrl);
      } catch {
        // Leave the existing source in place if prefetch fails.
      }
    }

    const sourceChanged = targetAvatarUrl !== shareSnapshotAvatarUrl;

    if (sourceChanged) {
      setIsShareSnapshotAvatarReady(false);
      setShareSnapshotAvatarUrl(targetAvatarUrl);
    }

    await waitForShareSnapshotAvatarReady();
  }, [board.ownerAvatarUrl, shareSnapshotAvatarUrl, waitForShareSnapshotAvatarReady]);

  const waitForVisibleShareSnapshotReady = useCallback(async () => {
    if (Platform.OS !== "ios") {
      return;
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) {
          return;
        }
        settled = true;
        shareSnapshotLayoutResolverRef.current = null;
        resolve();
      };

      shareSnapshotLayoutResolverRef.current = finish;
      setTimeout(finish, 500);
    });

    await waitForNextFrame();
    await waitForNextFrame();
  }, []);

  async function handleShareCard() {
    if ((Platform.OS !== "ios" && !shareSnapshotRef.current) || isSharingCard) {
      return;
    }

    setIsSharingCard(true);

    let capturedImageUri: string | null = null;

    try {
      if (Platform.OS === "web") {
        await shareViewAsImage(shareSnapshotRef.current, {
          fileName: "addone-board.png",
          title: `${board.ownerName}'s progress`,
        });
        return;
      }

      if (Platform.OS === "ios") {
        setIsShareCaptureVisible(true);
        await waitForNextFrame();
        await waitForNextFrame();
        await waitForVisibleShareSnapshotReady();
        await waitForMs(180);

        if (!shareSnapshotVisibleRef.current) {
          throw new Error("Visible share snapshot was not ready to capture.");
        }

        capturedImageUri = await captureRef(shareSnapshotVisibleRef, {
          format: "png",
          quality: 1,
          result: "tmpfile",
          useRenderInContext: true,
        });
      } else {
        capturedImageUri = await captureRef(shareSnapshotRef, {
          format: "png",
          quality: 1,
          result: "tmpfile",
        });
      }

      const shareableUri = Platform.OS === "ios" ? await createShareableCaptureFile(capturedImageUri) : capturedImageUri;

      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(shareableUri, {
          dialogTitle: `${board.ownerName}'s progress`,
          mimeType: "image/png",
          UTI: "public.png",
        });
      } else {
        await Share.share({
          message: `${board.ownerName} · ${board.habitName}`,
          url: shareableUri,
        });
      }

    } catch (error) {
      triggerPrimaryActionFailureHaptic();
      console.warn("Failed to share friend board card", error);
    } finally {
      if (capturedImageUri && Platform.OS !== "ios") {
        releaseCapture(capturedImageUri);
      }
      if (isMountedRef.current) {
        setIsShareCaptureVisible(false);
        setIsSharingCard(false);
      }
    }
  }

  return (
    <GlassCard
      style={{
        backgroundColor: theme.materials.panel.fill,
        gap: 16,
        paddingHorizontal: 0,
        paddingVertical: 16,
      }}
    >
      {/* iOS mounts its capture copy only while sharing (below). Don't build a second 168-cell grid for every card. */}
      {Platform.OS !== "ios" && (
        <View pointerEvents="none" style={{ position: "absolute", top: 0, left: -10000 }}>
          <View ref={shareSnapshotRef} collapsable={false}>
            <SharedBoardShareSnapshot
              board={board}
              avatarUrl={shareSnapshotAvatarUrl}
              boardWidth={boardWidth}
              cells={cells}
              palette={palette}
              stats={stats}
              onAvatarLoad={resolvePendingShareSnapshotLoad}
              onAvatarLoadError={resolvePendingShareSnapshotLoad}
            />
          </View>
        </View>
      )}

      <View style={{ gap: 14 }}>
        <BoardCardHeader
          action={
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Pressable
                accessibilityLabel={`Share ${board.ownerName}’s board`}
                accessibilityRole="button"
                disabled={isSharingCard}
                onPress={() => void handleShareCard()}
                style={({ pressed }) => ({
                  alignItems: "center",
                  justifyContent: "center",
                  width: 44,
                  height: 44,
                  opacity: isSharingCard || pressed ? 0.56 : 1,
                })}
              >
                <Ionicons color={theme.colors.textSecondary} name="share-outline" size={20} />
              </Pressable>
              {canFollow && board.ownerUserId ? (
                <FollowButton compact isFollowing name={board.ownerName} userId={board.ownerUserId} />
              ) : (
                <ReportUserOverflow
                  context={`shared board "${board.habitName}" (board ${board.id})`}
                  displayName={board.ownerName}
                  size={44}
                />
              )}
            </View>
          }
          avatarUrl={board.ownerAvatarUrl}
          habitName={board.habitName}
          name={board.ownerName}
          onOpenPerson={
            personHandle
              ? () => {
                  triggerNavigationHaptic();
                  router.push(personRoute(personHandle) as Href);
                }
              : undefined
          }
        />

        <View style={{ paddingHorizontal: 8 }}>
          <DeviceBoardStage accentColor={palette.dayOn} cells={cells} maxGridWidth={boardWidth} palette={palette} />
        </View>

        <BoardMetrics stats={modeStats} />
      </View>

      {/* iOS: the card is mounted off-screen only while sharing and captured with
          renderInContext, which draws the layer tree without it being on screen. It used to
          sit in a full-screen modal, which showed as a blank cream screen until the share
          sheet came up. */}
      {Platform.OS === "ios" && isShareCaptureVisible ? (
        <View pointerEvents="none" style={{ position: "absolute", top: 0, left: -10000 }}>
          <View
            ref={shareSnapshotVisibleRef}
            collapsable={false}
            onLayout={resolvePendingShareSnapshotLayout}
            style={{
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <SharedBoardShareSnapshot
              board={board}
              avatarUrl={board.ownerAvatarUrl}
              boardWidth={boardWidth}
              cells={cells}
              palette={palette}
              stats={stats}
              useLiveAvatar
            />
          </View>
        </View>
      ) : null}
    </GlassCard>
  );
});

function InlineRequestRow(props: {
  disableActions: boolean;
  isApproving: boolean;
  isRejecting: boolean;
  onApprove: () => void;
  onReject: () => void;
  request: DeviceShareRequest;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        borderRadius: theme.radius.sheet,
        borderWidth: 1,
        borderColor: withAlpha(theme.colors.textPrimary, 0.08),
        backgroundColor: withAlpha(theme.colors.bgBase, 0.6),
        paddingHorizontal: 12,
        paddingVertical: 12,
      }}
    >
      <AvatarChip avatarUrl={props.request.requesterAvatarUrl} label={props.request.requesterDisplayName} size={34} />
      <View style={{ flex: 1, gap: 2, minWidth: 0 }}>
        <Text
          numberOfLines={1}
          style={{
            color: theme.colors.textPrimary,
            fontFamily: theme.typography.label.fontFamily,
            fontSize: 15,
            lineHeight: 19,
          }}
        >
          {props.request.requesterDisplayName}
        </Text>
        <BodyCopy>Requested {formatRelativeTimestamp(props.request.createdAt)}</BodyCopy>
      </View>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <CompactIconAction
          accessibilityLabel={`Accept ${props.request.requesterDisplayName}`}
          backgroundAlpha={0.9}
          borderAlpha={0.82}
          color={REQUEST_APPROVE_COLOR}
          disabled={props.disableActions}
          icon="checkmark"
          iconSize={20}
          iconTone={theme.colors.bgBase}
          loading={props.isApproving}
          onPress={props.onApprove}
          shadowAlpha={0.24}
        />
        <CompactIconAction
          accessibilityLabel={`Reject ${props.request.requesterDisplayName}`}
          backgroundAlpha={0.82}
          borderAlpha={0.8}
          color={REQUEST_REJECT_COLOR}
          disabled={props.disableActions}
          icon="close"
          iconSize={20}
          iconTone={theme.colors.textPrimary}
          loading={props.isRejecting}
          onPress={props.onReject}
          shadowAlpha={0.22}
        />
      </View>
    </View>
  );
}

export function FriendsTabContent({ bottomInset = theme.layout.tabScrollBottom }: FriendsTabContentProps) {
  const router = useRouter();
  const isMountedRef = useIsMountedRef();
  const isFocused = useIsFocused();
  // Paint the shell before mounting the LED grids, then retain them across tab switches.
  const [readyForBoards, setReadyForBoards] = useState(false);
  useEffect(() => {
    if (readyForBoards || !isFocused) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setReadyForBoards(true));
    });
    return () => cancelAnimationFrame(frame);
  }, [isFocused, readyForBoards]);
  const scrollRef = useRef<ScrollView>(null);
  const scrollOffsetRef = useRef(0);
  const everyoneRef = useRef<View>(null);
  const { top: topInset } = useSafeAreaInsets();
  // Searching: bring the field to the top, or the keyboard covers every result.
  useEffect(() => {
    if (!isFocused) return;
    const subscription = Keyboard.addListener("keyboardDidShow", () => {
      everyoneRef.current?.measureInWindow((_x, y) => {
        scrollRef.current?.scrollTo({ y: Math.max(0, scrollOffsetRef.current + y - topInset - 12), animated: true });
      });
    });
    return () => subscription.remove();
  }, [isFocused, topInset]);
  const params = useLocalSearchParams<{ tab?: string | string[] }>();
  const { width } = useWindowDimensions();
  const { mode: authMode } = useAuth();

  const community = useCommunityMe();
  const communityMe = community.me;
  // The server's switch: while it is off, this tab shows friends' boards only.
  const hasCommunity = communityMe?.available === true;
  const [tab, setTab] = useState<PeopleTab>(params.tab === "everyone" ? "everyone" : "following");
  const communityNotice = hasCommunity ? memberNotice(communityMe.status) : null;
  const { choice } = useBoardChoice(hasCommunity);
  const { followers, isLoaded: isFollowersLoaded } = useFollowers(hasCommunity);
  const { refresh: refreshCommunity } = useCommunityActions();
  // Live cards open the owner's page when the following list names them.
  const { entries: followingEntries, isLoaded: isFollowingLoaded, problem: followingListProblem, refetch: refetchFollowing } = useFollowing(hasCommunity);
  // Community boards carry their owner's handle; friends' boards are matched to the following list.
  const handleForBoard = (board: SharedBoard) =>
    board.ownerHandle ??
    (hasCommunity ? handleForSharedBoard(board, followingEntries, { matchByName: authMode === "demo" }) : null);

  const {
    approveRequest,
    hasLoadedViewerBoards,
    isFetchingViewerBoards,
    isLoadingSharedBoards,
    refreshStaleSharing,
    rejectRequest,
    sharedBoards,
    sharedBoardsError,
    sharingState,
    communityBoardsProblem,
    hasLoadedCommunityBoards,
    refreshCommunityBoards,
    refreshSharedBoards,
    communityBoardsUpdatedAt,
  } = useFriends();
  // Community boards are not live: re-read them about once a minute while
  // this tab is on screen (the server allows 360 reads an hour), on focus and
  // on pull to refresh. Friends' boards stay live through Realtime.
  useFollowingBoards({ enabled: hasCommunity, poll: hasCommunity && isFocused });
  const [isPullRefreshing, setIsPullRefreshing] = useState(false);
  const pullToRefresh = useCallback(async () => {
    setIsPullRefreshing(true);
    try {
      await Promise.all([
        refreshSharedBoards(),
        hasCommunity ? refreshCommunity() : Promise.resolve(),
      ]);
    } finally {
      if (isMountedRef.current) setIsPullRefreshing(false);
    }
  }, [hasCommunity, isMountedRef, refreshCommunity, refreshSharedBoards]);
  useFocusEffect(
    useCallback(() => {
      if (hasCommunity && Date.now() - communityBoardsUpdatedAt > 15_000) {
        void refreshCommunityBoards();
      }
      // Only on focus: the timer handles the rest.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [hasCommunity]),
  );
  useFocusEffect(
    useCallback(() => {
      refreshStaleSharing();
    }, [refreshStaleSharing]),
  );

  const [isSharedBoardsEmptySettled, setIsSharedBoardsEmptySettled] = useState(false);
  const [visibleSharedBoards, setVisibleSharedBoards] = useState<SharedBoard[]>([]);
  const hasKnownSharedBoardsRef = useRef(false);
  const boardCardWidth = Math.max(320, Math.min(width - 40, 640));

  // Requests made with a share code in an older app version.
  const codeRequests = sharingState.pendingRequests;
  const { hasNewPendingRequests, markNewPendingRequestsSeen } = useFriendsRequestNotifications(sharingState.pendingRequests);
  useEffect(() => {
    if (isFocused && hasNewPendingRequests) markNewPendingRequestsSeen();
  }, [hasNewPendingRequests, isFocused, markNewPendingRequestsSeen]);
  const [activeRequest, setActiveRequest] = useState<{ id: string; action: "approve" | "reject" } | null>(null);
  const answerRequest = async (id: string, action: "approve" | "reject") => {
    setActiveRequest({ id, action });
    try {
      await (action === "approve" ? approveRequest(id) : rejectRequest(id));
      triggerPrimaryActionSuccessHaptic();
    } catch (error) {
      triggerPrimaryActionFailureHaptic();
      Alert.alert("That didn’t go through", formatFriendsError(error, "Check your connection and try again."));
    } finally {
      if (isMountedRef.current) setActiveRequest(null);
    }
  };

  const isSharedBoardsQueryBusy = isLoadingSharedBoards || isFetchingViewerBoards;
  const isSharedBoardsEmptySettling =
    sharedBoards.length === 0 &&
    hasLoadedViewerBoards &&
    !sharedBoardsError &&
    !isSharedBoardsQueryBusy &&
    !isSharedBoardsEmptySettled;
  const sharedBoardsForDisplay =
    sharedBoards.length > 0
      ? sharedBoards
      : !hasCommunity && visibleSharedBoards.length > 0 && !isSharedBoardsEmptySettled
        ? visibleSharedBoards
        : [];
  const { orderedBoards } = useFriendsBoardOrder(sharedBoardsForDisplay);
  const shouldHoldSharedBoardsEmptyState = shouldHoldFriendsEmptyState({
    hasError: Boolean(sharedBoardsError),
    hasKnownItems: hasKnownSharedBoardsRef.current || visibleSharedBoards.length > 0,
    hasLoadedOnce: hasLoadedViewerBoards,
    isEmptySettling: isSharedBoardsEmptySettling,
    isFetching: isSharedBoardsQueryBusy,
    itemCount: sharedBoards.length,
  });
  const hasBoards = sharedBoardsForDisplay.length > 0;
  // With the community, Following is two reads and the list of who I follow: all three decide.
  const followingProblem = sharedBoardsError ? classifyCommunityError(sharedBoardsError) : (communityBoardsProblem ?? followingListProblem);
  const isFollowingReady = isFollowingLoaded && hasLoadedCommunityBoards && hasLoadedViewerBoards;
  const isFollowingEmpty = hasCommunity && !hasBoards && !followingProblem && isFollowingReady;
  const showSharedBoardsLoadingCard = hasBoards
    ? !readyForBoards
    : hasCommunity
      ? !isFollowingReady && !followingProblem
      : shouldHoldSharedBoardsEmptyState;
  const showSharedBoardsErrorCard = hasCommunity
    ? !hasBoards && Boolean(followingProblem)
    : !shouldHoldSharedBoardsEmptyState && Boolean(sharedBoardsError);
  // The server's list also holds requests nobody has answered yet.
  const followed = followingEntries.filter((entry) => entry.status === "following");
  const showEmptyCard = hasCommunity
    ? isFollowingEmpty && followed.length === 0
    : isSharedBoardsEmptySettled && !hasBoards && !sharedBoardsError;
  const followingCount = onePerPerson(followed.map((entry) => ({ userId: entry.ownerUserId }))).length;
  const followerCount = onePerPerson(followers.map((entry) => ({ userId: entry.followerUserId }))).length;

  useEffect(() => {
    if (sharedBoards.length > 0) {
      hasKnownSharedBoardsRef.current = true;
      setVisibleSharedBoards(sharedBoards);
      setIsSharedBoardsEmptySettled(false);
      return;
    }

    if (sharedBoardsError || !hasLoadedViewerBoards || isSharedBoardsQueryBusy) {
      setIsSharedBoardsEmptySettled(false);
      return;
    }

    setIsSharedBoardsEmptySettled(false);
    const timeoutId = setTimeout(() => {
      if (isMountedRef.current) {
        setIsSharedBoardsEmptySettled(true);
        setVisibleSharedBoards([]);
      }
    }, SHARED_BOARDS_EMPTY_CONFIRM_DELAY_MS);

    return () => clearTimeout(timeoutId);
  }, [hasLoadedViewerBoards, isMountedRef, isSharedBoardsQueryBusy, sharedBoards, sharedBoardsError]);

  useEffect(() => {
    if (params.tab === "everyone" || params.tab === "following") setTab(params.tab);
  }, [params.tab]);

  const openPeople = (list: "following" | "followers") => {
    triggerNavigationHaptic();
    router.push(`/community/people?list=${list}` as Href);
  };

  const boardsSection = (
    <View style={{ gap: 18 }}>
      {showSharedBoardsLoadingCard ? <BoardsLoading width={boardCardWidth} /> : null}
      {showSharedBoardsErrorCard ? (
        hasCommunity && followingProblem ? (
          <ProblemCard
            onRetry={() => void Promise.all([refetchFollowing(), refreshCommunityBoards(), refreshSharedBoards()])}
            problem={followingProblem}
          />
        ) : (
          <GlassCard style={{ paddingHorizontal: 18, paddingVertical: 18 }}>
            <BodyCopy tone="error">{formatFriendsError(sharedBoardsError, "We couldn’t load the boards you follow.")}</BodyCopy>
          </GlassCard>
        )
      ) : null}
      {isFollowingEmpty && followed.length > 0 ? <FollowedWithoutBoards width={boardCardWidth} /> : null}
      {readyForBoards
        ? orderedBoards.map((board) => (
            <SharedBoardCard key={board.id} board={board} canFollow={hasCommunity} personHandle={handleForBoard(board)} width={boardCardWidth} />
          ))
        : null}
    </View>
  );

  return (
    <ScreenScrollView
      onScroll={(event) => {
        scrollOffsetRef.current = event.nativeEvent.contentOffset.y;
      }}
      ref={scrollRef}
      scrollEventThrottle={16}
      bottomInset={bottomInset}
      contentMaxWidth={520}
      contentContainerStyle={{ gap: 18, paddingTop: 20 }}
      refreshControl={
        <RefreshControl onRefresh={() => void pullToRefresh()} refreshing={isPullRefreshing} tintColor={theme.colors.textSecondary} />
      }
    >
      <ScreenSection style={{ gap: 18 }}>
        <View style={{ gap: 6 }}>
          <StudioTitle title="People" />
          {hasCommunity ? (
            <View style={{ flexDirection: "row", gap: 18 }}>
              <CountLink count={isFollowingLoaded ? followingCount : null} label="following" onPress={() => openPeople("following")} />
              <CountLink count={isFollowersLoaded ? followerCount : null} label={followerCount === 1 ? "follower" : "followers"} onPress={() => openPeople("followers")} />
            </View>
          ) : null}
        </View>

        {codeRequests.length > 0 ? (
          <View style={{ gap: 10 }}>
            <SectionLabel>Wants to see your board</SectionLabel>
            {codeRequests.map((request) => (
              <InlineRequestRow
                key={request.id}
                disableActions={activeRequest !== null}
                isApproving={activeRequest?.id === request.id && activeRequest.action === "approve"}
                isRejecting={activeRequest?.id === request.id && activeRequest.action === "reject"}
                onApprove={() => void answerRequest(request.id, "approve")}
                onReject={() => void answerRequest(request.id, "reject")}
                request={request}
              />
            ))}
          </View>
        ) : null}

        {community.problem ? <ProblemCard onRetry={() => void community.refetch()} problem={community.problem} /> : null}
        {communityNotice ? <Notice text={`${communityNotice.title}. ${communityNotice.body}`} tone="info" /> : null}
        {choice && shouldAskToShow(choice) ? <ShowBoardCard choice={choice} /> : null}

        {hasCommunity ? (
          <Segmented
            onChange={setTab}
            options={[
              { value: "following", label: "Following" },
              { value: "everyone", label: "Everyone" },
            ]}
            value={tab}
          />
        ) : null}

        {hasCommunity && tab === "everyone" ? (
          <View collapsable={false} ref={everyoneRef}>
            <EveryonePanel boardWidth={boardCardWidth} me={communityMe} />
          </View>
        ) : (
          <>
            {showEmptyCard ? (
              hasCommunity ? (
                <StateCard
                  actionLabel="See everyone"
                  body="Follow someone and their board shows up here."
                  icon="people-outline"
                  onAction={() => setTab("everyone")}
                  title="You don’t follow anyone yet"
                />
              ) : (
                <Body>No boards here yet.</Body>
              )
            ) : null}
            {boardsSection}
            {sharedBoardsForDisplay.length > 1 ? (
              <Button
                icon="options-outline"
                label="Arrange boards"
                onPress={() => {
                  triggerNavigationHaptic();
                  router.push("/friends-arrange");
                }}
                tone="secondary"
              />
            ) : null}
          </>
        )}
      </ScreenSection>
    </ScreenScrollView>
  );
}

/** I follow someone, but there is no board to draw: right after a follow for a moment, longer when the board is new. */
function FollowedWithoutBoards({ width }: { width: number }) {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), 2_500);
    return () => clearTimeout(timer);
  }, []);
  if (!settled) return <BoardsLoading width={width} />;
  return <StateCard body="Their board shows up here once it has sent its first day." icon="grid-outline" title="Nothing here yet" />;
}

function CountLink(props: { count: number | null; label: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityLabel={`${props.count ?? ""} ${props.label}`.trim()}
      accessibilityRole="button"
      hitSlop={10}
      onPress={props.onPress}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      <Text style={{ color: theme.colors.textSecondary, fontSize: 15, lineHeight: 20 }}>
        <Text style={{ color: theme.colors.textPrimary, fontWeight: "600" }}>{props.count ?? "·"}</Text> {props.label}
      </Text>
    </Pressable>
  );
}
