import { type RefObject, useCallback, useEffect, useRef } from "react";
import type { ViewInstance } from "react-native";

/**
 * In a browser a mouse belongs to the row it was pressed on, and is let go when that row takes another place in the
 * page: the gesture would end in the middle. The function this gives hands the mouse to the list around it, which
 * stays. Call it once the hold has begun. On a phone there is nothing to do.
 */
export function useFirmPointer(list: RefObject<ViewInstance | null>) {
  const stop = useRef<() => void>(undefined);
  // The list can go while a row is held.
  useEffect(() => () => stop.current?.(), []);
  useEffect(() => {
    if (process.env.EXPO_OS !== "web") return;
    const element = list.current as unknown as HTMLElement | null;
    if (!element) return;
    const press = (event: PointerEvent) => {
      element.dataset.pointer = String(event.pointerId);
    };
    element.addEventListener("pointerdown", press, true);
    return () => element.removeEventListener("pointerdown", press, true);
  }, [list]);
  return useCallback(() => {
    if (process.env.EXPO_OS !== "web") return;
    const element = list.current as unknown as HTMLElement | null;
    const pointer = Number(element?.dataset.pointer ?? NaN);
    if (!element || Number.isNaN(pointer)) return;
    // The row loses it now, and that is no end of the gesture.
    const keep = (event: PointerEvent) => {
      if (event.target !== element) event.stopPropagation();
      else stop.current?.();
    };
    stop.current?.();
    stop.current = () => window.removeEventListener("lostpointercapture", keep, true);
    window.addEventListener("lostpointercapture", keep, true);
    try {
      element.setPointerCapture(pointer);
    } catch {
      // Let go in this very moment.
      stop.current();
    }
  }, [list]);
}
