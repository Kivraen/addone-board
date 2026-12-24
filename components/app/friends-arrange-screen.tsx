import { useFocusEffect } from "expo-router/react-navigation";
import { Stack, useRouter } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { Pressable, useWindowDimensions, View } from "react-native";
import DragList, { DragListRenderItemInfo } from "react-native-draglist";
import { SafeAreaView } from "react-native-safe-area-context";

import { StudioAction, StudioBack, StudioHeader } from "@/components/app/studio-controls";
import { Body, LoadingCard, Notice, PersonRow, ProblemCard, StateCard } from "@/components/community/community-ui";
import { Icon, type IconName } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { useCommunityActions } from "@/hooks/use-community";
import { useFriends } from "@/hooks/use-friends";
import { useFriendsBoardOrder } from "@/hooks/use-friends-board-order";
import { useIsMountedRef } from "@/hooks/use-is-mounted-ref";
import { plainProblem } from "@/lib/device-command-messages";
import { showDialog } from "@/lib/dialog";
import { showProblem } from "@/lib/problem-dialog";
import { shouldHoldFriendsEmptyState } from "@/lib/friends-state";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { isWideWebLayout, WIDE_PAGE } from "@/lib/web-layout";
import { SharedBoard } from "@/types/addone";

function moveBoard<T>(items: T[], fromIndex: number, toIndex: number) {
  const nextItems = [...items];
  const [moved] = nextItems.splice(fromIndex, 1);
  nextItems.splice(toIndex, 0, moved);
  return nextItems;
}

function RowButton({ disabled, icon, label, onPress }: { disabled: boolean; icon: IconName; label: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({ alignItems: "center", justifyContent: "center", width: 44, height: 44, opacity: disabled ? 0.3 : pressed ? 0.5 : 1 })}
    >
      <Icon color={theme.colors.textSecondary} name={icon} size={18} />
    </Pressable>
  );
}

function ManageRow(
  props: DragListRenderItemInfo<SharedBoard> & {
    isArrangeMode: boolean;
    onMove: (from: number, to: number) => void;
    onOpenSettings: (board: SharedBoard) => void;
    onRemove: (board: SharedBoard) => void;
    removeBusy: boolean;
    total: number;
  },
) {
  const { index, isActive, item: board, onDragEnd, onDragStart, removeBusy } = props;
  const row = (
    <PersonRow
      avatarUrl={board.ownerAvatarUrl}
      displayName={board.ownerName}
      handle={board.ownerHandle ?? null}
      onPress={props.isArrangeMode ? undefined : () => props.onOpenSettings(board)}
      subtitle={board.celebrationEnabled ? board.habitName : `${board.habitName} · not shown on yours`}
    />
  );
  return (
    <View style={{ flexDirection: "row", alignItems: "center", opacity: isActive ? 0.8 : 1 }}>
      <View style={{ flex: 1, minWidth: 0 }}>{row}</View>
      {props.isArrangeMode && process.env.EXPO_OS === "web" ? (
        // Browsers: the drag list does not follow a mouse, and buttons work from a keyboard.
        <>
          <RowButton disabled={removeBusy || index === 0} icon="chevronUp" label={`Move ${board.ownerName} up`} onPress={() => props.onMove(index, index - 1)} />
          <RowButton disabled={removeBusy || index === props.total - 1} icon="chevronDown" label={`Move ${board.ownerName} down`} onPress={() => props.onMove(index, index + 1)} />
        </>
      ) : props.isArrangeMode ? (
        <Pressable
          accessibilityLabel={`Reorder ${board.ownerName}`}
          accessibilityRole="button"
          disabled={removeBusy}
          onPressIn={onDragStart}
          onPressOut={onDragEnd}
          style={{ alignItems: "center", justifyContent: "center", width: 44, height: 44 }}
        >
          <Icon color={theme.colors.textSecondary} name="drag" size={18} />
        </Pressable>
      ) : board.source === "community" ? null : (
        // A follow ends on People or the person's page.
        <RowButton disabled={removeBusy} icon="trash" label={`Remove ${board.ownerName}`} onPress={() => props.onRemove(board)} />
      )}
    </View>
  );
}

export function FriendsArrangeScreen() {
  const router = useRouter();
  const wide = isWideWebLayout(useWindowDimensions().width);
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
    <View style={{ gap: 16, marginBottom: 12 }}>
      <Body>A board you follow can show on yours for a moment when its owner completes a day.</Body>
      {showErrorBanner ? <Notice text="Some boards couldn’t be refreshed." tone="error" /> : null}
    </View>
  );

  useFocusEffect(
    useCallback(() => {
      void refreshViewerBoards();
    }, [refreshViewerBoards]),
  );

  const confirmRemove = useCallback(
    (board: SharedBoard) => {
      showDialog(`Remove ${board.ownerName}’s board?`, "It leaves your list.", [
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
                showProblem(
                  "The board wasn’t removed",
                  plainProblem(error, "Try again."),
                  error,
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
            maxWidth: wide ? WIDE_PAGE.contentMaxWidth + WIDE_PAGE.contentContainerStyle.paddingHorizontal * 2 : theme.layout.narrowContentWidth + theme.layout.pagePadding * 2,
            width: "100%",
            flex: 1,
            paddingHorizontal: wide ? WIDE_PAGE.contentContainerStyle.paddingHorizontal : theme.layout.pagePadding,
            paddingTop: wide ? WIDE_PAGE.contentContainerStyle.paddingTop : 6,
            paddingBottom: theme.layout.scrollBottom,
          }}
        >
          <StudioHeader
            action={
              data.length > 1 ? <StudioAction label={isArrangeMode ? "Done" : "Arrange"} onPress={() => setIsArrangeMode((current) => !current)} quiet={!isArrangeMode} /> : undefined
            }
            left={<StudioBack onPress={() => (router.canGoBack() ? router.back() : router.replace("/friends"))} />}
            title="Boards"
          />
          <View style={{ height: wide ? 36 : 16 }} />
          <View style={{ flex: 1, maxWidth: wide ? 640 : undefined }}>
          {showLoadingState ? <LoadingCard label="Loading boards…" /> : null}
          {showCommunityProblem ? (
            <ProblemCard onRetry={() => void refreshCommunityBoards()} problem={showCommunityProblem} />
          ) : null}

          {showErrorCard ? (
            <Notice text={sharedBoardsError instanceof Error ? sharedBoardsError.message : "The boards couldn’t be loaded."} tone="error" />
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
            <StateCard body="Follow someone and their board shows up here." icon="people" title="No boards yet" />
          ) : null}
          </View>
        </View>
      </SafeAreaView>
    </>
  );
}
