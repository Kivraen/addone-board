// Every board of one person, small, in a row under the large one: a tap brings
// one to the front. The same row under Everyone and Following, on a person's
// page and on Home. With one board there is no row.

import { type ReactNode, type Ref, useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, type ScrollViewInstance, View, type ViewInstance, type ViewStyle } from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";

import { Press } from "@/components/ui/press";
import { Shows } from "@/components/ui/shows";
import { theme } from "@/constants/theme";
import { useMeasuredWidth } from "@/hooks/use-measured-width";
import { accentOf } from "@/lib/accent";
import { triggerNavigationHaptic } from "@/lib/haptics";
import { HOLDS_A_NAME } from "@/lib/measure";
import { smallBoardsOffset, smallBoardStep } from "@/lib/small-boards";
import type { BoardPalette, PixelCellState } from "@/types/addone";

const light = (row: number, col: number) => `M${col * 10 + 1.4} ${row * 10 + 1.4}h7.2v7.2h-7.2z`;
const ALL_LIGHTS = Array.from({ length: 168 }, (_, index) => light(Math.floor(index / 21), index % 21)).join("");
export const LIGHTS_WIDTH = 126;

/** Only the lights of a board: a whole one would be too small to read. */
export function Lights({ cells, palette, width = LIGHTS_WIDTH }: { cells: PixelCellState[][]; palette: BoardPalette; width?: number }) {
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
  const inside = width - 12;
  return (
    <View pointerEvents="none" style={{ width, padding: 5, borderRadius: 7, borderCurve: "continuous", borderWidth: 1, borderColor: "#FFFFFF14", backgroundColor: "#000000" }}>
      <Svg height={(inside * 80) / 210} viewBox="0 0 210 80" width={inside}>
        <Path d={ALL_LIGHTS} fill="#FFFFFF" fillOpacity={0.055} />
        {paths.map(([color, d]) => (
          <Path d={d} fill={color} key={color} />
        ))}
      </Svg>
    </View>
  );
}

const GAP = 4;
// At its end a browser would otherwise take the swipe as "back", or on Home as one to the next board.
const STAYS_IN_ROW = process.env.EXPO_OS === "web" ? ({ overscrollBehaviorX: "contain" } as ViewStyle) : null;
const RING = 1.5;
const AIR = 3;
/** From the edge of a place in the row to the board in it. */
export const SMALL_BOARD_EDGE = RING + AIR;

export interface SmallBoardPlace {
  isHere: boolean;
  onPress: () => void;
  /** "2 of 5" */
  where: string;
  width: number;
}

/** One place in the row: framed when its board is the large one. */
export function SmallPlace({ children, isHere, label, light: today, onLongPress, onPress, ref }: {
  children: ReactNode;
  isHere: boolean;
  label: string;
  /** The light of today below it: its color once done, null before. Undefined: say nothing about today. */
  light?: string | null;
  onLongPress?: () => void;
  onPress: () => void;
  ref?: Ref<ViewInstance>;
}) {
  const [hovered, setHovered] = useState(false);
  return (
    <Press
      {...HOLDS_A_NAME}
      accessibilityActions={onLongPress ? [{ name: "longpress", label: "Your boards" }] : undefined}
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ selected: isHere }}
      aria-current={isHere ? "true" : undefined}
      hitSlop={{ top: 8, bottom: 6 }}
      onAccessibilityAction={(event) => event.nativeEvent.actionName === "longpress" && onLongPress?.()}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      onLongPress={onLongPress}
      onPress={onPress}
      ref={ref}
      style={{ alignItems: "center", gap: 4, opacity: isHere || hovered ? 1 : 0.68 }}
    >
      <View style={{ padding: AIR + RING }}>
        <Shows on={isHere} style={{ position: "absolute", inset: 0, borderRadius: 7 + AIR + RING, borderCurve: "continuous", borderWidth: RING, borderColor: theme.colors.textPrimary }} />
        {children}
      </View>
      {today === undefined ? null : <View style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: today ?? "#FFFFFF26" }} />}
    </Press>
  );
}

/** The row itself: in the middle. With more than fit it starts at the left, and a part of the next one shows. */
export function SmallRow({ children, count, index, inset, onIndex }: {
  children: (of: number, place: SmallBoardPlace) => ReactNode;
  count: number;
  index: number;
  /** From the edge of the card or the screen to the first board when the row scrolls: it stands above the first letter of the habit. */
  inset: number;
  onIndex: (index: number) => void;
}) {
  const reduced = useReducedMotion();
  const { width, ...measured } = useMeasuredWidth();
  const start = inset - SMALL_BOARD_EDGE;
  const room = Math.max(0, width - start);
  const { isWhole, step } = smallBoardStep({ count, start, width });
  const scroll = useRef<ScrollViewInstance>(null);
  const at = useRef(0);
  const isPlaced = useRef(false);
  useEffect(() => {
    if (width <= 0) return;
    const x = isWhole ? 0 : smallBoardsOffset({ at: at.current, count, end: start - GAP, index, room, step });
    const animated = isPlaced.current && !reduced;
    isPlaced.current = true;
    if (x === at.current) return;
    at.current = x;
    scroll.current?.scrollTo({ animated, x, y: 0 });
  }, [count, index, isWhole, reduced, room, start, step, width]);
  return (
    <View {...measured}>
      <ScrollView
        contentContainerStyle={isWhole ? { flexGrow: 1, gap: GAP, justifyContent: "center" } : { gap: GAP, paddingHorizontal: start }}
        directionalLockEnabled
        horizontal
        keyboardShouldPersistTaps="handled"
        onScroll={(event) => {
          at.current = event.nativeEvent.contentOffset.x;
        }}
        ref={scroll}
        scrollEnabled={!isWhole}
        scrollEventThrottle={32}
        scrollsToTop={false}
        showsHorizontalScrollIndicator={false}
        style={[{ flexGrow: 0, opacity: width > 0 ? 1 : 0 }, STAYS_IN_ROW]}
      >
        {Array.from({ length: count }, (_, of) =>
          children(of, {
            isHere: of === index,
            onPress: () => {
              if (of === index) return;
              triggerNavigationHaptic();
              onIndex(of);
            },
            where: `${of + 1} of ${count}`,
            width: step - GAP - 2 * SMALL_BOARD_EDGE,
          }),
        )}
      </ScrollView>
    </View>
  );
}

export interface SmallBoard {
  cells: PixelCellState[][];
  /** Undefined: say nothing about today. */
  done?: boolean;
  habit: string;
  id: string;
  palette: BoardPalette;
}

/** The row for boards that are already read: someone's in People. */
export function SmallBoards({ boards, index, inset, onIndex }: { boards: SmallBoard[]; index: number; inset: number; onIndex: (index: number) => void }) {
  if (boards.length < 2) return null;
  return (
    <SmallRow count={boards.length} index={index} inset={inset} onIndex={onIndex}>
      {(of, place) => {
        const { cells, done, habit, id, palette } = boards[of];
        const today = done === undefined ? null : done ? "checked in today" : "not yet today";
        return (
          <SmallPlace
            isHere={place.isHere}
            key={id}
            label={[habit, `board ${place.where}`, today].filter(Boolean).join(", ")}
            light={done === undefined ? undefined : done ? accentOf(palette) : null}
            onPress={place.onPress}
          >
            <Lights cells={cells} palette={palette} width={place.width} />
          </SmallPlace>
        );
      }}
    </SmallRow>
  );
}
