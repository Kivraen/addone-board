// A community board card: the person, the habit, and the grid drawn by the
// shared grid components (buildBoardCells + DeviceBoardStage), never a
// drawing of its own. The server decides which boards reach it.

import { memo, type ReactNode, useEffect, useMemo, useState } from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";

import { DeviceBoardStage } from "@/components/board/device-board-stage";
import { GlassCard } from "@/components/ui/glass-card";
import { theme } from "@/constants/theme";
import { buildBoardCells, getMergedPalette } from "@/lib/board";
import { boardStatsForMode, type BoardStats } from "@/lib/board-stats";
import { withAlpha } from "@/lib/color";
import { communityBoardEntity } from "@/lib/community/board-entity";
import { quietBoardText } from "@/lib/community/rules";
import type { CommunityBoard } from "@/lib/community/types";
import type { PixelCellState } from "@/types/addone";

import { Avatar, Body } from "./community-ui";

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ alignItems: "center", flex: 1, gap: 3 }}>
      <Text style={{ color: theme.colors.textPrimary, fontSize: 19, fontWeight: "600", fontVariant: ["tabular-nums"] }}>{value}</Text>
      <Text style={{ color: theme.colors.textSecondary, fontSize: 12, textAlign: "center" }} numberOfLines={1}>{label}</Text>
    </View>
  );
}

function MetricDivider() {
  return <View style={{ width: 1, backgroundColor: withAlpha(theme.colors.textPrimary, 0.08), marginHorizontal: 6 }} />;
}

/**
 * The card's numbers for the board's mode: Goal as the Friends cards show it,
 * Simple as Home does.
 */
export function BoardMetrics({ stats }: { stats: BoardStats }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "stretch", paddingHorizontal: 18 }}>
      {stats.mode === "simple" ? (
        <>
          <Metric label="Streak" value={String(stats.streak)} />
          <MetricDivider />
          <Metric label="Last 30 days" value={`${stats.last30}/30`} />
        </>
      ) : (
        <>
          <Metric label="This week" value={`${stats.thisWeek}/${stats.thisWeekTarget}`} />
          <MetricDivider />
          <Metric label="Weeks at goal" value={String(stats.weeksAtGoal)} />
        </>
      )}
      <MetricDivider />
      <Metric label="Days logged" value={String(stats.daysLogged)} />
    </View>
  );
}

/** A tap anywhere on it opens the person. The header is the one that is read out. */
function OpensPerson(props: { children: ReactNode; onPress?: () => void; style?: ViewStyle }) {
  if (!props.onPress) return <View style={props.style}>{props.children}</View>;
  return (
    <Pressable accessible={false} focusable={false} onPress={props.onPress} style={props.style} tabIndex={-1}>
      {props.children}
    </Pressable>
  );
}

/** The top of every board card: who, which habit, and what can be done. */
export function BoardCardHeader(props: {
  action?: ReactNode;
  avatarUrl?: string | null;
  habitName?: string | null;
  name: string;
  onOpenPerson?: () => void;
}) {
  const person = (
    <>
      <Avatar name={props.name} size={44} url={props.avatarUrl} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={{ color: theme.colors.textPrimary, fontSize: 18, fontWeight: "600", letterSpacing: -0.4 }}>
          {props.name}
        </Text>
        <Text numberOfLines={1} style={{ color: theme.colors.textSecondary, fontSize: 13 }}>
          {props.habitName}
        </Text>
      </View>
    </>
  );
  const row = { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 12 } as const;

  // The button sits beside the link to the person, not inside it.
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 18 }}>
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

/** The shape of a board card while boards load. */
export function BoardCardSkeleton({ width }: { width: number }) {
  const palette = getMergedPalette("classic");
  const bar = (barWidth: number, height: number) => (
    <View style={{ width: barWidth, height, borderRadius: height / 2, backgroundColor: withAlpha(theme.colors.textPrimary, 0.08) }} />
  );
  return (
    <GlassCard style={{ gap: 14, paddingHorizontal: 0, paddingVertical: 16 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 18 }}>
        <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: withAlpha(theme.colors.textPrimary, 0.08) }} />
        <View style={{ gap: 8 }}>
          {bar(132, 14)}
          {bar(88, 10)}
        </View>
      </View>
      <View style={{ opacity: 0.6, paddingHorizontal: 8 }}>
        <DeviceBoardStage
          accentColor={palette.dayOn}
          cells={EMPTY_CELLS}
          maxGridWidth={Math.max(260, Math.min(width - 12, 460))}
          palette={palette}
        />
      </View>
      <View style={{ flexDirection: "row", justifyContent: "space-around", paddingHorizontal: 18, paddingVertical: 12 }}>
        {bar(56, 12)}
        {bar(56, 12)}
        {bar(56, 12)}
      </View>
    </GlassCard>
  );
}

const SLOW_AFTER_MS = 6_000;

/** Two empty boards while the list loads, and a line once it takes long. */
export function BoardsLoading({ width }: { width: number }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <View accessibilityLabel="Loading boards" accessibilityRole="progressbar" accessible style={{ gap: 16 }}>
      {slow ? <Body center tone="quiet">Still loading. Your connection may be slow.</Body> : null}
      <BoardCardSkeleton width={width} />
      <BoardCardSkeleton width={width} />
    </View>
  );
}

export const CommunityBoardCard = memo(function CommunityBoardCard(props: {
  board: CommunityBoard;
  width: number;
  onOpenPerson?: () => void;
  action?: ReactNode;
  /** The page already says whose board it is: only the habit is named. */
  onlyHabit?: boolean;
}) {
  const { board } = props;
  const entity = useMemo(() => communityBoardEntity(board), [board]);
  const cells = useMemo(() => (entity ? buildBoardCells(entity) : null), [entity]);
  const palette = getMergedPalette(entity?.paletteId ?? "classic", entity?.customPalette);
  const boardWidth = Math.max(260, Math.min(props.width - 12, 460));
  const stats = useMemo(() => (entity ? boardStatsForMode(entity) : null), [entity]);
  const quiet = quietBoardText(board.lastActivityAt);

  return (
    <GlassCard
      style={{
        gap: 14,
        paddingHorizontal: 0,
        paddingVertical: 16,
      }}
    >
      {props.onlyHabit ? (
        <Text numberOfLines={1} style={{ color: theme.colors.textPrimary, fontSize: 17, fontWeight: "600", letterSpacing: -0.3, paddingHorizontal: 18 }}>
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
          <View style={{ paddingHorizontal: 8 }}>
            <DeviceBoardStage accentColor={palette.dayOn} cells={cells} maxGridWidth={boardWidth} palette={palette} />
          </View>
          {stats ? <BoardMetrics stats={stats} /> : null}
          {quiet ? <Body center tone="quiet">{quiet}</Body> : null}
        </OpensPerson>
      ) : (
        <Text style={{ color: theme.colors.textSecondary, fontSize: 14, paddingHorizontal: 18 }}>Nothing on this board yet.</Text>
      )}
    </GlassCard>
  );
});
