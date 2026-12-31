import { type ReactNode, useEffect, useRef } from "react";
import { View } from "react-native";
import Animated, { Easing, interpolate, type SharedValue, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withTiming } from "react-native-reanimated";

import { CHEER_COLORS } from "@/lib/cheers";

/** Up, right, down, left, as in the symbol of a cheer. */
const SIDES = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
] as const;
/** The arms on the button close first. */
const STARTS = 110;
const LASTS = 620;
const LIGHT = 9;

function Light({ at, color, size, x, y }: { at: SharedValue<number>; color: string; size: number; x: number; y: number }) {
  const style = useAnimatedStyle(() => {
    const away = interpolate(at.value, [0, 0.45, 1], [size * 0.3, size * 0.5 + 4, size * 0.5 + 6]);
    return {
      opacity: interpolate(at.value, [0, 0.12, 0.6, 1], [0, 1, 1, 0]),
      transform: [{ translateX: x * away }, { translateY: y * away }, { scale: interpolate(at.value, [0, 0.35, 1], [0.4, 1, 0.8]) }],
    };
  });
  return <Animated.View style={[{ position: "absolute", width: LIGHT, height: LIGHT, borderRadius: LIGHT * 0.24, borderCurve: "continuous", backgroundColor: color, boxShadow: `0 0 8px ${color}` }, style]} />;
}

/** Somebody's face in a list, where no board is near for the cheer to fly to: the AddOne plus opens around it, once. `of`: what was cheered; when something else moves in under the face, its old cheer isn't played again. */
export function CheeredFace({ cheered, children, of, size }: { cheered: boolean; children: ReactNode; of: string; size: number }) {
  const still = useReducedMotion();
  const before = useRef({ cheered, of });
  const at = useSharedValue(0);
  const pop = useSharedValue(0);
  useEffect(() => {
    const isNew = cheered && !before.current.cheered && before.current.of === of;
    before.current = { cheered, of };
    if (!cheered) at.value = 0;
    if (!isNew || still) return;
    at.value = 0;
    at.value = withDelay(STARTS, withTiming(1, { duration: LASTS, easing: Easing.out(Easing.cubic) }));
    pop.value = 0;
    pop.value = withDelay(STARTS, withTiming(1, { duration: 340, easing: Easing.out(Easing.quad) }));
  }, [at, cheered, of, pop, still]);
  const face = useAnimatedStyle(() => ({ transform: [{ scale: interpolate(pop.value, [0, 0.4, 1], [1, 1.07, 1]) }] }));
  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
      <View aria-hidden importantForAccessibility="no-hide-descendants" pointerEvents="none" style={{ position: "absolute", width: size, height: size, alignItems: "center", justifyContent: "center" }}>
        {SIDES.map(([x, y], index) => (
          <Light at={at} color={CHEER_COLORS[index]} key={index} size={size} x={x} y={y} />
        ))}
      </View>
      <Animated.View style={face}>{children}</Animated.View>
    </View>
  );
}
