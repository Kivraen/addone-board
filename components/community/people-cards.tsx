// The parts People is made of: someone's board in its own light, as a card, as
// one line of a long list, and as large as Home on their page. The board is
// always the real one (BoardPhoto), the numbers are the three of Home.

import { type ReactNode, useId, useMemo, useState } from "react";
import { Pressable, Text, useWindowDimensions, View } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";

import { BoardPhoto } from "@/components/board/board-photo";
import { CheerStage, CheerTarget } from "@/components/cheers/cheer-flight";
import { NudgeOnBoard } from "@/components/nudges/nudged-lights";
import { Lights, LIGHTS_WIDTH, SmallBoards } from "@/components/board/small-boards";
import { Appear } from "@/components/ui/appear";
import { Fold } from "@/components/ui/fold";
import { Icon } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { Said } from "@/components/ui/said";
import { Swap } from "@/components/ui/swap";
import { theme } from "@/constants/theme";
import { accentOf, onAccent } from "@/lib/accent";
import type { BoardLight } from "@/lib/nudges";
import { BOARD_PHOTO_HEIGHT, BOARD_PHOTO_WIDTH } from "@/lib/board-photo";
import { type CheerTold, shortTold } from "@/hooks/use-nudge-told";
import type { BoardStats } from "@/lib/board-stats";
import { cheeredText } from "@/lib/cheers";
import { withAlpha } from "@/lib/color";
import { HOLDS_A_NAME } from "@/lib/measure";
import { MOTION } from "@/lib/motion";
import { SECTION_HEADING } from "@/lib/web-a11y";
import type { BoardPalette, PixelCellState } from "@/types/addone";

import { BoardSwipe } from "./board-swipe";
import { Avatar } from "./community-ui";
import { NewBadge } from "./new-badge";

const c = theme.colors;
/** The frame of a card, also while it loads. */
export const CARD = { borderRadius: 30, borderCurve: "continuous", overflow: "hidden", borderWidth: 1, borderColor: "#FFFFFF12", backgroundColor: "#0F1012" } as const;
/** The space above a card's board and below it: the same on both sides. */
export const CARD_AIR = 20;

/** With very large text nothing fits beside a name or a habit any more: it goes below. */
export function useStacked() {
  return useWindowDimensions().fontScale >= 1.5;
}

export interface PersonBoard {
  avatarUrl?: string | null;
  cells: PixelCellState[][];
  /** The Cheer button of today. */
  cheer?: ReactNode;
  /** Undefined: say nothing about today. */
  done?: boolean;
  habit: string;
  handle: string | null;
  name: string;
  onOpen?: () => void;
  palette: BoardPalette;
  stats: BoardStats | null;
}

/** The colour of a board's light: its day colour, or its goal colour when the days are white. */
function lightOf(palette: BoardPalette) {
  const value = parseInt(palette.dayOn.replace("#", ""), 16);
  const parts = [value >> 16, (value >> 8) & 255, value & 255];
  return Math.max(...parts) - Math.min(...parts) < 40 ? palette.weekSuccess : palette.dayOn;
}

function Light({ palette, card, part }: { palette: BoardPalette; card?: boolean; /** Only the room's light, or only the board's own. */ part?: "key" | "own" }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const color = lightOf(palette);
  const strength = card ? 1 : 1.25;
  return (
    <Svg height="100%" pointerEvents="none" preserveAspectRatio="none" style={{ position: "absolute" }} viewBox="0 0 100 100" width="100%">
      <Defs>
        <RadialGradient cx="12" cy="4" gradientUnits="userSpaceOnUse" id={`key${id}`} rx="85" ry="50">
          <Stop offset="0" stopColor="#6A7079" stopOpacity="0.34" />
          <Stop offset="1" stopColor="#3A3E44" stopOpacity="0" />
        </RadialGradient>
        <RadialGradient cx={card ? "40" : "50"} cy={card ? "58" : "50"} gradientUnits="userSpaceOnUse" id={`own${id}`} rx={card ? "72" : "50"} ry={card ? "42" : "50"}>
          <Stop offset="0" stopColor={color} stopOpacity={0.2 * strength} />
          <Stop offset="0.5" stopColor={color} stopOpacity={0.07 * strength} />
          <Stop offset="1" stopColor={color} stopOpacity="0" />
        </RadialGradient>
      </Defs>
      {card && part !== "own" ? <Rect fill={`url(#key${id})`} height="100" width="100" /> : null}
      {part !== "key" ? <Rect fill={`url(#own${id})`} height="100" width="100" /> : null}
    </Svg>
  );
}

