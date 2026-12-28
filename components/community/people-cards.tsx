// The parts People is made of: someone's board in its own light, as a card, as
// one line of a long list, and as large as Home on their page. The board is
// always the real one (BoardPhoto), the numbers are the three of Home.

import { type ReactNode, useId, useMemo, useState } from "react";
import { Pressable, Text, useWindowDimensions, View } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import Svg, { Defs, Path, RadialGradient, Rect, Stop } from "react-native-svg";

import { BoardPhoto } from "@/components/board/board-photo";
import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { accentOf, onAccent } from "@/lib/accent";
import { BOARD_PHOTO_HEIGHT, BOARD_PHOTO_WIDTH } from "@/lib/board-photo";
import type { BoardStats } from "@/lib/board-stats";
import { withAlpha } from "@/lib/color";
import { HOLDS_A_NAME } from "@/lib/measure";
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
  /** The Cheer button of today: on a card beside the menu, on their page beside the habit. */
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
  return (
    <View style={{ flexDirection: "row", gap: large ? 26 : 20 }}>
      {items.map((item) => (
        <View accessibilityLabel={`${item.label}, ${item.value}${item.total ? ` of ${item.total}` : ""}`} accessible key={item.label} style={{ flex: 1, gap: large ? 5 : 3 }}>
          {item.plot}
          <Text adjustsFontSizeToFit numberOfLines={1} style={{ height: line, marginTop: 3, color: c.textPrimary, fontSize: size, lineHeight: line, fontWeight: "500", letterSpacing: -size * 0.036, fontVariant: ["tabular-nums"] }}>
            {item.value}
            {item.total ? <Text style={{ color: c.textTertiary, fontSize: size * 0.62, lineHeight: line, fontWeight: "400" }}>{` / ${item.total}`}</Text> : null}
          </Text>
          <Text numberOfLines={1} style={{ color: c.textSecondary, fontSize: 12.5, lineHeight: 16, letterSpacing: -0.1 }}>{item.label}</Text>
        </View>
      ))}
    </View>
  );
}

/** Today, then the habit in large, with the Cheer button at their right. */
function TodayAndHabit({ children, cheer }: { children: ReactNode; cheer?: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>{children}</View>
      {cheer}
    </View>
  );
}

function TodayLine({ accent, done }: { accent: string; done: boolean }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
      <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: done ? accent : "#6C7076", boxShadow: done ? `0 0 9px ${withAlpha(accent, 0.6)}` : undefined }} />
      <Text style={{ color: done ? accent : c.textTertiary, fontSize: 14, lineHeight: 19, fontWeight: "500", letterSpacing: -0.1 }}>{done ? "Checked in today" : "Not yet today"}</Text>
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
    <Pressable
      {...HOLDS_A_NAME}
      accessibilityHint={p.onOpen ? "Opens their page" : undefined}
      // A browser reads the name and @username it shows.
      accessibilityLabel={process.env.EXPO_OS === "web" ? undefined : [p.name, p.handle ? `@${p.handle}` : null].filter(Boolean).join(", ")}
      accessibilityRole={p.onOpen ? "button" : undefined}
      disabled={!p.onOpen}
      onPress={p.onOpen}
      style={({ pressed }) => ({ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 11, opacity: pressed ? 0.6 : 1 })}
    >
      <Avatar name={p.name} size={size} url={p.avatarUrl} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={lines} style={{ color: c.textPrimary, fontSize: 16, lineHeight: 20, fontWeight: "600", letterSpacing: -0.3 }}>{p.name}</Text>
        {p.handle ? <Text numberOfLines={1} style={{ color: c.textTertiary, fontSize: 14, lineHeight: 18, letterSpacing: -0.1 }}>{`@${p.handle}`}</Text> : null}
      </View>
    </Pressable>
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

/** Following: a friend's board, a small Home of theirs. */
export function FriendCard({ action, ...p }: PersonBoard & { action?: ReactNode }) {
  return (
    <View style={CARD}>
      <Light card palette={p.palette} />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 11, paddingHorizontal: 18, paddingTop: 16 }}>
        <Who avatarUrl={p.avatarUrl} handle={p.handle} name={p.name} onOpen={p.onOpen} size={38} />
        {p.cheer}
        {action}
      </View>
      <Opens onPress={p.onOpen} top={CARD_AIR}>
        <View style={{ paddingHorizontal: 14, paddingBottom: CARD_AIR }}>
          <BoardPhoto cells={p.cells} palette={p.palette} />
        </View>
        <View style={{ gap: 16, paddingHorizontal: 20, paddingBottom: 20 }}>
          <View style={{ gap: 3 }}>
            {p.done === undefined ? null : <TodayLine accent={accentOf(p.palette)} done={p.done} />}
            <Text numberOfLines={2} style={{ color: c.textPrimary, fontSize: 27, lineHeight: 32, fontWeight: "600", letterSpacing: -0.9 }}>{p.habit}</Text>
          </View>
          {p.stats ? <Numbers accent={accentOf(p.palette)} cells={p.cells} stats={p.stats} /> : null}
        </View>
      </Opens>
    </View>
  );
}

