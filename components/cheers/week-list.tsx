// The rows of "Friends this week" on Home: one for each habit of the people I follow, with their week as it lies on
// their board, and Cheer or Nudge at its end.

import { memo, type ReactNode, useRef, useState } from "react";
import { Text, useWindowDimensions, View } from "react-native";

import { Avatar } from "@/components/community/community-ui";
import { useStacked as useLargeText } from "@/components/community/people-cards";
import { FriendButton } from "@/components/nudges/friend-button";
import { CAN_HOLD } from "@/components/ui/hold-list";
import { Press } from "@/components/ui/press";
import { Shows } from "@/components/ui/shows";
import { Swap } from "@/components/ui/swap";
import { theme } from "@/constants/theme";
import { useCheers } from "@/hooks/use-cheers";
import { useNudgeLine } from "@/hooks/use-nudge-line";
import { shortTold } from "@/hooks/use-nudge-told";
import { accentOf } from "@/lib/accent";
import { getMergedPalette } from "@/lib/board";
import { hasCheered, timesCheered } from "@/lib/cheers";
import { withAlpha } from "@/lib/color";
import { inMyOrder } from "@/lib/community/order";
import { byOwner, cheerOf } from "@/lib/community/today";
import { type FriendWeek, friendWeek, weekRank, weekText } from "@/lib/community/week";
import { HOLDS_A_NAME } from "@/lib/measure";
import type { BoardPalette, SharedBoard } from "@/types/addone";

import { CheeredFace } from "./cheered-face";
import { MinusButton, Tile, WhenLifted } from "./lifted";

const c = theme.colors;
const LIGHT = 10;
const GAP = 3;
/** Before the light of the week, which is the bottom row on a board. */
const APART = 4;
const WIDTH = 8 * LIGHT + 7 * GAP + APART;
const BUTTON = 40;
const BESIDE = 12;
const FACE = 40;
/** Above and below a row whose week stands under the name. Not on the row itself: an iPhone takes the padding off before it counts the line's 50%, a browser doesn't. */
const PAD = 12;
const FILLS = { position: "absolute", top: 0, left: 0 } as const;
/** The line from a face down to the person's other habits. Opaque, because its parts lie over each other. */
const THREAD = "#2B2D30";
const THREADED = { position: "absolute", left: FACE / 2 - 1, width: 2, backgroundColor: THREAD } as const;
const LETTERS = ["M", "T", "W", "T", "F", "S", "S"];

/** With large text, or on the narrowest phones, the week stands under the name. */
function useStacked() {
  const { width } = useWindowDimensions();
  return useLargeText() || width < 350;
}

export interface PersonWeek {
  /** Their boards; the one that needs something first. */
  boards: { board: SharedBoard; week: FriendWeek }[];
  /** The board beside their face when the list was opened. */
  top: string;
  userId: string;
}

/** By the habit, however it was read: a friend from a share code and the same one kept from the last time have other `id`s. */
export const keyOfBoard = (board: SharedBoard) => board.boardId ?? board.id;

/** Each person once, whoever needs a nudge on top. */
function weeksOf(friends: SharedBoard[]): Omit<PersonWeek, "top">[] {
  const best = ({ boards }: Pick<PersonWeek, "boards">) => weekRank(boards[0].week);
  return byOwner(friends)
    .map((theirs) => {
      const boards = theirs.map((board) => ({ board, week: friendWeek(board) })).sort((a, b) => weekRank(a.week) - weekRank(b.week));
      return { boards, userId: boards[0].board.ownerUserId ?? boards[0].board.id };
    })
    .sort((a, b) => best(a) - best(b));
}

/** Whether these people, or the habits of one of them, would stand in another order if they were sorted now. */
export function wouldMove(shown: PersonWeek[], friends: SharedBoard[], mine: string[] | null) {
  const fresh = weeksOf(friends);
  const orderOf = (people: Pick<PersonWeek, "boards">[]) => people.flatMap(({ boards }) => boards.map(({ board }) => keyOfBoard(board))).join(" ");
  return orderOf(mine ? inMyOrder(fresh, ({ userId }) => userId, mine) : fresh) !== orderOf(shown);
}

/**
 * Rows stay where they stood when the list was opened: a check-in or a cheer moves nobody under a finger. `visit`:
 * another one sorts anew. `sort`: so does this, but the face of a person keeps its row. `mine`: my own order of people.
 */
