import { createContext, useContext, useEffect } from "react";
import { View } from "react-native";
import Animated, { cancelAnimation, Easing, interpolate, type SharedValue, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { useMyNudgeColor } from "@/hooks/use-my-color";
import { BOARD_PHOTO_HEIGHT, BOARD_PHOTO_WIDTH, lightCentre } from "@/lib/board-photo";
import { triggerBumpHaptic } from "@/lib/haptics";
import { MOTION, timing } from "@/lib/motion";

import { NUDGE_LIGHT, NUDGE_OFFSETS, NUDGE_PARTS } from "./nudge-symbol";

// A nudge is a small shove: the button's own symbol, a light with its trail, swings down into today's row, slides along
// it into today's place and pushes a little too far. That light stays, and its glow goes over into the soft pulse it has
// from then on (NudgeOnBoard): one movement from the button to the pulse.

/** In milliseconds from the start. */
const LEAVES = 120;
export const NUDGE_LANDS = 860;
const ENDS = 2_400;
const LIGHT = 29;
/** One light of its trail behind the other. */
const BEHIND = 34;

interface Cell {
  col: number;
  row: number;
}
export interface Slide {
  at: SharedValue<number>;
  /** Null while none is on its way. */
  cell: Cell | null;
  /** Another number for each. */
  id: number;
}
/** The nudge for the board in front, from the stage around it. */
export const SlideContext = createContext<Slide | null>(null);

/** It comes from the right, but for a light at the right end of the board. */
const sideOf = (col: number) => (col > 17 ? -1 : 1);

/** Where it swings into the row, across the board's picture: as near below the button as the row allows. */
function wayInto({ col, row }: Cell, under: number) {
  const side = sideOf(col);
  const nearest = lightCentre(row, col + 3 * side).x;
  const last = lightCentre(row, side > 0 ? 20 : 0).x;
  return side > 0 ? Math.min(last, Math.max(nearest, under)) : Math.max(last, Math.min(nearest, under));
}

/** How far it pushes past its place and back, in shares of a light, that long after it got there. */
export function pushesPast(since: number, col: number) {
  "worklet";
  return -(col > 17 ? -1 : 1) * interpolate(since, [0, 70, 210, 330, 440], [0, 0.34, -0.1, 0.03, 0], "clamp");
}

/** The light, and behind it its trail, as in the symbol. `index` 0 is the light. */
function Part({ at, col, color, from, index, into, size, to }: { at: SharedValue<number>; col: number; color: string; from: { x: number; y: number }; index: number; /** Where it gets into the row, across the stage. */ into: number; size: number; to: { x: number; y: number } }) {
  const { opacity, side } = NUDGE_PARTS[index];
  const start = from.x + NUDGE_OFFSETS[index] * NUDGE_LIGHT;
  const style = useAnimatedStyle(() => {
    const share = interpolate(at.value - index * BEHIND, [LEAVES, NUDGE_LANDS], [0, 1], "clamp");
    // It gathers speed and ends along the row.
    const way = share * share * (1.6 - 0.6 * share);
    const back = 1 - way;
    // For these two frames it moves as the light on the board, which has taken its place by then.
    const push = index === 0 ? pushesPast(at.value - NUDGE_LANDS, col) * size : 0;
    const isThere = at.value > NUDGE_LANDS + (index === 0 ? 34 : index * BEHIND);
    return {
      opacity: isThere ? 0 : opacity * interpolate(at.value, [0, 60], [0, 1], "clamp"),
      transform: [
        { translateX: back * back * start + 2 * back * way * into + way * way * to.x - size / 2 + push },
        { translateY: back * back * from.y + 2 * back * way * to.y + way * way * to.y - size / 2 },
        { scale: side * interpolate(way, [0, 0.4], [NUDGE_LIGHT / size, 1], "clamp") * interpolate(at.value, [0, LEAVES, LEAVES + 200], [1, 1.14, 1], "clamp") },
      ],
    };
  });
  return <Animated.View style={[{ position: "absolute", width: size, height: size, borderRadius: size * 0.2, backgroundColor: color, boxShadow: index === 0 ? `0 0 ${size}px ${color}` : undefined }, style]} />;
}

/** The light on its way, over the whole stage. */
export function SlidingLight({ at, cell, from, isCancelled, onEnd, scale, to }: { at: SharedValue<number>; cell: Cell; from: { x: number; y: number }; /** Another board is in front now: it goes out on its way. */ isCancelled: boolean; onEnd: () => void; /** Points on the screen for one in the board's picture. */ scale: number; to: { x: number; y: number } }) {
  const color = useMyNudgeColor();
  useEffect(() => {
    at.value = 0;
    at.value = withTiming(ENDS, { duration: ENDS, easing: Easing.linear }, (finished) => {
      if (finished) scheduleOnRN(onEnd);
    });
    return () => {
      cancelAnimation(at);
      at.value = 0;
    };
  }, [at, onEnd]);
  const shown = useSharedValue(1);
  useEffect(() => {
    if (isCancelled) {
      shown.value = withTiming(0, timing(MOTION.leave));
      return;
    }
    // Felt as it gets there.
    const timer = setTimeout(triggerBumpHaptic, NUDGE_LANDS);
    return () => clearTimeout(timer);
  }, [isCancelled, shown]);
  const showing = useAnimatedStyle(() => ({ opacity: shown.value }));
  const today = lightCentre(cell.row, cell.col).x;
  const into = to.x + (wayInto(cell, today + (from.x - to.x) / scale) - today) * scale;
  return (
    <Animated.View aria-hidden importantForAccessibility="no-hide-descendants" pointerEvents="none" style={[{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }, showing]}>
      {[2, 1, 0].map((index) => (
        <Part at={at} col={cell.col} color={color} from={from} index={index} into={into} key={index} size={LIGHT * scale} to={to} />
      ))}
    </Animated.View>
  );
}

/** On the lights of the board: the rows beside today's step back while it slides. */
export function CalmRows() {
  const slide = useContext(SlideContext);
  return slide?.cell ? <Rows at={slide.at} cell={slide.cell} /> : null;
}

const share = (value: number, of: number) => `${(value / of) * 100}%` as const;

function Rows({ at, cell }: { at: SharedValue<number>; cell: Cell }) {
  const { y } = lightCentre(cell.row, cell.col);
  const calm = useAnimatedStyle(() => ({ opacity: interpolate(at.value, [LEAVES, 460, NUDGE_LANDS + 200, ENDS], [0, 0.4, 0.4, 0], "clamp") }));
  // The panel above and below today's row.
  const row = [y - 21, y + 21];
  const rows = [
    { height: row[0] - 72, top: 72 },
    { height: 411 - row[1], top: row[1] },
  ];
  return (
    <View aria-hidden pointerEvents="none" style={{ position: "absolute", inset: 0 }}>
      {rows.map(({ height, top }) =>
        height > LIGHT ? <Animated.View key={top} style={[{ position: "absolute", left: share(88, BOARD_PHOTO_WIDTH), width: share(890, BOARD_PHOTO_WIDTH), top: share(top, BOARD_PHOTO_HEIGHT), height: share(height, BOARD_PHOTO_HEIGHT), backgroundColor: "#070708" }, calm]} /> : null,
      )}
    </View>
  );
}
