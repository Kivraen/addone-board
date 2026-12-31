import { useCallback, useEffect, useState } from "react";

import { BoardLights } from "@/components/board/board-lights";
import { useInSight } from "@/hooks/use-in-sight";
import { useArtScene } from "@/hooks/use-board-art";
import { pieceFrame, stillOf } from "@/lib/board-art/after-checkin";
import { CHECKIN_ANIMATIONS, drawCheckinAnimation } from "@/lib/board-art/checkin-animation";
import type { ArtPicture } from "@/lib/board-art/collection";
import type { AddOneDevice } from "@/types/addone";

/** A piece on the board, moving. */
export function PieceBoard({ moving = true, piece, reflection }: { moving?: boolean; piece: ArtPicture; reflection?: boolean }) {
  const draw = useCallback((now: number) => pieceFrame(piece.data, now), [piece.data]);
  return <BoardLights draw={draw} moving={moving} reflection={reflection} still={stillOf(piece.data)} />;
}

/** A press animation over this board's own days, again and again. Standing still, it shows its best moment. */
export function AnimationBoard({ device, id, moving }: { device: AddOneDevice; id: number; moving: boolean }) {
  const scene = useArtScene(device);
  const { ms } = CHECKIN_ANIMATIONS[id];
  const draw = useCallback((now: number) => drawCheckinAnimation(id, scene.colors, scene.today, scene.after, scene.after, now % (ms + 1200), scene.daysLit), [id, ms, scene]);
  return <BoardLights draw={draw} moving={moving} still={Math.round(ms * 0.42)} />;
}

/** Where a preview that starts over when `subject` changes stands, checked a few times a second. */
export function useElapsed<T>(subject: unknown, read: (elapsed: number) => T): { startedAt: number; value: T } {
  const [start, setStart] = useState({ at: Date.now(), subject });
  if (start.subject !== subject) setStart({ at: Date.now(), subject });
  const isInSight = useInSight();
  const [value, setValue] = useState(() => read(0));
  useEffect(() => {
    if (!isInSight) return;
    const look = () => setValue(read(Date.now() - start.at));
    look();
    const timer = setInterval(look, 150);
    return () => clearInterval(timer);
  }, [isInSight, read, start.at]);
  return { startedAt: start.at, value };
}
