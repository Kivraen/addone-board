// Find people: people to meet, the latest active first, a page at a time, each
// with the same card. Who I already follow is on People and is left out here. The order comes from the server. The search above it finds any shown
// board, also of people I follow, by name, @username or habit.

import { useIsFocused } from "expo-router/react-navigation";
import { useRouter, type Href } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Keyboard, Platform, TextInput, type TextStyle, View } from "react-native";

import { Appear } from "@/components/ui/appear";
import { Icon } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { Reveal } from "@/components/ui/reveal";
import { theme } from "@/constants/theme";
import { useBoardSearch, useBoardsShownToMe, useEveryone } from "@/hooks/use-community";
import { withAlpha } from "@/lib/color";
import { personRoute } from "@/lib/community/links";
import { BOARD_SEARCH_MAX, searchText } from "@/lib/community/rules";
import { boardsOnCard, onePerOwner, toMeet, withMoreBoards } from "@/lib/community/today";
import type { CommunityBoard } from "@/lib/community/types";
import { triggerNavigationHaptic } from "@/lib/haptics";
import { MOTION } from "@/lib/motion";

import { BoardGrid } from "./board-grid";
import { CommunityBoardCard } from "./community-board-card";
import { Button, Notice, ProblemCard, StateCard } from "./community-ui";
import { asFollowable, FollowButton, followPlace } from "./follow-button";
import { EveryoneLoading } from "./people-loading";

const SEARCH_AFTER_MS = 400;
/** Fewer new people than this, and the next page is read without being asked. */
const ENOUGH = 4;
/** So many cards at the top may move. */
const LIVELY = 6;
/** The list waits for them, but not past this many boards read. */
const WAIT_UP_TO = 60;
// The whole field shows the focus; the browser would frame the text alone.
const NO_OUTLINE = Platform.OS === "web" ? ({ outlineStyle: "none" } as unknown as TextStyle) : null;

/** One card for each person, the board they used last in front. `boards` holds all of theirs that were read. */
function PeopleList({ boards, people }: { boards: CommunityBoard[]; people: CommunityBoard[] }) {
  const router = useRouter();
  const cards = useMemo(() => people.map((first) => ({ first, theirs: boardsOnCard(first, boards) })), [boards, people]);
  return (
    <BoardGrid>
      {cards.map(({ first, theirs }, index) => (
        <CommunityBoardCard
          action={(front) => (
            <FollowButton
              front={front}
              handle={first.handle}
              isFollowing={first.isFollowing}
              known={() => theirs.map(asFollowable)}
              name={first.displayName}
              userId={first.ownerUserId}
            />
          )}
          boards={theirs}
          first={first}
          isCalm={index >= LIVELY}
          key={first.ownerUserId}
          said={followPlace(first.ownerUserId)}
          onOpenPerson={
            first.handle
              ? (boardId) => {
                  triggerNavigationHaptic();
                  // Otherwise the search takes the keyboard back on the way back here.
                  Keyboard.dismiss();
                  router.push(personRoute(first.handle!, boardId) as Href);
                }
              : undefined
          }
        />
      ))}
    </BoardGrid>
  );
}

export function SearchField({ autoFocus, hint = "Name, @username or habit", onChange, value }: { /** It was opened to type in it. */ autoFocus?: boolean; hint?: string; onChange: (value: string) => void; value: string }) {
  const [isFocused, setIsFocused] = useState(false);
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        borderRadius: 14,
        borderCurve: "continuous",
        backgroundColor: withAlpha(theme.colors.textPrimary, isFocused ? 0.12 : 0.07),
        paddingLeft: 12,
      }}
    >
      <Icon color={theme.colors.textTertiary} name="search" size={17} />
      <TextInput
        accessibilityLabel={hint}
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus={autoFocus}
        maxLength={BOARD_SEARCH_MAX}
        onBlur={() => setIsFocused(false)}
        onChangeText={onChange}
        onFocus={() => setIsFocused(true)}
        placeholder={hint}
        placeholderTextColor={theme.colors.textTertiary}
        returnKeyType="search"
        style={{ flex: 1, minWidth: 0, minHeight: 44, color: theme.colors.textPrimary, fontFamily: theme.typography.body.fontFamily, fontSize: 17, letterSpacing: -0.3, ...NO_OUTLINE }}
        value={value}
      />
      {value ? (
        <Press
          accessibilityLabel="Clear search"
          accessibilityRole="button"
          onPress={() => onChange("")}
          style={{ alignItems: "center", justifyContent: "center", width: 44, height: 44 }}
        >
          <Icon color={theme.colors.textTertiary} name="clear" size={17} />
        </Press>
      ) : null}
    </View>
  );
}

function SearchResults({ query }: { query: string }) {
  const search = useBoardSearch(query);
  return (
    <Reveal placeholder={<EveryoneLoading />} ready={!search.isLoading}>
      <Found query={query} search={search} />
    </Reveal>
  );
}

function Found({ query, search }: { query: string; search: ReturnType<typeof useBoardSearch> }) {
  if (search.problem) return <ProblemCard onRetry={() => void search.refetch()} problem={search.problem} />;
  if (search.boards.length === 0) {
    return <StateCard body="Check the spelling. Hidden boards don’t show up in search." icon="search" title={`Nobody found for “${query}”`} />;
  }
  return <PeopleList boards={search.boards} key={query} people={onePerOwner(search.boards)} />;
}

