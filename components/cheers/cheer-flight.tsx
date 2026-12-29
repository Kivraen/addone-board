import { createContext, type ReactNode, type RefObject, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { type StyleProp, View, type ViewInstance, type ViewStyle } from "react-native";
import Animated, { cancelAnimation, Easing, interpolate, type SharedValue, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { CalmRows, SlideContext, SlidingLight } from "@/components/nudges/nudge-slide";
import { BOARD_PHOTO_HEIGHT, BOARD_PHOTO_WIDTH, lightCentre } from "@/lib/board-photo";
import { SPARKS_FLY } from "@/lib/cheer-picture";
import { type Bends, cheerBends, type Point } from "@/lib/cheer-way";
import { CHEER_COLORS } from "@/lib/cheers";
import { triggerNavigationHaptic } from "@/lib/haptics";
import { MOTION, timing } from "@/lib/motion";

// A cheer on its way, as the board itself shows one, like a firework: a comet from the button that sweeps another way over the
// board each time, faster or slower, into today's light. That flashes, opens the AddOne plus and throws sparks.

/** In milliseconds from the tap. */
const LEAVES = 60;
const LANDS = [640, 900];
/** After it has landed. */
const BURNS = 560;
/** One light of the comet behind the other. */
const BEHIND = 17;
const COMET = [8, 7, 6, 5, 4, 3, 2, 1, 0];
/** The middle of the button's plus. */
const FROM = 6;
const LIGHT = 29;
/** At once, however fast the taps come. */
const MOST_FLYING = 6;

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
  as: "cheer" | "nudge";
  bends: Bends;
  cell: Cell;
  from: Point;
  id: number;
  /** In milliseconds from the tap. */
  lands: number;
  /** Points on the screen for one in the board's picture. */
  scale: number;
  /** Where the sparks end, in lights from today's. */
  sparks: Point[];
  to: Point;
}
interface Stage {
  /** Nothing came of that cheer, nor of those before it. */
  cancel: (id: number) => void;
  /** A cheer flies to today's light, a nudge slides along the row and stays there. */
  launch: (from: RefObject<ViewInstance | null>, as?: Trip["as"]) => number;
  setTarget: (target: { cell: Cell; view: ViewInstance } | null) => void;
}

const StageContext = createContext<Stage | null>(null);
/** Null where there is no board to fly to. */
export const useCheerStage = () => useContext(StageContext);

const placeOf = (view: ViewInstance) => new Promise<Place>((resolve) => view.measureInWindow((x, y, width, height) => resolve({ height, width, x, y })));
/** Where it stands once it stands still: another board may be sliding in. */
async function restingPlaceOf(view: ViewInstance) {
  let last = await placeOf(view);
  for (let frame = 0; frame < 40; frame += 1) {
    await new Promise(requestAnimationFrame);
    const next = await placeOf(view);
    if (Math.abs(next.x - last.x) < 0.5) return next;
    last = next;
  }
  return last;
}

function Comet({ at, index, trip }: { at: SharedValue<number>; /** 0: the light in front. */ index: number; trip: Trip }) {
  const { bends: [one, two], from, lands, scale, to } = trip;
  const size = LIGHT * scale;
  const color = index === 0 ? "#FFFFFF" : CHEER_COLORS[(index - 1) >> 1];
  const style = useAnimatedStyle(() => {
    const share = Math.min(1, Math.max(0, (at.value - LEAVES - index * BEHIND) / (lands - LEAVES)));
    // It gathers speed on its way.
    const way = share * share * (1.6 - 0.6 * share);
    const back = 1 - way;
    const [a, b, c, d] = [back * back * back, 3 * back * back * way, 3 * back * way * way, way * way * way];
    return {
      opacity: share === 0 || share === 1 ? 0 : interpolate(share, [0, 0.12], [0, 1], "clamp") * (1 - index * 0.08),
      transform: [
        { translateX: a * from.x + b * one.x + c * two.x + d * to.x - size / 2 },
        { translateY: a * from.y + b * one.y + c * two.y + d * to.y - size / 2 },
        { scale: interpolate(way, [0, 1], [FROM / size, 1]) * (1 - index * 0.06) },
      ],
    };
  });
  return <Animated.View style={[{ position: "absolute", width: size, height: size, borderRadius: size * 0.2, backgroundColor: color, boxShadow: `0 0 ${size}px ${color}` }, style]} />;
}

function Arm({ at, color, cell, trip, x, y }: { at: SharedValue<number>; cell: Cell; color: string; trip: Trip; x: number; y: number }) {
  const { lands, scale, to } = trip;
  const size = LIGHT * scale;
  const here = lightCentre(cell.row, cell.col);
  const next = lightCentre(cell.row + y, cell.col + x);
  const style = useAnimatedStyle(() => {
    const since = at.value - lands;
    const out = interpolate(since, [0, 130], [0, 1], "clamp");
    const far = 1 - (1 - out) * (1 - out);
    return {
      opacity: since <= 0 ? 0 : interpolate(since, [0, 50, 230, BURNS], [0, 1, 1, 0], "clamp"),
      transform: [{ translateX: to.x + (next.x - here.x) * scale * far - size / 2 }, { translateY: to.y + (next.y - here.y) * scale * far - size / 2 }],
    };
  });
  return <Animated.View style={[{ position: "absolute", width: size, height: size, borderRadius: size * 0.2, backgroundColor: color, boxShadow: `0 0 ${size * 0.6}px ${color}` }, style]} />;
}

function Flash({ at, trip }: { at: SharedValue<number>; trip: Trip }) {
  const { lands, scale, to } = trip;
  const size = LIGHT * scale;
  const style = useAnimatedStyle(() => {
    const since = at.value - lands;
    return {
      opacity: since <= 0 ? 0 : interpolate(since, [0, 200, BURNS], [1, 0.9, 0], "clamp"),
      transform: [{ translateX: to.x - size / 2 }, { translateY: to.y - size / 2 }, { scale: interpolate(since, [0, 70, 220], [1, 1.35, 1], "clamp") }],
    };
  });
  return <Animated.View style={[{ position: "absolute", width: size, height: size, borderRadius: size * 0.2, backgroundColor: "#FFFFFF", boxShadow: `0 0 ${size * 1.6}px #FFFFFF` }, style]} />;
}

function Spark({ at, index, trip }: { at: SharedValue<number>; index: number; trip: Trip }) {
  const { lands, scale, sparks, to } = trip;
  const size = LIGHT * scale * 0.5;
  const color = CHEER_COLORS[index % CHEER_COLORS.length];
  const { x, y } = sparks[index];
  /** From one light to the next. */
  const step = (lightCentre(0, 1).x - lightCentre(0, 0).x) * scale;
  const style = useAnimatedStyle(() => {
    const share = Math.min(1, Math.max(0, (at.value - lands) / BURNS));
    const out = 1 - (1 - share) * (1 - share) * (1 - share);
    return {
      opacity: share === 0 ? 0 : interpolate(share, [0, 0.45, 1], [1, 1, 0], "clamp"),
      // They sink a little.
      transform: [{ translateX: to.x + x * step * out - size / 2 }, { translateY: to.y + (y * out + share * share * 0.9) * step - size / 2 }, { scale: 1 - share * 0.5 }],
    };
  });
  return <Animated.View style={[{ position: "absolute", width: size, height: size, borderRadius: size * 0.3, backgroundColor: color, boxShadow: `0 0 ${size * 1.5}px ${color}` }, style]} />;
}

/** Up, right, down, left, as in the symbol. */
const ARMS = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
] as const;

