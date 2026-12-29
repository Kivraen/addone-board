// The large boards of one person side by side, each as wide as if it were the
// only one: a swipe leads to the next. The row of small boards below it shows
// that there are more, and which one is in front.

import { useIsFocused } from "expo-router/react-navigation";
import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { ScrollView, type ScrollViewInstance, View, type ViewStyle } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";

import { useMeasuredWidth } from "@/hooks/use-measured-width";
import { MOTION, timing } from "@/lib/motion";

const isWeb = process.env.EXPO_OS === "web";
const web = (style: Record<string, unknown>) => (isWeb ? (style as ViewStyle) : null);
// At the last board a browser would otherwise take the swipe as "back".
const RESTS_AT_A_BOARD = web({ overscrollBehaviorX: "contain", scrollSnapType: "x mandatory" });

export function BoardSwipe<Item extends { id: string }>({
  at,
  children,
  index,
  onIndex,
  pages,
}: {
  /** Where the swipe is, in boards: 0.5 is half way to the second one. */
  at: SharedValue<number>;
  /** `isNear`: on screen or next to it, so worth drawing. */
  children: (page: Item, isNear: boolean) => ReactNode;
  index: number;
  onIndex: (index: number) => void;
  pages: Item[];
}) {
  const reduced = useReducedMotion();
  const isFocused = useIsFocused();
  const { width, ...measured } = useMeasuredWidth();
  const scroll = useRef<ScrollViewInstance>(null);
  const ids = pages.map((page) => page.id).join(" ");
  /** The board the scroll rests at or goes to. */
  const shown = useRef(index);
  /** On its way to a board that was picked below: what it passes doesn't count as a choice. */
  const goesTo = useRef<number | null>(null);

  const lit = useSharedValue(1);
  const lighting = useAnimatedStyle(() => ({ opacity: lit.value }));

  const place = useRef(() => undefined as void);
  place.current = () => {
    shown.current = index;
    goesTo.current = null;
    at.value = index;
    scroll.current?.scrollTo({ animated: false, x: index * width, y: 0 });
  };
  useLayoutEffect(() => {
    if (width > 0) place.current();
  }, [ids, width]);
  // A browser forgets where a list was scrolled while another page covers it.
  useEffect(() => {
    if (!isWeb || !isFocused || width <= 0) return;
    const frame = requestAnimationFrame(() => place.current());
    return () => cancelAnimationFrame(frame);
  }, [isFocused, width]);
  useEffect(() => {
    if (width <= 0 || shown.current === index) return;
    // Boards further away aren't drawn yet, so it slides only to the next one, and any other fades in.
    // Behind another page it is just put there: nobody sees a slide, and its light has to come along.
    if (reduced || !isFocused || Math.abs(shown.current - index) > 1) {
      place.current();
      if (!reduced && isFocused) {
        lit.value = 0;
        lit.value = withTiming(1, timing(MOTION.move));
      }
      return;
    }
    shown.current = index;
    goesTo.current = index;
    scroll.current?.scrollTo({ animated: true, x: index * width, y: 0 });
  }, [index, isFocused, lit, reduced, width]);

  return (
    <Animated.View {...measured} style={lighting}>
      <ScrollView
        decelerationRate="fast"
        directionalLockEnabled
        // One board for each swipe, however fast it is.
        disableIntervalMomentum
        horizontal
        keyboardShouldPersistTaps="handled"
        onScroll={(event) => {
          if (!isFocused || width <= 0) return;
          const now = Math.max(0, Math.min(pages.length - 1, event.nativeEvent.contentOffset.x / width));
          at.value = now;
          if (goesTo.current !== null) {
            if (Math.abs(now - goesTo.current) < 0.02) goesTo.current = null;
            return;
          }
          const nearest = Math.round(now);
          if (nearest === shown.current) return;
          shown.current = nearest;
          onIndex(nearest);
        }}
        onScrollBeginDrag={() => {
          goesTo.current = null;
        }}
        pagingEnabled
        ref={scroll}
        scrollEventThrottle={16}
        scrollsToTop={false}
        showsHorizontalScrollIndicator={false}
        style={[{ flexGrow: 0 }, RESTS_AT_A_BOARD]}
        tabIndex={-1}
      >
        {pages.map((page, of) => (
          <View key={page.id} style={[{ width: width > 0 ? width : "100%" }, web({ scrollSnapAlign: "start", scrollSnapStop: "always" })]}>
            {children(page, Math.abs(of - index) <= 1)}
          </View>
        ))}
      </ScrollView>
    </Animated.View>
  );
}
