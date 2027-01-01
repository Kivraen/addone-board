import { useEffect, useMemo, useRef, useState } from "react";
import { useReducedMotion } from "react-native-reanimated";

import type { Frame } from "@/lib/board-art/draw";
import { GLIDE_MS, glideFrame, QUICK_GLIDE_MS } from "@/lib/board-art/glide";

type Draw = (now: number) => Frame;
const ALL = () => 1;

/**
 * Another picture on a board in the app comes light by light, as on the real one.
 * `source` names what `draw` shows and changes only with it; without `draw` the board shows its days.
 * `quick`: somebody pressed something and looks. `atOnce`: a check-in waits for nothing. Null: nothing is drawn over the days.
 */
export function useSoftChange({ atOnce = false, days, daysLight = ALL, draw, quick, source }: { atOnce?: boolean; days: Frame; daysLight?: (now: number) => number; draw: Draw | null; quick: boolean; source: string | null }) {
  const still = useReducedMotion();
  const [change, setChange] = useState<{ at: number; from: { frame: Frame; light: number } | null; ms: number; source: string | null }>({ at: 0, from: null, ms: 0, source });
  /** What is on the board, for the moment at which something else comes. */
  const shown = useRef<{ daysLight: (now: number) => number; draw: Draw }>({ daysLight, draw: draw ?? (() => days) });
  if (change.source !== source) {
    const now = Date.now();
    const from = still || atOnce ? null : { frame: shown.current.draw(now), light: shown.current.daysLight(now) };
    setChange({ at: now, from, ms: quick ? QUICK_GLIDE_MS : GLIDE_MS, source });
  }
  useEffect(() => {
    if (!change.from) return;
    const timer = setTimeout(() => setChange((last) => (last === change ? { ...last, from: null } : last)), change.at + change.ms - Date.now());
    return () => clearTimeout(timer);
  }, [change]);

  const { at, from, ms } = change;
  const soft = useMemo(() => {
    if (!from) return draw ? { changing: false, daysLight, draw } : null;
    const share = (now: number) => Math.min(1, Math.max(0, (now - at) / ms));
    return {
      changing: true,
      daysLight: (now: number) => from.light + (daysLight(now) - from.light) * share(now),
      draw: (now: number) => glideFrame(from.frame, draw ? draw(now) : days, share(now)),
    };
  }, [at, days, daysLight, draw, from, ms]);
  useEffect(() => {
    shown.current = soft ?? { daysLight: ALL, draw: () => days };
  }, [days, soft]);
  return soft;
}