function Flight({ isCancelled, onEnd, trip }: { isCancelled: boolean; onEnd: (id: number) => void; trip: Trip }) {
  const { id, lands } = trip;
  const at = useSharedValue(0);
  const shown = useSharedValue(1);
  useEffect(() => {
    at.value = withTiming(lands + BURNS, { duration: lands + BURNS, easing: Easing.linear }, (finished) => {
      if (finished) scheduleOnRN(onEnd, id);
    });
    return () => cancelAnimation(at);
  }, [at, id, lands, onEnd]);
  // Felt as it lands.
  useEffect(() => {
    if (isCancelled) return;
    const timer = setTimeout(triggerNavigationHaptic, lands);
    return () => clearTimeout(timer);
  }, [isCancelled, lands]);
  useEffect(() => {
    if (isCancelled) shown.value = withTiming(0, timing(MOTION.leave));
  }, [isCancelled, shown]);
  const showing = useAnimatedStyle(() => ({ opacity: shown.value }));
  const { cell } = trip;
  return (
    <Animated.View aria-hidden importantForAccessibility="no-hide-descendants" pointerEvents="none" style={[{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }, showing]}>
      {/* Only on lights the board has. */}
      {ARMS.map(([x, y], index) => (cell.row + y < 0 || cell.row + y > 7 || cell.col + x < 0 || cell.col + x > 20 ? null : <Arm at={at} cell={cell} color={CHEER_COLORS[index]} key={index} trip={trip} x={x} y={y} />))}
      {COMET.map((index) => (
        <Comet at={at} index={index} key={index} trip={trip} />
      ))}
      {trip.sparks.map((_, index) => (
        <Spark at={at} index={index} key={index} trip={trip} />
      ))}
      <Flash at={at} trip={trip} />
    </Animated.View>
  );
}

