import type { PixelCellState } from "../types/addone";

/**
 * The AddOne mark exactly as a board lights it during setup: the row and column of its four
 * lights and their color, from kStartupCheckPixels and kOnboardingLogoColor in
 * firmware/src/board_renderer.cpp.
 */
export const STARTUP_MARK_PIXELS: readonly (readonly [row: number, column: number])[] = [
  [4, 9],
  [5, 10],
  [4, 11],
  [3, 12],
];
export const STARTUP_MARK_COLOR = "#F2F4F7";

export const startupMarkCells: PixelCellState[][] = Array.from({ length: 8 }, (_, row) =>
  Array.from({ length: 21 }, (_, column) =>
    STARTUP_MARK_PIXELS.some(([litRow, litColumn]) => litRow === row && litColumn === column) ? "done" : "future",
  ),
);
