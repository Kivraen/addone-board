import { useEffect, useRef, useState } from "react";
import { useReducedMotion } from "react-native-reanimated";

import { EASE_OUT, MOTION } from "@/lib/motion";

/**
 * The numbers on their way to `to`, all on one clock. What is there from the start is just there. `startsAt` changes
 * where they come from.
 */
export function useGlide(to: number[], startsAt: (from: number[]) => number[] = (from) => from) {
  const still = useReducedMotion();
  const [at, setAt] = useState(to);
  const latest = useRef(to);
  const key = to.join();
  const latestStart = useRef(startsAt);
  latestStart.current = startsAt;
  useEffect(() => {
    const goal = key.split(",").map(Number);
    if (latest.current.join() === key) return;
    if (still) {
      latest.current = goal;
      setAt(goal);
      return;
    }
    const from = latestStart.current(latest.current);
    // From the first picture on: the page is still being drawn now.
    let start = 0;
    let frame = 0;
    const step = () => {
      start ||= performance.now();
      const share = Math.min(1, (performance.now() - start) / MOTION.reshape);
      const eased = EASE_OUT(share);
      latest.current = share === 1 ? goal : goal.map((value, index) => (from[index] ?? value) + (value - (from[index] ?? value)) * eased);
      setAt(latest.current);
      if (share < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [key, still]);
  // With Reduce Motion never a picture later than what stands beside them.
  return still ? to : at;
}