/** A card or page with a Cheer button and the board it is for: the cheer flies from one to the other. */
export function CheerStage({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const reduced = useReducedMotion();
  /** Where the light flies: inside the border the stage can have. */
  const stage = useRef<ViewInstance>(null);
  const target = useRef<{ cell: Cell; view: ViewInstance } | null>(null);
  const count = useRef(0);
  // Quick taps: each cheer flies by itself. Only one nudge.
  const [trips, setTrips] = useState<Trip[]>([]);
  const [cancelled, setCancelled] = useState(0);
  const [slideId, setSlideId] = useState(0);

  const value = useMemo<Stage>(
    () => ({
      cancel: setCancelled,
      launch: (from, as = "cheer") => {
        const id = (count.current += 1);
        const goal = target.current;
        if (reduced || !stage.current || !from.current || !goal) return id;
        const [ground, start] = [stage.current, from.current];
        const measured = restingPlaceOf(goal.view).then(() => Promise.all([placeOf(ground), placeOf(start), placeOf(goal.view)]));
        void measured.then(([origin, button, photo]) => {
          if ((as === "nudge" && id !== count.current) || target.current !== goal || photo.width <= 0) return;
          const scale = photo.width / BOARD_PHOTO_WIDTH;
          const on = (row: number, col: number) => {
            const light = lightCentre(row, col);
            return { x: photo.x + light.x * scale - origin.x, y: photo.y + light.y * scale - origin.y };
          };
          const middle = { x: button.x + button.width / 2 - origin.x, y: button.y + button.height / 2 - origin.y };
          const to = on(goal.cell.row, goal.cell.col);
          const trip: Trip = {
            as,
            bends: cheerBends(middle, to, (lightCentre(0, 1).x - lightCentre(0, 0).x) * scale),
            cell: goal.cell,
            from: middle,
            id,
            lands: LANDS[0] + Math.random() * (LANDS[1] - LANDS[0]),
            scale,
            sparks: SPARKS_FLY.map(([down, right]) => {
              const far = 1.8 + Math.random() * 2.6;
              const aside = () => Math.random() - 0.5;
              return { x: (right + aside()) * far, y: (down + aside()) * far };
            }),
            to,
          };
          if (as === "nudge") setSlideId(id);
          setTrips((before) => (as === "nudge" ? [trip] : [...before.filter((other) => other.as === "cheer").slice(1 - MOST_FLYING), trip]));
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
  const land = useCallback((id: number) => setTrips((before) => before.filter((trip) => trip.id !== id)), []);
  const end = useCallback(() => setTrips([]), []);
  const trip = trips.find(({ as }) => as === "nudge");
  const slideAt = useSharedValue(0);
  const nudged = trip && cancelled < trip.id ? trip.cell : null;
  const slide = useMemo(() => ({ at: slideAt, cell: nudged, id: slideId }), [slideAt, slideId, nudged]);

  return (
    <StageContext.Provider value={value}>
      <View style={style}>
        <View collapsable={false} pointerEvents="none" ref={stage} style={{ position: "absolute", top: 0, left: 0, width: 1, height: 1 }} />
        <SlideContext.Provider value={slide}>{children}</SlideContext.Provider>
        {trip ? <SlidingLight isCancelled={!nudged} at={slideAt} cell={trip.cell} from={trip.from} key={trip.id} onEnd={end} scale={trip.scale} to={trip.to} /> : null}
        {trips.map((flying) => (flying.as === "cheer" ? <Flight isCancelled={flying.id <= cancelled} key={flying.id} onEnd={land} trip={flying} /> : null))}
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
  return (
    <View collapsable={false} pointerEvents="none" ref={view} style={{ position: "absolute", top: 0, left: 0, width: "100%", aspectRatio: BOARD_PHOTO_WIDTH / BOARD_PHOTO_HEIGHT }}>
      {cell ? <CalmRows /> : null}
    </View>
  );
}
