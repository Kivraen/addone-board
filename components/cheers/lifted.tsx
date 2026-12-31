// "Friends this week" while it is put in order, like the Home Screen of an iPhone: everybody is a little closer, with a
// minus where Cheer or Nudge was. One value moves all of it, so that nothing is ever half there.

import { createContext, type ReactNode, use, useEffect } from "react";
import { type StyleProp, View, type ViewStyle } from "react-native";
import Animated, { ReduceMotion, type SharedValue, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";

import { WIDER } from "@/components/ui/hold-list";
import { Icon } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";
import { EASE_OUT, MOTION } from "@/lib/motion";

const c = theme.colors;
/** Between two people lifted, half of it with each. Their rows keep their places and heights. */
export const TILE = 3;

const Lifted = createContext<{ at: SharedValue<number>; isOn: boolean } | null>(null);

export function LiftedProvider({ children, isOn }: { children: ReactNode; isOn: boolean }) {
  const at = useSharedValue(isOn ? 1 : 0);
  useEffect(() => {
    // It stays a fade with Reduce Motion, where only the size is left out.
    at.value = withTiming(isOn ? 1 : 0, { duration: MOTION.move, easing: EASE_OUT, reduceMotion: ReduceMotion.Never });
  }, [at, isOn]);
  return <Lifted value={{ at, isOn }}>{children}</Lifted>;
}

function useLifted() {
  const lifted = use(Lifted);
  if (!lifted) throw new Error("Outside of LiftedProvider");
  return lifted;
}

/** What nobody can use right now is out of the way of a finger, the keys and a screen reader. */
const away = (isAway: boolean) => ({
  accessibilityElementsHidden: isAway,
  "aria-hidden": isAway || undefined,
  importantForAccessibility: isAway ? ("no-hide-descendants" as const) : ("auto" as const),
  pointerEvents: isAway ? ("none" as const) : ("box-none" as const),
  ...(process.env.EXPO_OS === "web" && isAway ? { inert: true } : null),
});

/** Two things in one place. One is gone before the other is there. */
export function WhenLifted({ children, lifted, liftedStyle, style }: { children?: ReactNode; lifted?: ReactNode; liftedStyle?: StyleProp<ViewStyle>; style?: StyleProp<ViewStyle> }) {
  const { at, isOn } = useLifted();
  const reduced = useReducedMotion();
  const goes = useAnimatedStyle(() => ({ opacity: Math.max(0, 1 - at.value * 2) }));
  const comes = useAnimatedStyle(() => {
    const on = Math.max(0, at.value * 2 - 1);
    return { opacity: on, transform: [{ scale: reduced ? 1 : 0.8 + on * 0.2 }] };
  });
  return (
    <>
      <Animated.View {...away(isOn)} style={[style, goes]}>{children}</Animated.View>
      {lifted ? <Animated.View {...away(!isOn)} style={[liftedStyle, comes]}>{lifted}</Animated.View> : null}
    </>
  );
}

/** Behind one person. */
export function Tile() {
  const { at } = useLifted();
  const reduced = useReducedMotion();
  const comes = useAnimatedStyle(() => ({ opacity: at.value, transform: [{ scale: reduced ? 1 : 0.97 + at.value * 0.03 }] }));
  return <Animated.View pointerEvents="none" style={[{ position: "absolute", top: TILE, bottom: TILE, left: -WIDER, right: -WIDER, borderRadius: 18, borderCurve: "continuous", backgroundColor: c.bgElevated, boxShadow: "0px 6px 16px rgba(0,0,0,0.45), inset 0px 0px 0px 1px rgba(255,255,255,0.07)" }, comes]} />;
}

export function MinusButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Press accessibilityLabel={label} accessibilityRole="button" feedback="push" hitSlop={6} onPress={onPress} style={{ width: 40, height: 40, alignItems: "center", justifyContent: "center" }}>
      <View style={{ width: 30, height: 30, alignItems: "center", justifyContent: "center", borderRadius: 15, backgroundColor: withAlpha(c.textPrimary, 0.16) }}>
        <Icon color={c.textPrimary} name="minus" size={15} weight="semibold" />
      </View>
    </Press>
  );
}
