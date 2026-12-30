import { useIsFocused } from "expo-router/react-navigation";
import { type ComponentRef, Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { Easing, useReducedMotion, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { MOTION } from "@/lib/motion";
import { type HomePage, homePageAfterSwipe } from "@/lib/owned-boards";

import { useHomePagerInput } from "./home-pager-input";
import { SlideProvider } from "./home-stage";

/** After a tap: it leaves at once and lands softly. */
const TRIP = { duration: MOTION.reshape, easing: Easing.bezier(0.3, 0.05, 0.15, 1) };
/** After a swipe it goes on as fast as the finger was, and never past its place. It has arrived once less than half a point is left. */
const LANDS = { damping: 32, energyThreshold: 1e-6, mass: 1, overshootClamping: true, stiffness: 260 };
/** Past the first and the last page the board follows the finger only a little. */
const RESISTS = 0.28;

export type HomePagerPageProps = {
  page: HomePage;
  /** The selected page. Its board can still be on its way. */
  active: boolean;
  /** On screen, on its way or next to it: worth rendering the board itself. */
  near: boolean;
};

/**
 * Home's boards: one page per owned board, then "Add a board". A swipe to the side, a tap on a small board or an arrow
 * key brings another one; what moves and what stays is in home-stage.tsx. Pull-to-refresh and the vertical scroll are
 * Home's own: the first direction of a drag decides.
 *
 * Controlled: `index` is the page to show; `onSettle` reports the page a swipe goes to, as soon as the finger is lifted.
 * `onStand` says whose board stands still on the screen, null while one moves. A check-in counts only for that one.
 */
export function HomeBoardPager({
  children,
  pages,
  index,
  onSettle,
  onStand,
  renderPage,
}: {
  /** What is seen. */
  children: ReactNode;
  pages: HomePage[];
  index: number;
  onSettle: (index: number) => void;
  onStand: (key: string | null) => void;
  /** What stands behind each page, without a picture. */
  renderPage: (props: HomePagerPageProps) => ReactNode;
}) {
  const reduced = useReducedMotion();
  const isFocused = useIsFocused();
  const at = useSharedValue(index);
  const distance = useSharedValue(390);
  const trip = useSharedValue<{ from: number; to: number } | null>(null);
  const startedAt = useSharedValue(index);
  /** The page it stands on or goes to. */
  const aim = useSharedValue(index);
  const pressedX = useSharedValue(0);
  /** How far the finger was before the swipe began to count, in points. In a very quick one that is all of it. */
  const before = useSharedValue(0);
  const isDragging = useSharedValue(false);
  const isStarting = useSharedValue(false);
  const frame = useRef(0);
  const count = pages.length;
  const keys = pages.map((page) => page.key).join(" ");
  // Where it rests or goes to, and from where. `index` differs from it only until the effect below has seen a new one.
  const [rest, setRest] = useState({ from: index, index, isMoving: false, keys });
  const latest = useRef({ onSettle, onStand, pages });
  latest.current = { onSettle, onStand, pages };

  function start() {
    // A finger can take it up before it has arrived. It goes on from there, so the next one has to be ready.
    setRest((before) => ({ ...before, from: before.index, isMoving: true }));
    latest.current.onStand(null);
  }
  function release(to: number) {
    swipedAt.current = Date.now();
    setRest((before) => ({ ...before, index: to, isMoving: true }));
    latest.current.onSettle(to);
  }
  function arrive(to: number) {
    setRest((before) => ({ ...before, from: to, index: to, isMoving: false }));
    latest.current.onStand(latest.current.pages[to]?.key ?? null);
  }
  const view = useRef<ComponentRef<typeof View>>(null);
  const swipedAt = useRef(0);
  useHomePagerInput(view, {
    hasSwiped: (since) => swipedAt.current >= since && Date.now() - swipedAt.current < 100,
    onStep: (step) => {
      if (!rest.isMoving && index + step >= 0 && index + step < count) onSettle(index + step);
    },
  });
  useEffect(() => {
    latest.current.onStand(latest.current.pages[index]?.key ?? null);
    return () => cancelAnimationFrame(frame.current);
    // Once, as it comes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Follow the index when it changes from outside: a tap, a key, a board added or removed.
  useEffect(() => {
    // One slide after the other. The next one begins where this one ends.
    if (rest.isMoving || (rest.index === index && rest.keys === keys)) return;
    // Behind another page nothing slides, nor when a board came or went.
    if (rest.keys !== keys || !isFocused || reduced) {
      trip.value = null;
      at.value = index;
      aim.value = index;
      setRest({ from: index, index, isMoving: false, keys });
      latest.current.onStand(latest.current.pages[index]?.key ?? null);
      return;
    }
    const from = rest.index;
    setRest({ from, index, isMoving: true, keys });
    latest.current.onStand(null);
    // Drawn first, then moved: its clock would otherwise run while the page is drawn, and the start be missing.
    isStarting.value = true;
    aim.value = index;
    frame.current = requestAnimationFrame(() => {
      frame.current = requestAnimationFrame(() => {
        isStarting.value = false;
        trip.value = { from, to: index };
        at.value = withTiming(index, TRIP, () => {
          trip.value = null;
          at.value = index;
          scheduleOnRN(arrive, index);
        });
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aim, at, index, isFocused, isStarting, keys, reduced, rest, trip]);

  const swipe = useMemo(
    () =>
      Gesture.Pan()
        .enabled(count > 1)
        .activeOffsetX([-12, 12])
        .failOffsetY([-12, 12])
        .onBegin((event) => {
          pressedX.value = event.absoluteX;
        })
        .onStart((event) => {
          // A slide after a tap comes to its end first.
          if (trip.value || isStarting.value) return;
          isDragging.value = true;
          startedAt.value = at.value;
          at.value = startedAt.value;
          before.value = event.absoluteX - pressedX.value - event.translationX;
          scheduleOnRN(start);
        })
        .onUpdate((event) => {
          if (!isDragging.value) return;
          // One page for each swipe, however long it is.
          const least = Math.min(aim.value - 1, startedAt.value);
          const most = Math.max(aim.value + 1, startedAt.value);
          const wanted = Math.max(least, Math.min(most, startedAt.value - event.translationX / distance.value));
          at.value = wanted < 0 ? wanted * RESISTS : wanted > count - 1 ? count - 1 + (wanted - count + 1) * RESISTS : wanted;
        })
        .onFinalize((event) => {
          if (!isDragging.value) return;
          isDragging.value = false;
          const velocity = -event.velocityX / distance.value;
          const way = -(before.value + event.translationX) / distance.value;
          const to = homePageAfterSwipe({ at: startedAt.value + way, count, from: aim.value, velocity, way });
          aim.value = to;
          // Before the spring: one that has nowhere to go, or Reduce Motion, arrives at once, and arriving comes last.
          scheduleOnRN(release, to);
          at.value = withSpring(to, { ...LANDS, velocity }, (finished) => {
            if (finished) scheduleOnRN(arrive, to);
          });
        }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [aim, at, before, count, distance, isDragging, isStarting, pressedX, startedAt, trip],
  );
  const slide = useMemo(() => ({ at, distance, trip }), [at, distance, trip]);

  return (
    <SlideProvider value={slide}>
      <GestureDetector gesture={swipe} touchAction="pan-y">
        <View ref={view}>
          {children}
          {pages.map((page, pageIndex) => (
            <Fragment key={page.key}>
              {renderPage({
                active: pageIndex === index,
                // Two on each side of the one it comes from: they are made while it stands still, not when the finger lifts,
                // and a few quick swipes don't get past them. The one beside a page two away waits until that one has arrived.
                near: Math.abs(pageIndex - rest.from) <= 2 || pageIndex === index || pageIndex === rest.index,
                page,
              })}
            </Fragment>
          ))}
        </View>
      </GestureDetector>
    </SlideProvider>
  );
}
