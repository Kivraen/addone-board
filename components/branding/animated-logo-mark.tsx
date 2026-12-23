import { useCallback, useEffect } from "react";
import { View } from "react-native";
import Animated, {
  Easing,
  runOnJS,
  useAnimatedProps,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";
import Svg, { Rect } from "react-native-svg";

// Geometry matches the visible pixels in assets/branding/logos/ao_white_chmrk.png.
// The source SVG has a looser viewBox; using the PNG crop keeps the boot
// animation visually aligned with the shipped logo assets.
const VIEWBOX_W = 804;
const VIEWBOX_H = 594;
const SQUARE_SIZE = 182;
const CORNER_RADIUS = 27;
const ASPECT_RATIO = VIEWBOX_W / VIEWBOX_H;

const AnimatedRect = Animated.createAnimatedComponent(Rect);

// Reveal order mirrors firmware kStartupCheckPixels in
// firmware/src/board_renderer.cpp:
//   left-middle → bottom-middle → mid-right → top-right (the ✓ stroke).
// Coordinates are the (x, y) of each rounded square inside the PNG crop.
const RECTS: { x: number; y: number }[] = [
  { x: 0, y: 207 }, // left-middle
  { x: 208, y: 412 }, // bottom-middle
  { x: 415, y: 205 }, // mid-right
  { x: 622, y: 0 }, // top-right
];

const PIXEL_DELAY_MS = 120; // matches firmware kStartupPixelDelayMs
const PIXEL_FADE_MS = 120;

// Module-level flag: the reveal animation plays at most once per cold launch.
// The splash component remounts across the font → release-gate → auth loading
// transitions, and without this guard the four-pixel sweep would restart each
// time — making the user see it 2-3 times in a row.
let HAS_PLAYED = false;

type AnimatedPixelProps = {
  delay: number;
  onComplete?: () => void;
  skipAnimation: boolean;
  x: number;
  y: number;
};

function AnimatedPixel({ delay, onComplete, skipAnimation, x, y }: AnimatedPixelProps) {
  const opacity = useSharedValue(skipAnimation ? 1 : 0);

  const animatedProps = useAnimatedProps(() => ({ opacity: opacity.value }));

  useEffect(() => {
    if (skipAnimation) {
      opacity.value = 1;
      return;
    }
    opacity.value = withDelay(
      delay,
      withTiming(
        1,
        { duration: PIXEL_FADE_MS, easing: Easing.out(Easing.cubic) },
        (finished) => {
          if (finished && onComplete) {
            runOnJS(onComplete)();
          }
        },
      ),
    );
  }, [delay, onComplete, opacity, skipAnimation]);

  return (
    <AnimatedRect
      x={x}
      y={y}
      width={SQUARE_SIZE}
      height={SQUARE_SIZE}
      rx={CORNER_RADIUS}
      ry={CORNER_RADIUS}
      fill="white"
      animatedProps={animatedProps}
    />
  );
}

export function AnimatedLogoMark({
  lit = false,
  onRevealComplete,
  size = 120,
}: {
  /** Shows the whole mark at once. */
  lit?: boolean;
  onRevealComplete?: () => void;
  size?: number;
}) {
  const width = size;
  const height = size / ASPECT_RATIO;
  const skipAnimation = lit || HAS_PLAYED;

  const handleLastPixelFinished = useCallback(() => {
    HAS_PLAYED = true;
    onRevealComplete?.();
  }, [onRevealComplete]);

  return (
    <View style={{ width, height }}>
      <Svg width="100%" height="100%" viewBox={`0 0 ${VIEWBOX_W} ${VIEWBOX_H}`}>
        {RECTS.map((rect, index) => (
          <AnimatedPixel
            key={`pixel-${index}`}
            delay={index * PIXEL_DELAY_MS}
            onComplete={index === RECTS.length - 1 ? handleLastPixelFinished : undefined}
            skipAnimation={skipAnimation}
            x={rect.x}
            y={rect.y}
          />
        ))}
      </Svg>
    </View>
  );
}
