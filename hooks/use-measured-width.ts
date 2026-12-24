import { useLayoutEffect, useRef, useState } from "react";
import type { LayoutChangeEvent, ViewInstance } from "react-native";

type Measured = { getBoundingClientRect?: () => { width: number } };

/** How wide a view is, known before it is first drawn: waiting for `onLayout` alone shows one empty frame. */
export function useMeasuredWidth() {
  const ref = useRef<ViewInstance>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const now = (ref.current as Measured | null)?.getBoundingClientRect?.().width ?? 0;
    if (now > 0) setWidth(now);
  }, []);
  return { onLayout: (event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width), ref, width };
}
