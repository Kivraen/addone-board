/** As far as a page that pulls short gives way, however far the finger goes. */
export const PULLS_AT_MOST = 44;

const STEPS = [8, 16, 28, 44, 66, 100, 150, 240, 400];

/** Where a page stands that was pulled this far: softly held back more and more. */
export function pulledTo(distance: number) {
  return PULLS_AT_MOST * (1 - Math.exp(-distance / PULLS_AT_MOST));
}

/**
 * What to move the page's content by at a scroll position, for `Animated`'s `interpolate`. iOS still
 * scrolls as always, so pulling to refresh works as before. `end`: the last position that isn't past the page's end.
 * At 0 the whole page is in sight, and upwards it stays where it is.
 */
export function shortPull(end: number) {
  const top = [...STEPS].reverse().map((far) => [-far, pulledTo(far) - far]);
  const bottom = STEPS.map((far) => [end + far, end > 0 ? far - pulledTo(far) : far]);
  const points = [...top, [0, 0], ...(end > 0 ? [[end, 0]] : []), ...bottom];
  return { inputRange: points.map(([at]) => at), outputRange: points.map(([, by]) => by) };
}
