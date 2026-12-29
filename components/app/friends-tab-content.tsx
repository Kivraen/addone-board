import { useFocusEffect, useIsFocused } from "expo-router/react-navigation";
import { type Href, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshControl, Text, useWindowDimensions, View } from "react-native";

import { StudioTitle } from "@/components/app/studio-controls";
import { BOARD_GAP, LineGrid, PeopleCards } from "@/components/community/board-grid";
import { Avatar, Body, Button, Notice, PersonRow, ProblemCard, StateCard } from "@/components/community/community-ui";
import { SearchField, useSomeToMeet } from "@/components/community/everyone-panel";
import { FollowedPersonCard, FollowedPersonLine } from "@/components/community/followed-board-card";
import { PeopleHeading } from "@/components/community/people-cards";
import { FindButton, FindCard, FOLLOWERS_LINE, FollowersLine } from "@/components/community/people-links";
import { FollowingLoading } from "@/components/community/people-loading";
import { PeopleSide } from "@/components/community/people-side";
import { ShowBoardQuestion } from "@/components/community/show-board-card";
import { ScreenScrollView, ScreenSection } from "@/components/layout/screen-frame";
import { Appear } from "@/components/ui/appear";
import { Reveal } from "@/components/ui/reveal";
import { Fold } from "@/components/ui/fold";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";
import { useCommunityActions, useCommunityMe, useFollowers, useFollowing, useFollowingBoards, usePeopleGate } from "@/hooks/use-community";
import { formatFriendsError, useFriends } from "@/hooks/use-friends";
import { useFriendsRequestNotifications } from "@/hooks/use-friends-request-notifications";
import { useIsMountedRef } from "@/hooks/use-is-mounted-ref";
import { personRoute } from "@/lib/community/links";
import { classifyCommunityError, handleForSharedBoard, memberNotice, newFollowers, onePerPerson } from "@/lib/community/rules";
import { checkedInToday, type FollowedPerson, followedPeople, matchesPerson } from "@/lib/community/today";
import { askFirst, showToast } from "@/lib/dialog";
import { shouldHoldFriendsEmptyState } from "@/lib/friends-state";
import { triggerNavigationHaptic, triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { isWideWebLayout, WIDE_PAGE } from "@/lib/web-layout";
import { DeviceShareRequest, SharedBoard } from "@/types/addone";

interface FriendsTabContentProps {
  bottomInset?: number;
}

/** Up to here every followed person is a card; with more, only who checked in today is, the latest ones. */
const ALL_AS_CARDS = 4;
/** From here on the list gets a search field. */
const SEARCH_FROM = 10;
const SHARED_BOARDS_EMPTY_CONFIRM_DELAY_MS = 3_500;
/** After a follow the board is read: until then nothing is said about there being none. */
const WITHOUT_CARD_AFTER_MS = 2_500;
/** Boards that are there wait this long for the rest of the page, so that it appears in one piece. */
const WAIT_FOR_ALL_MS = 5_000;
/** The boards while another tab is open, once that one has drawn itself. */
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
  const isBefore = state === "ask" || state === "failed";
  const wasBefore = useRef(isBefore);
  useEffect(() => {
    if (isBefore) wasBefore.current = true;
  });
  if (isBefore) return <BeforePeople {...props} />;
  return (
    // Once the question is answered, the page behind it comes up softly.
    <Appear disabled={!wasBefore.current} fill>
      <People {...props} />
    </Appear>
  );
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

/** What was read less long ago isn't read again when the page is opened. */
const FRESH_MS = 15_000;

/**
 * Sorted when the page is opened or pulled down, and once more with the read
 * that follows, if there is one: after that nobody moves while the page is being used.
 */
function useFollowedPeople(boards: SharedBoard[], { fewest, isFocused, readAt, reads }: { /** Cards of a long list on a day without check-ins. */ fewest: number; isFocused: boolean; readAt: number; reads: number }) {
  const visit = useRef({ count: 0, isFocused: false, isFresh: false, readAt });
  if (visit.current.isFocused !== isFocused) visit.current = { count: visit.current.count + 1, isFocused, isFresh: Date.now() - readAt <= FRESH_MS, readAt };
  const moment = [visit.current.count, reads, visit.current.isFresh || visit.current.readAt === readAt].join();
  const shown = useRef<{ cardCount: number; moment: string; people: FollowedPerson<SharedBoard>[] }>({ cardCount: 0, moment: "", people: [] });
  const isNew = shown.current.moment !== moment || shown.current.people.length === 0;
  const people = followedPeople(boards, isNew ? [] : shown.current.people);
  const doneCount = people.findIndex((person) => !person.boards.some((board) => checkedInToday(board)));
  const cardCount = isNew ? Math.min(ALL_AS_CARDS, Math.max(fewest, doneCount < 0 ? people.length : doneCount)) : shown.current.cardCount;
  shown.current = { cardCount, moment, people };
  return { cardCount, people };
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
  const { mode: authMode } = useAuth();

  const wide = isWideWebLayout(useWindowDimensions().width);
  const [search, setSearch] = useState("");
  const community = useCommunityMe();
  const communityMe = community.me;
  const { state: gate } = usePeopleGate();
  // The server's switch: while it is off, this tab shows friends' boards only.
  const hasCommunity = communityMe?.available === true && gate === "open";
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
    leaveSharedBoard,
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
  async function leaveBoard(board: SharedBoard) {
    if (!(await askFirst({ title: `Remove ${board.ownerName}’s board?`, body: "It leaves your list.", confirm: "Remove", destructive: true }))) return;
    try {
      await leaveSharedBoard({ deviceId: board.id, membershipId: board.viewerMembershipId });
      triggerPrimaryActionSuccessHaptic();
    } catch {
      triggerPrimaryActionFailureHaptic();
      showToast("The board wasn’t removed. Try again.", "error");
    }
  }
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
      if (hasCommunity && Date.now() - readAt.boards > FRESH_MS) {
        void refreshCommunityBoards();
      }
      if (hasCommunity && readAt.followers > 0 && Date.now() - readAt.followers > FRESH_MS) void refetchFollowers();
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
  const isLoading = !(hasBoards && hasShownBoards) && (isSettingUp || !readyForBoards || (hasBoards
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

  // Seen once, nobody is new any more until the next one comes.
  const [seenIds, setSeenIds] = useState<ReadonlySet<string>>(new Set());
  const newIds = new Set(newPeople.map((person) => person.userId).filter((id) => !seenIds.has(id)));
  const newCount = newIds.size;
  const followersNewestFirst = [...followerPeople].sort((a, b) => Number(newIds.has(b.userId)) - Number(newIds.has(a.userId)));
  const openFollowers = () => {
    triggerNavigationHaptic();
    setSeenIds(new Set([...seenIds, ...newIds]));
    router.push("/community/people" as Href);
  };
  const openFind = () => {
    triggerNavigationHaptic();
    router.push("/community/find" as Href);
  };
  const toFind = useSomeToMeet(hasCommunity);

  // One card or line for each person, with all their boards, as they stood when the page was opened.
  const { cardCount, people } = useFollowedPeople(sharedBoardsForDisplay, { fewest: wide ? 2 : 1, isFocused, readAt: communityBoardsUpdatedAt, reads });
  const isLong = people.length > ALL_AS_CARDS;
  const cards = isLong ? people.slice(0, cardCount) : people;
  const canFind = people.length >= SEARCH_FROM;
  const isFinding = canFind && search.trim() !== "";
  const lines = isFinding
    ? people.flatMap((person) => {
        // The board that was looked for stands for the person.
        const found = person.boards.find((board) => matchesPerson(search, { habit: board.habitName, handle: handleForBoard(board), name: board.ownerName }));
        return found ? [{ ...person, front: found.id }] : [];
      })
    : people.slice(cards.length);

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
      {sharedBoardsForDisplay.length > 0 ? (
        <>
          {isFinding ? null : (
            <PeopleCards people={cards} render={({ boards: theirs, front }) => <FollowedPersonCard boards={theirs} canFollow={hasCommunity} front={front} onLeave={hasCommunity ? undefined : leaveBoard} personHandle={handleForBoard(theirs[0])} />} />
          )}
          {isLong ? (
            <View style={{ gap: 6, paddingTop: isFinding ? 0 : 30 }}>
              {isFinding ? null : <PeopleHeading>More people</PeopleHeading>}
              {lines.length > 0 ? (
                <LineGrid>
                  {lines.map(({ boards: theirs, front, key }) => (
                    <FollowedPersonLine boards={theirs} canFollow={hasCommunity} front={front} key={key} onLeave={hasCommunity ? undefined : leaveBoard} personHandle={handleForBoard(theirs[0])} />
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

  // A long list of my own can be searched; without the community its field opens from the title.
  const searchField = canFind ? <SearchField hint={`Find in ${people.length} people`} onChange={setSearch} value={search} /> : null;
  const findButton = hasCommunity || isSettingUp ? <FindButton onPress={openFind} /> : null;
  // Its place is kept while it loads, or the boards would jump.
  const followersLine = isLoading && (hasCommunity || isSettingUp) ? (
    <View style={{ height: FOLLOWERS_LINE }} />
  ) : followerCount > 0 ? (
    <FollowersLine newCount={newCount} onPress={openFollowers} people={followersNewestFirst} />
  ) : null;
  // Part of what loads: the title never moves.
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
  const boards = (
    <Reveal placeholder={<FollowingLoading />} ready={!isLoading}>
      <View style={{ gap: wide ? 28 : 24 }}>
        {notices}
        {showEmptyCard ? (
          hasCommunity ? (
            <StateCard actionLabel="Find people" body="Follow someone and their board shows up here." icon="people" onAction={openFind} title="You don’t follow anyone yet" />
          ) : (
            <Body>No boards here yet.</Body>
          )
        ) : null}
        {boardsSection}
        {isFollowingReady && !isFinding ? <WithoutCard people={followingPeople.filter(({ handle, userId }) => !people.some(({ boards: theirs, key }) => key === userId || (handle !== null && handleForBoard(theirs[0]) === handle)))} /> : null}
        {hasCommunity && hasBoards && !isFinding ? <FindCard onPress={openFind} people={toFind} /> : null}
      </View>
    </Reveal>
  );
  const refreshControl = <RefreshControl onRefresh={() => void pullToRefresh()} refreshing={isPullRefreshing} tintColor={theme.colors.textSecondary} />;

  if (wide) {
    // Its place is kept while it loads, or the boards would get narrower.
    const hasSide = isLoading || followerCount > 0;
    return (
      <ScreenScrollView
        {...WIDE_PAGE}
        refreshControl={refreshControl}
      >
        <View style={{ gap: 36 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 24, minHeight: 48 }}>
            <StudioTitle title="People" />
            <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
              {searchField ? <View style={{ width: 280 }}>{searchField}</View> : null}
              {findButton}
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
                    <PeopleSide followers={followersNewestFirst} />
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
      bottomInset={bottomInset}
      contentMaxWidth={520}
      contentContainerStyle={{ gap: 18, paddingTop: 14 }}
      refreshControl={refreshControl}
    >
      <ScreenSection style={{ gap: 20 }}>
        <View>
          <StudioTitle action={findButton} title="People" />
          <Fold>{followersLine ? <View style={{ paddingTop: 10 }}>{followersLine}</View> : null}</Fold>
          <Fold>{searchField ? <View style={{ paddingTop: 14 }}>{searchField}</View> : null}</Fold>
        </View>
        {boards}
      </ScreenSection>
    </ScreenScrollView>
  );
}

/** Whom I follow without a board to draw yet: their page is the way to unfollow or block them. Someone just followed gets a card in a moment. */
function WithoutCard({ people }: { people: { avatarUrl: string | null; displayName: string; handle: string | null; userId: string }[] }) {
  const router = useRouter();
  const key = people.map((person) => person.userId).join(" ");
  const [settledKey, setSettledKey] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSettledKey(key), WITHOUT_CARD_AFTER_MS);
    return () => clearTimeout(timer);
  }, [key]);
  if (!key || settledKey !== key) return null;
  return (
    <LineGrid>
      {people.map((person) => (
        <PersonRow
          avatarUrl={person.avatarUrl}
          displayName={person.displayName}
          handle={person.handle}
          key={person.userId}
          onPress={person.handle ? () => router.push(personRoute(person.handle!) as Href) : undefined}
          subtitle="No board to see yet"
        />
      ))}
    </LineGrid>
  );
}

/** I follow someone, but there is no board to draw: right after a follow for a moment, longer when the board is new. */
function FollowedWithoutBoards() {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), WITHOUT_CARD_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!settled) return <FollowingLoading />;
  return <StateCard body="Their board shows up here once it has sent its first day." icon="grid" title="Nothing here yet" />;
}
