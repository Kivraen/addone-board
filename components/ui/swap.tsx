import { type ReactNode, useEffect, useRef, useState } from "react";
import { type StyleProp, View, type ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withTiming } from "react-native-reanimated";

import { MOTION, timing } from "@/lib/motion";

/** Room for something wider than what comes after it: the place is only as wide as the new content. */
const ROOM = 120;
const LEAVING: ViewStyle = { position: "absolute", top: 0, left: 0, right: 0, pointerEvents: "none" };

/** Fades from one opacity to the other as soon as it is there. */
function Fades({ children, from, style, to }: { children: ReactNode; from: number; style?: StyleProp<ViewStyle>; to: number }) {
  const at = useSharedValue(from);
  useEffect(() => {
    // The old one is gone before the new one begins: two texts over each other can't be read.
    at.value = to === 1 ? withDelay(MOTION.leave, withTiming(1, timing(MOTION.fade))) : withTiming(to, timing(MOTION.leave));
  }, [at, to]);
  const fading = useAnimatedStyle(() => ({ opacity: at.value }));
  return <Animated.View style={[style, fading]}>{children}</Animated.View>;
}

/**
 * One place whose content gives way to other content: another `id` fades in while the old one fades out, and
 * the place takes its new height without a jump. With the same `id` the content just updates.
 */
export function Swap({ children, end, id, start, style }: { children: ReactNode; /** It stands at the right edge, as wide as its content. */ end?: boolean; id: string | number; /** The same at the left edge. */ start?: boolean; style?: StyleProp<ViewStyle> }) {
  const reduced = useReducedMotion();
  const measured = useRef(0);
  const last = useRef<ReactNode>(null);
  // `hold`: the height of the old content, kept until the new one is measured and the place begins to move.
  const [change, setChange] = useState<{ count: number; hold: number | null; id: string | number; leaving: ReactNode }>({ count: 0, hold: null, id, leaving: null });
  if (change.id !== id) setChange({ count: change.count + 1, hold: reduced || end || start ? null : measured.current, id, leaving: reduced ? null : last.current });
  useEffect(() => {
    last.current = children;
  });

  /** Below 0: as high as its content. */
  const height = useSharedValue(-1);
  const isMoving = change.count > 0 && !reduced;
  useEffect(() => {
    if (!isMoving) return;
    const settled = setTimeout(() => {
      setChange((current) => ({ ...current, hold: null, leaving: null }));
      // Once the content itself gives the height again.
      requestAnimationFrame(() => {
        height.value = -1;
      });
    }, MOTION.move + 80);
    return () => clearTimeout(settled);
  }, [change.count, height, isMoving]);

  const place = useAnimatedStyle(() => ({ height: height.value < 0 ? "auto" : height.value }));
  return (
    <Animated.View style={[style, change.hold === null ? null : { overflow: "hidden" }, place]}>
      <View style={change.hold === null ? null : { height: change.hold }}>
        <View
          key={change.count}
          onLayout={(event) => {
            const next = event.nativeEvent.layout.height;
            const before = change.hold;
            measured.current = next;
            if (before === null || before === next) return;
            if (height.value < 0) height.value = before;
            height.value = withTiming(next, timing(MOTION.move));
          }}
        >
          {isMoving ? <Fades from={0} to={1}>{children}</Fades> : children}
        </View>
      </View>
      {change.leaving ? (
        <Fades from={1} key={`leaving ${change.count}`} style={[LEAVING, end ? { left: -ROOM, alignItems: "flex-end" } : null, start ? { right: -ROOM, alignItems: "flex-start" } : null]} to={0}>
          <View aria-hidden importantForAccessibility="no-hide-descendants" pointerEvents="none">{change.leaving}</View>
        </Fades>
      ) : null}
    </Animated.View>
  );
}
