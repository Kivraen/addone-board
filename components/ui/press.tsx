import { type ReactNode, type Ref, useEffect } from "react";
import { Pressable, type PressableProps, type StyleProp, StyleSheet, type ViewInstance, type ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withSequence, withTiming } from "react-native-reanimated";

import { MOTION, timing } from "@/lib/motion";

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** How far each kind goes under the finger. */
const DOWN = {
  /** Glass, which answers the finger by itself. */
  none: { opacity: 1, scale: 1 },
  /** Rows, texts and bare icons. */
  dim: { opacity: 0.55, scale: 1 },
  /** Rows that can be held and moved: what comes next is the row in the hand, in full light. */
  touch: { opacity: 0.85, scale: 1 },
  /** Buttons with a surface of their own. */
  push: { opacity: 0.86, scale: 0.96 },
  /** Wide surfaces, which would move too far with the scale of a button. */
  sink: { opacity: 0.88, scale: 0.985 },
} as const;

export type PressProps = Omit<PressableProps, "children" | "style"> & {
  children?: ReactNode;
  feedback?: keyof typeof DOWN;
  ref?: Ref<ViewInstance>;
  /** An opacity in it that changes, as for a button that can't be used now, changes softly. */
  style?: StyleProp<ViewStyle>;
};

/** Whatever is pressed: it follows the finger down and comes back softly. Use it in place of `Pressable`. */
export function Press({ children, disabled, feedback = "dim", onPressIn, onPressOut, style, ...props }: PressProps) {
  const reduced = useReducedMotion();
  const { opacity = 1, ...rest } = StyleSheet.flatten(style) ?? {};
  const usual = typeof opacity === "number" ? opacity : 1;
  const down = useSharedValue(0);
  const base = useSharedValue(usual);
  useEffect(() => {
    base.value = withTiming(usual, timing(MOTION.fade, reduced));
  }, [base, reduced, usual]);
  // Switched off under the finger, it is never told that the finger left.
  useEffect(() => {
    if (disabled) down.value = withTiming(0, timing(MOTION.pressOut, reduced));
  }, [disabled, down, reduced]);
  const to = DOWN[feedback];
  const moving = useAnimatedStyle(() => ({
    opacity: base.value * (1 - down.value * (1 - to.opacity)),
    transform: [{ scale: reduced ? 1 : 1 - down.value * (1 - to.scale) }],
  }));
  return (
    <AnimatedPressable
      {...props}
      disabled={disabled}
      onPressIn={(event) => {
        down.value = withTiming(1, timing(MOTION.pressIn, reduced));
        onPressIn?.(event);
      }}
      onPressOut={(event) => {
        // All the way down first: a quick tap is seen too.
        down.value = withSequence(withTiming(1, timing(MOTION.pressIn / 2, reduced)), withTiming(0, timing(MOTION.pressOut, reduced)));
        onPressOut?.(event);
      }}
      style={[rest, moving]}
    >
      {children}
    </AnimatedPressable>
  );
}
