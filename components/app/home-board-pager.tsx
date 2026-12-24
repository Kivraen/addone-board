import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollView,
  View,
  useWindowDimensions, type ScrollViewInstance } from "react-native";

import { homePageIndexAtOffset, homePageIndicatorValue, isHomePageAligned, type HomePage } from "@/lib/owned-boards";

// Settle only after the scroll has been quiet this long and rests on a page edge. Covers the
// web build (scroll snapping sends no drag or momentum events) and a release with no momentum.
const SETTLE_QUIET_MS = 120;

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
  const [pageWidth, setPageWidth] = useState(() => Math.min(windowWidth, 520));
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

    const nearest = homePageIndexAtOffset(offsetRef.current, width, pageCount);
    if (!isHomePageAligned(offsetRef.current, width)) {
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

  useEffect(() => clearSettleTimer, []);

  // Follow the index when it changes from outside (a board added or removed, the selected board
  // changed elsewhere, the web previous/next controls) or when the page width changes.
  useEffect(() => {
    if (!measured || draggingRef.current || movingRef.current) {
      return;
    }

    const target = index * pageWidth;
    if (Math.abs(offsetRef.current - target) > 1) {
      offsetRef.current = target;
      scrollRef.current?.scrollTo({ x: target, y: 0, animated: false });
    }
    readyRef.current = true;
  }, [index, measured, pageWidth]);

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    offsetRef.current = event.nativeEvent.contentOffset.x;
    if (!isHomePageAligned(offsetRef.current, latest.current.pageWidth)) {
      setMoving(true);
    }
    scheduleSettle();
  };

  return (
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
        setMoving(true);
        clearSettleTimer();
      }}
      onScrollEndDrag={() => {
        draggingRef.current = false;
        scheduleSettle();
      }}
      onMomentumScrollEnd={(event) => {
        offsetRef.current = event.nativeEvent.contentOffset.x;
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
  );
}

/**
 * One dot per board, a small plus for the "Add a board" page. For VoiceOver and TalkBack it is
 * one adjustable element ("Board 2 of 3"): swipe up or down to change the page.
 */
export function HomePagerDots({ pages, index, onGo }: { pages: HomePage[]; index: number; onGo: (index: number) => void }) {
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Boards"
      // In a browser nothing can be adjusted here (the arrows and arrow keys do that), so it only says where you are.
      {...(process.env.EXPO_OS === "web" ? { "aria-label": `Boards, ${homePageIndicatorValue(pages, index)}`, role: "img" as const } : null)}
      accessibilityValue={{ text: homePageIndicatorValue(pages, index) }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(event) => {
        const next = event.nativeEvent.actionName === "increment" ? index + 1 : event.nativeEvent.actionName === "decrement" ? index - 1 : index;
        if (next !== index && next >= 0 && next < pages.length) {
          onGo(next);
        }
      }}
      style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, height: 20 }}
    >
      {pages.map((page, pageIndex) => {
        const selected = pageIndex === index;
        const color = selected ? "#F8F9FA" : "#5A5D62";
        return page.kind === "add" ? (
          <View key={page.key} style={{ width: 9, height: 9, alignItems: "center", justifyContent: "center" }}>
            <View style={{ position: "absolute", width: 9, height: 1.6, borderRadius: 1, backgroundColor: color }} />
            <View style={{ position: "absolute", width: 1.6, height: 9, borderRadius: 1, backgroundColor: color }} />
          </View>
        ) : (
          <View key={page.key} style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: color }} />
        );
      })}
    </View>
  );
}