export function useStillWeeks(friends: SharedBoard[], { mine, sort, visit }: { mine: string[] | null; sort: number; visit: string }): PersonWeek[] {
  const stood = useRef<{ order: string[]; sort: number; tops: Map<string, string>; visit: string }>({ order: [], sort, tops: new Map(), visit });
  if (stood.current.visit !== visit) stood.current = { order: [], sort, tops: new Map(), visit };
  if (stood.current.sort !== sort) stood.current = { ...stood.current, order: [], sort };
  const { order, tops } = stood.current;
  const place = ({ board }: { board: SharedBoard }) => (order.includes(keyOfBoard(board)) ? order.indexOf(keyOfBoard(board)) : order.length);
  const still = weeksOf(friends)
    .map((person) => ({ ...person, boards: [...person.boards].sort((a, b) => place(a) - place(b)) }))
    .sort((a, b) => place(a.boards[0]) - place(b.boards[0]));
  stood.current.order = still.flatMap(({ boards }) => boards.map(({ board }) => keyOfBoard(board)));
  return (mine ? inMyOrder(still, ({ userId }) => userId, mine) : still).map((person) => {
    const top = tops.get(person.userId) ?? keyOfBoard(person.boards[0].board);
    tops.set(person.userId, top);
    return { ...person, top };
  });
}

/** A column of their board, lying on its side: Monday to Sunday, then the light for the goal. */
function WeekLights({ palette, week }: { palette: BoardPalette; week: FriendWeek }) {
  const accent = accentOf(palette);
  const goal = accentOf({ dayOn: palette.weekSuccess });
  const lit = (color: string) => ({ backgroundColor: color, boxShadow: `0 0 6px ${withAlpha(color, 0.4)}` });
  const square = { width: LIGHT, height: LIGHT, borderRadius: 2.5 };
  const off = { backgroundColor: "#FFFFFF1C" };
  return (
    <View style={{ flexDirection: "row", gap: GAP }}>
      {week.days.map((isLit, day) =>
        // Only today's changes while somebody looks: it lights up softly.
        day === week.today ? (
          <View key={day} style={square}>
            <Shows on={!isLit} style={[square, FILLS, { borderWidth: 1.25, borderColor: "#FFFFFF80" }]} />
            <Shows on={isLit} style={[square, FILLS, lit(accent)]} />
          </View>
        ) : (
          <View key={day} style={[square, isLit ? lit(accent) : day < week.today ? { backgroundColor: "#FFFFFF3A" } : off]} />
        ),
      )}
      {week.goal === null ? null : (
        <View style={[square, off, { marginLeft: APART }]}>
          <Shows on={week.isReached} style={[square, FILLS, lit(goal)]} />
        </View>
      )}
    </View>
  );
}

function spoken(name: string, habit: string, week: FriendWeek, line: string) {
  const days = week.goal === null ? `${week.count} ${week.count === 1 ? "day" : "days"} this week` : `${week.count} of ${week.goal} days this week`;
  return [name, habit, days, week.done ? "checked in today" : "not yet today", week.isReached || week.isTight ? weekText(week).toLowerCase() : null, line === habit ? null : line].filter(Boolean).join(", ");
}

/** Beside a further habit: a turn from the line to its name. `goes`: on to the next habit. */
function Branch({ goes, stacked }: { goes: boolean; stacked: boolean }) {
  const { fontScale } = useWindowDimensions();
  // To the middle of the name. Stacked, that is its first line, and not the middle of the row.
  const height = stacked ? PAD + (18 * fontScale) / 2 : "50%";
  return (
    <>
      <View style={{ position: "absolute", top: 0, left: FACE / 2 - 1, width: 23, height, borderLeftWidth: 2, borderBottomWidth: 2, borderBottomLeftRadius: 12, borderColor: THREAD }} />
      <Shows on={goes} style={[THREADED, { top: 0, bottom: 0 }]} />
    </>
  );
}

interface WeekRowProps {
  board: SharedBoard;
  /** Another habit of this person stands below. */
  goes: boolean;
  isLifted: boolean;
  /** Another habit of the person above. */
  isMore: boolean;
  /** From the last time: nobody knows yet what came after. */
  isOld: boolean;
  /** Off Home: the first row of a person. */
  onLeave?: () => void;
  /** One place up or down, for a screen reader; everybody else holds the row. */
  onMove?: (by: number) => void;
  onOpen: () => void;
  userId: string;
  week: FriendWeek;
}

