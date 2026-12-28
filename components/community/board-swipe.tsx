// Someone's boards side by side on their card under Everyone. The edge of the
// next one shows, so nobody has to guess that there are more: a swipe, a press on
// that edge, the dots, or on a computer the arrows lead there.

import { useIsFocused } from "expo-router/react-navigation";
import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { Pressable, ScrollView, type ScrollViewInstance, useWindowDimensions, View, type ViewStyle } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle, useReducedMotion } from "react-native-reanimated";

import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { useMeasuredWidth } from "@/hooks/use-measured-width";
import { announce } from "@/lib/announce";
import { triggerNavigationHaptic } from "@/lib/haptics";
import { HOLDS_A_NAME } from "@/lib/measure";
import { isWideWebLayout } from "@/lib/web-layout";

const isWeb = process.env.EXPO_OS === "web";
const web = (style: Record<string, unknown>) => (isWeb ? (style as ViewStyle) : null);
// It comes to rest at a board, and at the last one a browser would otherwise take the swipe as "back".
const RESTS_AT_A_BOARD = web({ overscrollBehaviorX: "contain", scrollSnapType: "x mandatory" });
const DOT = 7;
/** Of the card's width, what one board takes with its air. The rest shows the boards beside it. */
const SHARE = 0.88;
/** How far two boards share their air. */
const OVERLAP = 14;

export interface BoardPlace {
  /** The one to look at, not one at the edge. */
  isHere: boolean;
  /** On screen or next to it: worth drawing the board. */
  isNear: boolean;
  /** Brings this board to the middle. */
  show: () => void;
}

interface Page {
  habit: string;
  id: string;
}

function Dot({ at, index }: { at: SharedValue<number>; index: number }) {
  const style = useAnimatedStyle(() => {
    const here = Math.max(0, 1 - Math.abs(at.value - index));
    return { opacity: 0.28 + 0.72 * here, width: DOT * (1 + 1.2 * here) };
  });
  return <Animated.View style={[{ height: DOT, borderRadius: DOT * 0.3, borderCurve: "continuous", backgroundColor: theme.colors.textPrimary }, style]} />;
}

/** A board at the edge is dimmer than the one to look at. */
function Beside({ at, children, index }: { at: SharedValue<number>; children: ReactNode; index: number }) {
  const style = useAnimatedStyle(() => ({ opacity: 1 - 0.35 * Math.min(1, Math.abs(at.value - index)) }));
  return <Animated.View style={style}>{children}</Animated.View>;
}

function Arrow({ label, name, onPress }: { label: string; name: "back" | "chevron"; onPress: () => void }) {
  return (
    <Pressable
      {...HOLDS_A_NAME}
      accessibilityLabel={label}
      accessibilityRole="button"
      onPress={onPress}
      style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => ({
        alignItems: "center",
        justifyContent: "center",
        width: 32,
        height: 32,
        borderRadius: 16,
        backgroundColor: pressed ? "#FFFFFF26" : hovered ? "#FFFFFF1A" : "transparent",
      })}
    >
      <Icon color={theme.colors.textSecondary} name={name} size={15} />
    </Pressable>
  );
}

