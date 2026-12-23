import type { BoardPalette, PixelCellState, TodayPointer } from "../types/addone";

// Metal receives one word per column. Results come from buildBoardCells,
// including historical goals, partial first weeks and unfinished weeks.
//
// Simple boards have no status row: row 7 is a day. The renderer lights row 7
// from bit 128 in the week-success colour, so a Simple frame sets bit 128 for a
// logged row-7 day and sends the day colour in that slot. The renderer pulses
// today only in rows 0-6; a Simple today on row 7 sends an index it never
// matches, so that one cell does not pulse.
export function boardFrame(
  cells: PixelCellState[][],
  palette: BoardPalette,
  today: TodayPointer,
  options?: { simple?: boolean },
) {
  const simple = options?.simple === true;
  const columns = Array.from({ length: 21 }, (_, col) => {
    let word = 0;
    for (let day = 0; day < 7; day++) {
      if (cells[day]?.[col] === "done") word |= 1 << day;
    }
    const result = cells[7]?.[col];
    if (simple) return word | (result === "done" ? 128 : 0);
    return word | (result === "weekSuccess" ? 128 : result === "weekFail" ? 256 : 0);
  });
  const rgb = (hex: string) => parseInt(hex.replace(/^#/, ""), 16) || 0;
  const todayIndex = simple
    ? today.dayIndex >= 0 && today.dayIndex < 7
      ? today.weekIndex * 7 + today.dayIndex
      : 9999
    : today.weekIndex * 7 + today.dayIndex;
  return [
    ...columns,
    rgb(palette.dayOn),
    rgb(simple ? palette.dayOn : palette.weekSuccess),
    rgb(palette.weekFail),
    todayIndex,
  ];
}