function Plot({ accent, bars, fromBelow, gap, radius }: { accent: string; bars: { height: number; on: boolean }[]; fromBelow?: boolean; gap: number; radius: number }) {
  return (
    <View style={{ height: 18, flexDirection: "row", alignItems: fromBelow ? "flex-end" : "center", gap }}>
      {bars.map((bar, index) => (
        <View key={index} style={{ flex: 1, height: bar.height, borderRadius: radius, backgroundColor: bar.on ? accent : "#FFFFFF1F" }} />
      ))}
    </View>
  );
}

const run = (length: number, isOn: (index: number) => boolean, height: number) => Array.from({ length }, (_, index) => ({ on: isOn(index), height }));

/** Home's three numbers for the board's mode, with their small charts. */
function Numbers({ accent, cells, large, stats }: { accent: string; cells: PixelCellState[][]; large?: boolean; stats: BoardStats }) {
  // Lit days a column, the oldest at the left, over the weeks in use.
  const perColumn = useMemo(() => Array.from({ length: 21 }, (_, col) => cells.slice(0, 7).filter((row) => row[col] === "done").length), [cells]);
  const used = perColumn.reduce((last, count, col) => (count > 0 ? col + 1 : last), 1);
  const trend = <Plot accent={accent} bars={perColumn.slice(0, 14).reverse().map((count) => ({ on: count > 0, height: 3 + count * 2 }))} fromBelow gap={2} radius={1.5} />;
  const items: { label: string; plot: ReactNode; total?: number; value: number }[] =
    stats.mode === "simple"
      ? [
        { label: "Streak", value: stats.streak, plot: <Plot accent={accent} bars={run(7, (index) => index >= 7 - stats.streak, 6)} gap={3} radius={3} /> },
        { label: "Days logged", value: stats.daysLogged, plot: trend },
        { label: "Last 30 days", value: stats.last30, total: 30, plot: <Plot accent={accent} bars={stats.last30Days.map((on) => ({ on, height: 13 }))} gap={1} radius={1} /> },
      ]
      : [
        { label: "This week", value: stats.thisWeek, total: stats.thisWeekTarget, plot: <Plot accent={accent} bars={run(Math.max(1, stats.thisWeekTarget), (index) => index < stats.thisWeek, 6)} gap={3} radius={3} /> },
        { label: "Weeks at goal", value: stats.weeksAtGoal, plot: <Plot accent={accent} bars={run(Math.min(24, Math.max(used, stats.weeksAtGoal)), (index) => index < stats.weeksAtGoal, 13)} gap={2} radius={1.5} /> },
        { label: "Days logged", value: stats.daysLogged, plot: trend },
      ];
  const size = large ? 34 : 25;
  const line = Math.round(size * 1.2);
  // Each has a third of the page: with the largest text the numbers grow only so far.
  const grows = Math.min(useWindowDimensions().fontScale, 1.3);
  return (
    <View style={{ flexDirection: "row", gap: large ? 26 : 20 }}>
      {items.map((item) => (
        <View accessibilityLabel={`${item.label}, ${item.value}${item.total ? ` of ${item.total}` : ""}`} accessible key={item.label} style={{ flex: 1, gap: large ? 5 : 3 }}>
          {item.plot}
          <Text adjustsFontSizeToFit maxFontSizeMultiplier={1.3} numberOfLines={1} style={{ height: Math.ceil(line * grows), marginTop: 3, color: c.textPrimary, fontSize: size, lineHeight: line, fontWeight: "500", letterSpacing: -size * 0.036, fontVariant: ["tabular-nums"] }}>
            {item.value}
            {item.total ? <Text style={{ color: c.textTertiary, fontSize: size * 0.62, lineHeight: line, fontWeight: "400" }}>{` / ${item.total}`}</Text> : null}
          </Text>
          <Text maxFontSizeMultiplier={1.6} numberOfLines={2} style={{ color: c.textSecondary, fontSize: 12.5, lineHeight: 16, letterSpacing: -0.1 }}>{item.label}</Text>
        </View>
      ))}
    </View>
  );
}

