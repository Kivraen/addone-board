// Everyone: every shown board, the people I follow first, then the latest
// active, a page at a time. The order and what is left out come from the
// server. The search above it finds a shown board by name or habit.

import { useIsFocused } from "@react-navigation/native";
import { useRouter, type Href } from "expo-router";
import { useEffect, useState } from "react";
import { Platform, Pressable, TextInput, type TextStyle, View } from "react-native";

import { Appear } from "@/components/ui/appear";
import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { useBoardSearch, useEveryone } from "@/hooks/use-community";
import { withAlpha } from "@/lib/color";
import { personRoute } from "@/lib/community/links";
import { BOARD_SEARCH_MAX, searchText } from "@/lib/community/rules";
import type { CommunityBoard } from "@/lib/community/types";
import { triggerNavigationHaptic } from "@/lib/haptics";

import { BoardGrid } from "./board-grid";
import { BoardsLoading, CommunityBoardCard } from "./community-board-card";
import { Button, Notice, ProblemCard, StateCard } from "./community-ui";
import { FollowButton } from "./follow-button";

const SEARCH_AFTER_MS = 400;
// The whole field shows the focus; the browser would frame the text alone.
const NO_OUTLINE = Platform.OS === "web" ? ({ outlineStyle: "none" } as unknown as TextStyle) : null;

function BoardList({ boards }: { boards: CommunityBoard[] }) {
  const router = useRouter();
  return (
    <BoardGrid>
      {boards.map((board) => (
        <CommunityBoardCard
          action={
            <FollowButton
              boardCount={boards.filter((other) => other.ownerUserId === board.ownerUserId && !other.isFollowing).length}
              compact
              isFollowing={board.isFollowing}
              name={board.displayName}
              userId={board.ownerUserId}
            />
          }
          board={board}
          key={board.boardId}
          onOpenPerson={
            board.handle
              ? () => {
                  triggerNavigationHaptic();
                  router.push(personRoute(board.handle!) as Href);
                }
              : undefined
          }
        />
      ))}
    </BoardGrid>
  );
}

export function SearchField({ onChange, value }: { onChange: (value: string) => void; value: string }) {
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
        accessibilityLabel="Search by name or habit"
        autoCapitalize="none"
        autoCorrect={false}
        maxLength={BOARD_SEARCH_MAX}
        onBlur={() => setIsFocused(false)}
        onChangeText={onChange}
        onFocus={() => setIsFocused(true)}
        placeholder="Search by name or habit"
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
  if (search.isLoading) return <BoardsLoading />;
  if (search.problem) return <ProblemCard onRetry={() => void search.refetch()} problem={search.problem} />;
  if (search.boards.length === 0) {
    return <StateCard body="Check the spelling. Hidden boards don’t show up in search." icon="search" title={`Nobody found for “${query}”`} />;
  }
  return (
    <Appear>
      <BoardList boards={search.boards} />
    </Appear>
  );
}

function AllBoards() {
  const isFocused = useIsFocused();
  const everyone = useEveryone({ poll: isFocused });

  if (everyone.isLoading) {
    return <BoardsLoading />;
  }
  if (everyone.problem && everyone.boards.length === 0) {
    return <ProblemCard onRetry={() => void everyone.refetch()} problem={everyone.problem} />;
  }
  if (everyone.boards.length === 0) {
    return <StateCard body="Other people’s boards show up here once they have logged a day." icon="grid" title="Nobody else here yet" />;
  }

  return (
    <>
      <Appear>
        <BoardList boards={everyone.boards} />
      </Appear>
      {everyone.loadMoreProblem ? <Notice text={everyone.loadMoreProblem.title} tone="error" /> : null}
      {everyone.hasMore ? (
        <Button label="Show more" loading={everyone.isFetchingMore} onPress={everyone.loadMore} tone="secondary" />
      ) : null}
    </>
  );
}

/** `search`: what is typed in a search field that the page shows elsewhere. */
export function EveryonePanel({ search }: { search?: string }) {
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
        <AllBoards />
      ) : (
        <SearchResults query={query} />
      )}
    </View>
  );
}
