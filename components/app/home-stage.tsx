import { createContext, type ReactNode, useContext, useLayoutEffect, useSyncExternalStore } from "react";
import { Platform, type StyleProp, View, type ViewStyle } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle } from "react-native-reanimated";

import type { HomeDesignProps } from "./home-designs";

/**
 * Home with several boards is one page that stays: only the boards slide through it, and what is said about them changes
 * in its place. Each board still has its own page behind it, without a picture (HomeBoardPage in home-screen.tsx): it
 * knows how its board is doing and hands in here what Home shows while it is selected.
 */
export interface OnStage {
  accent: string;
  home: HomeDesignProps;
}

export function createStage() {
  const shown = new Map<string, OnStage>();
  const listeners = new Set<() => void>();
  return {
    get: (key: string) => shown.get(key),
    set(key: string, next: OnStage | null) {
      if (next) shown.set(key, next);
      else shown.delete(key);
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
export type Stage = ReturnType<typeof createStage>;

/** What that page hands in now. */
export const useOnStage = (stage: Stage, key: string) => useSyncExternalStore(stage.subscribe, () => stage.get(key), () => stage.get(key));

/** Something of what all of them hand in, as a text, so that it is new only when it says something else. */
export function useOnStageAll(stage: Stage, keys: string[], tell: (shown: OnStage[]) => string) {
  const read = () => tell(keys.flatMap((key) => stage.get(key) ?? []));
  return useSyncExternalStore(stage.subscribe, read, read);
}

/** Hands in what a page shows, before the screen is drawn. */
export function HandsIn({ page, shows, stage }: { page: string; shows: OnStage; stage: Stage }) {
  useLayoutEffect(() => {
    stage.set(page, shows);
  });
  useLayoutEffect(() => () => stage.set(page, null), [page, stage]);
  return null;
}

/** Where the boards are, from the pager. */
export interface Slide {
  /** In pages: 1.5 is halfway between the second and the third. */
  at: SharedValue<number>;
  /** How far one board is from the next, in points. */
  distance: SharedValue<number>;
  /** After a tap: from which page to which. Those between them stay away. Null: under the finger, from one to the next. */
  trip: SharedValue<{ from: number; to: number } | null>;
}

/** 0 on screen, 1 next to it on the right, -1 on the left. */
function placeOf({ at, trip }: Slide, index: number) {
  "worklet";
  const going = trip.value;
  if (!going) return index - at.value;
  if (index !== going.from && index !== going.to) return 2;
  return (index - at.value) / Math.abs(going.to - going.from);
}

/** A browser gives the board its own layer at once. Made at the first step, its case would be missing for a frame. */
const READY = Platform.OS === "web" ? ({ willChange: "transform" } as ViewStyle) : null;
/** All in one place: the row is as high as the highest. */
const IN_ONE_PLACE: ViewStyle = { width: "100%", marginRight: "-100%", flexShrink: 0 };

function OneBoard({ children, index, slide }: { children: ReactNode; index: number; slide: Slide }) {
  const sliding = useAnimatedStyle(() => {
    const place = placeOf(slide, index);
    return { opacity: Math.abs(place) < 1 ? 1 : 0, transform: [{ translateX: place * slide.distance.value }] };
  });
  return <Animated.View style={[IN_ONE_PLACE, READY, sliding]}>{children}</Animated.View>;
}

function BoardOf({ page, stage }: { page: string; stage: Stage }) {
  return useOnStage(stage, page)?.home.board ?? null;
}

const SlideContext = createContext<Slide | null>(null);
export const SlideProvider = SlideContext.Provider;

/** The large boards, each on its way. `addBoard`: what stands there on the page "Add a board". */
export function Boards({ addBoard, air, pages, stage, style }: { addBoard: ReactNode; /** Beside the boards, to the edge behind which they leave. */ air: number; pages: { key: string; kind: "add" | "board" }[]; stage: Stage; style?: StyleProp<ViewStyle> }) {
  const slide = useContext(SlideContext);
  return (
    <View
      onLayout={(event) => {
        if (slide) slide.distance.value = event.nativeEvent.layout.width + 2 * air;
      }}
      pointerEvents="none"
      style={[{ flexDirection: "row" }, style]}
    >
      {pages.map((page, index) => {
        const board = page.kind === "add" ? addBoard : <BoardOf page={page.key} stage={stage} />;
        return slide ? <OneBoard index={index} key={page.key} slide={slide}>{board}</OneBoard> : null;
      })}
    </View>
  );
}
