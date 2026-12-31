import { memo, type ReactNode, type RefObject, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { type ScrollViewInstance, useWindowDimensions, View, type ViewInstance } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { scrollTo, type SharedValue, useAnimatedRef, useAnimatedStyle, useFrameCallback, useReducedMotion, useSharedValue, withDelay, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";

import { PageScroll } from "@/components/layout/page-scroll";
import { AtOnce } from "@/components/ui/at-once";
import { FoldList } from "@/components/ui/fold";
import { useFirmPointer } from "@/hooks/use-firm-pointer";
import { inMyOrder, moved, placeAt, pullAt } from "@/lib/community/order";
import { triggerBumpHaptic, triggerNavigationHaptic } from "@/lib/haptics";
import { MOTION, timing } from "@/lib/motion";

/** Longer than a tap, shorter than the wait for something to happen. */
const HOLD_MS = 320;
/** Once the rows are lifted for it. Still long enough to scroll the page over them. */
const QUICK_MS = 160;
/** Until the copy in the hand is drawn, with its picture. */
const PICTURE_MS = 60;
/** So far a finger moves that means to hold still. */
const STILL = 8;
/** The row in the hand is a little wider than the list. */
export const WIDER = 12;
/** In a browser only with a mouse: a finger that rests there is about to scroll. */
export const CAN_HOLD = process.env.EXPO_OS !== "web" || (typeof window !== "undefined" && Boolean(window.matchMedia?.("(hover: hover) and (pointer: fine)").matches));

type Render<Item> = (item: Item, isFirst: boolean, move: (by: number) => void) => ReactNode;

/** Where the row in the hand came from, the heights of the others in their order, and what can be seen of the page. */
interface Hand {
  list: { bottom: number; top: number };
  others: number[];
  page: number;
  seen: { bottom: number; top: number };
  top: number;
}

/** The row goes where the finger is, within the list, and says when it is over another place. */
function follow({ at, by, hand, place, scrolled }: { at: SharedValue<number>; by: SharedValue<number>; hand: SharedValue<Hand | null>; place: SharedValue<number>; scrolled: SharedValue<number> }, onPut: (to: number) => void) {
  "worklet";
  const from = hand.value;
  if (!from) return;
  let lowest = 0;
  for (const height of from.others) lowest += height;
  const top = Math.max(-WIDER, Math.min(lowest + WIDER, from.top + by.value + scrolled.value));
  at.value = top - from.top;
  const over = placeAt(top, from.others);
  if (over === place.value) return;
  place.value = over;
  scheduleOnRN(onPut, over);
}

/** Drawn again only when something about this one changes, and not for each place that another row takes. */
const Row = memo(function Row({ id, isAway, isFirst, item, onHeight, onStep, render }: { id: string; isAway: boolean; isFirst: boolean; item: unknown; onHeight: (id: string, height: number) => void; onStep: (id: string, by: number) => void; render: Render<unknown> }) {
  return (
    // What is in the hand leaves its place free.
    <View collapsable={false} onLayout={(event) => onHeight(id, event.nativeEvent.layout.height)} style={{ opacity: isAway ? 0 : 1 }}>
      {render(item, isFirst, (by) => onStep(id, by))}
    </View>
  );
});

const InHand = memo(function InHand({ item, render }: { item: unknown; render: Render<unknown> }) {
  return (
    <AtOnce.Provider value>
      <View style={{ paddingHorizontal: WIDER }}>{render(item, true, () => undefined)}</View>
    </AtOnce.Provider>
  );
});

/**
 * A `FoldList` whose rows can be held and moved. The one in the hand is a copy that follows the finger; its own row
 * goes along unseen, so that it can lie down exactly there. The way of the finger, the place it is over and the page
 * that scrolls at its edge are worked out where the picture is drawn, so nothing else the app does makes it lag.
 * `onHold`: also with a single row, and before it moves.
 */
export function HoldList<Item>({ covered = 0, heldAt, items, keyOf, onSort, render, grip = 0, gripsLeft = false, isLifted = false, onHold, spares = grip, surface, tile = 0, visit }: { /** So much at the right end is a handle: a row is taken there at once, without a hold. */ grip?: number; /** That handle is at the left end. */ gripsLeft?: boolean; /** The rows are lifted already: a shorter hold takes one. */ isLifted?: boolean; onHold?: () => void; /** So much of the page's end lies under something. */ covered?: number; /** When a row was last in the hand. Letting go of it is no tap. */ heldAt: RefObject<number>; items: Item[]; keyOf: (item: Item) => string; onSort: (keys: string[]) => void; render: Render<Item>; /** So much at the right end is for something else, as a button. */ spares?: number; /** Behind the row in the hand. */ surface: string; /** So much air above and below that surface, within the row. */ tile?: number; visit?: number | string }) {
  const reduced = useReducedMotion();
  const { height: windowHeight } = useWindowDimensions();
  const { top: safeTop } = useSafeAreaInsets();
  const scroller = useContext(PageScroll);
  const list = useRef<ViewInstance>(null);
  const firm = useFirmPointer(list);
  const heights = useRef(new Map<string, number>());
  const [order, setOrder] = useState<string[] | null>(null);
  const [held, setHeld] = useState<{ isAway: boolean; key: string; top: number } | null>(null);
  // Never while a row is in the hand: the gesture would end.
  const [isQuick, setIsQuick] = useState(isLifted);
  if (!held && isQuick !== isLifted) setIsQuick(isLifted);
  const now = useRef<{ from: string; isLying: boolean; key: string; order: string[]; top: number } | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const hand = useSharedValue<Hand | null>(null);
  const by = useSharedValue(0);
  const finger = useSharedValue(0);
  const scrolled = useSharedValue(0);
  const place = useSharedValue(0);
  const at = useSharedValue(0);
  const up = useSharedValue(0);
  const back = useSharedValue(0);
  /** The copy, once its picture is there: a lifted row is opaque, and would cover the face below it. */
  const isDrawn = useSharedValue(0);

  const shown = order ? inMyOrder(items, keyOf, order) : items;
  const keys = shown.map(keyOf);
  const heightOf = (key: string) => heights.current.get(key) ?? 0;
  const topOf = (key: string, of: string[]) => of.slice(0, of.indexOf(key)).reduce((sum, other) => sum + heightOf(other), 0);

  function lift(y: number) {
    if (now.current || (keys.length < 2 && !onHold)) return;
    let top = 0;
    const key = keys.find((name) => {
      if (y < top + heightOf(name)) return true;
      top += heightOf(name);
      return false;
    });
    if (key === undefined) return;
    const picked = { from: keys.join(), isLying: false, key, order: keys, top };
    now.current = picked;
    heldAt.current = Date.now();
    at.value = 0;
    scrolled.value = 0;
    place.value = keys.indexOf(key);
    // It grows once the row below it is gone, or its text would be seen twice.
    up.value = withDelay(PICTURE_MS + 32, withTiming(1, timing(MOTION.fade, reduced)));
    isDrawn.value = 0;
    isDrawn.value = withDelay(PICTURE_MS, withTiming(1, timing(0)));
    back.value = withDelay(PICTURE_MS, withTiming(1, timing(MOTION.pressIn, reduced)));
    setOrder(keys);
    setHeld({ isAway: false, key, top });
    // Once the copy is over it.
    timers.current.push(setTimeout(() => setHeld((current) => current && { ...current, isAway: true }), PICTURE_MS));
    triggerBumpHaptic();
    onHold?.();
    firm();
    list.current?.measureInWindow((_x, listTop, _width, listHeight) => {
      if (now.current !== picked || picked.isLying) return;
      hand.value = {
        list: { bottom: listTop + listHeight, top: listTop },
        others: keys.filter((other) => other !== key).map(heightOf),
        page: scroller?.offset.current ?? 0,
        seen: { bottom: windowHeight - covered - 16, top: safeTop + 16 },
        top,
      };
      frames.setActive(scroller !== null);
    });
  }
  function put(to: number) {
    const { current } = now;
    if (!current || current.isLying) return;
    const others = current.order.filter((key) => key !== current.key);
    current.order = [...others.slice(0, to), current.key, ...others.slice(to)];
    setOrder(current.order);
    triggerNavigationHaptic();
  }
  function drop(hasMoved: boolean) {
    const { current } = now;
    if (!current || current.isLying) return;
    current.isLying = true;
    heldAt.current = Date.now();
    hand.value = null;
    frames.setActive(false);
    at.value = withTiming(topOf(current.key, current.order) - current.top, timing(MOTION.move, reduced));
    up.value = withTiming(0, timing(MOTION.move, reduced));
    // Until it nearly lies there others still pass under it, and two texts over each other can't be read.
    back.value = reduced ? 0 : withDelay(MOTION.move * 0.6, withTiming(0, timing(MOTION.move * 0.4)));
    timers.current = [
      setTimeout(() => {
        now.current = null;
        setHeld(null);
        setOrder(null);
        if (current.order.join() !== current.from) onSort(current.order);
      }, reduced ? 60 : hasMoved ? MOTION.move + 40 : MOTION.leave),
    ];
  }
  function step(key: string, by: number) {
    const from = keys.indexOf(key);
    if (from + by >= 0 && from + by < keys.length) onSort(moved(keys, from, from + by));
  }

  const latest = useRef({ drop, lift, put, step });
  useEffect(() => {
    latest.current = { drop, lift, put, step };
  });
  const onPut = useCallback((to: number) => latest.current.put(to), []);
  const onStep = useCallback((key: string, by: number) => latest.current.step(key, by), []);
  const onHeight = useCallback((key: string, height: number) => void heights.current.set(key, height), []);

  // Without a page around it nothing ever scrolls, but the hook wants a reference.
  const nothing = useAnimatedRef<ScrollViewInstance>();
  const page = scroller?.page ?? nothing;
  const frames = useFrameCallback(({ timeSincePreviousFrame }) => {
    const from = hand.value;
    if (!from) return;
    const gone = scrolled.value;
    const speed = pullAt(finger.value, from.seen, { bottom: from.list.bottom - gone, top: from.list.top - gone });
    if (speed === 0) return;
    scrolled.value = Math.max(-from.page, gone + (speed * Math.min(32, timeSincePreviousFrame ?? 16)) / 1000);
    scrollTo(page, 0, from.page + scrolled.value, false);
    follow({ at, by, hand, place, scrolled }, onPut);
  }, false);

  // Whoever took the row lets it go: the other gesture ends too, without having had it.
  const holder = useSharedValue(0);
  const furthest = useSharedValue(0);
  const touched = useSharedValue({ absoluteY: 0, y: 0 });
  // On the whole list: a row that takes another place is taken out for a moment, and would lose the finger.
  const gesture = useMemo(() => {
    const onLift = (y: number) => latest.current.lift(y);
    const onDrop = (hasMoved: boolean) => latest.current.drop(hasMoved);
    // The compiler sees that these run where the picture is drawn only when they are given to `Gesture.Pan()` itself.
    const takes = (pan: ReturnType<typeof Gesture.Pan>, id: number) =>
      pan
        .maxPointers(1)
        .onBegin((event) => {
          "worklet";
          touched.value = { absoluteY: event.absoluteY, y: event.y };
        })
        .onStart((event) => {
          "worklet";
          holder.value = id;
          furthest.value = 0;
          // A handle pulled quickly starts when the finger is already over the next row: what counts is where it came down.
          by.value = id === 2 ? event.absoluteY - touched.value.absoluteY : 0;
          finger.value = event.absoluteY;
          scheduleOnRN(onLift, id === 2 ? touched.value.y : event.y);
        })
        .onUpdate((event) => {
          "worklet";
          if (holder.value !== id) return;
          by.value = id === 2 ? event.absoluteY - touched.value.absoluteY : event.translationY;
          furthest.value = Math.max(furthest.value, Math.abs(event.translationY), Math.abs(event.translationX));
          finger.value = event.absoluteY;
          follow({ at, by, hand, place, scrolled }, onPut);
        })
        .onFinalize(() => {
          "worklet";
          if (holder.value !== id) return;
          holder.value = 0;
          scheduleOnRN(onDrop, id === 2 || furthest.value > STILL);
        });
    // At exactly 10 it would take the row at once, on the way to a scroll, and only above 10 give up.
    const hold = takes(Gesture.Pan().enabled(CAN_HOLD).activateAfterLongPress(isQuick ? QUICK_MS : HOLD_MS).minDistance(12).hitSlop({ right: -spares }), 1);
    return grip > 0 ? Gesture.Race(takes(Gesture.Pan().minDistance(2).hitSlop(gripsLeft ? { left: 0, width: grip } : { right: 0, width: grip }), 2), hold) : hold;
  }, [at, by, finger, furthest, grip, gripsLeft, hand, holder, isQuick, onPut, place, scrolled, spares, touched]);

  const follows = useAnimatedStyle(() => ({ opacity: isDrawn.value, transform: [{ translateY: at.value }, { scale: 1 + up.value * 0.02 }] }));
  const lies = useAnimatedStyle(() => ({ opacity: back.value }));
  const inHand = held ? shown.find((item) => keyOf(item) === held.key) : undefined;
  return (
    <GestureDetector gesture={gesture} touchAction="pan-y">
      <View collapsable={false} ref={list}>
        <FoldList
          bleed={WIDER}
          glides={held ? MOTION.move : 0}
          items={shown}
          keyOf={keyOf}
          render={(item, index) => <Row id={keyOf(item)} isAway={held?.key === keyOf(item) && held.isAway} isFirst={index === 0} item={item} onHeight={onHeight} onStep={onStep} render={render as Render<unknown>} />}
          visit={visit}
        />
        {held && inHand !== undefined ? (
          <Animated.View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none" style={[{ position: "absolute", top: held.top, left: -WIDER, right: -WIDER, zIndex: 2 }, follows]}>
            <Animated.View style={[{ position: "absolute", top: tile, bottom: tile, left: 0, right: 0, borderRadius: 18, borderCurve: "continuous", backgroundColor: surface, boxShadow: "0px 12px 32px rgba(0,0,0,0.55), inset 0px 0px 0px 1px rgba(255,255,255,0.1)" }, lies]} />
            <InHand item={inHand} render={render as Render<unknown>} />
          </Animated.View>
        ) : null}
      </View>
    </GestureDetector>
  );
}