/** Today, in one quiet line. While it is open it has room for a few words more, and my cheers stand in it. */
function TodayLine({ accent, board: { cheered = 0, cheerSays, done, isOffline, says, note, weekDone } }: { accent: string; board: Pick<FriendBoard, "cheered" | "cheerSays" | "done" | "isOffline" | "note" | "says" | "weekDone"> }) {
  // How often I cheered stands there anyway.
  const told = cheerSays && cheerSays !== "sent" ? cheerSays : null;
  const isPlain = !told && (done || !says);
  const text = told?.text ?? (done ? "Checked in today" : (says ?? (weekDone ? "Week complete" : isOffline ? "Board offline" : "Not yet today")));
  const more = !isPlain ? null : cheered > 0 && done ? cheeredText(cheered) : done || weekDone ? null : note;
  const style = { fontSize: 14, lineHeight: 19, fontWeight: "500", letterSpacing: -0.1, fontVariant: ["tabular-nums"] } as const;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
      <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: done ? accent : "#6C7076", boxShadow: done ? `0 0 9px ${withAlpha(accent, 0.6)}` : undefined }} />
      <View style={{ flex: 1 }}>
        {/* Other words fade in once these are gone. My cheers come beside the day, which stays; counting on, only the number changes. */}
        <Swap id={text} isWide>
          <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
            <Text style={[style, { color: told ? (told.isError ? c.statusErrorMuted : c.textSecondary) : done ? accent : says || note || weekDone || isOffline ? c.textSecondary : c.textTertiary }]}>{text}</Text>
            {more ? (
              <Appear duration={MOTION.fade} key={more.replace(/( ×?\d+.*)$/, "")}>
                <Text style={[style, { color: c.textSecondary }]}>{` · ${more}`}</Text>
              </Appear>
            ) : null}
          </View>
        </Swap>
      </View>
    </View>
  );
}

/** The check on a face: this person has done it today. */
export function DoneBadge({ color, size = 20 }: { /** Their board's accent. */ color: string; size?: number }) {
  return (
    <View
      pointerEvents="none"
      style={{ position: "absolute", right: -3, bottom: -2, width: size, height: size, borderRadius: size / 2, alignItems: "center", justifyContent: "center", backgroundColor: color, borderWidth: 2.5, borderColor: c.bgBase }}
    >
      <Icon color={onAccent(color)} name="check" size={size / 2} weight="semibold" />
    </View>
  );
}

/** Name and @username, never one without the other: names repeat, usernames don't. */
function Who({ size, ...p }: Pick<PersonBoard, "avatarUrl" | "handle" | "name" | "onOpen"> & { size: number }) {
  const lines = useStacked() ? 2 : 1;
  return (
    <Press
      {...HOLDS_A_NAME}
      accessibilityHint={p.onOpen ? "Opens their page" : undefined}
      // A browser reads the name and @username it shows.
      accessibilityLabel={process.env.EXPO_OS === "web" ? undefined : [p.name, p.handle ? `@${p.handle}` : null].filter(Boolean).join(", ")}
      accessibilityRole={p.onOpen ? "button" : undefined}
      disabled={!p.onOpen}
      onPress={p.onOpen}
      style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 11 }}
    >
      <Avatar name={p.name} size={size} url={p.avatarUrl} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={lines} style={{ color: c.textPrimary, fontSize: 16, lineHeight: 20, fontWeight: "600", letterSpacing: -0.3 }}>{p.name}</Text>
        {p.handle ? <Text numberOfLines={1} style={{ color: c.textTertiary, fontSize: 14, lineHeight: 18, letterSpacing: -0.1 }}>{`@${p.handle}`}</Text> : null}
      </View>
    </Press>
  );
}