/** Some of the people there are to follow, read ahead for the way to them, so that their page opens complete. */
export function useSomeToMeet(enabled: boolean): CommunityBoard[] {
  const { boards, hasMore, isFetchingMore, loadMore, loadMoreProblem } = useEveryone({ enabled, poll: false });
  const people = useMemo(() => onePerOwner(toMeet(boards, [])), [boards]);
  const isLooking = enabled && people.length < ENOUGH && boards.length < WAIT_UP_TO && hasMore && !loadMoreProblem;
  useEffect(() => {
    if (isLooking && !isFetchingMore) loadMore();
  }, [isFetchingMore, isLooking, loadMore]);
  return people;
}

function AllBoards() {
  const isFocused = useIsFocused();
  const everyone = useEveryone({ poll: isFocused });

  // Followed from here, a person stays in place until this list opens again.
  const before = useRef<CommunityBoard[]>([]);
  const people = useMemo(() => {
    const list = onePerOwner(toMeet(everyone.boards, before.current));
    before.current = list;
    return list;
  }, [everyone.boards]);
  // A card has every board that I see on their page, also one that isn't shown to everyone.
  const seen = useBoardsShownToMe();
  const boards = useMemo(() => withMoreBoards(everyone.boards, seen.boards), [everyone.boards, seen.boards]);

  // The server lists who I follow first, and a page can hold only more boards of
  // people already here: read on until there is someone new.
  const { hasMore, isFetchingMore, loadMore, loadMoreProblem } = everyone;
  const [wanted, setWanted] = useState(ENOUGH);
  const isLooking = people.length < wanted && hasMore && !loadMoreProblem;
  useEffect(() => {
    if (isLooking && !isFetchingMore) loadMore();
  }, [isFetchingMore, isLooking, loadMore]);

  // Once shown, the list stays while more is read.
  const [hasShown, setHasShown] = useState(false);
  const isReady = hasShown || (!everyone.isLoading && !seen.isLoading && !(isLooking && (people.length === 0 || everyone.boards.length < WAIT_UP_TO)));
  if (isReady && !hasShown) setHasShown(true);

  const showMore = () => {
    setWanted(people.length + 1);
    loadMore();
  };
  return (
    <Reveal placeholder={<EveryoneLoading />} ready={isReady}>
      <People boards={boards} everyone={everyone} isLoadingMore={isFetchingMore || isLooking} mayMissBoards={seen.failed} onShowMore={showMore} people={people} />
    </Reveal>
  );
}

function People({
  boards,
  everyone,
  isLoadingMore,
  mayMissBoards,
  onShowMore,
  people,
}: {
  /** What the cards are made of. */
  boards: CommunityBoard[];
  everyone: ReturnType<typeof useEveryone>;
  isLoadingMore: boolean;
  mayMissBoards: boolean;
  onShowMore: () => void;
  people: CommunityBoard[];
}) {
  if (everyone.problem && (everyone.boards.length === 0 || (people.length === 0 && !everyone.loadMoreProblem))) {
    return <ProblemCard onRetry={() => void everyone.refetch()} problem={everyone.problem} />;
  }
  if (people.length === 0 && !everyone.loadMoreProblem) {
    return everyone.boards.length > 0 ? (
      <StateCard body="New people show up here as soon as they show a board." icon="people" title="You follow everyone" />
    ) : (
      <StateCard body="Other people’s boards show up here as soon as they show them." icon="grid" title="Nobody else here yet" />
    );
  }

  return (
    <View style={{ gap: 28 }}>
      {everyone.problem && !everyone.loadMoreProblem ? <Notice text={`${everyone.problem.title}. This list may be out of date.`} tone="error" /> : null}
      {mayMissBoards && !everyone.problem ? <Notice text="Some boards couldn’t load. Someone may have more than you see here." tone="info" /> : null}
      <PeopleList boards={boards} people={people} />
      {everyone.loadMoreProblem ? <Notice text={everyone.loadMoreProblem.title} tone="error" /> : null}
      {everyone.hasMore ? (
        <Button label="Show more" loading={isLoadingMore} onPress={onShowMore} tone="secondary" />
      ) : null}
    </View>
  );
}

/**
 * `search`: what is typed in the page's search field.
 * `reads`: how often the page was refreshed by hand; each time the list takes the server's newest order.
 */
export function EveryonePanel({ reads = 0, search }: { reads?: number; search: string }) {
  const [query, setQuery] = useState<string | null>(null);
  const wanted = searchText(search);

  // Every search counts against an hourly limit, so it waits for a pause in the typing.
  useEffect(() => {
    if (wanted === null) {
      setQuery(null);
      return;
    }
    const timer = setTimeout(() => setQuery(wanted), SEARCH_AFTER_MS);
    return () => clearTimeout(timer);
  }, [wanted]);

  const isSearching = wanted !== null && query !== null;
  // The list is just there; what is found takes its place softly, and the list takes it back.
  const [hasSearched, setHasSearched] = useState(false);
  if (isSearching && !hasSearched) setHasSearched(true);
  return (
    <Appear disabled={!hasSearched} duration={MOTION.fade} key={isSearching ? "found" : "all"}>
      {isSearching ? <SearchResults query={query} /> : <AllBoards key={reads} />}
    </Appear>
  );
}
