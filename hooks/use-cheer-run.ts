import { useCallback, useEffect, useMemo, useState } from "react";
import { useReducedMotion } from "react-native-reanimated";

import { useCheers } from "@/hooks/use-cheers";
import { getMergedPalette, isSimpleBoard, resolveSimpleAnchor } from "@/lib/board";
import { simpleCellForDate } from "@/lib/board-layout";
import { drawPiece } from "@/lib/board-art/pictures";
import { CHEER_PICTURE_MS, CHEER_PICTURES, cheerPiece, cheerScene, isForBoard, landingCheers, ON_SCREEN } from "@/lib/cheer-picture";
import type { AddOneDevice, PixelCellState } from "@/types/addone";

/** The board stands still for this long first. */
const REST_MS = 700;
const RUN_MS = REST_MS + CHEER_PICTURES * CHEER_PICTURE_MS;
/** A piece starts to move two seconds after its beginning (lib/board-art/pictures.ts). */
const PIECE_STARTS_MS = 2_000;
const DAY_MS = 86_400_000;

/** Unseen when they came, and not played yet since the app started: how many of each. The line on Home marks them as seen meanwhile. */
const waiting = new Map<string, number>();
/** How many of each have played. */
const played = new Map<string, number>();

function cellOfDay(device: AddOneDevice, day: string) {
  if (isSimpleBoard(device)) return simpleCellForDate({ anchor: resolveSimpleAnchor(device), date: day, today: device.logicalToday });
  const col = device.dateGrid?.findIndex((week) => week.includes(day)) ?? -1;
  return col < 0 ? null : { col, row: device.dateGrid![col].indexOf(day) };
}

/**
 * New cheers on the board in the app, as the real one plays them, also for a habit without a board.
 * `active`: this board is on screen and nothing else plays on it. Null while there is nothing to play.
 */
export function useCheerRun(device: AddOneDevice, cells: PixelCellState[][], active: boolean) {
  const { cheers } = useCheers();
  const still = useReducedMotion();
  const [run, setRun] = useState<{ piece: Uint8Array; startedAt: number } | null>(null);

  useEffect(() => {
    cheers.received.forEach((cheer) => {
      const news = cheer.times - (played.get(cheer.id) ?? 0);
      if (!cheer.seen && news > 0) waiting.set(cheer.id, news);
      // Seen before the app started: only what comes on top is new.
      else if (cheer.seen && !waiting.has(cheer.id)) played.set(cheer.id, cheer.times);
    });
    if (!active || still || run || !cheers.available) return;
    const news = cheers.received
      .filter((cheer) => waiting.has(cheer.id) && isForBoard(cheer, device.boardId) && Date.now() - Date.parse(cheer.at) < DAY_MS)
      .map((cheer) => ({ ...cheer, times: waiting.get(cheer.id)! }));
    // The others wait for the board that shows their day.
    const landing = landingCheers(news, cells, (day) => cellOfDay(device, day));
    if (landing.length === 0) return;
    landing.forEach((cheer) => {
      waiting.delete(cheer.id);
      played.set(cheer.id, (played.get(cheer.id) ?? 0) + cheer.times);
    });
    const palette = getMergedPalette(device.paletteId, device.customPalette);
    setRun({ piece: cheerPiece(cheerScene(landing, cells, Math.floor(Math.random() * 1000)), [palette.dayOn, palette.weekSuccess, palette.weekFail], ON_SCREEN), startedAt: Date.now() });
  }, [active, cells, cheers, device, run, still]);

  useEffect(() => {
    if (!run) return;
    const timer = setTimeout(() => setRun(null), run.startedAt + RUN_MS - Date.now());
    return () => clearTimeout(timer);
  }, [run]);

  const draw = useCallback(
    (now: number) => {
      const since = Math.min(RUN_MS - 1, Math.max(0, now - (run?.startedAt ?? now)));
      return drawPiece(run!.piece, since + PIECE_STARTS_MS - REST_MS);
    },
    [run],
  );
  return useMemo(() => (run ? draw : null), [draw, run]);
}
