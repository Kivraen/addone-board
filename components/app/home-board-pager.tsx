import { type Href, useRouter } from "expo-router";
import { useIsFocused } from "expo-router/react-navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  NativeScrollEvent,
  NativeSyntheticEvent,
  Pressable,
  ScrollView,
  View,
  useWindowDimensions, type ScrollViewInstance } from "react-native";

import { useBoardToday } from "@/hooks/use-board-today";
import { triggerNavigationHaptic } from "@/lib/haptics";
import { homePageIndexAtOffset, homePageIndicatorValue, isHomePageAligned, type HomePage } from "@/lib/owned-boards";
import { isWideWebLayout, SIDE_RAIL_WIDTH } from "@/lib/web-layout";
import type { AddOneDevice } from "@/types/addone";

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

  // Taken away in the middle of a swipe, it must not leave the check-in held.
  useEffect(
    () => () => {
      clearSettleTimer();
      setMoving(false);
    },
    [],
  );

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

  // A browser drops a scroll made while another page covers Home (a board opened from the list of
  // boards, a new order), so the page is put in place again once Home is back.
  const isFocused = useIsFocused();
  useEffect(() => {
    if (process.env.EXPO_OS !== "web" || !isFocused || !measured) {
      return;
    }

    const frame = requestAnimationFrame(() => {
      if (!movingRef.current) {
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

const WHITE = "#F8F9FA";
const GRAY = "#6B6E74";

/** A board as one light: in its color once today is done, an empty frame before. */
export function TodayLight({ device, dim = false, size = 9, wide = false }: { device: AddOneDevice; dim?: boolean; size?: number; wide?: boolean }) {
  const { accent, done } = useBoardToday(device);
  return (
    <View
      style={{
        width: wide ? size * 2.2 : size,
        height: size,
        borderRadius: size * 0.3,
        borderCurve: "continuous",
        borderWidth: 1.5,
        borderColor: done ? accent : dim ? GRAY : WHITE,
        backgroundColor: done ? accent : "transparent",
        opacity: done && dim ? 0.62 : 1,
      }}
    />
  );
}

/**
 * One light per board, the one on screen wider, and a small plus for the "Add a board" page.
 * A tap opens the list of boards. For VoiceOver and TalkBack it is one adjustable element
 * ("Board 2 of 3"): swipe up or down to change the page.
 */
export function HomePagerDots({ devices, pages, index, onGo }: { devices: AddOneDevice[]; pages: HomePage[]; index: number; onGo: (index: number) => void }) {
  const router = useRouter();
  const shown = devices.find((device) => device.id === pages[index]?.key);
  const { done } = useBoardToday(shown ?? devices[0]);
  const where = `${homePageIndicatorValue(pages, index)}${shown ? (done ? ", done today" : ", not done today") : ""}`;
  return (
    <Pressable
      accessibilityRole="adjustable"
      accessibilityLabel="Boards"
      accessibilityHint="Opens the list of your boards"
      // In a browser nothing can be adjusted here: it says where you are and opens the list.
      {...(process.env.EXPO_OS === "web" ? { "aria-label": `Your boards, ${where}`, role: "button" as const } : null)}
      accessibilityValue={{ text: where }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }, { name: "activate" }]}
      onAccessibilityAction={(event) => {
        const { actionName } = event.nativeEvent;
        if (actionName === "activate") {
          router.push("/boards" as Href);
          return;
        }
        const next = actionName === "increment" ? index + 1 : actionName === "decrement" ? index - 1 : index;
        if (next !== index && next >= 0 && next < pages.length) {
          onGo(next);
        }
      }}
      hitSlop={{ top: 14, bottom: 10, left: 24, right: 24 }}
      onPress={() => {
        triggerNavigationHaptic();
        router.push("/boards" as Href);
      }}
      style={({ pressed }) => ({ alignSelf: "center", flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, height: 20, opacity: pressed ? 0.6 : 1 })}
    >
      {pages.map((page, pageIndex) => {
        const selected = pageIndex === index;
        const color = selected ? WHITE : GRAY;
        if (page.kind === "add") {
          return (
            <View key={page.key} style={{ width: 9, height: 9, alignItems: "center", justifyContent: "center" }}>
              <View style={{ position: "absolute", width: 9, height: 1.6, borderRadius: 1, backgroundColor: color }} />
              <View style={{ position: "absolute", width: 1.6, height: 9, borderRadius: 1, backgroundColor: color }} />
            </View>
          );
        }
        const device = devices.find((candidate) => candidate.id === page.deviceId);
        return device ? <TodayLight device={device} dim={!selected} key={page.key} wide={selected} /> : null;
      })}
    </Pressable>
  );
}
