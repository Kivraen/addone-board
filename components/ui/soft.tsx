import { type ReactNode, useEffect, useRef } from "react";
import { type StyleProp, type TextProps, View, type ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";

import { MOTION, timing } from "@/lib/motion";

/** A value that goes to its new one softly. */
export function useSoft<T extends number | string>(to: T, from = to) {
  const still = useReducedMotion();
  const at = useSharedValue<T>(from);
  useEffect(() => {
    at.value = withTiming(to, timing(MOTION.reshape, still));
  }, [at, still, to]);
  return at;
}

/** Air between two things. It takes a share of what is left over, and never less than `least`. */
export function Air({ grow = 0, least }: { grow?: number; least: number }) {
  const at = useSoft(least);
  const place = useAnimatedStyle(() => ({ minHeight: at.value }));
  return <Animated.View style={[{ flexGrow: grow }, place]} />;
}

/** Text in a color that changes along with everything else. */
export function SoftText({ color, style, ...props }: TextProps & { color: string }) {
  const at = useSoft(color);
  const colored = useAnimatedStyle(() => ({ color: at.value }));
  return <Animated.Text {...props} style={[style, colored]} />;
}

/** As high as what is in it. With other content it takes the new height softly. */
export function SoftHeight({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const still = useReducedMotion();
  /** Below 0: not measured yet, as high as its content. */
  const height = useSharedValue(-1);
  const isPlaced = useRef(false);
  const place = useAnimatedStyle(() => ({ height: height.value < 0 ? "auto" : height.value }));
  return (
    <Animated.View style={[style, place]}>
      <View
        onLayout={(event) => {
          const next = event.nativeEvent.layout.height;
          height.value = isPlaced.current ? withTiming(next, timing(MOTION.reshape, still)) : next;
          isPlaced.current = true;
        }}
        style={{ flexShrink: 0 }}
      >
        {children}
      </View>
    </Animated.View>
  );
}

/** It gives way to something else in the same place, and nobody can reach it then. */
export function GivesWay({ arrives = false, children, isAway, style }: { /** It wasn't there before, so it also comes softly the first time. */ arrives?: boolean; children: ReactNode; isAway: boolean; style?: StyleProp<ViewStyle> }) {
  const at = useSoft(isAway ? 0 : 1, arrives ? 0 : undefined);
  const showing = useAnimatedStyle(() => ({ opacity: at.value }));
  return (
    <Animated.View accessibilityElementsHidden={isAway} aria-hidden={isAway || undefined} importantForAccessibility={isAway ? "no-hide-descendants" : "auto"} {...(process.env.EXPO_OS === "web" && isAway ? { inert: true } : null)} pointerEvents={isAway ? "none" : "auto"} style={[style, showing]}>
      {children}
    </Animated.View>
  );
}
