import { useIsFocused } from "expo-router/react-navigation";
import { useEffect, useId } from "react";
import { PixelRatio, useWindowDimensions, View } from "react-native";
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from "react-native-svg";

import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";

const COLUMNS = 20;
const ROWS = 9;
const NEW = ["#..#.###.#...#", "##.#.#...#...#", "#.##.##..#.#.#", "#..#.#...#.#.#", "#..#.###..#.#."];

// Whole screen pixels, or the lights would come out uneven.
const RATIO = PixelRatio.get();
const STEP = Math.round((7 / 3) * RATIO) / RATIO;
const LIGHT = RATIO < 2 ? 1.5 : Math.round(2 * RATIO) / RATIO;
const GAP = STEP - LIGHT;
const WIDTH = COLUMNS * STEP + GAP;
const HEIGHT = ROWS * STEP + GAP;
const ROUND = 6;

const PANEL = "#050607";
const UNLIT = [23, 25, 27];
/** Pink, amber, green, blue and violet; the last one passes first. */
const COLORS = [[255, 134, 189], [255, 194, 122], [98, 255, 164], [79, 227, 245], [161, 141, 255]];
/** From one band of color to the next, along the tag. */
const BAND = 18 * STEP;
const LOOP = COLORS.length * BAND;
const LOOP_MS = 15_000;
const STRIP = LOOP + WIDTH;

const isLetter = (column: number, row: number) => NEW[row - 2]?.[column - 3] === "#";

/** A light with rounded corners, as part of a path. */
function light(column: number, row: number) {
  const r = 0.45;
  const side = LIGHT - 2 * r;
  return `M${GAP + column * STEP + r} ${GAP + row * STEP}h${side}a${r} ${r} 0 0 1 ${r} ${r}v${side}a${r} ${r} 0 0 1 ${-r} ${r}h${-side}a${r} ${r} 0 0 1 ${-r} ${-r}v${-side}a${r} ${r} 0 0 1 ${r} ${-r}z`;
}

const cells = Array.from({ length: COLUMNS * ROWS }, (_, at) => ({ column: at % COLUMNS, row: Math.floor(at / COLUMNS) }));
const behind = cells.filter(({ column, row }) => !isLetter(column, row));
const pathOf = (some: typeof cells) => some.map(({ column, row }) => light(column, row)).join("");
const LETTERS = pathOf(cells.filter(({ column, row }) => isLetter(column, row)));
/** Everything between the lights. */
const FRAME = `M0 0H${WIDTH}V${HEIGHT}H0z${pathOf(behind)}`;
/** Some lights are a little weaker, so that a passing color sparkles. */
const WEAKER = [0.2, 0.4].map((shade, group) => ({ path: pathOf(behind.filter(({ column, row }) => (column * 7 + row * 5 + column * row) % 3 === group)), shade }));

// The bands lean, as light does that crosses a board from corner to corner.
const LEAN = 0.78;
const BANDS = Math.ceil((STRIP + LEAN * HEIGHT) / BAND);
const STOPS = Array.from({ length: BANDS * 8 + 1 }, (_, at) => {
  const lit = Math.pow(0.5 - 0.5 * Math.cos((at / 8) * 2 * Math.PI), 3);
  const color = COLORS[Math.floor(at / 8) % COLORS.length];
  return { color: `rgb(${UNLIT.map((unlit, i) => Math.round(unlit + (color[i] - unlit) * 0.58 * lit)).join(",")})`, offset: at / (BANDS * 8) };
});
const ACROSS = (BANDS * BAND) / (1 + LEAN * LEAN);

/** A board's first week: a tiny board that says NEW, with color passing behind the letters. It stands still for people who asked for less motion. */
export function NewBadge({ active }: { active: boolean }) {
  // Its own name for each tag: in the browser one on a hidden tab could take the color from the others.
  const colors = `new-badge-${useId().replace(/\W/g, "")}`;
  // Beside very large text twice the size: anything between would blur the lights.
  const size = useWindowDimensions().fontScale >= 1.8 ? 2 : 1;
  const still = useReducedMotion();
  const focused = useIsFocused();
  const moving = active && focused && !still;
  const at = useSharedValue(0);
  useEffect(() => {
    if (!moving) return;
    at.value = 0;
    at.value = withRepeat(withTiming(1, { duration: LOOP_MS, easing: Easing.linear }), -1);
    return () => cancelAnimation(at);
  }, [at, moving]);
  const pass = useAnimatedStyle(() => ({ transform: [{ translateX: (at.value - 1) * LOOP * size }] }), [size]);
  return (
    <View aria-hidden style={{ width: WIDTH * size, height: HEIGHT * size, borderRadius: ROUND * size, borderCurve: "continuous", overflow: "hidden", backgroundColor: PANEL }}>
      <Animated.View style={[{ position: "absolute", left: 0, top: 0, width: STRIP * size, height: HEIGHT * size }, pass]}>
        <Svg height={HEIGHT * size} viewBox={`0 0 ${STRIP} ${HEIGHT}`} width={STRIP * size}>
          <Defs>
            <LinearGradient gradientUnits="userSpaceOnUse" id={colors} x1={0} x2={ACROSS} y1={0} y2={ACROSS * LEAN}>
              {STOPS.map((stop) => (
                <Stop key={stop.offset} offset={stop.offset} stopColor={stop.color} />
              ))}
            </LinearGradient>
          </Defs>
          <Rect fill={`url(#${colors})`} height={HEIGHT} width={STRIP} />
        </Svg>
      </Animated.View>
      <Svg height={HEIGHT * size} style={{ position: "absolute", left: 0, top: 0 }} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} width={WIDTH * size}>
        {WEAKER.map(({ path, shade }) => (
          <Path d={path} fill={PANEL} fillOpacity={shade} key={shade} />
        ))}
        <Path d={FRAME} fill={PANEL} fillRule="evenodd" />
        <Path d={LETTERS} fill={theme.colors.textPrimary} />
      </Svg>
      <View style={{ position: "absolute", inset: 0, borderRadius: ROUND * size, borderCurve: "continuous", borderWidth: 1, borderColor: withAlpha(theme.colors.textPrimary, 0.22) }} />
    </View>
  );
}
