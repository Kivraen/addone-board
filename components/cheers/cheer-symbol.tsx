import { useEffect, useRef } from "react";
import { View } from "react-native";
import Animated, { cancelAnimation, Easing, interpolate, interpolateColor, ReduceMotion, type SharedValue, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withSequence, withSpring, withTiming } from "react-native-reanimated";

import { theme } from "@/constants/theme";
import { backAfterMs } from "@/lib/cheer-volley";
import { CHEER_COLORS } from "@/lib/cheers";
import { MOTION, timing } from "@/lib/motion";

/** Up, right, down, left. */
const ARMS = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
] as const;

/** What is left of a used square. */
const USED = 0.2;
/** The cheer takes off before its square goes out. */
const USED_AFTER = 140;

/** One of the five squares. `left`: 5 when all are there. The middle one, `index` 0, is the last to go and the first to come back. */
function useSquare(left: SharedValue<number>, index: number) {
  return useAnimatedStyle(() => {
    const there = interpolate(left.value, [index + 0.985, index + 1], [0, 1], "clamp");
    return { opacity: USED + (1 - USED) * there, transform: [{ scale: 0.8 + 0.2 * there }] };
  });
}

function Arm({ apart, color, index, left, lit, side, x, y }: { apart: SharedValue<number>; color: string; index: number; left: SharedValue<number>; lit: SharedValue<number>; side: number; x: number; y: number }) {
  const place = useAnimatedStyle(() => ({ transform: [{ translateX: x * apart.value }, { translateY: y * apart.value }] }));
  const paint = useAnimatedStyle(() => ({ backgroundColor: interpolateColor(lit.value, [0, 1], [theme.colors.textPrimary, color]) }));
  const square = useSquare(left, index + 1);
  return (
    <Animated.View style={[{ position: "absolute" }, place]}>
      <Animated.View style={[{ width: side, height: side, borderRadius: side * 0.24, borderCurve: "continuous" }, paint, square]} />
    </Animated.View>
  );
}

/**
 * The symbol of a cheer: the AddOne plus, its arms each in their own color as long as there is something to
 * cheer. Before the cheer they stand apart; with it they close around the light in the middle. `taps`: counts the cheers given with it. Then the
 * arms snap together; otherwise, as when another board comes to the front, they just move there. Its five squares are
 * the five cheers: `allBackAt` tells when all of them are there again, one more every five minutes. 0: they are.
 */
export function CheerSymbol({ allBackAt = 0, isIdle = false, on, size = 18, taps = 0 }: { allBackAt?: number; /** Nothing to cheer now: all five look the same, without color. */ isIdle?: boolean; on: boolean; size?: number; taps?: number }) {
  const still = useReducedMotion();
  const side = size * 0.28;
  const near = size * 0.32;
  const far = size * 0.42;
  const apart = useSharedValue(on ? near : far);
  const lit = useSharedValue(isIdle ? 0 : 1);
  const known = useRef(taps);
  useEffect(() => {
    const isTapped = on && taps !== known.current;
    known.current = taps;
    apart.value =
      isTapped && !still
        ? // Together until they touch: that is what sends the comet off.
          withSequence(withTiming(size * 0.24, timing(MOTION.pressIn)), withSpring(near, { damping: 9, stiffness: 320 }))
        : withTiming(on ? near : far, timing(MOTION.fade, still));
  }, [apart, far, near, on, size, still, taps]);
  useEffect(() => {
    lit.value = withTiming(isIdle ? 0 : 1, timing(MOTION.fade, still));
  }, [isIdle, lit, still]);
  const left = useSharedValue(isIdle ? 5 : Math.max(0, 5 - Math.max(0, allBackAt - Date.now()) / backAfterMs()));
  const middle = useSquare(left, 0);
  // A square used while they show goes out softly. When a check-in comes back, the used ones are dim from the start.
  const isShown = useRef(false);
  useEffect(() => {
    const wait = isIdle ? 0 : allBackAt - Date.now();
    const now = Math.max(0, 5 - Math.max(0, wait) / backAfterMs());
    const soft = timing(MOTION.fade, still);
    if (wait <= 0) left.value = withTiming(5, soft);
    // It tells the time: also with Reduce Motion.
    else {
      const clock = withTiming(5, { duration: wait, easing: Easing.linear, reduceMotion: ReduceMotion.Never });
      left.value = isShown.current ? withDelay(USED_AFTER, withSequence(withTiming(now, soft), clock), ReduceMotion.Never) : withSequence(withTiming(now, { duration: 0, reduceMotion: ReduceMotion.Never }), clock);
    }
    isShown.current = !isIdle;
    return () => cancelAnimation(left);
  }, [allBackAt, isIdle, left, still]);
  return (
    <View aria-hidden style={{ width: size * 1.12, height: size * 1.12, alignItems: "center", justifyContent: "center" }}>
      <Animated.View style={[{ position: "absolute", width: side, height: side, borderRadius: side * 0.24, borderCurve: "continuous", backgroundColor: theme.colors.textPrimary }, middle]} />
      {ARMS.map(([x, y], index) => (
        <Arm apart={apart} color={CHEER_COLORS[index]} index={index} key={index} left={left} lit={lit} side={side} x={x} y={y} />
      ))}
    </View>
  );
}