/** One board on an Everyone card, with the habit below it. */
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

function MeetBoardView({ board, bottom, isLong, isNear = true, lines = 3, onOpen }: { board: MeetBoard; /** The space under the habit. */ bottom: number; /** A long habit is a size smaller, so it shows whole beside the days. */ isLong: boolean; /** On screen or beside it: worth drawing the board. */ isNear?: boolean; /** Of the habit, at most. */ lines?: number; onOpen?: () => void }) {
  const stacked = useStacked();
  return (
    <Opens onPress={onOpen} top={CARD_AIR}>
      <View style={{ paddingHorizontal: 14, paddingBottom: CARD_AIR }}>
        {isNear ? <BoardPhoto cells={board.cells} palette={board.palette} /> : <View style={{ aspectRatio: BOARD_PHOTO_WIDTH / BOARD_PHOTO_HEIGHT }} />}
      </View>
      {/* One line from edge to edge, like the person above the board. */}
      <View style={{ flexDirection: stacked ? "column" : "row", alignItems: stacked ? "stretch" : "center", gap: stacked ? 8 : 14, paddingHorizontal: 20, paddingBottom: bottom }}>
        <View style={stacked ? null : { flex: 1, minWidth: 0 }}>
          <Text numberOfLines={lines} style={{ color: c.textPrimary, fontSize: isLong ? 20 : 24, lineHeight: isLong ? 25 : 29, fontWeight: "600", letterSpacing: isLong ? -0.55 : -0.75 }}>{board.habit}</Text>
        </View>
        {board.keptUp || board.isNew ? (
          <View accessibilityLabel={[board.keptUp?.days, board.isNew ? "new" : board.keptUp?.weeks].filter(Boolean).join(" ")} accessible style={{ flexShrink: 0, alignItems: stacked ? "flex-start" : "flex-end", gap: board.isNew ? 5 : 0 }}>
            {board.keptUp ? <Text style={{ color: c.textPrimary, fontSize: 16, lineHeight: 20, fontWeight: "600", letterSpacing: -0.3, fontVariant: ["tabular-nums"] }}>{board.keptUp.days}</Text> : null}
            {board.isNew ? (
              <NewBadge active={isNear && board.isNew !== "still"} />
            ) : (
              <Text style={{ color: c.textTertiary, fontSize: 14, lineHeight: 18, letterSpacing: -0.1, fontVariant: ["tabular-nums"] }}>{board.keptUp?.weeks}</Text>
            )}
          </View>
        ) : null}
      </View>
    </Opens>
  );
}

/** The light of one of several boards: it comes and goes with the swipe. */
function PassingLight({ at, index, palette }: { at: SharedValue<number>; index: number; palette: BoardPalette }) {
  const style = useAnimatedStyle(() => ({ opacity: Math.max(0, 1 - Math.abs(at.value - index)) }));
  return (
    <Animated.View pointerEvents="none" style={[{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }, style]}>
      <Light card palette={palette} part="own" />
    </Animated.View>
  );
}

/**
 * Everyone: who it is and Follow, their board, then what they do and how long
 * they have kept at it. Someone with more boards has them side by side; the
 * person and Follow stay in place, because a follow is for all of them.
 */
export function MeetCard({ action, boards, ...p }: Pick<PersonBoard, "avatarUrl" | "handle" | "name" | "onOpen"> & { action?: ReactNode; boards: MeetBoard[] }) {
  const [index, setIndex] = useState(0);
  const at = useSharedValue(0);
  const stacked = useStacked();
  const who = <Who avatarUrl={p.avatarUrl} handle={p.handle} name={p.name} onOpen={p.onOpen} size={38} />;
  return (
    <View style={CARD}>
      {boards.length === 1 ? (
        <Light card palette={boards[0].palette} />
      ) : (
        <>
          <Light card palette={boards[0].palette} part="key" />
          {boards.map((board, of) => (Math.abs(of - index) <= 1 ? <PassingLight at={at} index={of} key={board.id} palette={board.palette} /> : null))}
        </>
      )}
      <View style={{ flexDirection: stacked ? "column" : "row", alignItems: stacked ? "flex-start" : "center", gap: 11, paddingLeft: 18, paddingRight: 16, paddingTop: 16 }}>
        {stacked ? <View style={{ alignSelf: "stretch", flexDirection: "row" }}>{who}</View> : who}
        {action}
      </View>
      {boards.length === 1 ? (
        <MeetBoardView board={boards[0]} bottom={18} isLong={boards[0].habit.length > 18} onOpen={p.onOpen} />
      ) : (
        <BoardSwipe at={at} index={index} name={p.name} onIndex={setIndex} pages={boards}>
          {/* Narrower than a single board, and one size of text for all of them. */}
          {(board, place) => (
            <MeetBoardView board={board} bottom={6} isLong={boards.some(({ habit }) => habit.length > 12)} isNear={place.isNear} lines={2} onOpen={place.isHere ? p.onOpen : place.show} />
          )}
        </BoardSwipe>
      )}
    </View>
  );
}

