import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import Animated, { LinearTransition, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withTiming } from "react-native-reanimated";

import { EASE_BOTH, EASE_LAYOUT, EASE_OUT, MOTION, timing } from "@/lib/motion";

/** How a row goes to its new place while another one is moved, in so many milliseconds. */
function useSortGlide(glides = 0) {
  const reduced = useReducedMotion();
  return useMemo(() => (glides > 0 && !reduced ? LinearTransition.duration(glides).easing(EASE_LAYOUT) : undefined), [glides, reduced]);
}

/** What leaves is gone before its gap is. */
const LEAVES_AFTER_MS = 40;
const SURFACE_LEAVES_AFTER_MS = 80;

type Phase = "closed" | "opening" | "open" | "closing";

/**
 * Something that comes and goes between other things: what is below makes room for it and closes the gap again,
 * without a jump. Give it the content or null. What is there from the start is just there.
 */
export function Fold({ above = 0, bleed = 0, calm = false, children, gap = 0, glides = 0, onClosed, starts, waits = false }: { /** So much air at the top of its content is laid over what is above it, for something that stands out there. */ above?: number; /** So far its content reaches out at both sides, and isn't cut off there while it folds. */ bleed?: number; /** It comes by itself, not after a tap: slower, and it starts softly. */ calm?: boolean; children: ReactNode; /** The `gap` of the list it stands in: it goes with the content. */ gap?: number; /** In a list that is being sorted: it goes to its new place in so many milliseconds. Only then, or it would run after everything that folds above it. */ glides?: number; onClosed?: () => void; /** It arrives with the page that is already open, so it opens. */ starts?: "closed"; /** Another one leaves the list now: both begin together, so what is below goes one way only. */ waits?: boolean }) {
  const reduced = useReducedMotion();
  const lasts = calm ? MOTION.arrive : MOTION.move;
  const moves = timing(lasts, false, calm ? EASE_BOTH : EASE_OUT);
  const shown = children !== null && children !== undefined && children !== false;
  const [phase, setPhase] = useState<Phase>(shown && (reduced || starts !== "closed") ? "open" : shown ? "opening" : "closed");
  // While it closes, what stood there last.
  const last = useRef<ReactNode>(children);
  useEffect(() => {
    if (shown) last.current = children;
  });
  if (shown && (phase === "closed" || phase === "closing")) setPhase(reduced ? "open" : "opening");
  if (!shown && (phase === "open" || phase === "opening")) setPhase(reduced ? "closed" : "closing");

  const measured = useRef(0);
  const at = useSharedValue(phase === "opening" ? 0 : 1);
  /** A surface that leaves: the next one would else slide over it while it can still be seen. */
  const seen = useSharedValue(1);
  /** Below 0: as high as its content. */
  const full = useSharedValue(-1);
  const closed = useRef(onClosed);
  useEffect(() => {
    closed.current = onClosed;
  });

  const open = (height: number) => {
    full.value = height;
    at.value = waits ? withDelay(LEAVES_AFTER_MS, withTiming(1, moves)) : withTiming(1, moves);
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
      seen.value = 1;
      // Closing a moment ago: its height is known, and it won't be measured again.
      if (measured.current > 0) open(measured.current);
    } else {
      full.value = measured.current;
      // It is gone before the gap is.
      if (bleed > 0) seen.value = withTiming(0, timing(MOTION.leave));
      at.value = withDelay(bleed > 0 ? SURFACE_LEAVES_AFTER_MS : LEAVES_AFTER_MS, withTiming(0, moves));
    }
    const done = setTimeout(() => setPhase(phase === "opening" ? "open" : "closed"), lasts + 90);
    return () => clearTimeout(done);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  const place = useAnimatedStyle(() => ({ height: full.value < 0 ? "auto" : full.value * at.value, marginTop: -gap * (1 - at.value) - above * (full.value < 0 ? 1 : at.value) }), [above, gap]);
  const content = useAnimatedStyle(() => ({ opacity: Math.min(seen.value, Math.max(0, bleed > 0 ? at.value * 2.5 - 1.5 : at.value * 1.6 - 0.6)), transform: [{ scale: 0.96 + seen.value * 0.04 }] }), [bleed]);
  const glide = useSortGlide(glides);
  if (phase === "closed") return null;
  return (
    <Animated.View layout={glide} accessibilityElementsHidden={phase === "closing"} aria-hidden={phase === "closing" || undefined} importantForAccessibility={phase === "closing" ? "no-hide-descendants" : "auto"} {...(process.env.EXPO_OS === "web" && phase === "closing" ? { inert: true } : null)} pointerEvents={phase === "closing" ? "none" : "auto"} style={[phase === "open" ? null : { overflow: "hidden" }, bleed > 0 ? { marginHorizontal: -bleed, paddingHorizontal: bleed } : null, place]}>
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

/**
 * A list under each other: who leaves it folds away, who joins it makes room. `visit`: with another one the page was
 * opened anew, and everybody just stands where they belong now.
 */
export function FoldList<Item>({ bleed, gap = 0, glides, items, keyOf, render, visit }: { bleed?: number; gap?: number; /** Another order of the same rows is a way they go, for a `HoldList`. */ glides?: number; items: Item[]; keyOf: (item: Item) => string; render: (item: Item, index: number) => ReactNode; visit?: number | string }) {
  const [rows, setRows] = useState<{ item: Item; joins?: boolean; key: string; leaving?: boolean }[]>(() => items.map((item) => ({ item, key: keyOf(item) })));
  const [seen, setSeen] = useState(items);
  const [seenVisit, setSeenVisit] = useState(visit);
  let all = rows;
  if (seen !== items || seenVisit !== visit) {
    const isNew = seenVisit !== visit;
    const here = new Set(items.map(keyOf));
    const before = new Set(rows.map(({ key }) => key));
    all = items.map((item) => ({ item, joins: !isNew && !before.has(keyOf(item)), key: keyOf(item) }));
    // Who left stays behind the one it stood behind.
    if (!isNew) rows.forEach((row, index) => {
      if (here.has(row.key)) return;
      const above = rows.slice(0, index).reverse().find((other) => all.some(({ key }) => key === other.key));
      all.splice(above ? all.findIndex(({ key }) => key === above.key) + 1 : 0, 0, { ...row, leaving: true });
    });
    setSeen(items);
    setSeenVisit(visit);
    setRows(all);
  }
  return (
    <View style={{ gap }}>
      {all.map(({ item, joins, key, leaving }, index) => (
        <Fold bleed={bleed} gap={index === 0 && all.length === 1 ? 0 : gap} glides={glides} key={key} onClosed={() => setRows((current) => current.filter((row) => row.key !== key || !row.leaving))} starts={joins ? "closed" : undefined} waits={all.some((row) => row.leaving)}>
          {leaving ? null : render(item, index)}
        </Fold>
      ))}
    </View>
  );
}
