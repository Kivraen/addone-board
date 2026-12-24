// The days a pretend board shows at the end of the practice copy (build.mjs --practice).
// Same places as on a real board: Docs/plans/board-recipes-design.md, "Simple layout",
// and the weekly goal's columns, newest on the left.

import { getMergedPalette } from "../../../lib/board";
import type { BoardPixel } from "./page-rules";

const COLUMNS = 21;
const ROWS = 8;

export interface PracticeDays {
  // Five months of made-up days before today.
  history: boolean;
  pressed: boolean;
  // 0: Monday.
  weekday: number;
  // null: Simple.
  weeklyTarget: number | null;
}

// Looks like a person's weeks, and is the same on every visit.
function kept(day: number, share: number): boolean {
  let mixed = Math.imul(day + 5, 0x9e3779b1);
  mixed = Math.imul(mixed ^ (mixed >>> 15), 0x85ebca6b);
  mixed = Math.imul(mixed ^ (mixed >>> 13), 0xc2b2ae35);
  return ((mixed ^ (mixed >>> 16)) >>> 0) / 2 ** 32 < share;
}

export function practicePixels({ history, pressed, weekday, weeklyTarget }: PracticeDays): BoardPixel[] {
  const palette = getMergedPalette("classic", {});
  const day = palette.dayOn as `#${string}`;
  const pixels: BoardPixel[] = [];
  if (weeklyTarget === null) {
    const today = history ? 19 * ROWS + 3 : 0;
    for (let n = 0; n <= today; n += 1) {
      if (n === today ? pressed : kept(n, 0.8)) pixels.push({ col: Math.floor(today / ROWS) - Math.floor(n / ROWS), color: day, row: n % ROWS });
    }
    return pixels;
  }
  for (let col = 0; col < (history ? COLUMNS : 1); col += 1) {
    const last = col === 0 ? weekday : 6;
    let count = 0;
    for (let row = 0; row <= last; row += 1) {
      const isToday = col === 0 && row === weekday;
      if (isToday ? pressed : history && kept(col * 7 + row, Math.min(0.95, (weeklyTarget + 0.9) / 7))) {
        pixels.push({ col, color: day, row });
        count += 1;
      }
    }
    // A week is judged when it is over; the goal's light comes on as soon as it is reached.
    if (count >= weeklyTarget) pixels.push({ col, color: palette.weekSuccess as `#${string}`, row: ROWS - 1 });
    else if (col > 0) pixels.push({ col, color: palette.weekFail as `#${string}`, row: ROWS - 1 });
  }
  return pixels;
}
