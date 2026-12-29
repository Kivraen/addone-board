import { useIsFocused } from "expo-router/react-navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollView,
  View,
  useWindowDimensions, type ScrollViewInstance
} from "react-native";

import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";

import { MOTION, timing } from "@/lib/motion";
import { homePageIndexAtOffset, isHomePageAligned, type HomePage } from "@/lib/owned-boards";
import { isWideWebLayout, SIDE_RAIL_WIDTH } from "@/lib/web-layout";

// Settle only after the scroll has been quiet this long and rests on a page edge. Covers the
// web build (scroll snapping sends no drag or momentum events) and a release with no momentum.
const SETTLE_QUIET_MS = 120;
const SLIDE_LOST_MS = 600;

export type HomePagerPageProps = {
  page: HomePage;
  index: number;
  /** The page on screen. */
  active: boolean;
  /** On screen or next to it: worth rendering the board itself. */
  near: boolean;
  width: number;
};

/**
 * The home pager: one page per owned board, then "Add a board". A horizontal paging ScrollView
 * nested in Home's vertical one, so pull-to-refresh and the vertical scroll stay as they were and
 * the platform decides the axis of each drag. The board's tilt is driven by motion sensors and
 * its native view takes no touches, so nothing on a page competes with the swipe.
 *
 * Controlled: `index` is the page to show; `onSettle` reports the page the user came to rest
 * on; `onMovingChange` is true from the first scroll of a swipe until it rests.
 */
