import { useEffect, useLayoutEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { Easing, runOnJS, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";

import { AnimatedLogoMark } from "@/components/branding/animated-logo-mark";
import { theme } from "@/constants/theme";
import { holdBoot, useBootStore } from "@/lib/boot";

// The browser shows the finished mark while the app is still downloading (web/app/build.mjs), so there it only stays.
const REVEALS = process.env.EXPO_OS !== "web";
/** The lit mark stays at least this long, so it doesn't flash by. */
const HOLD_AFTER_REVEAL_MS = 350;
/** One part of the start often hands over to the next: wait for it rather than blink. */
const HANDOVER_MS = 80;
/** Later waits are usually over before anyone would want to see the mark. */
const LATE_MS = 400;
const FADE_MS = 280;
/** The app opens after this long even if the mark never reports that it has finished. */
const REVEAL_LIMIT_MS = 3500;

/** Stands in for a page that is not ready. The mark itself is drawn once, by BootOverlay, so it never restarts. */
export function BootScreen() {
  useLayoutEffect(() => holdBoot(), []);
  return <View style={{ flex: 1, backgroundColor: theme.colors.bgBase }} />;
}

export function BootOverlay() {
  const waiting = useBootStore((state) => state.waiting > 0);
  const reduced = useReducedMotion();
  const [revealed, setRevealed] = useState(!REVEALS);
  const [mounted, setMounted] = useState(true);
  const opacity = useSharedValue(1);
  const busy = waiting || !revealed;

  useLayoutEffect(() => useBootStore.setState({ isCovered: mounted }), [mounted]);

  useEffect(() => {
    if (revealed) return;
    const timer = setTimeout(() => setRevealed(true), REVEAL_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [revealed]);

  useEffect(() => {
    const duration = reduced ? 0 : FADE_MS;
    if (busy) {
      if (mounted) {
        opacity.value = withTiming(1, { duration });
        return;
      }
      const timer = setTimeout(() => {
        opacity.value = 0;
        setMounted(true);
      }, LATE_MS);
      return () => clearTimeout(timer);
    }
    if (!mounted) return;
    const timer = setTimeout(() => {
      opacity.value = withTiming(0, { duration, easing: Easing.out(Easing.quad) }, (finished) => {
        if (finished) runOnJS(setMounted)(false);
      });
    }, HANDOVER_MS);
    return () => clearTimeout(timer);
  }, [busy, mounted, opacity, reduced]);

  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }));
  if (!mounted) return null;
  return (
    <Animated.View
      accessibilityLabel="Loading AddOne"
      accessibilityRole="progressbar"
      pointerEvents={busy ? "auto" : "none"}
      style={[StyleSheet.absoluteFill, { alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.bgBase }, fade]}
    >
      <AnimatedLogoMark lit={!REVEALS} onRevealComplete={() => setTimeout(() => setRevealed(true), HOLD_AFTER_REVEAL_MS)} size={120} />
    </Animated.View>
  );
}
