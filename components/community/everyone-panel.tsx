// Everyone: every shown board, the people I follow first, then the latest
// active, a page at a time. The order and what is left out come from the
// server. The search above it finds a shown board by name or habit.

import { Ionicons } from "@expo/vector-icons";
import { useIsFocused } from "@react-navigation/native";
import { useRouter, type Href } from "expo-router";
import { useEffect, useState } from "react";
import { Platform, Pressable, Text, TextInput, type TextStyle, View } from "react-native";

import { theme } from "@/constants/theme";
import { useBoardSearch, useEveryone } from "@/hooks/use-community";
import { withAlpha } from "@/lib/color";
import { personRoute } from "@/lib/community/links";
import { BOARD_SEARCH_MAX, isOwn, searchText } from "@/lib/community/rules";
import type { CommunityBoard, CommunityMe } from "@/lib/community/types";
import { triggerNavigationHaptic } from "@/lib/haptics";

import { BoardsLoading, CommunityBoardCard } from "./community-board-card";
import { Button, Notice, ProblemCard, StateCard } from "./community-ui";
import { FollowButton } from "./follow-button";

const SEARCH_AFTER_MS = 400;
// The whole field shows the focus; the browser would frame the text alone.
const NO_OUTLINE = Platform.OS === "web" ? ({ outlineStyle: "none" } as unknown as TextStyle) : null;

function BoardList({ boards, boardWidth, me }: { boards: CommunityBoard[]; boardWidth: number; me: CommunityMe }) {
  const router = useRouter();
  return boards.map((board) => (
    <CommunityBoardCard
      action={
        isOwn(board.ownerUserId, me) ? (
          <Text style={{ color: theme.colors.textTertiary, fontSize: 13, fontWeight: "500" }}>You</Text>
        ) : (
          <FollowButton
            boardCount={boards.filter((other) => other.ownerUserId === board.ownerUserId && !other.isFollowing).length}
            compact
            isFollowing={board.isFollowing}
            name={board.displayName}
            userId={board.ownerUserId}
          />
        )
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
      width={boardWidth}
    />
  ));
}

function SearchField({ onChange, value }: { onChange: (value: string) => void; value: string }) {
  const [isFocused, setIsFocused] = useState(false);
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        borderRadius: 14,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: withAlpha(theme.colors.textPrimary, isFocused ? 0.4 : 0.1),
        backgroundColor: withAlpha(theme.colors.textPrimary, 0.04),
        paddingLeft: 14,
        paddingRight: 4,
      }}
    >
      <Ionicons color={theme.colors.textTertiary} name="search" size={18} />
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
        style={{ flex: 1, minWidth: 0, minHeight: 48, color: theme.colors.textPrimary, fontFamily: theme.typography.body.fontFamily, fontSize: 16, ...NO_OUTLINE }}
        value={value}
      />
      {value ? (
        <Pressable
          accessibilityLabel="Clear search"
          accessibilityRole="button"
          onPress={() => onChange("")}
          style={({ pressed }) => ({ alignItems: "center", justifyContent: "center", width: 44, height: 44, opacity: pressed ? 0.6 : 1 })}
        >
          <Ionicons color={theme.colors.textTertiary} name="close-circle" size={18} />
        </Pressable>
      ) : null}
    </View>
  );
}

function SearchResults({ boardWidth, me, query }: { boardWidth: number; me: CommunityMe; query: string }) {
  const search = useBoardSearch(query);
  if (search.isLoading) return <BoardsLoading width={boardWidth} />;
  if (search.problem) return <ProblemCard onRetry={() => void search.refetch()} problem={search.problem} />;
  if (search.boards.length === 0) {
    return <StateCard body="Check the spelling. Hidden boards don’t show up in search." icon="search-outline" title={`Nobody found for “${query}”`} />;
  }
  return <BoardList boards={search.boards} boardWidth={boardWidth} me={me} />;
}

function AllBoards({ boardWidth, me }: { boardWidth: number; me: CommunityMe }) {
  const isFocused = useIsFocused();
  const everyone = useEveryone({ poll: isFocused });

  if (everyone.isLoading) {
    return <BoardsLoading width={boardWidth} />;
  }
  if (everyone.problem && everyone.boards.length === 0) {
    return <ProblemCard onRetry={() => void everyone.refetch()} problem={everyone.problem} />;
  }
  if (everyone.boards.length === 0) {
    return <StateCard body="Boards show up here once their owner has logged a day." icon="grid-outline" title="No boards yet" />;
  }

  return (
    <>
      <BoardList boards={everyone.boards} boardWidth={boardWidth} me={me} />
      {everyone.loadMoreProblem ? <Notice text={everyone.loadMoreProblem.title} tone="error" /> : null}
      {everyone.hasMore ? (
        <Button label="Show more" loading={everyone.isFetchingMore} onPress={everyone.loadMore} tone="secondary" />
      ) : null}
    </>
  );
}

export function EveryonePanel({ boardWidth, me }: { boardWidth: number; me: CommunityMe }) {
  const [text, setText] = useState("");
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
    <View style={{ gap: 16 }}>
      <SearchField onChange={setText} value={text} />
      {wanted === null || query === null ? (
        <AllBoards boardWidth={boardWidth} me={me} />
      ) : (
        <SearchResults boardWidth={boardWidth} me={me} query={query} />
      )}
    </View>
  );
}
