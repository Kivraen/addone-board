// A person's board in People, from what the server sends: the lights come from
// the shared grid code (buildBoardCells), never from a drawing of its own. The
// server decides which boards reach it.

import { memo, type ReactNode, useMemo } from "react";
import { Text, View } from "react-native";

import { theme } from "@/constants/theme";
import { buildBoardCells, getMergedPalette } from "@/lib/board";
import { boardStatsForMode, type BoardStats } from "@/lib/board-stats";
import { communityBoardEntity, keptUp } from "@/lib/community/board-entity";
import { quietBoardText } from "@/lib/community/rules";
import { checkedInToday } from "@/lib/community/today";
import type { CommunityBoard } from "@/lib/community/types";
import type { PixelCellState } from "@/types/addone";

import { MeetCard, PersonHero } from "./people-cards";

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

const EMPTY_CELLS: PixelCellState[][] = Array.from({ length: 8 }, () => Array.from({ length: 21 }, () => "future"));

export const CommunityBoardCard = memo(function CommunityBoardCard(props: {
  board: CommunityBoard;
  onOpenPerson?: () => void;
  action?: ReactNode;
  /** On the person's own page: the board as large as Home, without who it is. */
  onPersonPage?: boolean;
}) {
  const { board } = props;
  const entity = useMemo(() => communityBoardEntity(board), [board]);
  const cells = useMemo(() => (entity ? buildBoardCells(entity) : EMPTY_CELLS), [entity]);
  const palette = useMemo(() => getMergedPalette(entity?.paletteId ?? "classic", entity?.customPalette), [entity]);
  const stats = useMemo(() => (entity ? boardStatsForMode(entity) : null), [entity]);
  const shown = { cells, habit: board.habitName ?? "", palette, stats };
  const quiet = entity ? quietBoardText(board.lastActivityAt) : null;

  if (props.onPersonPage) {
    return <PersonHero {...shown} done={entity && !quiet ? checkedInToday(entity) : undefined} note={entity ? quiet : "Nothing on this board yet."} />;
  }
  return (
    <MeetCard
      {...shown}
      action={props.action}
      avatarUrl={board.avatarUrl}
      handle={board.handle}
      keptUp={entity ? keptUp(entity) : null}
      name={board.displayName}
      onOpen={props.onOpenPerson}
    />
  );
});