/** The rest of a card also opens the person; screen readers use the name for it. */
function Opens({ children, onPress, top }: { children: ReactNode; onPress?: () => void; top: number }) {
  if (!onPress) return <View style={{ paddingTop: top }}>{children}</View>;
  return (
    <Pressable accessible={false} focusable={false} onPress={onPress} style={{ paddingTop: top }} tabIndex={-1}>
      {children}
    </Pressable>
  );
}

/** A board of someone I follow, on their card and on their page. */
export interface FriendBoard extends Pick<PersonBoard, "cells" | "cheer" | "done" | "habit" | "palette" | "stats"> {
  /** What nudges do to today's light. */
  nudge?: BoardLight | null;
  id: string;
  /** Their board is offline: a check-in there may not have reached us. */
  isOffline?: boolean;
  /** What became of my nudge, in a few words. */
  note?: string | null;
  /** Said for a moment in place of the line about today. */
  says?: string | null;
  /** The same for a cheer, also once today is done. */
  cheerSays?: CheerTold | null;
  /** How often I cheered what stands there now. */
  cheered?: number;
  /** Where today's light is: a cheer flies there. */
  today?: { col: number; row: number } | null;
  /** Their week is complete, and today is open. */
  weekDone?: boolean;
}

function BoardOrSpace({ bottom = CARD_AIR, cells, isFront = true, isNear, nudge, palette, today }: { bottom?: number; cells: PixelCellState[][]; /** What flies goes to this one. */ isFront?: boolean; /** On screen or beside it: worth drawing. */ isNear: boolean; nudge?: FriendBoard["nudge"]; palette: BoardPalette; /** Today's light. */ today?: FriendBoard["today"] }) {
  return (
    <View style={{ paddingHorizontal: 14, paddingBottom: bottom }}>
      <View>
        {isNear ? <BoardPhoto cells={cells} palette={palette} /> : <View style={{ aspectRatio: BOARD_PHOTO_WIDTH / BOARD_PHOTO_HEIGHT }} />}
        {isNear ? <NudgeOnBoard cell={today} isFront={isFront} light={nudge} /> : null}
        {isFront && today ? <CheerTarget cell={today} /> : null}
      </View>
    </View>
  );
}

/** Several boards of one person: the large one in front, and all of them small below it. */
function SeveralBoards({ at, boards, index, onIndex, onOpen }: { at: SharedValue<number>; boards: (Pick<FriendBoard, "cells" | "habit" | "id" | "nudge" | "palette" | "today" | "weekDone"> & { done?: boolean })[]; index: number; onIndex: (index: number) => void; onOpen?: () => void }) {
  return (
    <View style={{ gap: 12, paddingBottom: 14 }}>
      <BoardSwipe at={at} index={index} onIndex={onIndex} pages={boards}>
        {(board, isNear) => (
          <Opens onPress={onOpen} top={CARD_AIR}>
            <BoardOrSpace bottom={0} cells={board.cells} isNear={isNear} palette={board.palette} nudge={board.nudge} isFront={board.id === boards[index].id} today={board.today} />
          </Opens>
        )}
      </BoardSwipe>
      <SmallBoards boards={boards} index={index} inset={20} onIndex={onIndex} />
    </View>
  );
}

/** Under their board: today, the habit and Home's three numbers. */
function FriendText({ board }: { board: FriendBoard }) {
  const accent = accentOf(board.palette);
  return (
    <View style={{ gap: 16, paddingHorizontal: 20, paddingBottom: 20 }}>
      <View style={{ gap: 3 }}>
        {board.done === undefined ? null : <TodayLine accent={accent} board={board} />}
        <Text numberOfLines={2} style={{ color: c.textPrimary, fontSize: 27, lineHeight: 32, fontWeight: "600", letterSpacing: -0.9 }}>{board.habit}</Text>
      </View>
      {board.stats ? <Numbers accent={accent} cells={board.cells} stats={board.stats} /> : null}
    </View>
  );
}

