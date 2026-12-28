import { useEffect } from "react";
import { View } from "react-native";
import Animated, { Easing, type SharedValue, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, withTiming } from "react-native-reanimated";

import { theme } from "@/constants/theme";
import { CHEER_COLORS } from "@/lib/cheers";

/** Up, right, down, left. */
const ARMS = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
] as const;

function Arm({ apart, color, side, x, y }: { apart: SharedValue<number>; color: string; side: number; x: number; y: number }) {
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: x * apart.value }, { translateY: y * apart.value }] }));
  return <Animated.View style={[{ position: "absolute", width: side, height: side, borderRadius: side * 0.24, borderCurve: "continuous", backgroundColor: color }, style]} />;
}

/**
 * The symbol of a cheer: the AddOne plus. Before the cheer its arms stand apart, in one color; with it they
 * close around the light in the middle, each in its own.
 */
export function CheerSymbol({ on, size = 18 }: { on: boolean; size?: number }) {
  const still = useReducedMotion();
  const side = size * 0.28;
  const near = size * 0.32;
  const far = size * 0.42;
  const apart = useSharedValue(on ? near : far);
  useEffect(() => {
    const to = on ? near : far;
    apart.value = still ? to : on ? withSpring(to, { damping: 11, stiffness: 260 }) : withTiming(to, { duration: 160, easing: Easing.out(Easing.quad) });
  }, [apart, far, near, on, still]);
  return (
    <View aria-hidden style={{ width: size * 1.12, height: size * 1.12, alignItems: "center", justifyContent: "center" }}>
      <View style={{ position: "absolute", width: side, height: side, borderRadius: side * 0.24, borderCurve: "continuous", backgroundColor: theme.colors.textPrimary }} />
      {ARMS.map(([x, y], index) => (
        <Arm apart={apart} color={on ? CHEER_COLORS[index] : theme.colors.textPrimary} key={index} side={side} x={x} y={y} />
      ))}
    </View>
  );
}
