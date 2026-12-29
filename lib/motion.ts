import { Easing, type WithTimingConfig } from "react-native-reanimated";

/**
 * How long things take, everywhere in the app: one press, one change and one move feel alike on every page.
 * The parts that use it: `Press`, `Busy`, `Swap`, `Fold`, `FoldList`, `Appear` and `Reveal` in components/ui.
 */
export const MOTION = {
  /** Under the finger: down at once, up a little slower. */
  pressIn: 90,
  pressOut: 220,
  /** Content that gives way to other content in the same place. */
  leave: 110,
  fade: 180,
  /** Something changes its shape or its size, or makes room. */
  move: 260,
  /** What takes less time than this shows no spinner. */
  spinnerAfter: 300,
} as const;

export const EASE_OUT = Easing.out(Easing.cubic);

/** For `withTiming`; `reduced` is `useReducedMotion()`. */
export function timing(duration: number, reduced = false): WithTimingConfig {
  return { duration: reduced ? 0 : duration, easing: EASE_OUT };
}
