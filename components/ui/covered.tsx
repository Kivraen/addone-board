import { type ReactNode, useEffect, useState } from "react";
import { View } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";

import { EASE_BOTH, MOTION, timing } from "@/lib/motion";

const FILLS = { position: "absolute", top: 0, left: 0, right: 0 } as const;

/**
 * For another way to see the same place, such as a short list in place of large cards. `cover`: what lies over the
 * children while `isOn`. They stay as they are underneath, so they are back at once and nothing of them is read or drawn anew.
 * While it leaves, the cover still follows what changes: a row let go of right before "Done" is still on its way.
 */
export function Covered({ children, cover, isOn }: { children: ReactNode; cover: ReactNode; isOn: boolean }) {
  const reduced = useReducedMotion();
  const [phase, setPhase] = useState<"off" | "moving" | "on">(isOn ? "on" : "off");
  const [seen, setSeen] = useState(isOn);
  if (seen !== isOn) {
    setSeen(isOn);
    setPhase("moving");
  }
  const at = useSharedValue(isOn ? 1 : 0);
  useEffect(() => {
    const lasts = reduced ? 0 : MOTION.arrive;
    at.value = withTiming(isOn ? 1 : 0, timing(lasts, reduced, EASE_BOTH));
    const timer = setTimeout(() => setPhase(isOn ? "on" : "off"), lasts + 40);
    return () => clearTimeout(timer);
  }, [at, isOn, reduced]);
  // One is gone before the other is there: two texts over each other can't be read.
  const under = useAnimatedStyle(() => ({ opacity: Math.max(0, 1 - at.value * 2) }));
  const over = useAnimatedStyle(() => ({ opacity: Math.max(0, at.value * 2 - 1), transform: [{ translateY: (1 - at.value) * 10 }] }));
  return (
    <View>
      <Animated.View
        accessibilityElementsHidden={isOn}
        aria-hidden={isOn || undefined}
        importantForAccessibility={isOn ? "no-hide-descendants" : "auto"}
        pointerEvents={isOn ? "none" : "auto"}
        // Its width stays: what is measured in there is still right when it comes back.
        style={[phase === "on" ? [FILLS, { height: 0, overflow: "hidden" }] : null, under]}
        {...(process.env.EXPO_OS === "web" && isOn ? { inert: true } : null)}
      >
        {children}
      </Animated.View>
      {phase === "off" ? null : (
        <Animated.View pointerEvents={isOn ? "auto" : "none"} style={[phase === "on" ? null : FILLS, over]}>
          {cover}
        </Animated.View>
      )}
    </View>
  );
}
