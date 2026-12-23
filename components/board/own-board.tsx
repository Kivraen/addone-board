import { useMemo } from "react";

import { BoardPhoto } from "@/components/board/board-photo";
import { buildBoardCells, getMergedPalette } from "@/lib/board";
import type { AddOneDevice } from "@/types/addone";

/** One of my boards as it is now. */
export function OwnBoard({ device }: { device: AddOneDevice }) {
  const cells = useMemo(() => buildBoardCells(device), [device]);
  const palette = useMemo(() => getMergedPalette(device.paletteId, device.customPalette), [device]);
  return <BoardPhoto cells={cells} palette={palette} />;
}
