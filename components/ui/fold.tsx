import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { View } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withTiming } from "react-native-reanimated";

import { EASE_BOTH, EASE_OUT, MOTION, timing } from "@/lib/motion";

type Phase = "closed" | "opening" | "open" | "closing";

/**
 * Something that comes and goes between other things: what is below makes room for it and closes the gap again,
 * without a jump. Give it the content or null. What is there from the start is just there.
 */
export function Fold({ calm = false, children, gap = 0, onClosed, starts }: { /** It comes by itself, not after a tap: slower, and it starts softly. */ calm?: boolean; children: ReactNode; /** The `gap` of the list it stands in: it goes with the content. */ gap?: number; onClosed?: () => void; /** It arrives with the page that is already open, so it opens. */ starts?: "closed" }) {
  const reduced = useReducedMotion();
  const lasts = calm ? MOTION.arrive : MOTION.move;
  const moves = timing(lasts, false, calm ? EASE_BOTH : EASE_OUT);
  const shown = children !== null && children !== undefined && children !== false;
  const [phase, setPhase] = useState<Phase>(shown && starts !== "closed" ? "open" : shown ? "opening" : "closed");
  // While it closes, what stood there last.
  const last = useRef<ReactNode>(children);
  useEffect(() => {
    if (shown) last.current = children;
  });
  if (shown && (phase === "closed" || phase === "closing")) setPhase(reduced ? "open" : "opening");
  if (!shown && (phase === "open" || phase === "opening")) setPhase(reduced ? "closed" : "closing");

  const measured = useRef(0);
  const at = useSharedValue(phase === "opening" ? 0 : 1);
  /** Below 0: as high as its content. */
  const full = useSharedValue(-1);
  const closed = useRef(onClosed);
  useEffect(() => {
    closed.current = onClosed;
  });

  const open = (height: number) => {
    full.value = height;
    at.value = withTiming(1, moves);
  };
  useLayoutEffect(() => {
    if (phase === "closed") {
      at.value = 0;
      full.value = -1;
      measured.current = 0;
      closed.current?.();
      return;
    }
    if (phase === "open") {
      at.value = 1;
      const frame = requestAnimationFrame(() => {
        full.value = -1;
      });
      return () => cancelAnimationFrame(frame);
    }
    if (phase === "opening") {
      // Closing a moment ago: its height is known, and it won't be measured again.
      if (measured.current > 0) open(measured.current);
    } else {
      full.value = measured.current;
      // It is gone before the gap is.
      at.value = withDelay(40, withTiming(0, moves));
    }
    const done = setTimeout(() => setPhase(phase === "opening" ? "open" : "closed"), lasts + 90);
    return () => clearTimeout(done);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  const place = useAnimatedStyle(() => ({ height: full.value < 0 ? "auto" : full.value * at.value, marginTop: -gap * (1 - at.value) }), [gap]);
  const content = useAnimatedStyle(() => ({ opacity: Math.max(0, at.value * 1.6 - 0.6) }));
  if (phase === "closed") return null;
  return (
    <Animated.View accessibilityElementsHidden={phase === "closing"} aria-hidden={phase === "closing" || undefined} importantForAccessibility={phase === "closing" ? "no-hide-descendants" : "auto"} {...(process.env.EXPO_OS === "web" && phase === "closing" ? { inert: true } : null)} pointerEvents={phase === "closing" ? "none" : "auto"} style={[phase === "open" ? null : { overflow: "hidden" }, place]}>
      <View style={phase === "opening" ? { height: 0 } : null}>
        <Animated.View
          onLayout={(event) => {
            const { height } = event.nativeEvent.layout;
            const isFirst = measured.current === 0;
            measured.current = height;
            if (phase === "opening" && isFirst && height > 0) open(height);
          }}
          // Inside a wrapper of height 0 it would be measured as 0 too, and nothing would open.
          style={[phase === "opening" ? { position: "absolute", top: 0, left: 0, right: 0 } : null, content]}
        >
          {shown ? children : last.current}
        </Animated.View>
      </View>
    </Animated.View>
  );
}

/** A list under each other: who leaves it folds away, who joins it makes room. */
export function FoldList<Item>({ gap = 0, items, keyOf, render }: { gap?: number; items: Item[]; keyOf: (item: Item) => string; render: (item: Item, index: number) => ReactNode }) {
  const known = useRef<string[] | null>(null);
  const [rows, setRows] = useState<{ item: Item; key: string; leaving?: boolean }[]>(() => items.map((item) => ({ item, key: keyOf(item) })));
  const [seen, setSeen] = useState(items);
  let all = rows;
  if (seen !== items) {
    const here = new Set(items.map(keyOf));
    all = items.map((item) => ({ item, key: keyOf(item) }));
    // Who left stays behind the one it stood behind.
    rows.forEach((row, index) => {
      if (here.has(row.key)) return;
      const before = rows.slice(0, index).reverse().find((other) => all.some(({ key }) => key === other.key));
      all.splice(before ? all.findIndex(({ key }) => key === before.key) + 1 : 0, 0, { ...row, leaving: true });
    });
    setSeen(items);
    setRows(all);
  }
  useEffect(() => {
    known.current = all.map(({ key }) => key);
  });
  return (
    <View style={{ gap }}>
      {all.map(({ item, key, leaving }, index) => (
        <Fold gap={index === 0 && all.length === 1 ? 0 : gap} key={key} onClosed={() => setRows((current) => current.filter((row) => row.key !== key || !row.leaving))} starts={known.current && !known.current.includes(key) ? "closed" : undefined}>
          {leaving ? null : render(item, index)}
        </Fold>
      ))}
    </View>
  );
}