/** Following: a friend with their board. With more boards the Cheer button and the menu are for the one in front. */
export function FriendCard({ action, boards, index, onIndex, ...p }: Pick<PersonBoard, "avatarUrl" | "handle" | "name" | "onOpen"> & { action?: ReactNode; boards: FriendBoard[]; /** The board in front. */ index: number; onIndex: (index: number) => void }) {
  const at = useSharedValue(index);
  const board = boards[index];
  return (
    <CheerStage style={CARD}>
      <CardLight at={at} boards={boards} index={index} />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 11, paddingHorizontal: 18, paddingTop: 16 }}>
        <Who avatarUrl={p.avatarUrl} handle={p.handle} name={p.name} onOpen={p.onOpen} size={38} />
        {/* One button for all their boards: it changes with the one in front. */}
        {board.cheer ? <Appear duration={180}>{board.cheer}</Appear> : null}
        {action}
      </View>
      {boards.length > 1 ? <SeveralBoards at={at} boards={boards} index={index} onIndex={onIndex} onOpen={p.onOpen} /> : null}
      <Opens onPress={p.onOpen} top={boards.length > 1 ? 0 : CARD_AIR}>
        {boards.length > 1 ? null : <BoardOrSpace cells={board.cells} isNear palette={board.palette} nudge={board.nudge} today={board.today} />}
        <Swap id={board.id}>
          <FriendText board={board} />
        </Swap>
      </Opens>
    </CheerStage>
  );
}

/** One board of a friend, small, two beside each other: whose it is, what they do, and how far this week is. */
export function SmallFriendCard({ board, saysHandle, week, ...p }: Pick<PersonBoard, "avatarUrl" | "handle" | "name" | "onOpen"> & { board: FriendBoard; saysHandle: boolean; /** "3 of 5" */ week: string }) {
  const accent = accentOf(board.palette);
  const lines = useStacked() ? 2 : 1;
  const day = board.isOffline ? "Board offline" : week;
  const told = shortTold(board.cheerSays, board.cheered ?? 0, board.says);
  const handle = saysHandle && p.handle ? `@${p.handle}` : null;
  return (
    <CheerStage style={[CARD, { flex: 1, borderRadius: 24 }]}>
      <Light card palette={board.palette} />
      <View style={{ minHeight: 40, flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginHorizontal: 12, marginTop: 12 }}>
        <Press accessibilityLabel={[p.name, handle, board.habit, week, board.done ? "checked in today" : "not yet today"].filter(Boolean).join(", ")} accessibilityRole={p.onOpen ? "button" : undefined} disabled={!p.onOpen} hitSlop={6} onPress={p.onOpen}>
          <Avatar name={p.name} size={34} url={p.avatarUrl} />
        </Press>
        {board.cheer}
      </View>
      <Opens onPress={p.onOpen} top={10}>
        <View style={{ marginHorizontal: 8 }}>
          <BoardPhoto cells={board.cells} palette={board.palette} />
          <NudgeOnBoard cell={board.today} light={board.nudge} />
          {board.today ? <CheerTarget cell={board.today} /> : null}
        </View>
        <View style={{ gap: 1, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 14 }}>
          <Text numberOfLines={lines} style={{ color: c.textPrimary, fontSize: 16, lineHeight: 21, fontWeight: "600", letterSpacing: -0.3 }}>{p.name}</Text>
          {handle ? <Text numberOfLines={1} style={{ color: c.textTertiary, fontSize: 13, lineHeight: 18, letterSpacing: -0.1 }}>{handle}</Text> : null}
          <Text numberOfLines={lines} style={{ color: c.textSecondary, fontSize: 14, lineHeight: 19, letterSpacing: -0.1 }}>{board.habit}</Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingTop: 5 }}>
            <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: board.done ? accent : "#6C7076", boxShadow: board.done ? `0 0 9px ${withAlpha(accent, 0.6)}` : undefined }} />
            <View style={{ flex: 1 }}>
              <Swap id={told?.id ?? day} isWide>
                <Text numberOfLines={told ? 2 : lines} style={{ color: told ? (told.isError ? c.statusErrorMuted : c.textSecondary) : board.done ? accent : c.textSecondary, fontSize: 13, lineHeight: 17, fontWeight: "500", letterSpacing: -0.1, fontVariant: ["tabular-nums"] }}>{told?.text ?? day}</Text>
              </Swap>
            </View>
          </View>
        </View>
      </Opens>
    </CheerStage>
  );
}

