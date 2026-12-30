import { type RefObject, useEffect, useRef } from "react";

import type { HomePagerInput } from "./home-pager-input";

/** So far a trackpad goes, in points, before the next board comes. */
const STEP = 36;
/** A trackpad rolls on after the fingers are gone. Once it was quiet this long, in ms, the next swipe counts. */
const QUIET = 120;

/** In a browser: a swipe on a trackpad goes one board on, and a drag with the mouse isn't also a click. */
export function useHomePagerInput(view: RefObject<unknown>, input: HomePagerInput) {
  const latest = useRef(input);
  latest.current = input;

  useEffect(() => {
    const element = view.current as HTMLElement | null;
    if (!element) return;
    let way = 0;
    let hasStepped = false;
    let lastAt = 0;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
      // Otherwise the browser goes back a page.
      event.preventDefault();
      if (event.timeStamp - lastAt > QUIET) {
        way = 0;
        hasStepped = false;
      }
      lastAt = event.timeStamp;
      way += event.deltaX;
      if (hasStepped || Math.abs(way) < STEP) return;
      hasStepped = true;
      latest.current.onStep(way > 0 ? 1 : -1);
    };
    let pressedAt = 0;
    const onPress = () => {
      pressedAt = Date.now();
    };
    // Only the click of the swipe itself: a tap right after it is meant.
    const onClick = (event: MouseEvent) => {
      if (!latest.current.hasSwiped(pressedAt)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    element.addEventListener("pointerdown", onPress, true);
    element.addEventListener("click", onClick, true);
    return () => {
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("pointerdown", onPress, true);
      element.removeEventListener("click", onClick, true);
    };
  }, [view]);
}
