import { useFocusEffect, useIsFocused, useNavigationState, useRoute } from "expo-router/react-navigation";
import { type Href, useRouter } from "expo-router";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { RefreshControl, type ScrollViewInstance, Text, useWindowDimensions, View, type ViewInstance } from "react-native";
import Animated from "react-native-reanimated";

import { StudioAction, StudioTitle } from "@/components/app/studio-controls";
import { ArrangePeople } from "@/components/community/arrange-people";
import { BOARD_GAP, LineGrid, PeopleCards, SmallGrid } from "@/components/community/board-grid";
import { Avatar, Body, Button, Notice, PersonRow, ProblemCard, StateCard } from "@/components/community/community-ui";
import { SearchField, useSomeToMeet } from "@/components/community/everyone-panel";
import { FollowedBoardSmall, FollowedPersonCard, FollowedPersonLine } from "@/components/community/followed-board-card";
import { PeopleHeading } from "@/components/community/people-cards";
import { FindButton, FindCard, FOLLOWERS_LINE, FollowersLine, SortButton, ViewButton } from "@/components/community/people-links";
import { FollowingLoading } from "@/components/community/people-loading";
import { PeopleSide } from "@/components/community/people-side";
import { ShowBoardQuestion } from "@/components/community/show-board-card";
import { TAB_TOP, useTabRow } from "@/components/layout/page-bar";
import { ScreenScrollView, ScreenSection } from "@/components/layout/screen-frame";
import { Appear } from "@/components/ui/appear";
import { Reveal } from "@/components/ui/reveal";
import { Said } from "@/components/ui/said";
import { Covered } from "@/components/ui/covered";
import { Fold } from "@/components/ui/fold";
import { InSteps } from "@/components/ui/in-steps";
import { Swap } from "@/components/ui/swap";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";
import { useCommunityActions, useCommunityMe, useFollowers, useFollowing, useFollowingBoards, usePeopleGate } from "@/hooks/use-community";
import { formatFriendsError, useFriends } from "@/hooks/use-friends";
import { useFriendOrder } from "@/hooks/use-friend-order";
import { useFriendsRequestNotifications } from "@/hooks/use-friends-request-notifications";
import { useIsMountedRef } from "@/hooks/use-is-mounted-ref";
import { useTurn } from "@/hooks/use-turn";
import { personRoute } from "@/lib/community/links";
import { type AskedBoard, askedBoard, forgetAskedBoard, onAskedBoard, withAskedPerson } from "@/lib/community/open-on-people";
import { inMyOrder } from "@/lib/community/order";
import { classifyCommunityError, handleForSharedBoard, memberNotice, newFollowers, onePerPerson } from "@/lib/community/rules";
import { checkedInToday, type FollowedPerson, followedPeople, matchesPerson, namesOfSeveral } from "@/lib/community/today";
import { askFirst } from "@/lib/dialog";
import { hush, sayProblem } from "@/lib/said";
import { shouldHoldFriendsEmptyState } from "@/lib/friends-state";
import { triggerNavigationHaptic, triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { isWideWebLayout, WIDE_PAGE } from "@/lib/web-layout";
import { usePeopleViewStore } from "@/store/people-view";
import { DeviceShareRequest, SharedBoard } from "@/types/addone";

interface FriendsTabContentProps {
  bottomInset?: number;
}

/** Up to here every followed person is a card; with more, only who checked in today is, the latest ones. */
const ALL_AS_CARDS = 8;
/** Of the small cards, drawn before the others when the list changes: as many as a phone shows. */
const AT_ONCE = 6;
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
      <Said gap={14} of={`request ${props.request.id}`} />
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
    <ScreenScrollView {...(wide ? WIDE_PAGE : { bottomInset, contentMaxWidth: 520, tabTop: { title: "People" } })}>
      <ScreenSection style={wide ? { gap: 36 } : { paddingTop: 24 }}>
        {wide ? (
          <View style={{ minHeight: 48, justifyContent: "center" }}>
            <StudioTitle title="People" />
          </View>
        ) : null}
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
function useFollowedPeople(boards: SharedBoard[], { allAsCards, asked, fewest, isFocused, mine, readAt, reads }: { /** However many they are. */ allAsCards: boolean; /** The board tapped on Home: its person is a card. */ asked: AskedBoard | null; /** Cards of a long list on a day without check-ins. */ fewest: number; isFocused: boolean; /** My own order, or null. */ mine: string[] | null; readAt: number; reads: number }) {
  const visit = useRef<{ asked: number | null; count: number; isFocused: boolean; isFresh: boolean; readAt: number }>({ asked: null, count: 0, isFocused: false, isFresh: false, readAt });
  const { current: now } = visit;
  // As the page is left it stays as it is: it is still seen for a moment, and may come back from under another page.
  if (isFocused && !now.isFocused) visit.current = { asked: asked?.at ?? null, count: now.count + 1, isFocused, isFresh: Date.now() - readAt <= FRESH_MS, readAt };
  else if (!isFocused && now.isFocused) visit.current = { ...now, isFocused };
  if (asked && visit.current.asked !== asked.at) visit.current = { ...visit.current, asked: asked.at };
  const opened = visit.current;
  // Gone to one board, nobody moves above it, also not with what is read then. A pull sorts anew.
  const visitKey = opened.asked === null ? `${opened.count}` : `asked ${opened.asked}`;
  const moment = [visitKey, reads, allAsCards, mine?.join(" "), opened.asked !== null || opened.isFresh || opened.readAt === readAt].join();
  const shown = useRef<{ cardCount: number; moment: string; people: FollowedPerson<SharedBoard>[] }>({ cardCount: 0, moment: "", people: [] });
  const isNew = shown.current.moment !== moment || shown.current.people.length === 0;
  const sorted = followedPeople(boards, isNew ? [] : shown.current.people);
  const people = mine ? inMyOrder(sorted, ({ key }) => key, mine) : sorted;
  const doneCount = mine ? -1 : people.findIndex((person) => !person.boards.some((board) => checkedInToday(board)));
  const cardCount = allAsCards ? people.length : isNew ? Math.min(ALL_AS_CARDS, Math.max(fewest, doneCount < 0 ? people.length : doneCount)) : shown.current.cardCount;
  // Who was put first for this stays there for the rest of the visit.
  const all = withAskedPerson(people, cardCount, asked?.id ?? null);
  shown.current = { ...all, moment };
  return { ...all, visitKey };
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
      sayProblem(`leave ${board.id}`, "The board wasn’t removed. Try again.");
    }
  }
  // The server tells of a change at once (use-people-live). In case that is lost,
  // they are also read every 20 seconds while this tab is on screen (the server
  // allows 360 reads an hour), on focus and on pull to refresh.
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
    hush(`request ${id}`);
    setActiveRequest({ id, action });
    try {
      await (action === "approve" ? approveRequest(id) : rejectRequest(id));
      triggerPrimaryActionSuccessHaptic();
    } catch (error) {
      triggerPrimaryActionFailureHaptic();
      sayProblem(`request ${id}`, formatFriendsError(error, "That didn’t go through. Try again."));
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

  // Tapped on Home: the page opens at that board. A page opened from here comes back to the same place.
  const asked = useSyncExternalStore(onAskedBoard, askedBoard, () => null);
  const route = useRoute();
  const isOnTab = useNavigationState((tabs) => tabs.routes[tabs.index]?.key === route.key);
  useEffect(() => {
    if (isOnTab) return forgetAskedBoard;
  }, [isOnTab]);

  const { ids: mine, save, saved, turn: sortBy } = useFriendOrder("people");
  const { isArriving, isTurning, turn, turning } = useTurn();
  const { isSmall: wantsSmall, setIsSmall } = usePeopleViewStore();
  // Only where the button for it is.
  const isSmall = wantsSmall && hasCommunity;
  // One card or line for each person, with all their boards, as they stood when the page was opened.
  const { cardCount, people, visitKey } = useFollowedPeople(sharedBoardsForDisplay, { allAsCards: isSmall, asked, fewest: wide ? 2 : 1, isFocused, mine, readAt: communityBoardsUpdatedAt, reads });
  const isLong = people.length > ALL_AS_CARDS && !isSmall;
  const cards = isLong ? people.slice(0, cardCount) : people;
  const canFind = people.length >= SEARCH_FROM;
  const isFinding = canFind && search.trim() !== "";

  const scroll = useRef<ScrollViewInstance>(null);
  const putAt = useRef<(y: number) => void>(null);
  const askedCard = useRef<ViewInstance>(null);
  const isAway = useRef(false);
  const tabRow = useTabRow();
  const above = wide ? 24 : TAB_TOP + tabRow + 14;
  const askedAt = asked?.at;
  // A search from before gives way to it, once: from then on the field is the reader's again.
  const [clearedFor, setClearedFor] = useState<number>();
  if (askedAt !== undefined && clearedFor !== askedAt) {
    setClearedFor(askedAt);
    setSearch("");
  }
  // Before anything is drawn: the page is there already when it comes into sight. On the iPhone that is while Home still
  // shows; a browser knows no places on a page that is hidden, so there it is as the page opens.
  useLayoutEffect(() => {
    if (askedAt === undefined) {
      // The next visit begins at the top again.
      if (isOnTab && isAway.current) putAt.current?.(0);
      if (isOnTab) isAway.current = false;
      return;
    }
    if (isLoading) return;
    const go = (y: number) => {
      isAway.current = true;
      putAt.current?.(Math.max(0, y - above));
    };
    const page = scroll.current?.getInnerViewRef();
    const card = askedCard.current;
    if (!page || !card) return;
    if (process.env.EXPO_OS !== "web") card.measureLayout(page, (_x, y) => go(y));
    else if (isOnTab) go((card as unknown as HTMLElement).getBoundingClientRect().top - (page as unknown as HTMLElement).getBoundingClientRect().top);
    // Once for each tap: afterwards the page is the reader's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askedAt, isLoading, isOnTab]);
  // The cards make way for a short list to put in order, until "Done" or until the page is left.
  const [isArranging, setIsArranging] = useState(false);
  if (isArranging && (!isOnTab || people.length < 2)) setIsArranging(false);
  const alike = namesOfSeveral(people);
  const lines = isFinding
    ? people.flatMap((person) => {
        // The board that was looked for stands for the person.
        const found = person.boards.find((board) => matchesPerson(search, { habit: board.habitName, handle: handleForBoard(board), name: board.ownerName }));
        return found ? [{ ...person, front: found.id }] : [];
      })
    : people.slice(cards.length);

  const boardsSection = (
    <Animated.View pointerEvents={isTurning ? "none" : "auto"} style={[{ gap: BOARD_GAP }, turning]}>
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
          {isFinding ? null : isSmall ? (
            <InSteps all={wide || asked !== null} first={AT_ONCE} isHeld={isArriving && !wide} items={people}>
              {(some) => (
                <SmallGrid>
                  {some.flatMap(({ boards: theirs }) =>
                    theirs.map((board) => (
                      <View collapsable={false} key={board.id} ref={asked?.id === board.id ? askedCard : undefined} style={{ flex: 1 }}>
                        <FollowedBoardSmall board={board} personHandle={handleForBoard(board)} saysHandle={alike.has(board.ownerName)} />
                      </View>
                    )),
                  )}
                </SmallGrid>
              )}
            </InSteps>
          ) : (
            // Sorted another way, there can be more large cards: they just stand there, too.
            <PeopleCards people={isArriving && !wide ? cards.slice(0, 2) : cards} visit={`${visitKey} ${mine ? "mine" : "automatic"} ${isArriving}`} render={({ boards: theirs, front }) => {
              const isAsked = asked !== null && theirs.some(({ id }) => id === asked.id);
              return (
                <View collapsable={false} ref={isAsked ? askedCard : undefined}>
                  <FollowedPersonCard asked={isAsked ? asked : null} boards={theirs} canFollow={hasCommunity} front={front} onLeave={hasCommunity ? undefined : leaveBoard} personHandle={handleForBoard(theirs[0])} />
                </View>
              );
            }} />
          )}
          {(isLong || isFinding) && !(isArriving && !wide) ? (
            <View style={{ gap: 6, paddingTop: isFinding ? 0 : 30 }}>
              {isFinding ? null : <PeopleHeading>More people</PeopleHeading>}
              {lines.length > 0 ? (
                <InSteps all={wide || isFinding} first={AT_ONCE} items={lines}>
                  {(some) => (
                    <LineGrid>
                      {some.map(({ boards: theirs, front, key }) => (
                        <FollowedPersonLine boards={theirs} canFollow={hasCommunity} front={front} key={key} onLeave={hasCommunity ? undefined : leaveBoard} personHandle={handleForBoard(theirs[0])} />
                      ))}
                    </LineGrid>
                  )}
                </InSteps>
              ) : (
                <Body>Nobody you follow matches this.</Body>
              )}
            </View>
          ) : null}
        </>
      ) : null}
    </Animated.View>
  );

  // A long list of my own can be searched; without the community its field opens from the title.
  const searchField = canFind ? <SearchField hint={`Find in ${people.length} people`} onChange={setSearch} value={search} /> : null;
  const findButton = hasCommunity || isSettingUp ? <FindButton onPress={openFind} /> : null;
  const arrange = () => {
    triggerNavigationHaptic();
    setSearch("");
    setIsArranging(true);
    putAt.current?.(0);
  };
  const doneButton = <StudioAction label="Done" onPress={() => setIsArranging(false)} />;
  const sortButton = !isLoading && !isArranging && hasCommunity && people.length > 0 && !isFinding ? (
    <View style={{ flexDirection: "row", gap: 8 }}>
      <ViewButton
        isSmall={isSmall}
        onChange={(next) => {
          triggerNavigationHaptic();
          turn(() => setIsSmall(next));
        }}
      />
      {people.length > 1 ? <SortButton isMine={mine !== null} onArrange={arrange} onSort={(isMine) => (isMine && saved.length === 0 ? (save(people.map(({ key }) => key)), arrange()) : isMine !== (mine !== null) ? turn(() => sortBy(isMine)) : undefined)} /> : null}
    </View>
  ) : null;
  const arrangeHint = (
    // As high as what it makes way for.
    <View style={{ minHeight: wide && canFind ? 44 : FOLLOWERS_LINE, justifyContent: "center" }}>
      <Body>Home has its own order.</Body>
    </View>
  );
  // Its place is kept while it loads, or the boards would jump.
  const followersLine = isLoading && (hasCommunity || isSettingUp) ? (
    <View style={{ height: FOLLOWERS_LINE }} />
  ) : followerCount > 0 ? (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
      <FollowersLine newCount={newCount} onPress={openFollowers} people={followersNewestFirst} />
      {sortButton}
    </View>
  ) : sortButton ? (
    <View style={{ minHeight: FOLLOWERS_LINE, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
      <Body>{`Following ${people.length}`}</Body>
      {sortButton}
    </View>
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
    <Covered isOn={isArranging} cover={<ArrangePeople covered={wide ? 0 : bottomInset} handleOf={({ boards: theirs }) => (alike.has(theirs[0].ownerName) ? handleForBoard(theirs[0]) : null)} onSort={save} people={people} />}>
      {/* It goes and comes back with the cards: beside them, everything below it would move. */}
      {wide ? null : <Fold>{searchField ? <View style={{ marginTop: -6, paddingBottom: 20 }}>{searchField}</View> : null}</Fold>}
      <Reveal placeholder={<FollowingLoading isSmall={isSmall || (wantsSmall && isSettingUp)} />} ready={!isLoading}>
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
    </Covered>
  );
  const refreshControl = <RefreshControl onRefresh={() => void pullToRefresh()} refreshing={isPullRefreshing} tintColor={theme.colors.textSecondary} />;

  if (wide) {
    // Its place is kept while it loads, or the boards would get narrower.
    const hasSide = isLoading || followerCount > 0;
    return (
      <ScreenScrollView
        {...WIDE_PAGE}
        ref={scroll}
        putAt={putAt}
        refreshControl={refreshControl}
      >
        <View style={{ gap: 36 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 24, minHeight: 48 }}>
            <StudioTitle title="People" />
            <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
              <Swap end id={isArranging ? "arrange" : "sort"}>
                {isArranging ? (
                  arrangeHint
                ) : (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
                    {searchField ? <View style={{ width: 280 }}>{searchField}</View> : null}
                    {sortButton}
                  </View>
                )}
              </Swap>
              <Swap end id={isArranging ? "done" : "find"}>{isArranging ? doneButton : findButton}</Swap>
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
      ref={scroll}
      putAt={putAt}
      keepsFieldVisible={false}
      bottomInset={bottomInset}
      contentMaxWidth={520}
      refreshControl={refreshControl}
      tabTop={{ action: <Swap end id={isArranging ? "done" : "find"}>{isArranging ? doneButton : findButton}</Swap>, title: "People" }}
    >
      <ScreenSection style={{ gap: 20 }}>
        <View>
          <Fold>
            {followersLine || isArranging ? (
              // In one place, so that the list lies down exactly where the cards were.
              <View style={{ paddingTop: 16 }}>
                <Swap id={isArranging ? "arrange" : "line"} isWide>{isArranging ? arrangeHint : followersLine}</Swap>
              </View>
            ) : null}
          </Fold>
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
