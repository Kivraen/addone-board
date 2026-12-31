import { type ReactNode, useEffect, useState } from "react";

const STEP = 6;

/**
 * A long list, a few at a time: what is on the screen first, the rest right after it, below. Drawn all at once, a
 * hundred boards hold up every tap for most of a second. `isHeld`: only the first ones, for as long as it is so.
 */
export function InSteps<Item>({ all = false, children, first, isHeld = false, items }: { /** Without steps. */ all?: boolean; children: (items: Item[]) => ReactNode; first: number; isHeld?: boolean; items: Item[] }) {
  const [drawn, setDrawn] = useState(first);
  if (isHeld) {
    if (drawn !== first) setDrawn(first);
    // Later without `all`, as when a search ends, it stays as long as it is.
  } else if (all && drawn < items.length) setDrawn(items.length);
  const isDone = all || drawn >= items.length;
  useEffect(() => {
    if (isHeld || isDone) return;
    // A frame between two steps: a tap or an animation comes first.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setDrawn(drawn + STEP));
    });
    return () => cancelAnimationFrame(frame);
  }, [drawn, isDone, isHeld]);
  return children(isDone && !isHeld ? items : items.slice(0, isHeld ? first : drawn));
}
