import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useReducedMotion } from "react-native-reanimated";

import { useNudges } from "@/hooks/use-nudges";
import { getMergedPalette, getTodayHighlight } from "@/lib/board";
import { newFrame } from "@/lib/board-art/draw";
import { boardDigits } from "@/lib/cheer-picture";
import { MOTION } from "@/lib/motion";
import { nudgeBeatMs, nudgeLight, stoppedLight } from "@/lib/nudge-picture";
import { lightsOnBoard } from "@/lib/nudges";
import type { AddOneDevice, PixelCellState } from "@/types/addone";

const COLS = 21;
/** The board stands still for this long first. */
const REST_MS = 700;
/** Without a board that blinks: about this long, up to the end of a pulse. */
const ABOUT_MS = 10_000;
/** From the pulse, or from nothing, to the trace that stays. As on the picture of a friend's board. */
const STOPS_MS = MOTION.arrive * 2;
const DARK = [0, 0, 0];
const played = new Set<string>();

const colorsOf = (friends: string) => friends.split(",");
const rgb = (color: string) => [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16));

/**
 * Nudges on the board in the app: for as long as the real one blinks, until the press that stops it; then its light goes over into a very dim one that stays. For a habit
 * without a board, or a board that can't, each new nudge blinks for some seconds. Null: nothing plays.
 */
export function useNudgeBlink(device: AddOneDevice, cells: PixelCellState[][], active: boolean) {
  const { nudges } = useNudges();
  const still = useReducedMotion();
  const today = getTodayHighlight(device);
  const isOpen = cells[today.row]?.[today.col] !== "done";
  const mine = nudges.available && isOpen ? lightsOnBoard(nudges, device.boardId) : [];
  // A sample board has no report of what blinks on it.
  const blinksItself = (device.artCaps ?? 0) >= 2 && device.nudgeBlinks !== undefined;
  const goesOn = blinksItself && device.isLive && !!device.nudgeBlinks && mine.length > 0;
  // The one that was stopped is still the newest for this day: the app keeps a trace of it.
  const stopped = blinksItself && !goesOn && mine.length > 0 && mine[mine.length - 1].id === device.nudgeStopped ? mine[mine.length - 1].color : null;
  const isNew = !blinksItself && mine.some((nudge) => !played.has(nudge.id));
  // Since when it pulses, and for whom. A friend more joins at the end of a pulse, when the light is out.
  const [run, setRun] = useState<{ friends: string; from: number } | null>(null);
  const friends = mine.map((nudge) => nudge.color).join();

  useEffect(() => {
    if (!active || still || run !== null || !(goesOn || isNew)) return;
    mine.forEach((nudge) => played.add(nudge.id));
    setRun({ friends, from: Date.now() + REST_MS });
  }, [active, friends, goesOn, isNew, mine, run, still]);
  useEffect(() => {
    if (run === null || friends === "" || friends === run.friends) return;
    const beat = nudgeBeatMs(colorsOf(run.friends).length);
    const next = run.from + Math.max(0, Math.ceil((Date.now() - run.from) / beat)) * beat;
    const timer = setTimeout(() => {
      mine.forEach((nudge) => played.add(nudge.id));
      setRun({ friends, from: next });
    }, Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [friends, mine, run]);
  useEffect(() => {
    if (run === null || goesOn) return;
    const beat = nudgeBeatMs(colorsOf(run.friends).length);
    // A browser reads a time far in the past as one far ahead.
    const until = blinksItself ? 0 : run.from + Math.ceil(ABOUT_MS / beat) * beat;
    const timer = setTimeout(() => setRun(null), Math.max(0, until - Date.now()));
    return () => clearTimeout(timer);
  }, [blinksItself, goesOn, run]);

  const board = boardDigits(cells);
  const light = today.row * COLS + today.col;
  const palette = getMergedPalette(device.paletteId, device.customPalette);
  const colors = [palette.dayOn, palette.weekSuccess, palette.weekFail].join();
  const frame = useMemo(() => {
    // By digit: a day, a completed week, a missed one.
    const kinds = colors.split(",").map(rgb);
    const shown = newFrame();
    Array.from(board, Number).forEach((kind, at) => {
      if (kind) shown.set(kinds[kind - 1], at * 3);
    });
    return shown;
  }, [board, colors]);
  /** How bright it was last, and since when it goes over into its trace. */
  const last = useRef<{ light: number[]; since: number | null }>({ light: DARK, since: null });
  const draw = useCallback(
    (now: number) => {
      const shown = frame.slice();
      if (stopped) {
        last.current.since ??= now;
        const left = still ? 0 : (1 - Math.min(1, Math.max(0, now - last.current.since) / STOPS_MS)) ** 3;
        const from = last.current.light;
        shown.set(stoppedLight(stopped).map((channel, at) => Math.round(channel + (from[at] - channel) * left)), light * 3);
      } else if (run) {
        const pulse = nudgeLight(Math.max(0, now - run.from), colorsOf(run.friends));
        last.current = { light: pulse, since: null };
        shown.set(pulse, light * 3);
      }
      return shown;
    },
    [frame, light, run, still, stopped],
  );
  const plays = (run !== null || stopped !== null) && friends !== "" && active;
  useEffect(() => {
    if (!plays) last.current = { light: DARK, since: null };
  }, [plays]);
  return useMemo(() => (plays ? draw : null), [draw, plays]);
}