/** One board on a card of Find people, with the habit below it. */
export interface MeetBoard {
  cells: PixelCellState[][];
  habit: string;
  id: string;
  /** In its first week: said in place of the weeks. "still": the mark doesn't move. */
  isNew?: boolean | "still";
  /** "54 days", "in 9 weeks"; null to say nothing. */
  keptUp: { days: string; weeks: string } | null;
  palette: BoardPalette;
}

/** Under a board: the habit, and how long they have kept at it, in one line from edge to edge like the person above the board. */
function MeetText({ board, isLong }: { board: MeetBoard; /** A long habit is a size smaller, so it shows whole beside the days. */ isLong: boolean }) {
  const stacked = useStacked();
  return (
    <View style={{ flexDirection: stacked ? "column" : "row", alignItems: stacked ? "stretch" : "center", gap: stacked ? 8 : 14, paddingHorizontal: 20, paddingBottom: 18 }}>
      <View style={stacked ? null : { flex: 1, minWidth: 0 }}>
        <Text numberOfLines={3} style={{ color: c.textPrimary, fontSize: isLong ? 20 : 24, lineHeight: isLong ? 25 : 29, fontWeight: "600", letterSpacing: isLong ? -0.55 : -0.75 }}>{board.habit}</Text>
      </View>
      {board.keptUp || board.isNew ? (
        <View accessibilityLabel={[board.keptUp?.days, board.isNew ? "new" : board.keptUp?.weeks].filter(Boolean).join(" ")} accessible style={{ flexShrink: 0, alignItems: stacked ? "flex-start" : "flex-end", gap: board.isNew ? 5 : 0 }}>
          {board.keptUp ? <Text style={{ color: c.textPrimary, fontSize: 16, lineHeight: 20, fontWeight: "600", letterSpacing: -0.3, fontVariant: ["tabular-nums"] }}>{board.keptUp.days}</Text> : null}
          {board.isNew ? (
            <NewBadge active={board.isNew !== "still"} />
          ) : (
            <Text style={{ color: c.textTertiary, fontSize: 14, lineHeight: 18, letterSpacing: -0.1, fontVariant: ["tabular-nums"] }}>{board.keptUp?.weeks}</Text>
          )}
        </View>
      ) : null}
    </View>
  );
}

/** The light of one of several boards: it comes and goes with the swipe. */
function PassingLight({ at, card, index, palette }: { at: SharedValue<number>; card?: boolean; index: number; palette: BoardPalette }) {
  const style = useAnimatedStyle(() => ({ opacity: Math.max(0, 1 - Math.abs(at.value - index)) }));
  return (
    <Animated.View pointerEvents="none" style={[{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }, style]}>
      <Light card={card} palette={palette} part="own" />
    </Animated.View>
  );
}

/** The light in a card, from the board in front. */
function CardLight({ at, boards, index }: { at: SharedValue<number>; boards: { id: string; palette: BoardPalette }[]; index: number }) {
  if (boards.length === 1) return <Light card palette={boards[0].palette} />;
  return (
    <>
      <Light card palette={boards[0].palette} part="key" />
      {boards.map((board, of) => (Math.abs(of - index) <= 1 ? <PassingLight at={at} card index={of} key={board.id} palette={board.palette} /> : null))}
    </>
  );
}

