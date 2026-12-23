import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect } from "@react-navigation/native";
import { Stack, useRouter } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Platform, Pressable, Text, View } from "react-native";
import DragList, { DragListRenderItemInfo } from "react-native-draglist";
import { SafeAreaView } from "react-native-safe-area-context";

import { FriendsRouteHeader } from "@/components/app/friends-route-header";
import { LoadingCard, ProblemCard, StateCard } from "@/components/community/community-ui";
import { GlassCard } from "@/components/ui/glass-card";
import { theme } from "@/constants/theme";
import { useCommunityActions } from "@/hooks/use-community";
import { useFriends } from "@/hooks/use-friends";
import { useFriendsBoardOrder } from "@/hooks/use-friends-board-order";
import { useIsMountedRef } from "@/hooks/use-is-mounted-ref";
import { getCelebrationTransitionOption } from "@/lib/celebration-transitions";
import { withAlpha } from "@/lib/color";
import { shouldHoldFriendsEmptyState } from "@/lib/friends-state";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { SharedBoard } from "@/types/addone";

function moveBoard<T>(items: T[], fromIndex: number, toIndex: number) {
  const nextItems = [...items];
  const [moved] = nextItems.splice(fromIndex, 1);
  nextItems.splice(toIndex, 0, moved);
  return nextItems;
}

function MoveButton({
  direction,
  disabled,
  name,
  onPress,
}: {
  direction: "down" | "up";
  disabled: boolean;
  name: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityLabel={`Move ${name} ${direction}`}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{
        alignItems: "center",
        backgroundColor: withAlpha(theme.colors.textPrimary, 0.04),
        borderRadius: theme.radius.full,
        height: 44,
        justifyContent: "center",
        opacity: disabled ? 0.35 : 1,
        width: 44,
      }}
    >
      <Ionicons color={theme.colors.textSecondary} name={direction === "up" ? "chevron-up" : "chevron-down"} size={20} />
    </Pressable>
  );
}

