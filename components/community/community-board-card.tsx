// A person's board in People, from what the server sends: the lights come from
// the shared grid code (buildBoardCells), never from a drawing of its own. The
// server decides which boards reach it.

import { memo, type ReactNode, useMemo } from "react";
import { Text, View } from "react-native";

import { FriendButton } from "@/components/nudges/friend-button";
import { theme } from "@/constants/theme";
import { useCheers } from "@/hooks/use-cheers";
import { useMyNudgeColor } from "@/hooks/use-my-color";
import { useNudgeLine } from "@/hooks/use-nudge-line";
import { useNudges } from "@/hooks/use-nudges";
import { buildBoardCells, getMergedPalette, todayCell } from "@/lib/board";
import { boardStatsForMode, type BoardStats } from "@/lib/board-stats";
import { hasCheered, timesCheered } from "@/lib/cheers";
import { communityBoardEntity, keptUp } from "@/lib/community/board-entity";
import { HIDDEN_BOARD_NOTE, quietBoardText } from "@/lib/community/rules";
import { checkedInToday, cheerOf, completedWeek } from "@/lib/community/today";
import type { CommunityBoard } from "@/lib/community/types";
import { lightOnBoard } from "@/lib/nudges";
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

/** What a small or large picture of the board is drawn from. */
export function lightsOf(board: CommunityBoard) {
  const entity = communityBoardEntity(board);
  return {
    entity,
    cells: entity ? buildBoardCells(entity) : EMPTY_CELLS,
    habit: board.habitName ?? "",
    palette: getMergedPalette(entity?.paletteId ?? "classic", entity?.customPalette),
  };
}

/** Done today, or not yet; undefined for a board that has been quiet for days. */
function doneToday(board: CommunityBoard, entity: ReturnType<typeof communityBoardEntity>) {
  return entity && !quietBoardText(board.lastActivityAt) ? checkedInToday(entity) : undefined;
}

/** What there is to cheer on it; nothing on a board that has been quiet for days. */
const toCheer = (board: CommunityBoard, entity: ReturnType<typeof communityBoardEntity>) => (entity && !quietBoardText(board.lastActivityAt) ? cheerOf(entity) : null);

/** Beside the name on a person's page, where the Following card has it: for the board in front, which plays it only when I follow it. Grey until they check in. */
export function PersonCheer({ board }: { board: CommunityBoard }) {
  const { cheers } = useCheers();
  const entity = communityBoardEntity(board);
  const cheer = toCheer(board, entity);
  const day = cheer ?? entity?.logicalToday;
  return (
    <FriendButton boardId={board.boardId} cheered={Boolean(day) && hasCheered(cheers, board.ownerUserId, day!, board.boardId)} day={day} icon name={board.displayName} ready={cheer !== null} userId={board.ownerUserId} />
  );
}

/** On Find people, in its list and its search: who it is and their boards. */
export const CommunityBoardCard = memo(function CommunityBoardCard(props: {
  /** All of one person. */
  boards: CommunityBoard[];
  /** The one of them that stands for the person: in front at first. */
  first: CommunityBoard;
  /** `boardId`: the board in front on the card. */
  onOpenPerson?: (boardId: string) => void;
  /** Where it is said what became of `action`. */
  said?: string;
  /** Far down the list: its "New" mark stands still. */
  isCalm?: boolean;
  /** `front`: the board in front on the card. */
  action?: (front: string) => ReactNode;
}) {
  const { first, isCalm } = props;
  const boards = useMemo(
    () =>
      props.boards.map((theirs) => {
        const { entity, ...lights } = lightsOf(theirs);
        return { ...lights, id: theirs.boardId, isNew: theirs.isNew && isCalm ? ("still" as const) : theirs.isNew, keptUp: entity ? keptUp(entity) : null };
      }),
    [isCalm, props.boards],
  );
  return (
    <MeetCard
      action={props.action}
      avatarUrl={first.avatarUrl}
      boards={boards}
      first={first.boardId}
      handle={first.handle}
      name={first.displayName}
      onOpen={props.onOpenPerson}
      said={props.said}
    />
  );
});

/** The boards on a person's own page, without who it is. */
export function PersonBoards({ boards, index, isHidden, onIndex }: { boards: CommunityBoard[]; /** The board in front. */ index: number; /** It isn't shown to everyone. */ isHidden: boolean; onIndex: (index: number) => void }) {
  const read = useMemo(
    () =>
      boards.map((board) => {
        const { entity, ...lights } = lightsOf(board);
        return {
          ...lights,
          about: toCheer(board, entity),
          ownerUserId: board.ownerUserId,
          done: doneToday(board, entity),
          id: board.boardId,
          note: entity ? quietBoardText(board.lastActivityAt) : "Nothing on this board yet.",
          stats: entity ? boardStatsForMode(entity) : null,
          today: entity ? todayCell(entity) : null,
          weekDone: entity !== null && !quietBoardText(board.lastActivityAt) && !checkedInToday(entity) && completedWeek(entity) !== null,
        };
      }),
    [boards],
  );
  const note = [isHidden ? HIDDEN_BOARD_NOTE : null, read[index].note].filter(Boolean).join(" ") || null;
  const { nudges } = useNudges();
  const color = useMyNudgeColor();
  const lineOf = useNudgeLine();
  const { cheers } = useCheers();
  const shown = read.map(({ about, ownerUserId, ...board }) => ({ ...board, cheered: about ? timesCheered(cheers, ownerUserId, about, board.id) : 0, nudge: lightOnBoard(nudges, board.id, board.done === true, color), ...lineOf(board.id, ownerUserId) }));
  return <PersonHero boards={shown} index={index} note={note} onIndex={onIndex} />;
}