/** On Find people: who it is and Follow, their board, then what they do and how long they have kept at it. */
export function MeetCard({ action, boards, first, onOpen, said, ...p }: Pick<PersonBoard, "avatarUrl" | "handle" | "name"> & { /** Where it is said what became of the button. */ said?: string; /** Like `onOpen`, with the board in front. */ action?: (boardId: string) => ReactNode; boards: MeetBoard[]; /** In front at first. */ first: string; onOpen?: (boardId: string) => void }) {
  const [front, setFront] = useState(first);
  // The one in front can go away.
  const index = Math.max(0, boards.findIndex((board) => board.id === front));
  const board = boards[index];
  const at = useSharedValue(index);
  const stacked = useStacked();
  const open = onOpen && (() => onOpen(board.id));
  const who = <Who avatarUrl={p.avatarUrl} handle={p.handle} name={p.name} onOpen={open} size={38} />;
  return (
    <View style={CARD}>
      <CardLight at={at} boards={boards} index={index} />
      <View style={{ flexDirection: stacked ? "column" : "row", alignItems: stacked ? "flex-start" : "center", gap: 11, paddingLeft: 18, paddingRight: 16, paddingTop: 16 }}>
        {stacked ? <View style={{ alignSelf: "stretch", flexDirection: "row" }}>{who}</View> : who}
        {action?.(board.id)}
      </View>
      {said ? <Said of={said} side={20} top={10} /> : null}
      {boards.length > 1 ? <SeveralBoards at={at} boards={boards} index={index} onIndex={(next) => setFront(boards[next].id)} onOpen={open} /> : null}
      <Opens onPress={open} top={boards.length > 1 ? 0 : CARD_AIR}>
        {boards.length > 1 ? null : <BoardOrSpace cells={board.cells} isNear palette={board.palette} />}
        {/* One size of text for all boards of a card. */}
        <Swap id={board.id}>
          <MeetText board={board} isLong={boards.some(({ habit }) => habit.length > 18)} />
        </Swap>
      </Opens>
    </View>
  );
}

/** Following with many people: the person at the left, their habit and lights at the right. */
export function FriendLine({ onMore, others, ...p }: Omit<PersonBoard, "cheer" | "stats"> & { /** Their menu: by holding the line, or a tap when they have no page. */ onMore?: () => void; /** The habits of their other boards. */ others: string[] }) {
  const onPress = p.onOpen ?? onMore;
  return (
    <Press
      {...HOLDS_A_NAME}
      accessibilityActions={onMore ? [{ name: "longpress", label: "More" }] : undefined}
      accessibilityHint={p.onOpen ? "Opens their page" : onMore ? "Opens the menu" : undefined}
      accessibilityLabel={[p.name, p.handle ? `@${p.handle}` : null, p.habit, p.done ? "checked in today" : "not yet today", others.length > 0 ? `also ${others.join(", ")}` : null].filter(Boolean).join(", ")}
      accessibilityRole={onPress ? "button" : undefined}
      disabled={!onPress}
      onAccessibilityAction={(event) => event.nativeEvent.actionName === "longpress" && onMore?.()}
      onLongPress={onMore}
      onPress={onPress}
      style={{ minHeight: 92, flexDirection: "row", alignItems: "center", gap: 13 }}
    >
      <View>
        <Avatar name={p.name} size={50} url={p.avatarUrl} />
        {p.done ? <DoneBadge color={accentOf(p.palette)} /> : null}
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: c.textPrimary, fontSize: 17, lineHeight: 22, fontWeight: "600", letterSpacing: -0.4 }}>{p.name}</Text>
        {p.handle ? <Text numberOfLines={1} style={{ color: c.textTertiary, fontSize: 14, lineHeight: 19, letterSpacing: -0.1 }}>{`@${p.handle}`}</Text> : null}
      </View>
      <View style={{ width: LIGHTS_WIDTH, gap: 5 }}>
        <View style={{ flexDirection: "row", gap: 6 }}>
          <Text numberOfLines={1} style={{ flexShrink: 1, color: c.textSecondary, fontSize: 13, lineHeight: 16, fontWeight: "500", letterSpacing: -0.1 }}>{p.habit}</Text>
          {others.length > 0 ? <Text style={{ color: c.textTertiary, fontSize: 13, lineHeight: 16, fontWeight: "500", letterSpacing: -0.1 }}>{`+${others.length}`}</Text> : null}
        </View>
        <Lights cells={p.cells} palette={p.palette} />
      </View>
    </Press>
  );
}

