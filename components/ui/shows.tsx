import { type ReactNode, useLayoutEffect, useRef } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";

import { MOTION, timing } from "@/lib/motion";

/** Something small that is there or not, in a place of its own: the ring around what is chosen, its check mark. */
export function Shows({ atOnce = false, children, off = 0, on, style }: { /** Without a fade: the page around it is another one now. */ atOnce?: boolean; children?: ReactNode; /** How much of it is left when it is off. */ off?: number; on: boolean; style?: StyleProp<ViewStyle> }) {
  const reduced = useReducedMotion();
  const at = useSharedValue(on ? 1 : off);
  const still = useRef(atOnce);
  still.current = atOnce;
  useLayoutEffect(() => {
    at.value = still.current ? (on ? 1 : off) : withTiming(on ? 1 : off, timing(MOTION.fade, reduced));
  }, [at, off, on, reduced]);
  const showing = useAnimatedStyle(() => ({ opacity: at.value }));
  return (
    <Animated.View pointerEvents="none" style={[style, showing]}>
      {children}
    </Animated.View>
  );
}