/**
 * One habit, with Cheer or Nudge at its end. While the list is put in order, `onLeave` has a button there, and a tap
 * opens nothing. The list is drawn with everything that is read; a row only when something in it is another.
 */
export function WeekRow({ onLeave, onMove, onOpen, ...row }: WeekRowProps) {
  const now = useRef({ onLeave, onMove, onOpen });
  now.current = { onLeave, onMove, onOpen };
  const [calls] = useState(() => ({ leave: () => now.current.onLeave?.(), move: (by: number) => now.current.onMove?.(by), open: () => now.current.onOpen() }));
  return <Row {...row} cheer={cheerOf(row.board)} onLeave={onLeave && calls.leave} onMove={onMove && calls.move} onOpen={calls.open} />;
}

type RowProps = WeekRowProps & { cheer: ReturnType<typeof cheerOf> };

/** The week and what there is to cheer are worked out anew each time. */
function isSameRow({ cheer, week, ...before }: RowProps, { cheer: nextCheer, week: nextWeek, ...now }: RowProps) {
  return (Object.keys(now) as (keyof typeof now)[]).every((name) => before[name] === now[name]) && JSON.stringify([cheer, week]) === JSON.stringify([nextCheer, nextWeek]);
}

const Row = memo(function Row({ board, cheer, goes, isLifted, isMore, isOld, onLeave, onMove, onOpen, userId, week: read }: RowProps) {
  const stacked = useStacked();
  // They may have done it since: said only once it is known.
  const week = isOld ? { ...read, isTight: false } : read;
  const { cheers } = useCheers();
  const { cheerSays, isOffline, says } = useNudgeLine()(board.boardId, userId);
  const about = cheer ?? board.logicalToday;
  const isCheered = cheer !== null && hasCheered(cheers, userId, cheer, board.boardId);
  const times = cheer !== null ? timesCheered(cheers, userId, cheer, board.boardId) : 0;
  const told = shortTold(cheerSays, times, says);
  const line = told?.text ?? board.habitName;
  // A check-in there may not have reached us.
  const unknown = isOffline && !week.done && !week.isReached;
  const said = unknown ? "Board offline" : weekText(week);
  const palette = getMergedPalette(board.paletteId, board.customPalette);
  const lights = (
    <View style={{ width: stacked ? undefined : WIDTH, gap: 6 }}>
      <WeekLights palette={palette} week={week} />
      <Swap id={said} soft>
        <Text maxFontSizeMultiplier={stacked ? undefined : 1.15} numberOfLines={1} style={{ color: unknown ? c.textTertiary : week.isTight ? c.statusWarning : week.isReached ? c.textPrimary : c.textSecondary, fontSize: 12.5, lineHeight: stacked ? undefined : 16, fontWeight: week.isReached || (week.isTight && !unknown) ? "600" : "500", letterSpacing: -0.15, fontVariant: ["tabular-nums"] }}>
          {said}
        </Text>
      </Swap>
    </View>
  );
  return (
    <View style={{ minHeight: isMore ? 56 : 68, flexDirection: "row", alignItems: "center", gap: BESIDE }}>
      {isMore ? <Branch goes={goes} stacked={stacked} /> : <Shows on={goes} style={[THREADED, { top: "50%", bottom: 0, marginTop: FACE / 2 + 5 }]} />}
      <Press
        // A finger that starts to scroll here doesn't dim the row. A quick tap still does.
        unstable_pressDelay={100}
        feedback={isLifted ? "none" : onLeave ? "touch" : "dim"}
        {...HOLDS_A_NAME}
        accessibilityActions={[...(onMove ? [{ name: "up", label: "Move up" }, { name: "down", label: "Move down" }] : []), ...(onLeave ? [{ name: "leave", label: "Remove from Home" }] : [])]}
        accessibilityHint={isLifted ? undefined : "Shows their board on People"}
        accessibilityLabel={spoken(board.ownerName, board.habitName, week, line)}
        accessibilityRole="button"
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === "up") onMove?.(-1);
          if (event.nativeEvent.actionName === "down") onMove?.(1);
          if (event.nativeEvent.actionName === "leave") onLeave?.();
        }}
        onPress={isLifted ? undefined : onOpen}
        style={{ flex: 1, minWidth: 0, minHeight: 50, flexDirection: "row", alignItems: "center", gap: 11, paddingVertical: stacked ? PAD : 0 }}
      >
        {isMore ? (
          <View style={{ width: FACE }} />
        ) : (
          // Without a hold the face is the handle: a finger there moves the person, not the page.
          <View style={isLifted && !CAN_HOLD ? ({ touchAction: "none" } as object) : null}>
            <CheeredFace cheered={isCheered} of={keyOfBoard(board)} size={FACE}>
              <Avatar name={board.ownerName} size={FACE} url={board.ownerAvatarUrl} />
            </CheeredFace>
          </View>
        )}
        <View key={stacked ? "stacked" : "beside"} style={{ flex: 1, minWidth: 0, flexDirection: stacked ? "column" : "row", alignItems: stacked ? "stretch" : "center", gap: stacked ? 8 : 11 }}>
          <View style={stacked ? null : { flex: 1, minWidth: 0 }}>
            {isMore ? null : <Text numberOfLines={stacked ? 2 : 1} style={{ color: c.textPrimary, fontSize: 16, lineHeight: 20, fontWeight: "600", letterSpacing: -0.3 }}>{board.ownerName}</Text>}
            {/* Counting on, only the number changes. */}
            <Swap id={told?.id ?? line}>
              <Text numberOfLines={stacked ? 2 : 1} style={{ color: told?.isError ? c.statusErrorMuted : c.textSecondary, fontSize: 14, lineHeight: 18, letterSpacing: -0.1, fontVariant: ["tabular-nums"] }}>{line}</Text>
            </Swap>
          </View>
          {lights}
        </View>
      </Press>
      <View style={{ width: BUTTON, minHeight: BUTTON, justifyContent: "center" }}>
        <WhenLifted lifted={onLeave ? <MinusButton label={`Remove ${board.ownerName} from Home`} onPress={onLeave} /> : null} liftedStyle={{ position: "absolute", inset: 0, justifyContent: "center" }}>
          <FriendButton key={keyOfBoard(board)} boardId={board.boardId} cheered={hasCheered(cheers, userId, about, board.boardId)} day={about} habit={board.habitName} icon name={board.ownerName} ready={cheer !== null} userId={userId} />
        </WhenLifted>
      </View>
    </View>
  );
}, isSameRow);

