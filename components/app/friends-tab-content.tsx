import { useFocusEffect, useIsFocused } from "expo-router/react-navigation";
import { type Href, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Keyboard, Pressable, RefreshControl, type ScrollView, Text, useWindowDimensions, View, type ViewInstance, type ScrollViewInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { StudioTitle } from "@/components/app/studio-controls";
import { BOARD_GAP, BoardGrid, LineGrid } from "@/components/community/board-grid";
import { Avatar, Body, Button, Notice, ProblemCard, Segmented, StateCard } from "@/components/community/community-ui";
import { EveryonePanel, SearchField } from "@/components/community/everyone-panel";
import { FollowedBoardCard, FollowedBoardLine } from "@/components/community/followed-board-card";
import { NewFollowersLine } from "@/components/community/new-followers-line";
import { PeopleHeading } from "@/components/community/people-cards";
import { EveryoneLoading, FollowingLoading } from "@/components/community/people-loading";
import { PeopleSide } from "@/components/community/people-side";
import { ShowBoardQuestion } from "@/components/community/show-board-card";
import { TodayStrip } from "@/components/community/today-strip";
import { ScreenScrollView, ScreenSection } from "@/components/layout/screen-frame";
import { Appear } from "@/components/ui/appear";
import { Reveal } from "@/components/ui/reveal";
import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";
import { useCommunityActions, useCommunityMe, useFollowers, useFollowing, useFollowingBoards, usePeopleGate } from "@/hooks/use-community";
import { formatFriendsError, useFriends } from "@/hooks/use-friends";
import { useFriendsBoardOrder } from "@/hooks/use-friends-board-order";
import { useFriendsRequestNotifications } from "@/hooks/use-friends-request-notifications";
import { useIsMountedRef } from "@/hooks/use-is-mounted-ref";
import { classifyCommunityError, handleForSharedBoard, memberNotice, newFollowers, onePerPerson } from "@/lib/community/rules";
import { personRoute } from "@/lib/community/links";
import { withAlpha } from "@/lib/color";
import { byCheckIn, matchesPerson, onePerOwner } from "@/lib/community/today";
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
/** Boards that are there wait this long for the rest of the page, so that it appears in one piece. */
const WAIT_FOR_ALL_MS = 5_000;
/** The boards behind another tab, once that one has drawn itself. */
const DRAW_AHEAD_MS = 800;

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

export function FriendsTabContent(props: FriendsTabContentProps) {
  const { state } = usePeopleGate();
  return state === "ask" || state === "failed" ? <BeforePeople {...props} /> : <People {...props} />;
}

/** The whole page until it is known who sees my board: the question, or that it couldn't be read. */
function BeforePeople({ bottomInset = theme.layout.tabScrollBottom }: FriendsTabContentProps) {
  const wide = isWideWebLayout(useWindowDimensions().width);
  const { choice, problem, refetch, state } = usePeopleGate();
  return (
    <ScreenScrollView {...(wide ? WIDE_PAGE : { bottomInset, contentContainerStyle: { paddingTop: 20 }, contentMaxWidth: 520 })}>
      <ScreenSection style={{ gap: wide ? 36 : 24 }}>
        <View style={wide ? { minHeight: 48, justifyContent: "center" } : undefined}>
          <StudioTitle title="People" />
        </View>
        <View style={wide ? { width: 440, maxWidth: "100%", alignSelf: "center" } : undefined}>
          {state === "ask" && choice ? <ShowBoardQuestion choice={choice} /> : problem ? <ProblemCard onRetry={() => void refetch()} problem={problem} /> : null}
        </View>
      </ScreenSection>
    </ScreenScrollView>
  );
}

function People({ bottomInset = theme.layout.tabScrollBottom }: FriendsTabContentProps) {
  const router = useRouter();
  const isMountedRef = useIsMountedRef();
  const isFocused = useIsFocused();
  // On the iPhone the boards are drawn while another tab is open. Opened before that, the page comes first.
  // A browser makes the page when it is opened, then with everything on it.
  const [readyForBoards, setReadyForBoards] = useState(process.env.EXPO_OS === "web");
  useEffect(() => {
    if (readyForBoards) return;
    if (!isFocused) {
      const timer = setTimeout(() => setReadyForBoards(true), DRAW_AHEAD_MS);
      return () => clearTimeout(timer);
    }
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setReadyForBoards(true));
    });
    return () => cancelAnimationFrame(frame);
  }, [isFocused, readyForBoards]);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const scrollOffsetRef = useRef(0);
  const everyoneRef = useRef<ViewInstance>(null);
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
  const { state: gate } = usePeopleGate();
  // The server's switch: while it is off, this tab shows friends' boards only.
  const hasCommunity = communityMe?.available === true && gate === "open";
  const [tab, setTab] = useState<PeopleTab>(params.tab === "everyone" ? "everyone" : "following");
  const communityNotice = hasCommunity ? memberNotice(communityMe.status) : null;
  // The rows above the boards depend on both answers: drawn before them, everything would move down.
  const isSettingUp = gate === "loading";
  const { followers, isLoaded: isFollowersLoaded, problem: followersProblem, refetch: refetchFollowers, updatedAt: followersUpdatedAt } = useFollowers(hasCommunity, { poll: isFocused });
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
  } = useFriends({ live: false });
  // Community boards are not live: re-read them about once a minute while
  // this tab is on screen (the server allows 360 reads an hour), on focus and
  // on pull to refresh. Friends' boards stay live through Realtime.
  useFollowingBoards({ enabled: hasCommunity, poll: hasCommunity && isFocused });
  const [isPullRefreshing, setIsPullRefreshing] = useState(false);
  const [reads, setReads] = useState(0);
  const pullToRefresh = useCallback(async () => {
    setIsPullRefreshing(true);
    try {
      await Promise.all([
        refreshSharedBoards(),
        hasCommunity ? refreshCommunity() : Promise.resolve(),
      ]);
    } finally {
      if (isMountedRef.current) {
        setIsPullRefreshing(false);
        setReads((count) => count + 1);
      }
    }
  }, [hasCommunity, isMountedRef, refreshCommunity, refreshSharedBoards]);
  // The page stays while another tab is open: what counts is when each was read last, not when this was drawn.
  const readAtRef = useRef({ boards: 0, followers: 0 });
  useEffect(() => {
    readAtRef.current = { boards: communityBoardsUpdatedAt, followers: followersUpdatedAt };
  }, [communityBoardsUpdatedAt, followersUpdatedAt]);
  useFocusEffect(
    useCallback(() => {
      const readAt = readAtRef.current;
      if (hasCommunity && Date.now() - readAt.boards > 15_000) {
        void refreshCommunityBoards();
      }
      if (hasCommunity && readAt.followers > 0 && Date.now() - readAt.followers > 15_000) void refetchFollowers();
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
  const { isLoaded: isOrderLoaded, orderedBoards } = useFriendsBoardOrder(sharedBoardsForDisplay);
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
  // Shown with the notices. Without that answer, "No boards here yet" would be a guess.
  const communityProblem = communityMe ? null : community.problem;
  const followingProblem = sharedBoardsError ? classifyCommunityError(sharedBoardsError) : (communityBoardsProblem ?? followingListProblem);
  const isFollowingReady = isFollowingLoaded && hasLoadedCommunityBoards && hasLoadedViewerBoards;
  const isFollowingEmpty = hasCommunity && !hasBoards && !followingProblem && isFollowingReady;
  // One part drawn before the others would push them down or change places with them.
  const hasEverything = hasCommunity
    ? (hasLoadedViewerBoards || Boolean(sharedBoardsError)) &&
      (hasLoadedCommunityBoards || Boolean(communityBoardsProblem)) &&
      (isFollowingLoaded || Boolean(followingListProblem)) &&
      (isFollowersLoaded || Boolean(followersProblem))
    : true;
  const [hasWaited, setHasWaited] = useState(false);
  useEffect(() => {
    if (!hasBoards || hasEverything) return;
    const timer = setTimeout(() => setHasWaited(true), WAIT_FOR_ALL_MS);
    return () => clearTimeout(timer);
  }, [hasBoards, hasEverything]);
  // Boards once shown stay, also when a later read of something else fails and starts again.
  const [hasShownBoards, setHasShownBoards] = useState(false);
  const isLoading = !(hasBoards && hasShownBoards) && (isSettingUp || !isOrderLoaded || !readyForBoards || (hasBoards
    ? !hasEverything && !hasWaited
    : hasCommunity
      ? !isFollowingReady && !followingProblem
      : !communityProblem && shouldHoldSharedBoardsEmptyState));
  if (hasBoards && !isLoading && !hasShownBoards) setHasShownBoards(true);
  const showSharedBoardsErrorCard = hasCommunity
    ? !hasBoards && Boolean(followingProblem)
    : !communityProblem && !shouldHoldSharedBoardsEmptyState && Boolean(sharedBoardsError);
  // The server's list also holds requests nobody has answered yet.
  const followed = followingEntries.filter((entry) => entry.status === "following");
  const showEmptyCard = hasCommunity
    ? isFollowingEmpty && followed.length === 0
    : isSharedBoardsEmptySettled && !hasBoards && !sharedBoardsError && !communityProblem;
  const followingPeople = onePerPerson(followed.map((entry) => ({ ...entry, userId: entry.ownerUserId })));
  const followerRows = followers.map((entry) => ({ ...entry, userId: entry.followerUserId }));
  const followerPeople = onePerPerson(followerRows);
  const followingCount = followingPeople.length;
  const followerCount = followerPeople.length;
  // Only once both lists are known: otherwise someone I follow would show for a moment.
  const newPeople = hasCommunity && isFollowingLoaded ? newFollowers(followerRows, new Set(followingPeople.map((person) => person.userId))) : [];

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
      {orderedBoards.length > 0 ? (
        <>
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
        </>
      ) : null}
    </View>
  );

  const counts =
    hasCommunity || isSettingUp ? (
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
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
  // Under the tabs and part of what loads: the title and the tabs never move.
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
      <NewFollowersLine onPress={() => openPeople("followers")} people={newPeople} />
    </>
  );
  const boards =
    isSettingUp && tab === "everyone" ? (
      <EveryoneLoading />
    ) : hasCommunity && tab === "everyone" ? (
      <>
        {notices}
        <View collapsable={false} ref={everyoneRef}>
          <EveryonePanel reads={reads} search={wide ? search : undefined} />
        </View>
      </>
    ) : (
      <Reveal placeholder={<FollowingLoading people={isLoading ? followingCount : onePerOwner(orderedBoards).length} />} ready={!isLoading}>
        <View style={{ gap: wide ? 28 : 24 }}>
          {notices}
          {showEmptyCard ? (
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
          {isFinding ? null : (
            <TodayStrip
              boards={orderedBoards}
              handleFor={handleForBoard}
              onOpen={(handle) => {
                triggerNavigationHaptic();
                router.push(personRoute(handle) as Href);
              }}
              wide={wide}
            />
          )}
          {boardsSection}
          {sharedBoardsForDisplay.length > 1 && !isLong ? (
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
        </View>
      </Reveal>
    );
  const refreshControl = <RefreshControl onRefresh={() => void pullToRefresh()} refreshing={isPullRefreshing} tintColor={theme.colors.textSecondary} />;

  if (wide) {
    // Its place is kept while it loads, or the boards would get narrower.
    const hasSide = isLoading || followingCount > 0 || followerCount > 0;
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
              {boards}
            </View>
            {hasSide ? (
              <View style={{ width: 320 }}>
                {isLoading ? null : (
                  <Appear duration={280}>
                    <PeopleSide followers={followerPeople} following={tab === "following" ? [] : followingPeople} />
                  </Appear>
                )}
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
        <View style={{ gap: 12 }}>
          <StudioTitle title="People" />
          {counts}
        </View>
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
  if (!settled) return <FollowingLoading people={0} />;
  return <StateCard body="Their board shows up here once it has sent its first day." icon="grid" title="Nothing here yet" />;
}

function CountLink(props: { count: number | null; label: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityLabel={`${props.count ?? ""} ${props.label}`.trim()}
      accessibilityRole="button"
      hitSlop={4}
      onPress={props.onPress}
      style={({ pressed }) => ({
        minHeight: 36,
        flexDirection: "row",
        alignItems: "center",
        gap: 7,
        borderRadius: 18,
        paddingLeft: 14,
        paddingRight: 11,
        backgroundColor: withAlpha(theme.colors.textPrimary, pressed ? 0.18 : 0.1),
        opacity: props.count === null ? 0 : 1,
      })}
    >
      <Text style={{ color: theme.colors.textSecondary, fontSize: 15, lineHeight: 20 }}>
        <Text style={{ color: theme.colors.textPrimary, fontWeight: "600" }}>{props.count ?? 0}</Text> {props.label}
      </Text>
      <Icon color={theme.colors.textSecondary} name="chevron" size={12} />
    </Pressable>
  );
}
