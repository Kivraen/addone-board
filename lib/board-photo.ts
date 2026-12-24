import type { BoardPalette, PixelCellState } from "@/types/addone";

// Where the lights sit in assets/board/board-front.webp, a still of Home's own
// board with every light off. The camera looks slightly down, so the grid is a
// little narrower at the bottom.
export const BOARD_PHOTO_WIDTH = 1066;
export const BOARD_PHOTO_HEIGHT = 464;

const LIGHT = 29;
const TOP = 95;
const ROW_STEP = 41.6;

export function lightCentre(row: number, col: number) {
  const depth = row / 7;
  const left = 111 + 4 * depth;
  const right = 955 - 5 * depth;
  return { x: left + ((right - left) * col) / 20, y: TOP + ROW_STEP * row };
}

function square(x: number, y: number, size: number, radius: number) {
  const half = size / 2;
  const side = size - radius * 2;
  const n = (value: number) => Number(value.toFixed(1));
  return `M${n(x - half + radius)} ${n(y - half)}h${n(side)}a${radius} ${radius} 0 0 1 ${radius} ${radius}v${n(side)}a${radius} ${radius} 0 0 1 -${radius} ${radius}h-${n(side)}a${radius} ${radius} 0 0 1 -${radius} -${radius}v-${n(side)}a${radius} ${radius} 0 0 1 ${radius} -${radius}z`;
}

/** One light: its square and the brighter middle, as in lightGroups. */
export function lightShape(row: number, col: number) {
  const { x, y } = lightCentre(row, col);
  return { body: square(x, y, LIGHT, 5), core: square(x, y, LIGHT - 11, 6) };
}

/** A frame around one column, leaning with the camera like the lights do. */
export function columnFrame(col: number) {
  const top = lightCentre(0, col);
  const bottom = lightCentre(7, col);
  const half = 20.5;
  const out = 24;
  const r = 9;
  const y1 = top.y - out;
  const y2 = bottom.y + out;
  const n = (value: number) => Number(value.toFixed(1));
  return `M${n(top.x - half + r)} ${n(y1)}H${n(top.x + half - r)}Q${n(top.x + half)} ${n(y1)} ${n(top.x + half)} ${n(y1 + r)}L${n(bottom.x + half)} ${n(y2 - r)}Q${n(bottom.x + half)} ${n(y2)} ${n(bottom.x + half - r)} ${n(y2)}H${n(bottom.x - half + r)}Q${n(bottom.x - half)} ${n(y2)} ${n(bottom.x - half)} ${n(y2 - r)}L${n(top.x - half)} ${n(y1 + r)}Q${n(top.x - half)} ${n(y1)} ${n(top.x - half + r)} ${n(y1)}Z`;
}

/** The column under a finger, from how far across the picture it is (0 to 1). */
export function columnAt(share: number) {
  const first = lightCentre(4, 0).x;
  const last = lightCentre(4, 20).x;
  return Math.max(0, Math.min(20, Math.round(((share * BOARD_PHOTO_WIDTH - first) / (last - first)) * 20)));
}

function litColor(state: PixelCellState, palette: BoardPalette) {
  if (state === "done") return palette.dayOn;
  if (state === "weekSuccess") return palette.weekSuccess;
  if (state === "weekFail") return palette.weekFail;
  return null;
}

/** A black light is an unlit one: the "Sky" colours use it for a missed week. */
function isDark(hex: string) {
  const value = parseInt(hex.replace("#", ""), 16);
  return Number.isNaN(value) || Math.max(value >> 16, (value >> 8) & 255, value & 255) < 24;
}

export interface LightGroup {
  color: string;
  /** One path for all lights of this colour, so a board is a handful of shapes and not 168 views. */
  body: string;
  core: string;
  /** Bottom-row columns in this colour, for the reflection on the table. */
  floor: number[];
}

export function lightGroups(cells: PixelCellState[][], palette: BoardPalette): LightGroup[] {
  const groups = new Map<string, LightGroup>();
  cells.forEach((row, rowIndex) =>
    row.forEach((state, col) => {
      const color = litColor(state, palette);
      if (!color || isDark(color)) return;
      const group = groups.get(color) ?? { body: "", color, core: "", floor: [] };
      const shape = lightShape(rowIndex, col);
      group.body += shape.body;
      group.core += shape.core;
      if (rowIndex === 7) group.floor.push(lightCentre(rowIndex, col).x);
      groups.set(color, group);
    }),
  );
  return [...groups.values()];
}
