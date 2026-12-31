import { useCallback, useEffect, useRef, useState } from "react";
import { ReduceMotion, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";

import { MOTION, timing } from "@/lib/motion";

/** A fade moves nothing: it stays with Reduce Motion too, where the list would else go black and pop up again. */
const softly = (duration: number) => ({ ...timing(duration), reduceMotion: ReduceMotion.Never });

/** Two frames in a row that came this soon: the new list is drawn. In Low Power Mode an iPhone takes 33 for each. */
const EVEN_MS = 40;
/** It fades in then, drawn evenly or not. */
const LONGEST_MS = 500;
/** Should the fade never report its end, the list is there and takes taps after this. */
const GIVES_UP_MS = LONGEST_MS + MOTION.fade + 700;

/**
 * For a list that takes another order at once, on the page or by itself: gliding there, names would lie over each
 * other, and cards nearly as high as the screen would fly across several. So the list fades out, changes unseen and
 * fades in, once it is drawn. `isTurning`: a tap meant for one would reach another.
 */
export function useTurn() {
  const shown = useSharedValue(1);
  /** The turn that waits to be drawn, 0 for none. */
  const waits = useSharedValue(0);
  const [turned, setTurned] = useState(0);
  const [isTurning, setIsTurning] = useState(false);
  const [isArriving, setIsArriving] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const calmDown = useRef<() => void>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (turned === 0) return;
    const settle = () => {
      setIsTurning(false);
      setIsArriving(false);
    };
    // The end of a fade can still be on its way when the next turn has begun.
    let isOver = false;
    const giveUp = setTimeout(() => {
      shown.value = 1;
      settle();
    }, GIVES_UP_MS);
    let settled: ReturnType<typeof setTimeout> | undefined;
    const arrived = () => {
      if (isOver) return;
      clearTimeout(giveUp);
      settled = setTimeout(settle, 40);
    };
    const fade = softly(MOTION.fade);
    // Once it is on the screen: drawing many boards takes longer than the fade, which would be over unseen.
    scheduleOnUI(() => {
      waits.value = turned;
      const started = performance.now();
      let before = started;
      let even = 0;
      const look = () => {
        if (waits.value !== turned) return;
        const now = performance.now();
        even = now - before < EVEN_MS ? even + 1 : 0;
        before = now;
        if (even < 2 && now - started < LONGEST_MS) {
          requestAnimationFrame(look);
          return;
        }
        shown.value = withTiming(1, fade, (finished) => {
          if (finished) scheduleOnRN(arrived);
        });
      };
      requestAnimationFrame(look);
    });
    calmDown.current = () => {
      isOver = true;
      waits.value = 0;
      clearTimeout(giveUp);
      clearTimeout(settled);
    };
    return calmDown.current;
  }, [shown, turned, waits]);
  const turn = useCallback(
    (change: () => void) => {
      clearTimeout(timer.current);
      // Turned again before the last one was over: that one must not come up in between.
      calmDown.current?.();
      setIsTurning(true);
      shown.value = withTiming(0, softly(MOTION.leave));
      timer.current = setTimeout(
        () => {
          change();
          setIsArriving(true);
          setTurned((count) => count + 1);
        },
        MOTION.leave,
      );
    },
    [shown],
  );
  const turning = useAnimatedStyle(() => ({ opacity: shown.value }));
  /** `isArriving`: what is below the screen can wait until this is over. */
  return { isArriving, isTurning, turn, turning };
}