export function HomeBoardPager({
  pages,
  index,
  onSettle,
  onMovingChange,
  renderPage,
}: {
  pages: HomePage[];
  index: number;
  onSettle: (index: number) => void;
  onMovingChange: (moving: boolean) => void;
  renderPage: (props: HomePagerPageProps) => ReactNode;
}) {
  const { width: windowWidth } = useWindowDimensions();
  const [pageWidth, setPageWidth] = useState(() => (isWideWebLayout(windowWidth) ? windowWidth - SIDE_RAIL_WIDTH : Math.min(windowWidth, 520)));
  // True once the real width is known. Until then, and until the first page is in place,
  // scroll reports are not taken as the user's choice: an early report at x=0 on a cold
  // launch must not overwrite the selected board.
  const [measured, setMeasured] = useState(false);
  const readyRef = useRef(false);
  // Fabric re-applies contentOffset on every prop change, also mid-gesture, so the initial
  // offset is frozen here; later moves go through the guarded effect below.
  const initialOffsetRef = useRef({ x: index * pageWidth, y: 0 });
  const scrollRef = useRef<ScrollViewInstance>(null);
  // iOS and Android honour the initial contentOffset; the web build starts at 0 and is moved.
  const offsetRef = useRef(process.env.EXPO_OS === "web" ? 0 : index * pageWidth);
  const draggingRef = useRef(false);
  /** The page it slides to by itself: what it passes, or a scroll that ends early, is nobody's choice. */
  const goesToRef = useRef<number | null>(null);
  const shownRef = useRef({ index, keys: "", pageWidth });
  const reduced = useReducedMotion();
  const lit = useSharedValue(1);
  const lighting = useAnimatedStyle(() => ({ opacity: lit.value }));
  const movingRef = useRef(false);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ onMovingChange, onSettle, pageCount: pages.length, pageWidth });
  latest.current = { onMovingChange, onSettle, pageCount: pages.length, pageWidth };

  const setMoving = (moving: boolean) => {
    if (movingRef.current !== moving) {
      movingRef.current = moving;
      latest.current.onMovingChange(moving);
    }
  };

  const clearSettleTimer = () => {
    if (settleTimerRef.current) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  };

  const settle = () => {
    clearSettleTimer();
    const { pageCount, pageWidth: width } = latest.current;
    if (draggingRef.current) {
      return;
    }

    const nearest = goesToRef.current ?? homePageIndexAtOffset(offsetRef.current, width, pageCount);
    goesToRef.current = null;
    if (Math.abs(offsetRef.current - nearest * width) > 1 || !isHomePageAligned(offsetRef.current, width)) {
      // Came to rest between pages (a width change mid-swipe, a cut-short scroll): snap, so the
      // pager never stays half-way with the check-in held.
      offsetRef.current = nearest * width;
      scrollRef.current?.scrollTo({ x: offsetRef.current, y: 0, animated: false });
    }

    setMoving(false);
    if (readyRef.current) {
      latest.current.onSettle(nearest);
    }
  };

  const scheduleSettle = () => {
    clearSettleTimer();
    settleTimerRef.current = setTimeout(settle, SETTLE_QUIET_MS);
  };

  // Taken away in the middle of a swipe, it must not leave the check-in held.
  useEffect(
    () => () => {
      clearSettleTimer();
      setMoving(false);
    },
    [],
  );

  const isFocused = useIsFocused();
  const keys = pages.map((page) => page.key).join(" ");
  // Follow the index when it changes from outside (a board added or removed, the selected board
  // changed elsewhere, the web previous/next controls) or when the page width changes.
  useEffect(() => {
    if (!measured || draggingRef.current || (movingRef.current && goesToRef.current === null)) {
      return;
    }

    const target = index * pageWidth;
    const before = shownRef.current;
    shownRef.current = { index, keys, pageWidth };
    // Behind another page nothing slides: a browser drops that, and Home would come back on the old board.
    // Chosen below the board or with the keys, not a board that came or went or a window that changed.
    const isChosen = isFocused && readyRef.current && !reduced && before.keys === keys && before.pageWidth === pageWidth && before.index !== index;
    // After a swipe it is there already.
    const isThere = goesToRef.current === null && Math.abs(offsetRef.current - target) <= 1;
    if (isChosen && !isThere && Math.abs(before.index - index) === 1) {
      goesToRef.current = index;
      // A check-in waits from here on, until the board it goes to is the one on the screen,
      // also when the slide never starts.
      setMoving(true);
      scrollRef.current?.scrollTo({ x: target, y: 0, animated: true });
      clearSettleTimer();
      settleTimerRef.current = setTimeout(settle, SLIDE_LOST_MS);
      return;
    }
    if (isChosen && !isThere) {
      // Pages further away aren't drawn yet, so they fade in.
      lit.value = 0;
      lit.value = withTiming(1, timing(MOTION.move));
    }
    goesToRef.current = null;
    if (Math.abs(offsetRef.current - target) > 1) {
      offsetRef.current = target;
      scrollRef.current?.scrollTo({ x: target, y: 0, animated: false });
    }
    readyRef.current = true;
  }, [index, isFocused, keys, lit, measured, pageWidth, reduced]);

  // A browser drops a scroll made while another page covers Home (a board opened from the list of
  // boards, a new order), so the page is put in place again once Home is back.
  useEffect(() => {
    if (process.env.EXPO_OS !== "web" || !isFocused || !measured) {
      return;
    }

    const frame = requestAnimationFrame(() => {
      if (!draggingRef.current && goesToRef.current === null) {
        scrollRef.current?.scrollTo({ x: offsetRef.current, y: 0, animated: false });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [isFocused, measured]);

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    offsetRef.current = event.nativeEvent.contentOffset.x;
    if (!isHomePageAligned(offsetRef.current, latest.current.pageWidth)) {
      setMoving(true);
    }
    scheduleSettle();
  };

  return (
    <Animated.View style={lighting}>
      <ScrollView
        ref={scrollRef}
        horizontal
        pagingEnabled
        // One page per fling, however fast the swipes come.
        disableIntervalMomentum
        decelerationRate="fast"
        scrollEnabled={pages.length > 1}
        showsHorizontalScrollIndicator={false}
        contentOffset={initialOffsetRef.current}
        scrollEventThrottle={16}
        onLayout={(event) => {
          const next = Math.round(event.nativeEvent.layout.width);
          if (next > 0 && next !== pageWidth) {
            setPageWidth(next);
          }
          if (next > 0 && !measured) {
            setMeasured(true);
          }
        }}
        onScroll={handleScroll}
        onScrollBeginDrag={() => {
          draggingRef.current = true;
          goesToRef.current = null;
          setMoving(true);
          clearSettleTimer();
        }}
        onScrollEndDrag={() => {
          draggingRef.current = false;
          scheduleSettle();
        }}
        onMomentumScrollEnd={(event) => {
          offsetRef.current = event.nativeEvent.contentOffset.x;
          // The end of a slide that another tap has already replaced.
          if (goesToRef.current !== null && Math.abs(offsetRef.current - goesToRef.current * pageWidth) > 1) return scheduleSettle();
          settle();
        }}
        style={{ flexGrow: 0 }}
      >
        {pages.map((page, pageIndex) => (
          <View key={page.key} style={{ width: pageWidth }}>
            {renderPage({
              active: pageIndex === index,
              index: pageIndex,
              near: Math.abs(pageIndex - index) <= 1,
              page,
              width: pageWidth,
            })}
          </View>
        ))}
      </ScrollView>
    </Animated.View>
  );
}
