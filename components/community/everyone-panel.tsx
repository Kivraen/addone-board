// Everyone: people to meet, the latest active first, a page at a time, each
// with the same card. Who I already follow is under Following and is left out
// here. The order comes from the server. The search above it finds any shown
// board, also of people I follow, by name, @username or habit.

import { useIsFocused } from "expo-router/react-navigation";
import { useRouter, type Href } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Keyboard, Platform, Pressable, TextInput, type TextStyle, View } from "react-native";

import { Icon } from "@/components/ui/icon";
import { Reveal } from "@/components/ui/reveal";
import { theme } from "@/constants/theme";
import { useBoardSearch, useEveryone } from "@/hooks/use-community";
import { withAlpha } from "@/lib/color";
import { personRoute } from "@/lib/community/links";
import { BOARD_SEARCH_MAX, searchText } from "@/lib/community/rules";
import { boardsOnCard, onePerOwner, toMeet } from "@/lib/community/today";
import type { CommunityBoard } from "@/lib/community/types";
import { triggerNavigationHaptic } from "@/lib/haptics";

import { BoardGrid } from "./board-grid";
import { CommunityBoardCard } from "./community-board-card";
import { Button, Notice, ProblemCard, StateCard } from "./community-ui";
import { FollowButton } from "./follow-button";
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
  // The boards of each card, in the order it showed them.
  const before = useRef(new Map<string, string[]>());
  const cards = useMemo(
    () =>
      people.map((first) => {
        const theirs = boardsOnCard(first, boards, before.current.get(first.ownerUserId) ?? []);
        before.current.set(first.ownerUserId, theirs.map((board) => board.boardId));
        return theirs;
      }),
    [boards, people],
  );
  return (
    <BoardGrid>
      {cards.map(([board, ...others], index) => (
        <CommunityBoardCard
          action={
            <FollowButton
              boardCount={[board, ...others].filter((theirs) => !theirs.isFollowing).length}
              compact
              isFollowing={board.isFollowing}
              name={board.displayName}
              userId={board.ownerUserId}
            />
          }
          board={board}
          isCalm={index >= LIVELY}
          key={board.ownerUserId}
          onOpenPerson={
            board.handle
              ? () => {
                  triggerNavigationHaptic();
                  // Otherwise the search takes the keyboard back on the way back here.
                  Keyboard.dismiss();
                  router.push(personRoute(board.handle!) as Href);
                }
              : undefined
          }
          others={others}
        />
      ))}
    </BoardGrid>
  );
}

export function SearchField({ hint = "Name, @username or habit", onChange, value }: { hint?: string; onChange: (value: string) => void; value: string }) {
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
        <Pressable
          accessibilityLabel="Clear search"
          accessibilityRole="button"
          onPress={() => onChange("")}
          style={({ pressed }) => ({ alignItems: "center", justifyContent: "center", width: 44, height: 44, opacity: pressed ? 0.6 : 1 })}
        >
          <Icon color={theme.colors.textTertiary} name="clear" size={17} />
        </Pressable>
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

function AllBoards() {
  const isFocused = useIsFocused();
  const everyone = useEveryone({ poll: isFocused });

  // Followed from here, a person stays in place until this list opens again.
  const before = useRef<string[]>([]);
  const people = useMemo(() => {
    const list = onePerOwner(toMeet(everyone.boards, before.current));
    before.current = list.map((board) => board.boardId);
    return list;
  }, [everyone.boards]);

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
  const isReady = hasShown || (!everyone.isLoading && !(isLooking && (people.length === 0 || everyone.boards.length < WAIT_UP_TO)));
  if (isReady && !hasShown) setHasShown(true);

  const showMore = () => {
    setWanted(people.length + 1);
    loadMore();
  };
  return (
    <Reveal placeholder={<EveryoneLoading />} ready={isReady}>
      <People everyone={everyone} isLoadingMore={isFetchingMore || isLooking} onShowMore={showMore} people={people} />
    </Reveal>
  );
}

function People({
  everyone,
  isLoadingMore,
  onShowMore,
  people,
}: {
  everyone: ReturnType<typeof useEveryone>;
  isLoadingMore: boolean;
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
      <PeopleList boards={everyone.boards} people={people} />
      {everyone.loadMoreProblem ? <Notice text={everyone.loadMoreProblem.title} tone="error" /> : null}
      {everyone.hasMore ? (
        <Button label="Show more" loading={isLoadingMore} onPress={onShowMore} tone="secondary" />
      ) : null}
    </View>
  );
}

/**
 * `search`: what is typed in a search field that the page shows elsewhere.
 * `reads`: how often the page was refreshed by hand; each time the list takes the server's newest order.
 */
export function EveryonePanel({ reads = 0, search }: { reads?: number; search?: string }) {
  const [ownText, setText] = useState("");
  const text = search ?? ownText;
  const [query, setQuery] = useState<string | null>(null);
  const wanted = searchText(text);

  // Every search counts against an hourly limit, so it waits for a pause in the typing.
  useEffect(() => {
    if (wanted === null) {
      setQuery(null);
      return;
    }
    const timer = setTimeout(() => setQuery(wanted), SEARCH_AFTER_MS);
    return () => clearTimeout(timer);
  }, [wanted]);

  return (
    <View style={{ gap: 28 }}>
      {search === undefined ? <SearchField onChange={setText} value={text} /> : null}
      {wanted === null || query === null ? (
        <AllBoards key={reads} />
      ) : (
        <SearchResults query={query} />
      )}
    </View>
  );
}