export function BoardSwipe<Item extends Page>({
  at,
  children,
  index,
  name,
  onIndex,
  pages,
}: {
  /** Where the swipe is, in boards: 0.5 is half way to the second one. */
  at: SharedValue<number>;
  children: (page: Item, place: BoardPlace) => ReactNode;
  index: number;
  /** Whose boards. */
  name: string;
  onIndex: (index: number) => void;
  pages: Item[];
}) {
  const wide = isWideWebLayout(useWindowDimensions().width);
  const reduced = useReducedMotion();
  const isFocused = useIsFocused();
  const { width, ...measured } = useMeasuredWidth();
  const scroll = useRef<ScrollViewInstance>(null);
  const ids = pages.map((page) => page.id).join(" ");
  // The first board stands at the left edge and the last one at the right edge, with the steps between them equal.
  const pageWidth = Math.round(width * SHARE);
  const pitch = pageWidth - OVERLAP;
  const step = (pitch * (pages.length - 1) + pageWidth - width) / (pages.length - 1);
  // The board on screen, by its id: another one can go away in front of it.
  const shown = useRef(pages[index]?.id);

  const place = useRef(() => undefined as void);
  place.current = () => {
    const found = pages.findIndex((page) => page.id === shown.current);
    const next = found >= 0 ? found : Math.min(index, pages.length - 1);
    shown.current = pages[next]?.id;
    at.value = next;
    if (next !== index) onIndex(next);
    scroll.current?.scrollTo({ animated: false, x: next * step, y: 0 });
  };
  useLayoutEffect(() => {
    if (width > 0) place.current();
  }, [ids, step, width]);
  // A browser forgets where a list was scrolled while another page covers it.
  useEffect(() => {
    if (!isWeb || !isFocused || width <= 0) return;
    const frame = requestAnimationFrame(() => place.current());
    return () => cancelAnimationFrame(frame);
  }, [isFocused, width]);

  const show = (next: number) => {
    triggerNavigationHaptic();
    scroll.current?.scrollTo({ animated: !reduced, x: next * step, y: 0 });
    if (isWeb) announce(`${pages[next].habit}, board ${next + 1} of ${pages.length}`);
  };

  const go = (by: number) => show((index + by + pages.length) % pages.length);

  const where = `${pages[index]?.habit}, board ${index + 1} of ${pages.length}`;
  const dots = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      {pages.map((page, of) => (
        <Dot at={at} index={of} key={page.id} />
      ))}
    </View>
  );
  return (
    <View {...measured}>
      {width > 0 ? (
        <ScrollView
          decelerationRate="fast"
          directionalLockEnabled
          // One board for each swipe, however fast it is.
          disableIntervalMomentum
          horizontal
          keyboardShouldPersistTaps="handled"
          onScroll={(event) => {
            if (!isFocused) return;
            const now = Math.max(0, Math.min(pages.length - 1, event.nativeEvent.contentOffset.x / step));
            at.value = now;
            const nearest = Math.round(now);
            if (nearest === index) return;
            shown.current = pages[nearest].id;
            onIndex(nearest);
          }}
          ref={scroll}
          scrollEventThrottle={16}
          scrollsToTop={false}
          showsHorizontalScrollIndicator={false}
          snapToAlignment="start"
          snapToInterval={step}
          style={[{ flexGrow: 0 }, RESTS_AT_A_BOARD]}
          tabIndex={-1}
        >
          {pages.map((page, of) => (
            <View
              accessibilityElementsHidden={of !== index}
              aria-hidden={of !== index}
              importantForAccessibility={of === index ? "auto" : "no-hide-descendants"}
              key={page.id}
              style={[
                { width: pageWidth, marginLeft: of === 0 ? 0 : -OVERLAP },
                web({ scrollMarginLeft: `${of * pitch - of * step}px`, scrollSnapAlign: "start", scrollSnapStop: "always" }),
              ]}
            >
              <Beside at={at} index={of}>
                {children(page, { isHere: of === index, isNear: Math.abs(of - index) <= 1, show: () => show(of) })}
              </Beside>
            </View>
          ))}
        </ScrollView>
      ) : (
        // For the moment before the width is known.
        <View style={{ width: `${SHARE * 100}%` }}>{children(pages[0], { isHere: true, isNear: true, show: () => undefined })}</View>
      )}
      {wide ? (
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingBottom: 8 }}>
          <Arrow label={`Previous board of ${name}`} name="back" onPress={() => go(-1)} />
          <View aria-hidden>{dots}</View>
          <Arrow label={`Next board of ${name}`} name="chevron" onPress={() => go(1)} />
        </View>
      ) : (
        <Pressable
          {...HOLDS_A_NAME}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          accessibilityLabel={`Boards of ${name}`}
          accessibilityRole="adjustable"
          accessibilityValue={{ text: where }}
          onAccessibilityAction={({ nativeEvent }) => {
            const by = nativeEvent.actionName === "increment" ? 1 : -1;
            if (pages[index + by]) go(by);
          }}
          onPress={() => go(1)}
          // In a browser nothing can be adjusted here: a press leads to the next board.
          {...(isWeb ? { "aria-label": `${where}. Next board of ${name}`, role: "button" as const } : null)}
          style={({ pressed }) => ({ alignItems: "center", justifyContent: "center", height: 36, paddingBottom: 6, opacity: pressed ? 0.6 : 1 })}
        >
          {dots}
        </Pressable>
      )}
    </View>
  );
}
