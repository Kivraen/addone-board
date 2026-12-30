// What stays on the board after the animation: a piece from the collection, the clock or a number.
// The same as firmware/src/board_art.cpp (tests/board-art.test.mjs compares them). Change both together.

import { COLS, LIGHTS, ONE, blend, dice, div, high, low, newFrame, part, put, size, wave, type Frame, type Rgb } from "./draw";

const HEAD_BYTES = 53;
const PICTURE_BYTES = LIGHTS / 2;
const MAX_PICTURES = 32;
const FIRST_REST_MS = 2000;
const FADES = 1;
const STARS = 64;
const STORY = 128;
const DAY_MINUTES = 1440;
/** A story's whole way, from its first picture to its last. */
export const WHOLE = 16_384;

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** base64url without padding, as the board reads it. Null when it is anything else. */
export function decodePiece(data: string): Uint8Array | null {
  const bytes = new Uint8Array(Math.floor((data.length * 3) / 4));
  let held = 0;
  let bits = 0;
  let at = 0;
  for (const letter of data) {
    const value = LETTERS.indexOf(letter);
    if (value < 0) return null;
    held = ((held << 6) | value) & 0xffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[at] = (held >> bits) & 255;
      at += 1;
    }
  }
  return isPiece(bytes) ? bytes : null;
}

function isPiece(piece: Uint8Array) {
  if (piece.length < HEAD_BYTES || piece[0] !== 1 || piece[1] === 0 || piece[1] > MAX_PICTURES) return false;
  const ms = piece[2] | (piece[3] << 8);
  return piece.length === HEAD_BYTES + piece[1] * PICTURE_BYTES && ms >= 40 && ms <= 2000 && !(piece[5] | piece[6] | piece[7]);
}

/** A story: its pictures take hours, up to the start of the next day. */
export const isStory = (piece: Uint8Array) => piece[4] >= STORY;
/** A story that goes by the clock, such as the sun's way, and not from the check-in. */
export const followsClock = (piece: Uint8Array) => isStory(piece) && (piece[2] | (piece[3] << 8)) < DAY_MINUTES;

/**
 * How far a story is, 0 to WHOLE. `minute` is the time on the board's wall, `left` the minutes until its
 * next day.
 */
export function storyShare(piece: Uint8Array, elapsedMs: number, minute: number, left: number): number {
  const from = piece[2] | (piece[3] << 8);
  if (from < DAY_MINUTES) {
    if (left < DAY_MINUTES - minute) return WHOLE; // past midnight on a board that starts its day later
    return minute < from ? 0 : div((minute - from) * WHOLE, DAY_MINUTES - from);
  }
  const seconds = low(86_400, div(Math.floor(elapsedMs), 1000));
  return div(seconds * WHOLE, seconds + left * 60 + 1);
}

/** `share` is for a story only (storyShare). */
export function drawPiece(piece: Uint8Array, elapsedMs: number, share = 0): Frame {
  const out = newFrame();
  const elapsed = Math.floor(elapsedMs);
  const ms = piece[2] | (piece[3] << 8);
  // It rests on its first picture, then moves once through all of them. The first rest is short.
  const rest = ((piece[4] >> 1) & 31) * 2000;
  const at = (elapsed + high(0, rest - FIRST_REST_MS)) % (rest + ms * piece[1]);
  const moving = high(0, at - rest);
  let picture = div(moving, ms);
  let p = piece[4] & FADES ? div((moving % ms) * ONE, ms) : 0;
  if (isStory(piece)) {
    // Each picture stands for half of its time, then fades to the next.
    const way = share * (piece[1] - 1);
    picture = way >> 14;
    p = high(0, ((way & 16_383) >> 3) - ONE);
  }
  const now = HEAD_BYTES + picture * PICTURE_BYTES;
  const next = HEAD_BYTES + ((picture + 1) % piece[1]) * PICTURE_BYTES;
  const star = [0, 0, 0];
  for (let i = 0; i < LIGHTS; i += 1) {
    const shift = i & 1 ? 0 : 4;
    const a = (piece[now + (i >> 1)] >> shift) & 15;
    const b = (piece[next + (i >> 1)] >> shift) & 15;
    let from: Rgb = piece.subarray(5 + a * 3, 8 + a * 3);
    let to: Rgb = piece.subarray(5 + b * 3, 8 + b * 3);
    if (piece[4] & STARS && (a === 15 || b === 15)) {
      // The last color is a star: each one glows and dims in its own time, 16 to 32 seconds.
      const level = 160 + ((wave(dice(i) * 4 + div(elapsed, 16 + (dice(i + LIGHTS) >> 4))) * 96) >> 8);
      for (let k = 0; k < 3; k += 1) star[k] = (piece[50 + k] * level) >> 8;
      if (a === 15) from = star;
      if (b === 15) to = star;
    }
    out.set(blend(from, to, p), i * 3);
  }
  return out;
}