function ManageRow(
  props: DragListRenderItemInfo<SharedBoard> & {
    celebrationBusy: boolean;
    isArrangeMode: boolean;
    onMove: (from: number, to: number) => void;
    onOpenSettings: (board: SharedBoard) => void;
    onRemove: (board: SharedBoard) => void;
    removeBusy: boolean;
    total: number;
  },
) {
  const { item: board, isActive, onDragEnd, onDragStart } = props;
  const isBusy = props.celebrationBusy || props.removeBusy;
  const transition = getCelebrationTransitionOption(board.celebrationTransition);
  const initials =
    board.ownerName
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? "")
      .join("") || "A";

  return (
    <GlassCard
      style={{
        marginBottom: 10,
        opacity: isActive || isBusy ? 0.92 : 1,
        paddingHorizontal: 14,
        paddingVertical: 14,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <View
          style={{
            alignItems: "center",
            justifyContent: "center",
            width: 46,
            height: 46,
            borderRadius: theme.radius.full,
            backgroundColor: withAlpha(theme.colors.textPrimary, 0.08),
          }}
        >
          <Text
            style={{
              color: theme.colors.textPrimary,
              fontFamily: theme.typography.label.fontFamily,
              fontSize: 18,
              lineHeight: 22,
            }}
          >
            {initials}
          </Text>
        </View>

        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <View style={{ gap: 2 }}>
            <Text
              numberOfLines={1}
              style={{
                color: theme.colors.textPrimary,
                fontFamily: theme.typography.label.fontFamily,
                fontSize: 16,
                lineHeight: 20,
              }}
            >
              {board.ownerName}
            </Text>
            <Text
              numberOfLines={1}
              style={{
                color: theme.colors.textSecondary,
                fontFamily: theme.typography.label.fontFamily,
                fontSize: 13,
                lineHeight: 18,
              }}
            >
              {board.habitName}
            </Text>
            <Text
              numberOfLines={1}
              style={{
                color: board.celebrationEnabled ? theme.colors.accentAmber : theme.colors.textTertiary,
                fontFamily: theme.typography.body.fontFamily,
                fontSize: 12,
                lineHeight: 17,
              }}
            >
              {board.celebrationEnabled ? transition.label : "Board reveal off"}
            </Text>
          </View>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          {props.isArrangeMode && process.env.EXPO_OS === "web" ? (
            // Browsers: the drag list does not follow a mouse, and buttons work from a keyboard.
            <>
              <MoveButton
                direction="up"
                disabled={isBusy || props.index === 0}
                name={board.ownerName}
                onPress={() => props.onMove(props.index, props.index - 1)}
              />
              <MoveButton
                direction="down"
                disabled={isBusy || props.index === props.total - 1}
                name={board.ownerName}
                onPress={() => props.onMove(props.index, props.index + 1)}
              />
            </>
          ) : props.isArrangeMode ? (
            <Pressable
              disabled={isBusy}
              hitSlop={0}
              accessibilityLabel={"Reorder "+board.ownerName} accessibilityRole="button" onPressIn={onDragStart}
              onPressOut={onDragEnd}
              style={{
                alignItems: "center",
                justifyContent: "center",
                width: 44,
                height: 44,
                borderRadius: theme.radius.full,
                backgroundColor: withAlpha(theme.colors.textPrimary, 0.04),
                opacity: isBusy ? 0.6 : 1,
              }}
            >
              <Ionicons color={theme.colors.textSecondary} name="reorder-three-outline" size={20} />
            </Pressable>
          ) : (
            <>
              {props.celebrationBusy ? (
                <View
                  style={{
                    alignItems: "center",
                    justifyContent: "center",
                    width: 44,
                    height: 44,
                  }}
                >
                  <ActivityIndicator color={theme.colors.accentAmber} />
                </View>
              ) : (
                <Pressable
                  disabled={props.celebrationBusy}
                  hitSlop={0}
                  accessibilityLabel={"Reveal settings for "+board.ownerName} accessibilityRole="button" onPress={() => props.onOpenSettings(board)}
                  style={{
                    alignItems: "center",
                    justifyContent: "center",
                    width: 44,
                    height: 44,
                    borderRadius: theme.radius.full,
                    backgroundColor: withAlpha(theme.colors.textPrimary, 0.04),
                    opacity: props.celebrationBusy ? 0.6 : 1,
                  }}
                >
                  <Ionicons color={theme.colors.textSecondary} name="settings-outline" size={18} />
                </Pressable>
              )}
              {/* A follow ends on People or the person's page. */}
              {board.source === "community" ? null : <Pressable
                disabled={isBusy}
                hitSlop={0}
                accessibilityLabel={"Remove "+board.ownerName} accessibilityRole="button" onPress={() => props.onRemove(board)}
                style={{
                  alignItems: "center",
                  justifyContent: "center",
                  width: 44,
                  height: 44,
                  borderRadius: theme.radius.full,
                  backgroundColor: withAlpha(theme.colors.statusErrorMuted, 0.12),
                  opacity: isBusy ? 0.6 : 1,
                }}
              >
                {props.removeBusy ? (
                  <ActivityIndicator color={theme.colors.statusErrorMuted} />
                ) : (
                  <Ionicons color={theme.colors.statusErrorMuted} name="trash-outline" size={18} />
                )}
              </Pressable>}
            </>
          )}
        </View>
      </View>
    </GlassCard>
  );
}

export function FriendsArrangeScreen() {
  const router = useRouter();
  const isMountedRef = useIsMountedRef();
  const {
    communityBoardsProblem,
    hasCommunity,
    hasLoadedCommunityBoards,
    hasLoadedViewerBoards,
    isFetchingViewerBoards,
    isLeavingSharedBoard,
    isLoadingViewerBoards,
    leaveSharedBoard,
    refreshCommunityBoards,
    refreshViewerBoards,
    sharedBoards,
    sharedBoardsError,
  } = useFriends();
  const { unfollow } = useCommunityActions();
  const { orderedBoards, saveBoardOrder } = useFriendsBoardOrder(sharedBoards);
  const [activeRemoveMembershipId, setActiveRemoveMembershipId] = useState<string | null>(null);
  const [isArrangeMode, setIsArrangeMode] = useState(false);
  const data = useMemo(() => orderedBoards, [orderedBoards]);
  const reorder = async (fromIndex: number, toIndex: number) => {
    const nextData = moveBoard(data, fromIndex, toIndex);
    await saveBoardOrder(nextData.map((board) => board.id));
  };
  const enabledCelebrationCount = useMemo(
    () => data.filter((board) => board.celebrationEnabled).length,
    [data],
  );
  const hasBoards = data.length > 0;
  // The boards of people I follow load on their own: until they have, an empty list says nothing.
  const isWaitingForCommunityBoards = !hasBoards && hasCommunity && !hasLoadedCommunityBoards && !communityBoardsProblem;
  const showLoadingState =
    isWaitingForCommunityBoards ||
    shouldHoldFriendsEmptyState({
      hasLoadedOnce: hasLoadedViewerBoards,
      isFetching: isLoadingViewerBoards || isFetchingViewerBoards,
      itemCount: data.length,
    });
  const showErrorCard = !showLoadingState && !hasBoards && sharedBoardsError;
  const showCommunityProblem = !showLoadingState && !showErrorCard && !hasBoards && communityBoardsProblem;
  const showErrorBanner = !showLoadingState && hasBoards && sharedBoardsError;
  const listHeader = (
    <View style={{ gap: 10, marginBottom: 14 }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
        }}
      >
        <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 10 }}>
          <Pressable
            accessibilityRole="button"
            hitSlop={8}
            onPress={() =>
              Alert.alert(
                "Board reveals",
                "A friend's board can briefly appear on your device after they complete today's check-in. Open any board to turn reveals on or off, pick a transition, and preview it.",
                [{ text: "Close", style: "cancel" }],
              )
            }
            style={{
              alignItems: "center",
              justifyContent: "center",
              width: 32,
              height: 32,
              borderRadius: theme.radius.full,
              backgroundColor: withAlpha(theme.colors.textPrimary, 0.04),
            }}
          >
            <Ionicons color={theme.colors.textSecondary} name="information-circle-outline" size={18} />
          </Pressable>
          <View
            style={{
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: theme.radius.full,
              backgroundColor: withAlpha(theme.colors.textPrimary, 0.05),
            }}
          >
            <Text
              style={{
                color: theme.colors.textPrimary,
                fontFamily: theme.typography.label.fontFamily,
                fontSize: 12,
                lineHeight: 16,
              }}
            >
              {enabledCelebrationCount}/{data.length} on
            </Text>
          </View>
        </View>
        <Pressable
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => setIsArrangeMode((current) => !current)}
          style={{
            minHeight: 34,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: theme.radius.full,
            backgroundColor: isArrangeMode
              ? withAlpha(theme.colors.accentAmber, 0.16)
              : withAlpha(theme.colors.textPrimary, 0.05),
            paddingHorizontal: 14,
          }}
        >
          <Text
            style={{
              color: isArrangeMode ? theme.colors.accentAmber : theme.colors.textPrimary,
              fontFamily: theme.typography.label.fontFamily,
              fontSize: 14,
              lineHeight: 18,
            }}
          >
            {isArrangeMode ? "Done" : "Arrange"}
          </Text>
        </Pressable>
      </View>
      {showErrorBanner ? (
        <GlassCard style={{ paddingHorizontal: 14, paddingVertical: 14 }}>
          <Text
            selectable
            style={{
              color: theme.colors.statusErrorMuted,
              fontFamily: theme.typography.body.fontFamily,
              fontSize: theme.typography.body.fontSize,
              lineHeight: theme.typography.body.lineHeight,
            }}
          >
            {sharedBoardsError instanceof Error ? sharedBoardsError.message : "We couldn't refresh every board right now."}
          </Text>
        </GlassCard>
      ) : null}
    </View>
  );

  useFocusEffect(
    useCallback(() => {
      void refreshViewerBoards();
    }, [refreshViewerBoards]),
  );

  const confirmRemove = useCallback(
    (board: SharedBoard) => {
      Alert.alert("Remove shared board?", `Remove ${board.ownerName}'s board from this account?`, [
        {
          style: "cancel",
          text: "Cancel",
        },
        {
          style: "destructive",
          text: "Remove",
          onPress: () => {
            void (async () => {
              setActiveRemoveMembershipId(board.viewerMembershipId);

              try {
                if (board.source === "community" && board.ownerUserId) {
                  await unfollow.mutateAsync(board.ownerUserId);
                } else {
                  await leaveSharedBoard({
                    deviceId: board.id,
                    membershipId: board.viewerMembershipId,
                  });
                }
                triggerPrimaryActionSuccessHaptic();
              } catch (error) {
                triggerPrimaryActionFailureHaptic();
                Alert.alert(
                  "Couldn't remove board",
                  error instanceof Error ? error.message : "Try again.",
                );
              } finally {
                if (isMountedRef.current) {
                  setActiveRemoveMembershipId(null);
                }
              }
            })();
          },
        },
      ]);
    },
    [isMountedRef, leaveSharedBoard, unfollow],
  );

  const openBoardSettings = useCallback(
    (board: SharedBoard) => {
      router.push(`/friends-board/${board.viewerMembershipId}`);
    },
    [router],
  );

  return (
    <>
      <Stack.Screen options={{headerShown:false}}/>
      <SafeAreaView edges={["top","left","right","bottom"]} style={{ flex: 1, backgroundColor: theme.colors.bgBase }}>
        <View
          style={{
            alignSelf: "center",
            maxWidth: theme.layout.narrowContentWidth + theme.layout.pagePadding * 2,
            width: "100%",
            flex: 1,
            paddingHorizontal: theme.layout.pagePadding,
            paddingTop: 6,
            paddingBottom: theme.layout.scrollBottom,
          }}
        >
          {<FriendsRouteHeader
              onBack={() => {
                if (router.canGoBack()) {
                  router.back();
                  return;
                }

                router.replace("/friends");
              }}
              title="Manage boards"
            />}
          {showLoadingState ? <LoadingCard label="Loading boards…" /> : null}
          {showCommunityProblem ? (
            <ProblemCard onRetry={() => void refreshCommunityBoards()} problem={showCommunityProblem} />
          ) : null}

          {showErrorCard ? (
            <GlassCard style={{ paddingHorizontal: 16, paddingVertical: 16 }}>
              <Text
                selectable
                style={{
                  color: theme.colors.statusErrorMuted,
                  fontFamily: theme.typography.body.fontFamily,
                  fontSize: theme.typography.body.fontSize,
                  lineHeight: theme.typography.body.lineHeight,
                }}
              >
                {sharedBoardsError instanceof Error ? sharedBoardsError.message : "We couldn't load boards right now."}
              </Text>
            </GlassCard>
          ) : null}

          {!showLoadingState && hasBoards ? (
            <DragList
              data={data}
              keyExtractor={(item) => item.id}
              ListHeaderComponent={listHeader}
              onReordered={reorder}
              renderItem={(info) => (
                <ManageRow
                  {...info}
                  celebrationBusy={false}
                  isArrangeMode={isArrangeMode}
                  onMove={(from, to) => void reorder(from, to)}
                  onOpenSettings={openBoardSettings}
                  onRemove={confirmRemove}
                  removeBusy={isLeavingSharedBoard && activeRemoveMembershipId === info.item.viewerMembershipId}
                  total={data.length}
                />
              )}
              showsVerticalScrollIndicator={false}
            />
          ) : null}

          {!showLoadingState && !showErrorCard && !showCommunityProblem && !hasBoards ? (
            <StateCard body="Follow someone and their board shows up here." icon="people-outline" title="No boards yet" />
          ) : null}
        </View>
      </SafeAreaView>
    </>
  );
}
