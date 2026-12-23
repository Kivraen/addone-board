import { useFocusEffect, useIsFocused } from "@react-navigation/native";
import { type Href, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Keyboard, Pressable, RefreshControl, type ScrollView, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { StudioTitle } from "@/components/app/studio-controls";
import { BOARD_GAP, BoardGrid, LineGrid } from "@/components/community/board-grid";
import { BoardsLoading } from "@/components/community/community-board-card";
import { Avatar, Body, Button, Notice, ProblemCard, Segmented, StateCard } from "@/components/community/community-ui";
import { EveryonePanel, SearchField } from "@/components/community/everyone-panel";
import { FollowedBoardCard, FollowedBoardLine } from "@/components/community/followed-board-card";
import { PeopleHeading } from "@/components/community/people-cards";
import { PeopleSide } from "@/components/community/people-side";
import { askToShowBoard } from "@/components/community/show-board-card";
import { TodayStrip } from "@/components/community/today-strip";
import { ScreenScrollView, ScreenSection } from "@/components/layout/screen-frame";
import { Appear } from "@/components/ui/appear";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";
import { useBoardChoice, useCommunityActions, useCommunityMe, useFollowers, useFollowing, useFollowingBoards } from "@/hooks/use-community";
import { formatFriendsError, useFriends } from "@/hooks/use-friends";
import { useFriendsBoardOrder } from "@/hooks/use-friends-board-order";
import { useFriendsRequestNotifications } from "@/hooks/use-friends-request-notifications";
import { useIsMountedRef } from "@/hooks/use-is-mounted-ref";
import { classifyCommunityError, handleForSharedBoard, memberNotice, onePerPerson, shouldAskToShow } from "@/lib/community/rules";
import { personRoute } from "@/lib/community/links";
import { byCheckIn, matchesPerson } from "@/lib/community/today";
import { showToast } from "@/lib/dialog";
import { shouldHoldFriendsEmptyState } from "@/lib/friends-state";
import { triggerNavigationHaptic, triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { isWideWebLayout, WIDE_PAGE } from "@/lib/web-layout";
import { DeviceShareRequest, SharedBoard } from "@/types/addone";

type PeopleTab = "following" | "everyone";

interface FriendsTabContentProps {
  bottomInset?: number;
}

/** Up to here every followed board is a card; with more, only the latest check-ins are. */
const ALL_AS_CARDS = 4;
/** From here on the list gets a search field. */
const SEARCH_FROM = 10;
const SHARED_BOARDS_EMPTY_CONFIRM_DELAY_MS = 3_500;
/** The question about showing boards opens by itself once per start of the app. */
let askedToShow = false;

/** Someone with a code from an older app version asks to see my board. */
function RequestRow(props: { busy: "approve" | "reject" | null; disabled: boolean; onApprove: () => void; onReject: () => void; request: DeviceShareRequest }) {
  const name = props.request.requesterDisplayName;
  return (
    <View style={{ gap: 14 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <Avatar name={name} size={42} url={props.request.requesterAvatarUrl} />
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text numberOfLines={1} style={{ color: theme.colors.textPrimary, fontSize: 17, lineHeight: 22, fontWeight: "600", letterSpacing: -0.4 }}>{name}</Text>
          <Text numberOfLines={1} style={{ color: theme.colors.textSecondary, fontSize: 15, lineHeight: 19 }}>wants to see your board</Text>
        </View>
      </View>
      <View style={{ flexDirection: "row", gap: 10 }}>
        <View style={{ flex: 1 }}>
          <Button accessibilityLabel={`Decline ${name}`} disabled={props.disabled} label="Decline" loading={props.busy === "reject"} onPress={props.onReject} tone="secondary" />
        </View>
        <View style={{ flex: 1 }}>
          <Button accessibilityLabel={`Accept ${name}`} disabled={props.disabled} label="Accept" loading={props.busy === "approve"} onPress={props.onApprove} />
        </View>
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
    const subscription = Keyboard.addListener(process.env.EXPO_OS === "ios" ? "keyboardWillShow" : "keyboardDidShow", () => {
      everyoneRef.current?.measureInWindow((_x, y) => {
        scrollRef.current?.scrollTo({ y: Math.max(0, scrollOffsetRef.current + y - topInset - 12), animated: true });
      });
    });
    return () => subscription.remove();
  }, [isFocused, topInset]);
  const params = useLocalSearchParams<{ tab?: string | string[] }>();
  const { mode: authMode } = useAuth();

  const wide = isWideWebLayout(useWindowDimensions().width);
  const [search, setSearch] = useState("");
  const community = useCommunityMe();
  const communityMe = community.me;
  // The server's switch: while it is off, this tab shows friends' boards only.
  const hasCommunity = communityMe?.available === true;
  const [tab, setTab] = useState<PeopleTab>(params.tab === "everyone" ? "everyone" : "following");
  const communityNotice = hasCommunity ? memberNotice(communityMe.status) : null;
  const { choice, isLoading: isChoiceLoading } = useBoardChoice(hasCommunity);
  // The rows above the boards depend on both answers: drawn before them, everything would move down.
  const isSettingUp = community.isLoading || isChoiceLoading;
  const isUnanswered = shouldAskToShow(choice);
  useEffect(() => {
    // A computer has the question beside the boards.
    if (wide || !isFocused || !choice || !isUnanswered || askedToShow) return;
    // After the page has settled, so the question arrives on something.
    const timer = setTimeout(() => {
      askedToShow = true;
      askToShowBoard(choice);
    }, 700);
    return () => clearTimeout(timer);
  }, [choice, isFocused, isUnanswered, wide]);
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
      showToast(formatFriendsError(error, "That didn’t go through. Try again."), "error");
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
  const showSharedBoardsLoadingCard = isSettingUp || (hasBoards
    ? !readyForBoards
    : hasCommunity
      ? !isFollowingReady && !followingProblem
      : shouldHoldSharedBoardsEmptyState);
  const showSharedBoardsErrorCard = hasCommunity
    ? !hasBoards && Boolean(followingProblem)
    : !shouldHoldSharedBoardsEmptyState && Boolean(sharedBoardsError);
  // The server's list also holds requests nobody has answered yet.
  const followed = followingEntries.filter((entry) => entry.status === "following");
  const showEmptyCard = hasCommunity
    ? isFollowingEmpty && followed.length === 0
    : isSharedBoardsEmptySettled && !hasBoards && !sharedBoardsError;
  const followingPeople = onePerPerson(followed.map((entry) => ({ ...entry, userId: entry.ownerUserId })));
  const followerPeople = onePerPerson(followers.map((entry) => ({ ...entry, userId: entry.followerUserId })));
  const followingCount = followingPeople.length;
  const followerCount = followerPeople.length;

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

  const [find, setFind] = useState("");
  const isLong = orderedBoards.length > ALL_AS_CARDS;
  const latestFirst = isLong ? byCheckIn(orderedBoards) : orderedBoards;
  const cards = isLong ? latestFirst.slice(0, wide ? 2 : 1) : latestFirst;
  const canFind = orderedBoards.length >= SEARCH_FROM;
  const isFinding = canFind && find.trim() !== "";
  const lines = isFinding
    ? latestFirst.filter((board) => matchesPerson(find, { habit: board.habitName, handle: handleForBoard(board), name: board.ownerName }))
    : latestFirst.slice(cards.length);
  const findField = canFind ? <SearchField hint={`Find in ${orderedBoards.length} boards`} onChange={setFind} value={find} /> : null;

  const boardsSection = (
    <View style={{ gap: BOARD_GAP }}>
      {showSharedBoardsLoadingCard ? <BoardsLoading /> : null}
      {showSharedBoardsErrorCard ? (
        hasCommunity && followingProblem ? (
          <ProblemCard
            onRetry={() => void Promise.all([refetchFollowing(), refreshCommunityBoards(), refreshSharedBoards()])}
            problem={followingProblem}
          />
        ) : (
          <Notice text={formatFriendsError(sharedBoardsError, "We couldn’t load the boards you follow.")} tone="error" />
        )
      ) : null}
      {isFollowingEmpty && followed.length > 0 ? <FollowedWithoutBoards /> : null}
      {readyForBoards && !isSettingUp && orderedBoards.length > 0 ? (
        <Appear>
          {isFinding ? null : (
            <BoardGrid>
              {cards.map((board) => (
                <FollowedBoardCard key={board.id} board={board} canFollow={hasCommunity} personHandle={handleForBoard(board)} />
              ))}
            </BoardGrid>
          )}
          {isLong ? (
            <View style={{ gap: 6, paddingTop: isFinding ? 0 : 30 }}>
              {isFinding ? null : <PeopleHeading>More people</PeopleHeading>}
              {lines.length > 0 ? (
                <LineGrid>
                  {lines.map((board) => (
                    <FollowedBoardLine board={board} canFollow={hasCommunity} key={board.id} personHandle={handleForBoard(board)} />
                  ))}
                </LineGrid>
              ) : (
                <Body>Nobody you follow matches this.</Body>
              )}
            </View>
          ) : null}
        </Appear>
      ) : null}
    </View>
  );

  const counts =
    hasCommunity || isSettingUp ? (
      <View style={{ flexDirection: "row", gap: 18, minHeight: 20 }}>
        <CountLink count={isFollowingLoaded ? followingCount : null} label="following" onPress={() => openPeople("following")} />
        <CountLink count={isFollowersLoaded ? followerCount : null} label={followerCount === 1 ? "follower" : "followers"} onPress={() => openPeople("followers")} />
      </View>
    ) : null;
  const tabs =
    hasCommunity || isSettingUp ? (
      <Segmented
        onChange={setTab}
        options={[
          { value: "following", label: "Following" },
          { value: "everyone", label: "Everyone" },
        ]}
        value={tab}
      />
    ) : null;
  const notices = (
    <>
      {codeRequests.length > 0 ? (
        <View style={{ gap: 28, paddingBottom: 8, maxWidth: 480 }}>
          {codeRequests.map((request) => (
            <RequestRow
              busy={activeRequest?.id === request.id ? activeRequest.action : null}
              disabled={activeRequest !== null}
              key={request.id}
              onApprove={() => void answerRequest(request.id, "approve")}
              onReject={() => void answerRequest(request.id, "reject")}
              request={request}
            />
          ))}
        </View>
      ) : null}
      {community.problem ? <ProblemCard onRetry={() => void community.refetch()} problem={community.problem} /> : null}
      {communityNotice ? <Notice text={`${communityNotice.title}. ${communityNotice.body}`} tone="info" /> : null}
    </>
  );
  const boards =
    hasCommunity && tab === "everyone" ? (
      // Loads right away, but shows only once the line above it is known: the list doesn't move down.
      <View collapsable={false} ref={everyoneRef} style={{ opacity: isSettingUp ? 0 : 1 }}>
        <EveryonePanel search={wide ? search : undefined} />
      </View>
    ) : (
      <>
        {showEmptyCard && !isSettingUp ? (
          !hasCommunity ? (
            <Body>No boards here yet.</Body>
          ) : wide ? (
            // There is room for the people to choose from.
            <View style={{ gap: 32 }}>
              <Body>You don’t follow anyone yet. Follow someone here, and their board stays on this page.</Body>
              <EveryonePanel search="" />
            </View>
          ) : (
            <StateCard
              actionLabel="See everyone"
              body="Follow someone and their board shows up here."
              icon="people"
              onAction={() => setTab("everyone")}
              title="You don’t follow anyone yet"
            />
          )
        ) : null}
        {wide ? null : findField}
        {readyForBoards && !isSettingUp && !isFinding ? (
          <TodayStrip
            boards={orderedBoards}
            handleFor={handleForBoard}
            onOpen={(handle) => {
              triggerNavigationHaptic();
              router.push(personRoute(handle) as Href);
            }}
            wide={wide}
          />
        ) : null}
        {boardsSection}
        {sharedBoardsForDisplay.length > 1 && !isLong && !showSharedBoardsLoadingCard ? (
          <View style={wide ? { alignSelf: "flex-start" } : undefined}>
            <Button
              compact={wide}
              icon="sort"
              label="Arrange boards"
              onPress={() => {
                triggerNavigationHaptic();
                router.push("/friends-arrange");
              }}
              tone="secondary"
            />
          </View>
        ) : null}
      </>
    );
  const refreshControl = <RefreshControl onRefresh={() => void pullToRefresh()} refreshing={isPullRefreshing} tintColor={theme.colors.textSecondary} />;

  if (wide) {
    const question = isUnanswered ? choice : null;
    const hasSide = !isSettingUp && (question !== null || followingCount > 0 || followerCount > 0);
    return (
      <ScreenScrollView
        {...WIDE_PAGE}
        ref={scrollRef}
        refreshControl={refreshControl}
      >
        <View style={{ gap: 36 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 24, minHeight: 48 }}>
            <StudioTitle title="People" />
            <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
              {hasCommunity && tab === "everyone" ? (
                <View style={{ width: 280 }}>
                  <SearchField onChange={setSearch} value={search} />
                </View>
              ) : findField ? (
                <View style={{ width: 280 }}>{findField}</View>
              ) : null}
              {tabs ? <View style={{ width: 260 }}>{tabs}</View> : null}
            </View>
          </View>
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 56 }}>
            <View style={{ flex: 1, minWidth: 0, gap: 28 }}>
              {notices}
              {boards}
            </View>
            {hasSide ? (
              <View style={{ width: 320 }}>
                <PeopleSide choice={question} followers={followerPeople} following={tab === "following" ? [] : followingPeople} />
              </View>
            ) : null}
          </View>
        </View>
      </ScreenScrollView>
    );
  }

  return (
    <ScreenScrollView
      keepsFieldVisible={false}
      onScroll={(event) => {
        scrollOffsetRef.current = event.nativeEvent.contentOffset.y;
      }}
      ref={scrollRef}
      scrollEventThrottle={16}
      bottomInset={bottomInset}
      contentMaxWidth={520}
      contentContainerStyle={{ gap: 18, paddingTop: 20 }}
      refreshControl={refreshControl}
    >
      <ScreenSection style={{ gap: 24 }}>
        <View style={{ gap: 6 }}>
          <StudioTitle title="People" />
          {counts}
        </View>
        {notices}
        {choice && isUnanswered ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <View style={{ flex: 1 }}>
              <Body>{choice.boards > 1 ? "Your boards are hidden from everyone." : "Your board is hidden from everyone."}</Body>
            </View>
            <Button compact label="Change" onPress={() => askToShowBoard(choice)} tone="secondary" />
          </View>
        ) : null}
        {tabs}
        {boards}
      </ScreenSection>
    </ScreenScrollView>
  );
}

/** I follow someone, but there is no board to draw: right after a follow for a moment, longer when the board is new. */
function FollowedWithoutBoards() {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), 2_500);
    return () => clearTimeout(timer);
  }, []);
  if (!settled) return <BoardsLoading />;
  return <StateCard body="Their board shows up here once it has sent its first day." icon="grid" title="Nothing here yet" />;
}

function CountLink(props: { count: number | null; label: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityLabel={`${props.count ?? ""} ${props.label}`.trim()}
      accessibilityRole="button"
      hitSlop={10}
      onPress={props.onPress}
      style={({ pressed }) => ({ opacity: props.count === null ? 0 : pressed ? 0.6 : 1 })}
    >
      <Text style={{ color: theme.colors.textSecondary, fontSize: 15, lineHeight: 20 }}>
        <Text style={{ color: theme.colors.textPrimary, fontWeight: "600" }}>{props.count ?? 0}</Text> {props.label}
      </Text>
    </Pressable>
  );
}