// Three lights wide, five high; 15 bits, the first light is the highest.
const DIGITS = [0x7b6f, 0x2c97, 0x73e7, 0x72cf, 0x5bc9, 0x79cf, 0x79ef, 0x7292, 0x7bef, 0x7bcf];
const digitLit = (digit: number, row: number, col: number) => (DIGITS[digit] >> (14 - row * 3 - col)) & 1;

/** In the color of a lit day, and in the middle with one digit for the hour, too. */
export function drawClock(hour: number, minute: number, color: Rgb): Frame {
  const out = newFrame();
  const left = hour < 10 ? 0 : 2;
  [div(hour, 10), hour % 10, div(minute, 10), minute % 10].forEach((digit, i) => {
    if (i === 0 && digit === 0) return;
    for (let k = 0; k < 15; k += 1) {
      if (digitLit(digit, div(k, 3), k % 3)) put(out, 1 + div(k, 3), left + i * 4 + (i > 1 ? 2 : 0) + (k % 3), color, 256);
    }
  });
  put(out, 2, left + 8, color, 96);
  put(out, 4, left + 8, color, 96);
  return out;
}

/** In the color of a lit day; a soft shade crosses now and then. */
export function drawNumber(value: number, ms: number, color: Rgb): Frame {
  const out = newFrame();
  let number = low(999, high(0, Math.floor(value)));
  const count = number > 99 ? 3 : number > 9 ? 2 : 1;
  const left = div(COLS + 1 - count * 7, 2);
  const shine = div(Math.floor(ms), 160) % 250;
  for (let i = count - 1; i >= 0; i -= 1) {
    for (let row = 0; row < 7; row += 1) {
      for (let col = 0; col < 6; col += 1) {
        // Twice as wide, and the second and fourth line twice as high.
        if (!digitLit(number % 10, div(row * 5 + 3, 7), col >> 1)) continue;
        const x = left + i * 7 + col;
        put(out, row, x, color, 256 - high(0, 144 - size(shine - x - row) * 58));
      }
    }
    number = div(number, 10);
  }
  return out;
}

/** From one picture to another, light by light; p runs from 0 to 1024. A light that is the same in both stays as it is. */
export function dissolve(from: Frame, to: Frame, p: number): Frame {
  const out = newFrame();
  for (let i = 0; i < LIGHTS; i += 1) {
    const at = i * 3;
    if (from[at] === to[at] && from[at + 1] === to[at + 1] && from[at + 2] === to[at + 2]) {
      out.set(to.subarray(at, at + 3), at);
      continue;
    }
    const wait = div(dice(i) * 12, 5);
    const q = part(p, wait, wait + 410);
    const source = q < 512 ? from : to;
    put(out, div(i, COLS), i % COLS, source.subarray(i * 3, i * 3 + 3), q < 512 ? 256 - div(q, 2) : div(q - 512, 2));
  }
  return out;
}