/** What the button at the end of a row takes. */
export const ROW_END = BUTTON + BESIDE;
/** And the face at its start. */
export const ROW_START = FACE + 6;

/** The heading, with the days over their lights. `actions`: in their place while the list is put in order. */
export function WeekHeading({ actions, children }: { actions: ReactNode; children: ReactNode }) {
  const stacked = useStacked();
  const today = (new Date().getDay() + 6) % 7;
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between" }}>
      {/* With large text there is room for only one of them. */}
      {stacked ? <WhenLifted>{children}</WhenLifted> : children}
      <WhenLifted lifted={actions} liftedStyle={{ position: "absolute", right: 0, bottom: 0 }}>
        {stacked ? null : (
          <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: WIDTH, marginRight: ROW_END, flexDirection: "row", gap: GAP }}>
            {LETTERS.map((letter, day) => (
              <Text allowFontScaling={false} key={day} style={{ width: LIGHT, textAlign: "center", color: day === today ? c.textPrimary : c.textTertiary, fontSize: 10.5, lineHeight: 16, fontWeight: "600" }}>{letter}</Text>
            ))}
          </View>
        )}
      </WhenLifted>
    </View>
  );
}

/** One person: the first row has the face and the name, a line leads down to more habits. */
export function PersonRows({ children, isFirst }: { children: ReactNode; isFirst: boolean }) {
  return (
    <View>
      {/* As high with it as without: whoever becomes the first one moves nobody. */}
      <WhenLifted style={{ position: "absolute", top: 0, left: 0, right: 0 }}>
        <Shows on={!isFirst} style={{ height: 1, backgroundColor: withAlpha(c.textPrimary, 0.08) }} />
      </WhenLifted>
      <Tile />
      {children}
    </View>
  );
}
