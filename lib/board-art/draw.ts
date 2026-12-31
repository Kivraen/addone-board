// The drawing tools of firmware/src/board_draw.cpp, in the same whole numbers, so that the app shows
// what the board shows to the last light (tests/board-art.test.mjs compares them). Change both together.
// Time and shares run from 0 to 1024, a full turn is 1024, brightness runs from 0 to 256.

/** 168 lights, row by row, each red, green, blue. */
export type Frame = Uint8Array;
export type Rgb = ArrayLike<number>;

export const ROWS = 8;
export const COLS = 21;
export const LIGHTS = ROWS * COLS;
export const FRAME_BYTES = LIGHTS * 3;
export const ONE = 1024;

export const WHITE = [255, 255, 255];
export const GREEN = [77, 255, 0];
export const RED = [255, 45, 0];

export const low = Math.min;
export const high = Math.max;
export const size = Math.abs;
/** Whole-number division, as the board does it. */
export const div = (a: number, b: number) => Math.trunc(a / b);

export const newFrame = (): Frame => new Uint8Array(FRAME_BYTES);
export const offset = (row: number, col: number) => (row * COLS + col) * 3;
export const colorAt = (frame: Frame, row: number, col: number): Rgb => frame.subarray(offset(row, col), offset(row, col) + 3);
export const isLit = (color: Rgb) => color[0] + color[1] + color[2] > 24;

/** How far t is between a and b. */
export const part = (t: number, a: number, b: number) => high(0, low(ONE, div((t - a) * ONE, b - a)));
export const ease = (p: number) => (((p * p) >> 10) * (3 * ONE - 2 * p)) >> 10;

/** Close to a sine, from -256 to 256. */
export function wave(angle: number) {
  const half = angle & 511;
  const value = (half * (512 - half)) >> 8;
  return angle & 512 ? -value : value;
}

/** Always the same "random" number for n, 0 to 255. */
export function dice(n: number) {
  let x = Math.imul(n + 1, 0x9e3779b1) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 0x85ebca6b) >>> 0;
  return x >>> 24;
}

export function root(value: number) {
  let result = 0;
  for (let bit = 256; bit > 0; bit >>= 1) {
    if ((result + bit) * (result + bit) <= value) result += bit;
  }
  return result;
}

/** Adds a light; where two meet, the brighter one shows. Outside the board it does nothing. */
export function put(frame: Frame, row: number, col: number, color: Rgb, level: number) {
  if (row < 0 || row >= ROWS || col < 0 || col >= COLS) return;
  const at = offset(row, col);
  for (let k = 0; k < 3; k += 1) frame[at + k] = high(frame[at + k], (color[k] * level) >> 8);
}

/** A color between two. */
export function blend(x: Rgb, y: Rgb, p: number): Rgb {
  return [x[0] + (((y[0] - x[0]) * p) >> 10), x[1] + (((y[1] - x[1]) * p) >> 10), x[2] + (((y[2] - x[2]) * p) >> 10)];
}

// Three lights wide, five high; 15 bits, the first light is the highest.
const DIGITS = [0x7b6f, 0x2c97, 0x73e7, 0x72cf, 0x5bc9, 0x79cf, 0x79ef, 0x7292, 0x7bef, 0x7bcf];
export const digitLit = (digit: number, row: number, col: number) => (DIGITS[digit] >> (14 - row * 3 - col)) & 1;

/** A number as large as fits, seven lights high: up to three digits six wide, four of them four, five of them three. */
export function digits(value: number) {
  const number = low(99_999, high(0, Math.floor(value)));
  const list = [...String(number)].map(Number);
  const wide = list.length < 4 ? 6 : list.length === 4 ? 4 : 3;
  return { left: div(COLS + 1 - list.length * (wide + 1), 2), list, wide };
}
/** Whether a digit of that width has a light here; a row of the drawing is one or two lights high, a column too. */
export const digitAt = (digit: number, wide: number, row: number, col: number) => digitLit(digit, div(row * 5 + 3, 7), wide === 6 ? col >> 1 : wide === 4 ? (col + 1) >> 1 : col);
