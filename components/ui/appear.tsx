import { type ReactNode, useEffect } from "react";
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withTiming } from "react-native-reanimated";

/**
 * Fades its content in once, where a placeholder stood or a step begins. Not Reanimated's
 * `entering`: in a browser that fixes the size in pixels, which then stays when the window changes.
 */
export function Appear({ children, delay = 0, disabled, duration = 220, fill, gap, shift = 0 }: { children: ReactNode; delay?: number; disabled?: boolean; duration?: number; /** A whole page. */ fill?: boolean; gap?: number; shift?: number }) {
  const reduced = useReducedMotion();
  const shown = useSharedValue(disabled ? 1 : 0);
  useEffect(() => {
    shown.value = withDelay(delay, withTiming(1, { duration: reduced ? 0 : duration, easing: Easing.out(Easing.cubic) }));
  }, [delay, duration, reduced, shown]);
  const style = useAnimatedStyle(() => ({ opacity: shown.value, transform: [{ translateX: reduced ? 0 : (1 - shown.value) * shift }] }));
  return <Animated.View style={[{ gap }, fill ? { flex: 1 } : null, style]}>{children}</Animated.View>;
}
