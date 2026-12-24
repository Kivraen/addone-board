import { Pressable } from "react-native";
import Animated, { interpolateColor, useAnimatedStyle, useDerivedValue, useReducedMotion, withTiming } from "react-native-reanimated";

import { useAccent } from "@/hooks/use-accent";
import { onAccent } from "@/lib/accent";
import type { ToggleProps } from "./toggle";

/** react-native-web draws a thin Android switch. This one has the shape of the iPhone's. */
export function Toggle({ disabled, label, onChange, value }: ToggleProps) {
  const accent = useAccent();
  const mark = onAccent(accent);
  const reduced = useReducedMotion();
  const position = useDerivedValue(() => withTiming(value ? 1 : 0, { duration: reduced ? 0 : 180 }), [reduced, value]);
  const track = useAnimatedStyle(() => ({ backgroundColor: interpolateColor(position.value, [0, 1], ["#33363B", accent]) }));
  const thumb = useAnimatedStyle(() => ({ backgroundColor: interpolateColor(position.value, [0, 1], ["#FFFFFF", mark]), transform: [{ translateX: position.value * 20 }] }));
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="switch"
      accessibilityState={{ checked: value, disabled }}
      aria-checked={value}
      disabled={disabled}
      hitSlop={8}
      onPress={() => onChange(!value)}
      style={{ opacity: disabled ? 0.45 : 1 }}
    >
      <Animated.View style={[{ width: 51, height: 31, borderRadius: 16, padding: 2 }, track]}>
        <Animated.View style={[{ width: 27, height: 27, borderRadius: 14, boxShadow: "0px 2px 5px rgba(0,0,0,0.28)" }, thumb]} />
      </Animated.View>
    </Pressable>
  );
}
