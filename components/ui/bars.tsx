import { useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import Animated, { interpolateColor, type SharedValue, useAnimatedProps, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnUI } from "react-native-worklets";
import Svg, { Path } from "react-native-svg";

import { withAlpha } from "@/lib/color";
import { MOTION, timing } from "@/lib/motion";

/** `on`: how much of it is lit, 0 to 1. `r`: how round its corners are. */
type Bar = { h: number; on: number; r: number; w: number; x: number; y: number };
type Change = { from: Bar[]; to: Bar[] };

const AnimatedPath = Animated.createAnimatedComponent(Path);
/** Both with as many bars as the one with more: one bar parts into several, or several become one. */
function pair(from: Bar[], to: Bar[]): Change {
  "worklet";
  const count = Math.max(from.length, to.length);
  const spread = (bars: Bar[]) => {
    "worklet";
    return Array.from({ length: count }, (_, index) => bars[Math.floor((index * bars.length) / count)]);
  };
  return from.length && to.length ? { from: spread(from), to: spread(to) } : { from: to, to };
}

function between({ from, to }: Change, share: number): Bar[] {
  "worklet";
  return to.map((bar, index) => {
    const before = from[index];
    const mix = (a: number, b: number) => {
      "worklet";
      return a + (b - a) * share;
    };
    return { h: mix(before.h, bar.h), on: mix(before.on, bar.on), r: mix(before.r, bar.r), w: mix(before.w, bar.w), x: mix(before.x, bar.x), y: mix(before.y, bar.y) };
  });
}

/** `lit`: only the lit part of each, which rises with the bar. */
function draw(bars: Bar[], lit: boolean) {
  "worklet";
  let path = "";
  for (const { h, on, r, w, x, y } of bars) {
    const height = lit ? h * on : h;
    if (height < 0.05) continue;
    const top = y + h - height;
    const round = Math.min(r, w / 2, height / 2);
    path += `M${(x + round).toFixed(2)} ${top.toFixed(2)}h${(w - 2 * round).toFixed(2)}a${round.toFixed(2)} ${round.toFixed(2)} 0 0 1 ${round.toFixed(2)} ${round.toFixed(2)}v${(height - 2 * round).toFixed(2)}a${round.toFixed(2)} ${round.toFixed(2)} 0 0 1 ${(-round).toFixed(2)} ${round.toFixed(2)}h${(2 * round - w).toFixed(2)}a${round.toFixed(2)} ${round.toFixed(2)} 0 0 1 ${(-round).toFixed(2)} ${(-round).toFixed(2)}v${(2 * round - height).toFixed(2)}a${round.toFixed(2)} ${round.toFixed(2)} 0 0 1 ${round.toFixed(2)} ${(-round).toFixed(2)}z`;
  }
  return path || "M0 0";
}

function Lit({ change, colors, share }: { change: SharedValue<Change>; colors: SharedValue<[string, string]>; share: SharedValue<number> }) {
  const props = useAnimatedProps(() => ({ d: draw(between(change.value, share.value), true), fill: String(interpolateColor(share.value, [0, 1], colors.value)) }));
  return <AnimatedPath animatedProps={props} />;
}

/** The light around the lit bars. A soft edge is too slow to draw anew in each picture: it goes out while they change. */
function Glow({ color, id, shape }: { color: string; id: string; shape: Bar[] }) {
  const still = useReducedMotion();
  const [shown, setShown] = useState({ color, id, shape });
  const at = useSharedValue(1);
  useEffect(() => {
    if (shown.id === id) {
      at.value = withTiming(1, timing(MOTION.fade, still));
      return;
    }
    if (still) {
      setShown({ color, id, shape });
      return;
    }
    at.value = withTiming(0, timing(MOTION.leave));
    const timer = setTimeout(() => setShown({ color, id, shape }), MOTION.reshape);
    return () => clearTimeout(timer);
  }, [at, color, id, shape, shown.id, still]);
  const lit = useAnimatedStyle(() => ({ opacity: at.value }));
  return (
    <Animated.View style={[{ position: "absolute", inset: 0 }, lit]}>
      {shown.shape.map((bar, index) =>
        bar.on ? <View key={index} style={{ position: "absolute", left: bar.x, top: bar.y, width: bar.w, height: bar.h, borderRadius: bar.r, boxShadow: `0 0 8px ${withAlpha(shown.color, 0.19)}` }} /> : null,
      )}
    </Animated.View>
  );
}

/**
 * A small plot of bars that never leaves: with other numbers its bars grow, sink, part and join until they have the new
 * shape, and its color goes along.
 */
export function Bars({ bars, color, dim, fromBottom, gap, glows = false, height, radius, width }: {
  bars: { height: number; on: boolean }[];
  color: string;
  /** The color of a bar that isn't lit. */
  dim: string;
  /** They stand on one line. Otherwise each is in the middle. */
  fromBottom: boolean;
  gap: number;
  glows?: boolean;
  height: number;
  radius: number;
  width: number;
}) {
  const still = useReducedMotion();
  const key = [width, height, gap, radius, fromBottom, ...bars.map((bar) => `${bar.height}${bar.on}`)].join();
  const shape = useMemo(() => {
    const w = Math.max(0.5, (width - gap * (bars.length - 1)) / Math.max(1, bars.length));
    return bars.map((bar, index): Bar => ({ h: bar.height, on: bar.on ? 1 : 0, r: radius, w, x: index * (w + gap), y: fromBottom ? height - bar.height : (height - bar.height) / 2 }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const change = useSharedValue<Change>({ from: shape, to: shape });
  const colors = useSharedValue<[string, string]>([color, color]);
  const share = useSharedValue(1);
  useEffect(() => {
    const lasts = timing(MOTION.reshape, still);
    scheduleOnUI(() => {
      // From wherever they are now.
      const now = between(change.value, share.value);
      const colorNow = String(interpolateColor(share.value, [0, 1], colors.value));
      change.value = pair(now, shape);
      colors.value = [colorNow, color];
      share.value = 0;
      share.value = withTiming(1, lasts);
    });
  }, [change, color, colors, shape, share, still]);
  const dimmed = useAnimatedProps(() => ({ d: draw(between(change.value, share.value), false) }));
  return (
    <View accessible={false} pointerEvents="none" style={{ height, width }}>
      {glows ? <Glow color={color} id={`${key} ${color}`} shape={shape} /> : null}
      <Svg height={height} viewBox={`0 0 ${width} ${height}`} width={width}>
        <AnimatedPath animatedProps={dimmed} fill={dim} />
        <Lit change={change} colors={colors} share={share} />
      </Svg>
    </View>
  );
}
