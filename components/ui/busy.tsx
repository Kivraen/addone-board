import { type ReactNode, useEffect, useState } from "react";
import { ActivityIndicator, type StyleProp, View, type ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";

import { MOTION, timing } from "@/lib/motion";

/**
 * What a button says, and a spinner in its place while it works. The label keeps its room, so the button
 * keeps its width, and an answer that comes quickly shows no spinner at all.
 */
export function Busy({ busy, children, color, style }: { busy: boolean; children: ReactNode; color: string; style?: StyleProp<ViewStyle> }) {
  const reduced = useReducedMotion();
  const [spins, setSpins] = useState(false);
  const at = useSharedValue(0);
  useEffect(() => {
    if (!busy) {
      at.value = withTiming(0, timing(MOTION.fade, reduced));
      const timer = setTimeout(() => setSpins(false), MOTION.fade);
      return () => clearTimeout(timer);
    }
    const timer = setTimeout(() => {
      setSpins(true);
      at.value = withTiming(1, timing(MOTION.fade, reduced));
    }, MOTION.spinnerAfter);
    return () => clearTimeout(timer);
  }, [at, busy, reduced]);
  const label = useAnimatedStyle(() => ({ opacity: 1 - at.value }));
  const spinner = useAnimatedStyle(() => ({ opacity: at.value }));
  return (
    <View style={{ alignItems: "center", justifyContent: "center" }}>
      <Animated.View style={[style, label]}>{children}</Animated.View>
      {spins ? (
        <Animated.View pointerEvents="none" style={[{ position: "absolute" }, spinner]}>
          <ActivityIndicator color={color} size="small" />
        </Animated.View>
      ) : null}
    </View>
  );
}
