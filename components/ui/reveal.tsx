import { type ReactNode, useEffect, useState } from "react";
import { View } from "react-native";
import Animated, { Easing, interpolate, runOnJS, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";

const REVEAL_MS = 280;

/**
 * A page while it loads and after: the content fades in over its placeholder, all at once. Give the
 * placeholder the shape of the content, so nothing changes place. What is ready at once is just there.
 * It takes presses once it has faded in: nobody presses what they can't see yet.
 */
export function Reveal({ children, placeholder, ready }: { children: ReactNode; placeholder: ReactNode; ready: boolean }) {
  const reduced = useReducedMotion();
  const [covered, setCovered] = useState(!ready);
  const shown = useSharedValue(ready ? 1 : 0);
  if (!ready && !covered) setCovered(true);

  useEffect(() => {
    if (!ready) {
      shown.value = 0;
      return;
    }
    // Once the content is drawn: a page full of boards takes a moment, and the fade would be over by then.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        shown.value = withTiming(1, { duration: reduced ? 0 : REVEAL_MS, easing: Easing.out(Easing.quad) }, (finished) => {
          if (finished) runOnJS(setCovered)(false);
        });
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [ready, reduced, shown]);

  const content = useAnimatedStyle(() => ({ opacity: shown.value }));
  // The placeholder stays under the content until that is nearly there, or both would be faint for a moment.
  const under = useAnimatedStyle(() => ({ opacity: interpolate(shown.value, [0, 0.6, 1], [1, 1, 0]) }));
  return (
    <View>
      {covered ? (
        <Animated.View key="placeholder" pointerEvents="none" style={[ready ? { position: "absolute", top: 0, left: 0, right: 0 } : null, under]}>
          {placeholder}
        </Animated.View>
      ) : null}
      {ready ? (
        <Animated.View key="content" pointerEvents={covered ? "none" : "auto"} style={content}>
          {children}
        </Animated.View>
      ) : null}
    </View>
  );
}