const light = (row: number, col: number) => `M${col * 10 + 1.4} ${row * 10 + 1.4}h7.2v7.2h-7.2z`;
const ALL_LIGHTS = Array.from({ length: 168 }, (_, index) => light(Math.floor(index / 21), index % 21)).join("");
const LIGHTS_WIDTH = 126;

/** Only the lights, for a long list: a whole board would be too small to read there. */
export function Lights({ cells, palette }: { cells: PixelCellState[][]; palette: BoardPalette }) {
  const paths = useMemo(() => {
    const colors: Partial<Record<PixelCellState, string>> = { done: palette.dayOn, weekSuccess: palette.weekSuccess, weekFail: palette.weekFail };
    const byColor = new Map<string, string>();
    cells.forEach((row, rowIndex) =>
      row.forEach((state, col) => {
        const color = colors[state];
        if (color) byColor.set(color, (byColor.get(color) ?? "") + light(rowIndex, col));
      }),
    );
    return [...byColor];
  }, [cells, palette]);
  const width = LIGHTS_WIDTH - 12;
  return (
    <View pointerEvents="none" style={{ padding: 5, borderRadius: 7, borderCurve: "continuous", borderWidth: 1, borderColor: "#FFFFFF14", backgroundColor: "#000000" }}>
      <Svg height={(width * 80) / 210} viewBox="0 0 210 80" width={width}>
        <Path d={ALL_LIGHTS} fill="#FFFFFF" fillOpacity={0.055} />
        {paths.map(([color, d]) => (
          <Path d={d} fill={color} key={color} />
        ))}
      </Svg>
    </View>
  );
}

/** Following with many people: the person at the left, their habit and lights at the right. */
export function FriendLine({ onMore, ...p }: PersonBoard & { /** Their menu: by holding the line, or a tap when they have no page. */ onMore?: () => void }) {
  const onPress = p.onOpen ?? onMore;
  return (
    <Pressable
      {...HOLDS_A_NAME}
      accessibilityActions={onMore ? [{ name: "longpress", label: "More" }] : undefined}
      accessibilityHint={p.onOpen ? "Opens their page" : onMore ? "Opens the menu" : undefined}
      accessibilityLabel={[p.name, p.handle ? `@${p.handle}` : null, p.habit, p.done ? "checked in today" : "not yet today"].filter(Boolean).join(", ")}
      accessibilityRole={onPress ? "button" : undefined}
      disabled={!onPress}
      onAccessibilityAction={(event) => event.nativeEvent.actionName === "longpress" && onMore?.()}
      onLongPress={onMore}
      onPress={onPress}
      style={({ pressed }) => ({ minHeight: 92, flexDirection: "row", alignItems: "center", gap: 13, opacity: pressed ? 0.6 : 1 })}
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
        <Text numberOfLines={1} style={{ color: c.textSecondary, fontSize: 13, lineHeight: 16, fontWeight: "500", letterSpacing: -0.1 }}>{p.habit}</Text>
        <Lights cells={p.cells} palette={p.palette} />
      </View>
    </Pressable>
  );
}

/** A person's page: their board without a frame, as large as Home. */
export function PersonHero({ note, ...p }: Pick<PersonBoard, "cells" | "cheer" | "done" | "habit" | "palette" | "stats"> & { note?: string | null }) {
  return (
    <View>
      <View pointerEvents="none" style={{ position: "absolute", top: "-18%", right: "-16%", bottom: "0%", left: "-16%" }}>
        <Light palette={p.palette} />
      </View>
      <View style={{ marginHorizontal: -8 }}>
        <BoardPhoto cells={p.cells} palette={p.palette} reflection />
      </View>
      <View style={{ gap: 24, marginTop: 6 }}>
        <TodayAndHabit cheer={p.cheer}>
          {p.done === undefined ? null : <TodayLine accent={accentOf(p.palette)} done={p.done} />}
          <Text {...SECTION_HEADING} accessibilityRole="header" style={{ color: c.textPrimary, fontSize: 38, lineHeight: 44, fontWeight: "600", letterSpacing: -1.4 }}>{p.habit}</Text>
          {note ? <Text style={{ color: c.textTertiary, fontSize: 15, lineHeight: 20 }}>{note}</Text> : null}
        </TodayAndHabit>
        {p.stats ? <Numbers accent={accentOf(p.palette)} cells={p.cells} large stats={p.stats} /> : null}
      </View>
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
