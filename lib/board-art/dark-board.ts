import { boardPalettes } from "@/constants/palettes";
import type { PixelCellState } from "@/types/addone";

/** The board with every light off, under lights that are drawn by themselves. */
export const DARK_CELLS: PixelCellState[][] = Array.from({ length: 8 }, () => Array.from({ length: 21 }, () => "future" as const));
export const DARK_PALETTE = boardPalettes[0];
