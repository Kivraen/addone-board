import { type ReactNode, useEffect, useRef, useState } from "react";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";

import { MOTION, timing } from "@/lib/motion";

const RISES = 6;

/**
 * Something that comes and goes in a place that is kept free for it, so nothing around it moves. Give it the
 * content or null. What is there from the start is just there. Without such a place: `Fold`.
 */
export function FadeInPlace({ children }: { children: ReactNode }) {
  const reduced = useReducedMotion();
  const shown = children !== null && children !== undefined && children !== false;
  const [isThere, setIsThere] = useState(shown);
  if (shown && !isThere) setIsThere(true);
  const at = useSharedValue(shown ? 1 : 0);
  // While it goes, what stood there last.
  const last = useRef<ReactNode>(children);
  useEffect(() => {
    if (shown) last.current = children;
  });
  useEffect(() => {
    at.value = withTiming(shown ? 1 : 0, timing(shown ? MOTION.arrive : MOTION.move, reduced));
    if (shown) return;
    const gone = setTimeout(() => setIsThere(false), reduced ? 0 : MOTION.move + 60);
    return () => clearTimeout(gone);
  }, [at, reduced, shown]);
  const style = useAnimatedStyle(() => ({ opacity: at.value, transform: [{ translateY: reduced ? 0 : (1 - at.value) * RISES }] }));
  if (!isThere) return null;
  return (
    <Animated.View accessibilityElementsHidden={!shown} aria-hidden={!shown || undefined} importantForAccessibility={shown ? "auto" : "no-hide-descendants"} pointerEvents={shown ? "auto" : "none"} style={style}>
      {shown ? children : last.current}
    </Animated.View>
  );
}
