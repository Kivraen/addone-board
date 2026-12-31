import { useEffect, useRef, useState } from "react";
import Animated, { interpolate, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withTiming } from "react-native-reanimated";

import { BarButton } from "@/components/app/studio-controls";
import { theme } from "@/constants/theme";
import { useUpdateToOpen } from "@/hooks/use-waiting-updates";
import { useBootStore } from "@/lib/boot";
import { EASE_BOTH, MOTION, timing } from "@/lib/motion";

/** Home is on the screen and has come to rest before it arrives, so that it is seen coming. */
const ARRIVES_AFTER_MS = 350;
/** The sign and the button move one after the other, but overlap. Each starts and stops softly by itself. */
const OVERLAP_MS = 150;

/** iOS leaves the glass out of what starts at 0. */
const UNSEEN = process.env.EXPO_OS === "ios" ? 0.01 : 0;

/** So long the measured width takes to reach the place, before the place counts in the row. */
const MEASURED_AFTER_MS = 60;

export type WaitingUpdate = ReturnType<typeof useWaitingUpdate>;

/**
 * Between the Wi-Fi sign and the settings while an update for the app or a board can be installed. First the sign makes
 * room, then the button comes out from beside the settings, which never move. It leaves the same way.
 * The state lives in the row, because the row draws the button twice while one page of Home gives way to another.
 * `small`: only an arrow, where there is no room for the word. `gap`: the air after it.
 */
export function useWaitingUpdate({ gap, small }: { gap: number; small: boolean }) {
  const open = useUpdateToOpen();
  const still = useReducedMotion();
  const isCovered = useBootStore((state) => state.isCovered);
  const isThere = open !== null;
  // It stays until it has left, and nobody can press it then.
  const [isShown, setIsShown] = useState(isThere);
  if (isThere && !isShown) setIsShown(true);
  const latest = useRef(open);
  latest.current = open;

  // The word and the arrow differ in width.
  const [widths, setWidths] = useState({ arrow: 0, word: 0 });
  const width = small ? widths.arrow : widths.word;
  // Until its width is known it lies outside the row, or the sign would jump. Without motion it is in its place at once.
  const [isInRow, setIsInRow] = useState(still);
  const at = useSharedValue(still && isThere ? 1 : 0);
  const makesRoom = useSharedValue(still && isThere ? 1 : 0);
  useEffect(() => {
    if (!width) return;
    const timer = setTimeout(() => setIsInRow(true), MEASURED_AFTER_MS);
    return () => clearTimeout(timer);
  }, [width]);
  useEffect(() => {
    // Behind the start picture nobody would see it come.
    if (!isInRow || !isThere || (isCovered && !still)) return;
    makesRoom.value = withDelay(still ? 0 : ARRIVES_AFTER_MS, withTiming(1, timing(MOTION.arrive, still, EASE_BOTH)));
    at.value = withDelay(still ? 0 : ARRIVES_AFTER_MS + OVERLAP_MS, withTiming(1, timing(MOTION.arrive, still)));
  }, [at, isCovered, isInRow, isThere, makesRoom, still]);
  useEffect(() => {
    if (isThere) return;
    at.value = withTiming(0, timing(MOTION.move, still, EASE_BOTH));
    makesRoom.value = withDelay(still ? 0 : OVERLAP_MS, withTiming(0, timing(MOTION.arrive, still, EASE_BOTH)));
    const gone = setTimeout(() => {
      setIsInRow(still);
      setIsShown(false);
      setWidths({ arrow: 0, word: 0 });
    }, OVERLAP_MS + MOTION.arrive + 60);
    return () => clearTimeout(gone);
  }, [at, isThere, makesRoom, still]);

  return { at, gap, isInRow, isShown, isThere, latest, makesRoom, setWidths, small, width };
}

export function UpdateButton({ update: { at, gap, isInRow, isShown, isThere, latest, makesRoom, setWidths, small, width } }: { update: WaitingUpdate }) {
  // It always has its own width, and the sign lies over what isn't free yet. So once it stands, a change between the
  // word and the arrow needs no measuring.
  // Each row counts with its own button: while one row leaves and the other comes, their buttons differ in width.
  const place = useAnimatedStyle(() => ({ marginLeft: width ? (makesRoom.value - 1) * (width + gap) : 0 }));
  const button = useAnimatedStyle(() => ({
    opacity: interpolate(at.value, [0.35, 1], [UNSEEN, 1], "clamp"),
    transform: [{ translateX: (1 - at.value) * 18 }, { scale: 0.7 + 0.3 * at.value }],
  }));
  if (!isShown) return null;
  return (
    <Animated.View
      accessibilityElementsHidden={!isThere}
      aria-hidden={!isThere || undefined}
      importantForAccessibility={isThere ? "auto" : "no-hide-descendants"}
      pointerEvents={isThere ? "auto" : "none"}
      // As wide as the word also where the row has no room for it yet: iOS would cut the word off.
      style={[{ height: 44, marginRight: gap }, isInRow ? { minWidth: width } : { position: "absolute", right: 0, top: 0, width: 200, alignItems: "flex-end" }, place]}
    >
      <Animated.View
        onLayout={({ nativeEvent: { layout } }) => {
          const kind = small ? "arrow" : "word";
          setWidths((before) => (before[kind] === layout.width ? before : { ...before, [kind]: layout.width }));
        }}
        style={[{ transformOrigin: "right" }, button]}
      >
        <BarButton color={theme.colors.news} icon={small ? "update" : undefined} label="Update available" onPress={() => latest.current?.()} text={small ? undefined : "Update"} />
      </Animated.View>
    </Animated.View>
  );
}
