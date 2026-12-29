import { createContext, type ReactNode, type RefObject, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { type StyleProp, View, type ViewInstance, type ViewStyle } from "react-native";
import Animated, { cancelAnimation, Easing, interpolate, type SharedValue, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { BOARD_PHOTO_HEIGHT, BOARD_PHOTO_WIDTH, lightCentre } from "@/lib/board-photo";
import { CHEER_COLORS } from "@/lib/cheers";
import { triggerNavigationHaptic } from "@/lib/haptics";
import { MOTION, timing } from "@/lib/motion";

// A cheer on its way, as the board itself shows one: a comet from the button into today's light, which flashes
// and opens the AddOne plus around it for a moment.

/** In milliseconds from the tap. */
const LEAVES = 60;
const LANDS = 500;
const ENDS = 960;
/** One light of the comet behind the other. */
const BEHIND = 30;
/** The middle of the button's plus. */
const FROM = 6;
const LIGHT = 29;

interface Place {
  height: number;
  width: number;
  x: number;
  y: number;
}
interface Cell {
  col: number;
  row: number;
}
interface Trip {
  cell: Cell;
  from: { x: number; y: number };
  id: number;
  /** Points on the screen for one in the board's picture. */
  scale: number;
  to: { x: number; y: number };
}
interface Stage {
  /** Nothing came of that cheer. */
  cancel: (id: number) => void;
  launch: (from: RefObject<ViewInstance | null>) => number;
  setTarget: (target: { cell: Cell; view: ViewInstance } | null) => void;
}

const StageContext = createContext<Stage | null>(null);
/** Null where there is no board to fly to. */
export const useCheerStage = () => useContext(StageContext);

const placeOf = (view: ViewInstance) => new Promise<Place>((resolve) => view.measureInWindow((x, y, width, height) => resolve({ height, width, x, y })));

function Comet({ at, index, trip }: { at: SharedValue<number>; /** 0: the light in front. */ index: number; trip: Trip }) {
  const { from, scale, to } = trip;
  const size = LIGHT * scale;
  const color = index === 0 ? "#FFFFFF" : CHEER_COLORS[index - 1];
  // Out to the side first, then down into the light.
  const over = { x: from.x + (to.x - from.x) * 0.3, y: from.y + (to.y - from.y) * 0.02 - 14 };
  const style = useAnimatedStyle(() => {
    const share = Math.min(1, Math.max(0, (at.value - LEAVES - index * BEHIND) / (LANDS - LEAVES)));
    // It gathers speed on its way.
    const way = share * share * (1.6 - 0.6 * share);
    const back = 1 - way;
    return {
      opacity: share === 0 || share === 1 ? 0 : interpolate(share, [0, 0.12], [0, 1], "clamp") * (1 - index * 0.14),
      transform: [
        { translateX: back * back * from.x + 2 * back * way * over.x + way * way * to.x - size / 2 },
        { translateY: back * back * from.y + 2 * back * way * over.y + way * way * to.y - size / 2 },
        { scale: interpolate(way, [0, 1], [FROM / size, 1]) * (1 - index * 0.1) },
      ],
    };
  });
  return <Animated.View style={[{ position: "absolute", width: size, height: size, borderRadius: size * 0.2, backgroundColor: color, boxShadow: `0 0 ${size}px ${color}` }, style]} />;
}

function Arm({ at, color, cell, trip, x, y }: { at: SharedValue<number>; cell: Cell; color: string; trip: Trip; x: number; y: number }) {
  const { scale, to } = trip;
  const size = LIGHT * scale;
  const here = lightCentre(cell.row, cell.col);
  const next = lightCentre(cell.row + y, cell.col + x);
  const style = useAnimatedStyle(() => {
    const since = at.value - LANDS;
    const out = interpolate(since, [0, 130], [0, 1], "clamp");
    const far = 1 - (1 - out) * (1 - out);
    return {
      opacity: since <= 0 ? 0 : interpolate(since, [0, 50, 230, ENDS - LANDS], [0, 1, 1, 0], "clamp"),
      transform: [{ translateX: to.x + (next.x - here.x) * scale * far - size / 2 }, { translateY: to.y + (next.y - here.y) * scale * far - size / 2 }],
    };
  });
  return <Animated.View style={[{ position: "absolute", width: size, height: size, borderRadius: size * 0.2, backgroundColor: color, boxShadow: `0 0 ${size * 0.6}px ${color}` }, style]} />;
}

function Flash({ at, trip }: { at: SharedValue<number>; trip: Trip }) {
  const { scale, to } = trip;
  const size = LIGHT * scale;
  const style = useAnimatedStyle(() => {
    const since = at.value - LANDS;
    return {
      opacity: since <= 0 ? 0 : interpolate(since, [0, 200, ENDS - LANDS], [1, 0.9, 0], "clamp"),
      transform: [{ translateX: to.x - size / 2 }, { translateY: to.y - size / 2 }, { scale: interpolate(since, [0, 70, 220], [1, 1.35, 1], "clamp") }],
    };
  });
  return <Animated.View style={[{ position: "absolute", width: size, height: size, borderRadius: size * 0.2, backgroundColor: "#FFFFFF", boxShadow: `0 0 ${size * 1.6}px #FFFFFF` }, style]} />;
}

/** Up, right, down, left, as in the symbol. */
const ARMS = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
] as const;

function Flight({ isCancelled, onEnd, trip }: { isCancelled: boolean; onEnd: () => void; trip: Trip }) {
  const at = useSharedValue(0);
  const shown = useSharedValue(1);
  useEffect(() => {
    at.value = withTiming(ENDS, { duration: ENDS, easing: Easing.linear }, (finished) => {
      if (finished) scheduleOnRN(onEnd);
    });
    return () => cancelAnimation(at);
  }, [at, onEnd]);
  // Felt as it lands.
  useEffect(() => {
    if (isCancelled) return;
    const timer = setTimeout(triggerNavigationHaptic, LANDS);
    return () => clearTimeout(timer);
  }, [isCancelled]);
  useEffect(() => {
    if (isCancelled) shown.value = withTiming(0, timing(MOTION.leave));
  }, [isCancelled, shown]);
  const showing = useAnimatedStyle(() => ({ opacity: shown.value }));
  const { cell } = trip;
  return (
    <Animated.View aria-hidden importantForAccessibility="no-hide-descendants" pointerEvents="none" style={[{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }, showing]}>
      {/* Only on lights the board has. */}
      {ARMS.map(([x, y], index) => (cell.row + y < 0 || cell.row + y > 7 || cell.col + x < 0 || cell.col + x > 20 ? null : <Arm at={at} cell={cell} color={CHEER_COLORS[index]} key={index} trip={trip} x={x} y={y} />))}
      {[4, 3, 2, 1, 0].map((index) => (
        <Comet at={at} index={index} key={index} trip={trip} />
      ))}
      <Flash at={at} trip={trip} />
    </Animated.View>
  );
}

/** A card or page with a Cheer button and the board it is for: the cheer flies from one to the other. */
export function CheerStage({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const reduced = useReducedMotion();
  const stage = useRef<ViewInstance>(null);
  const target = useRef<{ cell: Cell; view: ViewInstance } | null>(null);
  const count = useRef(0);
  const [trip, setTrip] = useState<Trip | null>(null);
  const [cancelled, setCancelled] = useState(0);

  const value = useMemo<Stage>(
    () => ({
      cancel: setCancelled,
      launch: (from) => {
        const id = (count.current += 1);
        const goal = target.current;
        if (reduced || !stage.current || !from.current || !goal) return id;
        void Promise.all([placeOf(stage.current), placeOf(from.current), placeOf(goal.view)]).then(([origin, button, photo]) => {
          if (id !== count.current || target.current !== goal || photo.width <= 0) return;
          const scale = photo.width / BOARD_PHOTO_WIDTH;
          const light = lightCentre(goal.cell.row, goal.cell.col);
          setTrip({
            cell: goal.cell,
            from: { x: button.x + button.width / 2 - origin.x, y: button.y + button.height / 2 - origin.y },
            id,
            scale,
            to: { x: photo.x + light.x * scale - origin.x, y: photo.y + light.y * scale - origin.y },
          });
        });
        return id;
      },
      setTarget: (next) => {
        target.current = next;
        // Another board is in front: what flies was not for it.
        setCancelled(count.current);
      },
    }),
    [reduced],
  );
  const end = useCallback(() => setTrip(null), []);

  return (
    <StageContext.Provider value={value}>
      <View ref={stage} style={style}>
        {children}
        {trip ? <Flight isCancelled={cancelled === trip.id} key={trip.id} onEnd={end} trip={trip} /> : null}
      </View>
    </StageContext.Provider>
  );
}

/** Laid over the picture of the board in front, so that a cheer finds today's light. */
export function CheerTarget({ cell }: { cell: Cell | null }) {
  const setTarget = useCheerStage()?.setTarget;
  const view = useRef<ViewInstance>(null);
  const col = cell?.col;
  const row = cell?.row;
  useEffect(() => {
    if (!setTarget || col === undefined || row === undefined || !view.current) return;
    setTarget({ cell: { col, row }, view: view.current });
    return () => setTarget(null);
  }, [col, row, setTarget]);
  return <View collapsable={false} pointerEvents="none" ref={view} style={{ position: "absolute", top: 0, left: 0, width: "100%", aspectRatio: BOARD_PHOTO_WIDTH / BOARD_PHOTO_HEIGHT }} />;
}
