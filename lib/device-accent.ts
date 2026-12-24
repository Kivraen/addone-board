import { accentOf } from "@/lib/accent";
import { getMergedPalette } from "@/lib/board";
import type { AddOneDevice, SharedBoard } from "@/types/addone";

/** The accent of a board of mine or of someone else (lib/accent.ts). */
export function boardAccent(board?: Pick<AddOneDevice | SharedBoard, "customPalette" | "paletteId"> | null) {
  return accentOf(board ? getMergedPalette(board.paletteId, board.customPalette) : null);
}
