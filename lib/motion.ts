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
  /** Home goes to another board: the board slides, numbers count and plots take their new shape, all together. */
  reshape: 480,
  /** Something that arrives by itself, without a tap: nobody waits for it, so it comes softly. */
  arrive: 450,
  /** What takes less time than this shows no spinner. */
  spinnerAfter: 300,
} as const;

export const EASE_OUT = Easing.out(Easing.cubic);

/** For a page that moves by itself: it starts as softly as it ends. */
export const EASE_BOTH = Easing.inOut(Easing.cubic);

/** For rows that take another order. A browser draws these moves itself and knows only curves like this one. */
export const EASE_LAYOUT = Easing.bezier(0.45, 0, 0.15, 1);

/** For `withTiming`; `reduced` is `useReducedMotion()`. */
export function timing(duration: number, reduced = false, easing = EASE_OUT): WithTimingConfig {
  return { duration: reduced ? 0 : duration, easing };
}
