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
  /** `tableLight`, 0 to 1: the lights themselves stay dark and only their light on the table shows. */
  options?: { simple?: boolean; tableLight?: number },
) {
  const simple = options?.simple === true;
  const tableLight = options?.tableLight;
  const columns = Array.from({ length: 21 }, (_, col) => {
    let word = 0;
    for (let day = 0; day < 7; day++) {
      if (cells[day]?.[col] === "done") word |= 1 << day;
    }
    const result = cells[7]?.[col];
    const status = simple ? (result === "done" ? 128 : 0) : result === "weekSuccess" ? 128 : result === "weekFail" ? 256 : 0;
    return tableLight === undefined ? word | status : (word << 11) | (status << 2);
  });
  const rgb = (hex: string) => {
    const value = parseInt(hex.replace(/^#/, ""), 16) || 0;
    if (tableLight === undefined) return value;
    return [16, 8, 0].reduce((sum, shift) => sum + (Math.round(((value >> shift) & 255) * tableLight) << shift), 0);
  };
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

/** A picture for Metal: one color for each of the 168 lights, row by row. */
export function pictureFrame(frame: ArrayLike<number>) {
  return Array.from({ length: 168 }, (_, light) => (frame[light * 3] << 16) | (frame[light * 3 + 1] << 8) | frame[light * 3 + 2]);
}