/** On a person's page: without a frame, as large as Home. With more boards, all of them small below it. */
export function PersonHero({ boards, index, note, onIndex }: { boards: FriendBoard[]; /** The board in front. */ index: number; note?: string | null; onIndex: (index: number) => void }) {
  const at = useSharedValue(index);
  const p = boards[index];
  const [startedAlone] = useState(boards.length === 1);
  return (
    <View>
      <View pointerEvents="none" style={{ position: "absolute", top: "-18%", right: "-16%", bottom: "0%", left: "-16%" }}>
        {boards.map((board, of) => (Math.abs(of - index) <= 1 ? <PassingLight at={at} index={of} key={board.id} palette={board.palette} /> : null))}
      </View>
      {boards.length > 1 ? (
        <View style={{ marginHorizontal: -theme.layout.pagePadding }}>
          <BoardSwipe at={at} index={index} onIndex={onIndex} pages={boards}>
            {(board, isNear) => (
              <View style={{ paddingHorizontal: theme.layout.pagePadding - 8 }}>
                <View>
                  {isNear ? <BoardPhoto cells={board.cells} palette={board.palette} /> : <View style={{ aspectRatio: BOARD_PHOTO_WIDTH / BOARD_PHOTO_HEIGHT }} />}
                  {isNear ? <NudgeOnBoard cell={board.today} isFront={board.id === p.id} light={board.nudge} /> : null}
                  {board.id === p.id ? <CheerTarget cell={board.today ?? null} /> : null}
                </View>
              </View>
            )}
          </BoardSwipe>
          {/* Opened from a card with one of them, the others make room when they are read. Until then as high as the table under a single board. */}
          <View style={{ minHeight: 20 }}>
            <Fold starts={startedAlone ? "closed" : undefined}>
              <View style={{ paddingTop: 16 }}>
                <SmallBoards boards={boards} index={index} inset={theme.layout.pagePadding} onIndex={onIndex} />
              </View>
            </Fold>
          </View>
        </View>
      ) : (
        <View style={{ marginHorizontal: -8 }}>
          <BoardPhoto cells={p.cells} palette={p.palette} reflection />
          <NudgeOnBoard cell={p.today} light={p.nudge} />
          <CheerTarget cell={p.today ?? null} />
        </View>
      )}
      <Swap id={p.id} style={{ marginTop: boards.length > 1 ? 26 : 6 }}>
        <View style={{ gap: 24 }}>
          <View style={{ gap: 3 }}>
            {p.done === undefined ? null : <TodayLine accent={accentOf(p.palette)} board={p} />}
            <Text {...SECTION_HEADING} accessibilityRole="header" style={{ color: c.textPrimary, fontSize: 38, lineHeight: 44, fontWeight: "600", letterSpacing: -1.4 }}>{p.habit}</Text>
            {note ? <Text style={{ color: c.textTertiary, fontSize: 15, lineHeight: 20 }}>{note}</Text> : null}
          </View>
          {p.stats ? <Numbers accent={accentOf(p.palette)} cells={p.cells} large stats={p.stats} /> : null}
        </View>
      </Swap>
    </View>
  );
}

/** A heading over a part of People. */
export function PeopleHeading({ children }: { children: string }) {
  return (
    <Text {...SECTION_HEADING} accessibilityRole="header" style={{ color: c.textPrimary, fontSize: 20, lineHeight: 25, fontWeight: "600", letterSpacing: -0.55 }}>
      {children}
    </Text>
  );
}
