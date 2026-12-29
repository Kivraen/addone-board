import { useEffect, useRef } from "react";
import { View } from "react-native";
import Animated, { interpolateColor, type SharedValue, useAnimatedStyle, useReducedMotion, useSharedValue, withSequence, withSpring, withTiming } from "react-native-reanimated";

import { theme } from "@/constants/theme";
import { CHEER_COLORS } from "@/lib/cheers";
import { MOTION, timing } from "@/lib/motion";

/** Up, right, down, left. */
const ARMS = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
] as const;

function Arm({ apart, color, lit, side, x, y }: { apart: SharedValue<number>; color: string; lit: SharedValue<number>; side: number; x: number; y: number }) {
  const style = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(lit.value, [0, 1], [theme.colors.textPrimary, color]),
    transform: [{ translateX: x * apart.value }, { translateY: y * apart.value }],
  }));
  return <Animated.View style={[{ position: "absolute", width: side, height: side, borderRadius: side * 0.24, borderCurve: "continuous" }, style]} />;
}

/**
 * The symbol of a cheer: the AddOne plus. Before the cheer its arms stand apart, in one color; with it they
 * close around the light in the middle, each in its own. `taps`: counts the cheers given with it. Then the
 * arms snap together; otherwise, as when another board comes to the front, they just move there.
 */
export function CheerSymbol({ on, size = 18, taps = 0 }: { on: boolean; size?: number; taps?: number }) {
  const still = useReducedMotion();
  const side = size * 0.28;
  const near = size * 0.32;
  const far = size * 0.42;
  const apart = useSharedValue(on ? near : far);
  const lit = useSharedValue(on ? 1 : 0);
  const known = useRef(taps);
  useEffect(() => {
    const isTapped = on && taps !== known.current;
    known.current = taps;
    lit.value = withTiming(on ? 1 : 0, timing(MOTION.fade, still));
    apart.value =
      isTapped && !still
        ? // Together until they touch: that is what sends the comet off.
          withSequence(withTiming(size * 0.24, timing(MOTION.pressIn)), withSpring(near, { damping: 9, stiffness: 320 }))
        : withTiming(on ? near : far, timing(MOTION.fade, still));
  }, [apart, far, lit, near, on, size, still, taps]);
  return (
    <View aria-hidden style={{ width: size * 1.12, height: size * 1.12, alignItems: "center", justifyContent: "center" }}>
      <View style={{ position: "absolute", width: side, height: side, borderRadius: side * 0.24, borderCurve: "continuous", backgroundColor: theme.colors.textPrimary }} />
      {ARMS.map(([x, y], index) => (
        <Arm apart={apart} color={CHEER_COLORS[index]} key={index} lit={lit} side={side} x={x} y={y} />
      ))}
    </View>
  );
}
