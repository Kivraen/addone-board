import { useEffect, useRef, useState } from "react";
import { Text, type TextStyle, View } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";

import { MOTION, timing } from "@/lib/motion";

import { Swap } from "./swap";

/**
 * A number that changes by itself: the old one gives way to the new one, and the place grows or closes with it, so
 * what stands beside it moves along softly. Nothing at 0. `before`: the space to what stands before it.
 */
export function Count({ before, maxFontSizeMultiplier, n, style }: { before: number; maxFontSizeMultiplier?: number; n: number; style: TextStyle }) {
  const still = useReducedMotion();
  const width = useSharedValue(0);
  const isPlaced = useRef(false);
  const [measured, setMeasured] = useState<{ n: number; width: number } | null>(null);
  const text = n > 0 ? String(n) : "";
  useEffect(() => {
    if (text && measured?.n !== n) return;
    const next = text ? before + measured!.width : 0;
    // As it opens it is just there.
    width.value = isPlaced.current ? withTiming(next, timing(MOTION.move, still)) : next;
    isPlaced.current = true;
  }, [before, measured, n, still, text, width]);
  const place = useAnimatedStyle(() => ({ width: width.value }));
  return (
    <Animated.View style={[{ overflow: "hidden" }, place]}>
      {/* Its width, before it is shown. */}
      <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none" style={{ position: "absolute", left: 0, width: 200, flexDirection: "row", opacity: 0 }}>
        <Text key={text} maxFontSizeMultiplier={maxFontSizeMultiplier} onLayout={(event) => setMeasured({ n, width: Math.ceil(event.nativeEvent.layout.width) })} style={style}>
          {text}
        </Text>
      </View>
      <View style={{ width: 200, paddingLeft: before }}>
        <Swap id={n} soft start>
          <Text maxFontSizeMultiplier={maxFontSizeMultiplier} numberOfLines={1} style={style}>{text || " "}</Text>
        </Swap>
      </View>
    </Animated.View>
  );
}
