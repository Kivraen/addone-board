// Somebody's own picture for the board: 168 lights, each one of 16 colors. It goes to the board as a
// piece with one picture (firmware/src/board_art.h).

import { decodePiece } from "./pictures";

export interface Drawing {
  id: string;
  name: string;
  /** Row by row, one hex digit a light: its place in DRAWING_COLORS. */
  lights: string;
  /** Its own 16 colors, if somebody adjusted any. */
  colors?: readonly string[];
  /** Read back from a board, not drawn or changed in this app. */
  fromBoard?: true;
}

/** The first one is a light that is off. All are strong: at a board's usual brightness fine shades look the same. */
export const DRAWING_COLORS = [
  "#000000", "#FFFFFF", "#5A5F6B", "#FFD200", "#FF8C00", "#FF3C00", "#E60000", "#FF2D78",
  "#B428FF", "#5000C8", "#0A3CFF", "#00A0FF", "#00E0C8", "#00C83C", "#0A5014", "#8C4600",
] as const;
export const DRAWING_COLOR_NAMES = [
  "Off", "White", "Gray", "Yellow", "Orange", "Red orange", "Red", "Pink",
  "Purple", "Violet", "Blue", "Light blue", "Turquoise", "Green", "Dark green", "Brown",
] as const;

/** Changes one color for every light drawn in it. The first one always stays off. */
export function adjustColor(colors: readonly string[], index: number, hex: string): readonly string[] {
  const wanted = hex.toUpperCase();
  if (index === 0 || colors[index] === wanted || !/^#[0-9A-F]{6}$/.test(wanted)) return colors;
  return colors.map((color, at) => (at === index ? wanted : color));
}
export const sameColors = (one: readonly string[], other: readonly string[]) => one.every((color, at) => color === other[at]);

const COLS = 21;
const ROWS = 8;
export const EMPTY_DRAWING = "0".repeat(COLS * ROWS);

export interface Light {
  row: number;
  col: number;
}

/** A new name each time it is saved, so that a board that holds an earlier state gets this one. */
export const newDrawingId = (now: number) => `my-${now.toString(36)}`;
export const isDrawingId = (id: string | null | undefined) => Boolean(id?.startsWith("my-"));

/** A line without gaps, however fast the finger was. */
export function drawLine(lights: string, from: Light, to: Light, color: number): string {
  const next = [...lights];
  const steps = Math.max(Math.abs(to.col - from.col), Math.abs(to.row - from.row), 1);
  for (let step = 0; step <= steps; step += 1) {
    const row = Math.round(from.row + ((to.row - from.row) * step) / steps);
    const col = Math.round(from.col + ((to.col - from.col) * step) / steps);
    next[row * COLS + col] = color.toString(16);
  }
  return next.join("");
}

/** Colors the area a light belongs to, up to where another color starts. */
export function fillFrom(lights: string, start: Light, color: number): string {
  const next = [...lights];
  const wanted = color.toString(16);
  const old = next[start.row * COLS + start.col];
  if (old === wanted) return lights;
  const open = [start];
  for (let light = open.pop(); light; light = open.pop()) {
    const { col, row } = light;
    if (row < 0 || row >= ROWS || col < 0 || col >= COLS || next[row * COLS + col] !== old) continue;
    next[row * COLS + col] = wanted;
    open.push({ col: col + 1, row }, { col: col - 1, row }, { col, row: row + 1 }, { col, row: row - 1 });
  }
  return next.join("");
}

/** The drawing in what a board was sent, for a phone that doesn't have it. Null when it is no drawing. */
export function readDrawing(id: string, name: string, data: string): Drawing | null {
  const piece = decodePiece(data);
  if (!piece || !isDrawingId(id) || piece[1] !== 1) return null;
  const hex = [...piece].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const colors = DRAWING_COLORS.map((_, at) => `#${hex.slice(10 + at * 6, 16 + at * 6).toUpperCase()}`);
  return { ...(sameColors(colors, DRAWING_COLORS) ? {} : { colors }), fromBoard: true, id, lights: hex.slice(106), name };
}

export function nextDrawingName(drawings: readonly Drawing[]) {
  const taken = new Set(drawings.map(({ name }) => name));
  let number = 1;
  while (taken.has(`Drawing ${number}`)) number += 1;
  return `Drawing ${number}`;
}

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** The drawing as the board takes it. */
export function drawingData(lights: string, colors: readonly string[] = DRAWING_COLORS): string {
  const bytes = [1, 1, 0xe8, 0x03, 0]; // one picture, for a second, again and again
  for (const color of colors) bytes.push(...[1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16)));
  for (let i = 0; i < lights.length; i += 2) bytes.push(Number.parseInt(lights.slice(i, i + 2), 16));
  let data = "";
  let held = 0;
  let bits = 0;
  for (const byte of bytes) {
    held = ((held << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      data += LETTERS[(held >> bits) & 63];
    }
  }
  return bits > 0 ? data + LETTERS[(held << (6 - bits)) & 63] : data;
}
