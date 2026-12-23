// A person's board in People: who, which habit, the board itself and its
// numbers. It stands on the page without a box, because the board already is
// one. The lights come from the shared grid code (buildBoardCells), never from
// a drawing of its own. The server decides which boards reach it.

import { memo, type ReactNode, useEffect, useMemo, useState } from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";

import { BoardPhoto } from "@/components/board/board-photo";
import { theme } from "@/constants/theme";
import { buildBoardCells, getMergedPalette } from "@/lib/board";
import { boardStatsForMode, type BoardStats } from "@/lib/board-stats";
import { withAlpha } from "@/lib/color";
import { communityBoardEntity } from "@/lib/community/board-entity";
import { quietBoardText } from "@/lib/community/rules";
import type { CommunityBoard } from "@/lib/community/types";
import type { PixelCellState } from "@/types/addone";

import { BoardGrid } from "./board-grid";
import { Avatar, Body } from "./community-ui";

function Metric({ label, total, value }: { label: string; total?: number; value: number }) {
  return (
    <View accessibilityLabel={`${label}, ${value}${total ? ` of ${total}` : ""}`} accessible style={{ gap: 1 }}>
      <Text numberOfLines={1} style={{ height: 29, color: theme.colors.textPrimary, fontSize: 24, lineHeight: 29, fontWeight: "500", letterSpacing: -0.8, fontVariant: ["tabular-nums"] }}>
        {value}
        {total ? <Text style={{ color: theme.colors.textTertiary, fontSize: 16, lineHeight: 29, fontWeight: "400", letterSpacing: -0.3 }}>{` / ${total}`}</Text> : null}
      </Text>
      <Text numberOfLines={1} style={{ color: theme.colors.textSecondary, fontSize: 13, lineHeight: 17, letterSpacing: -0.05 }}>{label}</Text>
    </View>
  );
}

/** The same three numbers Home shows for the board's mode. */
export function BoardMetrics({ stats }: { stats: BoardStats }) {
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 2 }}>
      {stats.mode === "simple" ? (
        <>
          <Metric label="Streak" value={stats.streak} />
          <Metric label="Days logged" value={stats.daysLogged} />
          <Metric label="Last 30 days" total={30} value={stats.last30} />
        </>
      ) : (
        <>
          <Metric label="This week" total={stats.thisWeekTarget} value={stats.thisWeek} />
          <Metric label="Weeks at goal" value={stats.weeksAtGoal} />
          <Metric label="Days logged" value={stats.daysLogged} />
        </>
      )}
    </View>
  );
}

/** A tap anywhere on it opens the person. The header is the one that is read out. */
export function OpensPerson(props: { children: ReactNode; onPress?: () => void; style?: ViewStyle }) {
  if (!props.onPress) return <View style={props.style}>{props.children}</View>;
  return (
    <Pressable accessible={false} focusable={false} onPress={props.onPress} style={props.style} tabIndex={-1}>
      {props.children}
    </Pressable>
  );
}

/** The top of every board: who, which habit, and what can be done. */
export function BoardCardHeader(props: {
  action?: ReactNode;
  avatarUrl?: string | null;
  habitName?: string | null;
  name: string;
  onOpenPerson?: () => void;
}) {
  const person = (
    <>
      <Avatar name={props.name} size={42} url={props.avatarUrl} />
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text numberOfLines={1} style={{ color: theme.colors.textPrimary, fontSize: 17, lineHeight: 22, fontWeight: "600", letterSpacing: -0.4 }}>
          {props.name}
        </Text>
        <Text numberOfLines={1} style={{ color: theme.colors.textSecondary, fontSize: 15, lineHeight: 19, letterSpacing: -0.15 }}>
          {props.habitName}
        </Text>
      </View>
    </>
  );
  const row = { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 12 } as const;

  // The button sits beside the link to the person, not inside it.
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
      {props.onOpenPerson ? (
        <Pressable
          accessibilityHint="Opens their page"
          accessibilityLabel={[props.name, props.habitName].filter(Boolean).join(", ")}
          accessibilityRole="button"
          onPress={props.onOpenPerson}
          style={({ pressed }) => ({ ...row, opacity: pressed ? 0.7 : 1 })}
        >
          {person}
        </Pressable>
      ) : (
        <View style={row}>{person}</View>
      )}
      {props.action}
    </View>
  );
}

const EMPTY_CELLS: PixelCellState[][] = Array.from({ length: 8 }, () => Array.from({ length: 21 }, () => "future"));

/** The shape of a board while boards load. */
export function BoardCardSkeleton() {
  const bar = (width: number, height: number) => (
    <View style={{ width, height, borderRadius: height / 2, backgroundColor: withAlpha(theme.colors.textPrimary, 0.07) }} />
  );
  return (
    <View style={{ gap: 14 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <View style={{ width: 42, height: 42, borderRadius: 21, backgroundColor: withAlpha(theme.colors.textPrimary, 0.07) }} />
        <View style={{ gap: 9 }}>
          {bar(120, 13)}
          {bar(84, 10)}
        </View>
      </View>
      <BoardPhoto cells={EMPTY_CELLS} dimmed palette={getMergedPalette("classic")} />
    </View>
  );
}

const SLOW_AFTER_MS = 6_000;

/** Two empty boards while the list loads, and a line once it takes long. */
export function BoardsLoading() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <View accessibilityLabel="Loading boards" accessibilityRole="progressbar" accessible style={{ gap: 28 }}>
      {slow ? <Body center tone="quiet">Still loading. Your connection may be slow.</Body> : null}
      <BoardGrid>
        <BoardCardSkeleton />
        <BoardCardSkeleton />
      </BoardGrid>
    </View>
  );
}

export const CommunityBoardCard = memo(function CommunityBoardCard(props: {
  board: CommunityBoard;
  onOpenPerson?: () => void;
  action?: ReactNode;
  /** The page already says whose board it is: only the habit is named. */
  onlyHabit?: boolean;
}) {
  const { board } = props;
  const entity = useMemo(() => communityBoardEntity(board), [board]);
  const cells = useMemo(() => (entity ? buildBoardCells(entity) : null), [entity]);
  const palette = useMemo(() => getMergedPalette(entity?.paletteId ?? "classic", entity?.customPalette), [entity]);
  const stats = useMemo(() => (entity ? boardStatsForMode(entity) : null), [entity]);
  const quiet = quietBoardText(board.lastActivityAt);

  return (
    <View style={{ gap: 14 }}>
      {props.onlyHabit ? (
        <Text accessibilityRole="header" numberOfLines={2} style={{ color: theme.colors.textPrimary, fontSize: 20, lineHeight: 25, fontWeight: "600", letterSpacing: -0.5 }}>
          {board.habitName}
        </Text>
      ) : (
        <BoardCardHeader
          action={props.action}
          avatarUrl={board.avatarUrl}
          habitName={board.habitName}
          name={board.displayName}
          onOpenPerson={props.onOpenPerson}
        />
      )}

      {cells && entity ? (
        <OpensPerson onPress={props.onOpenPerson} style={{ gap: 14 }}>
          <BoardPhoto cells={cells} palette={palette} />
          {stats ? <BoardMetrics stats={stats} /> : null}
          {quiet ? <Body tone="quiet">{quiet}</Body> : null}
        </OpensPerson>
      ) : (
        <>
          <BoardPhoto cells={EMPTY_CELLS} dimmed palette={palette} />
          <Body tone="quiet">Nothing on this board yet.</Body>
        </>
      )}
    </View>
  );
});
