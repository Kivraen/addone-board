// What the board plays at the moment today is done: firmware/src/checkin_animation.cpp, line by line,
// for the pictures in the app. tests/board-art.test.mjs compares the two. Change both together.

import { COLS, FRAME_BYTES, LIGHTS, ONE, RED, ROWS, WHITE, blend, colorAt, dice, div, ease, high, isLit, low, newFrame, offset, part, put, root, size, wave, type Frame, type Rgb } from "./draw";

/** The bigger the moment, the bigger the show. */
export type AnimationLevel = "day" | "goal" | "extra";

export interface CheckinAnimation {
  name: string;
  level: AnimationLevel;
  ms: number;
}

/** The place in this list is the number the board knows it by: add at the end, never move one. */
export const CHECKIN_ANIMATIONS: readonly CheckinAnimation[] = [
  { name: "Pulse", level: "day", ms: 1900 },
  { name: "Spotlight", level: "day", ms: 2800 },
  { name: "Supernova", level: "day", ms: 3000 },
  { name: "Ripple", level: "day", ms: 2600 },
  { name: "Bullseye", level: "day", ms: 3200 },
  { name: "Fireworks", level: "goal", ms: 4600 },
  { name: "Medal", level: "goal", ms: 4600 },
  { name: "Champion", level: "goal", ms: 5200 },
  { name: "Champagne", level: "goal", ms: 5000 },
  { name: "Redline", level: "extra", ms: 3600 },
  { name: "On fire", level: "extra", ms: 4000 },
  { name: "Rocket", level: "extra", ms: 4600 },
  { name: "Crown", level: "extra", ms: 4600 },
];

/** A board's own colors: a lit day, and the light of a week that met its goal. */
export interface AnimationColors {
  day: Rgb;
  goal: Rgb;
}

const FLAME: Rgb[] = [[190, 0, 0], [255, 50, 0], [255, 120, 0], [255, 180, 20], [255, 230, 120]];
const RED_ZONE = [255, 20, 0];
const WINDOW = [0, 150, 255];
const SMOKE = [150, 150, 170];

/** One of this level's animations; another day, another one. */
export function surpriseAnimation(level: AnimationLevel, day: number) {
  const ids = CHECKIN_ANIMATIONS.flatMap((animation, id) => (animation.level === level ? [id] : []));
  return ids[(day >>> 0) % ids.length];
}

// The animation being drawn.
let a: Frame;
let b: Frame;
let out: Frame;
// The board's own colors: a lit day, dark, in the middle and as it is, and the light of a week's goal.
let shades: readonly [Rgb, Rgb, Rgb];
let goal: Rgb;
let t = 0;
let homeRow = 0;
let homeCol = 0;

const hot = () => shades[2];

/** The day's shades, from bright to dark and back; h is a share of a turn. */
function hue(h: number): Rgb {
  const k = size((h & 1023) * 2 - ONE) * 2;
  const half = k < ONE ? 0 : 1;
  return blend(shades[half], shades[half + 1], k - half * ONE);
}

/** Halfway to white, for what is hottest. */
const glow = (color: Rgb) => blend(color, WHITE, 512);

function add(row: number, col: number, color: Rgb, level: number) {
  if (level >= 1) put(out, row, col, color, low(256, Math.trunc(level)));
}

/** Covers what is there. */
function cover(row: number, col: number, color: Rgb, level: number) {
  if (row < 0 || row >= ROWS || col < 0 || col >= COLS) return;
  out.fill(0, offset(row, col), offset(row, col) + 3);
  add(row, col, color, level);
}

/** From today's light, in 16ths of a light. */
function far(row: number, col: number) {
  const dx = col - homeCol;
  const dy = row - homeRow;
  return root(dx * dx * 256 + dy * dy * 339);
}

/** The picture so far makes room for the next one; wait is when this light changes, up to 512. */
function leave(row: number, col: number, end: number, wait: number) {
  const q = part(end, wait, wait + 512);
  const at = offset(row, col);
  if (q < 410) {
    for (let k = 0; k < 3; k += 1) out[at + k] = div(out[at + k] * (410 - q), 410);
  } else {
    out.fill(0, at, at + 3);
    add(row, col, colorAt(b, row, col), ((q - 410) * 256) / 614);
  }
}

/** Sparks from one place; age runs from 0 to 1024. */
function burst(row: number, col: number, age: number, own: Rgb, turn: number) {
  const left = ONE - age;
  const open = ONE - ((left * left) >> 10);
  for (let k = 0; k < 16; k += 1) {
    const radius = (open * (k & 1 ? 13 : 8)) >> 1;
    const y = row * ONE + ((((wave(k * 64 + turn) * radius) >> 8) * 13) >> 4) + ((13 * ((age * age) >> 10)) >> 2);
    const x = col * ONE + ((wave(k * 64 + turn + 256) * radius) >> 8);
    add((y + 512) >> 10, (x + 512) >> 10, k & 1 ? own : blend(glow(own), own, low(ONE, age * 2)), (left * 295) >> 10);
  }
}

type CellDraw = (row: number, col: number, mine: Rgb, next: Rgb) => void;

function drawPulse(row: number, col: number, mine: Rgb, next: Rgb) {
  const x = ((ease(part(t, 51, 922)) * 400) >> 10) - 16 - far(row, col);
  const k = t < 942 ? high(0, 256 - size(x) * 11) : 0;
  add(row, col, x > 0 ? next : mine, 256 - ((k * 154) >> 8));
  add(row, col, hot(), (k * (ONE - part(t, 563, 942))) >> 10);
}

function drawSpotlight(row: number, col: number, mine: Rgb, next: Rgb) {
  const d = far(row, col);
  const dark = (part(t, 0, 205) * (ONE - ease(part(t, 676, ONE)))) >> 10;
  if (d === 0) {
    add(row, col, dark > 102 ? hot() : next, 256);
    return;
  }
  const beat = (256 - wave(part(t, 205, 676) * 2 + 256)) >> 1;
  add(row, col, t < 614 ? mine : next, 256 - ((dark * 241) >> 10));
  add(row, col, hot(), (((dark * beat) >> 10) * high(0, 154 - d * 3)) >> 8);
}

function drawBlast(row: number, col: number, _mine: Rgb, next: Rgb) {
  const blast = part(t, 461, 942);
  if (blast === 0) return;
  const d = far(row, col);
  const left = ONE - blast;
  const edge = (((ONE - ((left * left) >> 10)) * 416) >> 10) - 16;
  if (d < edge) add(row, col, next, ((edge - d) * 16) / 7);
  add(row, col, d < 96 ? glow(hot()) : hue(143 - d), high(0, 294 - div(size(d - edge) * 256, 27)));
}

function drawRipple(row: number, col: number, mine: Rgb, next: Rgb) {
  const d = far(row, col);
  const x = div(part(t, 20, 635) * 27, 64) - 16 - d;
  const y = div(part(t, 348, ONE) * 27, 64) - 16 - d;
  const color = hue((d * 171) >> 6);
  if (y > 0) {
    add(row, col, blend(glow(hot()), next, low(ONE, y * 21)), 256);
  } else if (x > 0 && isLit(mine)) {
    add(row, col, blend(glow(hot()), color, low(ONE, x * 32)), 256);
  } else {
    add(row, col, mine, 256);
  }
  add(row, col, color, 256 - size(x - 10) * 8);
  if (t < 993) add(row, col, color, 256 - size(y - 6) * 11);
}

/** For the shows that need a dark stage. */
function drawDark(row: number, col: number, mine: Rgb) {
  add(row, col, mine, 256 - (part(t, 0, 80) >> 2));
}

const sameColor = (x: Rgb, y: Rgb) => x[0] === y[0] && x[1] === y[1] && x[2] === y[2];
function drawFireworksSky(row: number, col: number, mine: Rgb, next: Rgb) {
  const start = 635 + 12 * col;
  const q = part(t, start, start + 164);
  if (q > 0) {
    add(row, col, next, q >> 2);
  } else if (row === 7 && sameColor(mine, colorAt(a, 7, homeCol))) {
    // The weeks that met the goal, as this one just did.
    add(row, col, mine, 128 + (wave(t * 6 + col * 163) >> 1));
  } else {
    add(row, col, mine, 256 - ((part(t, 0, 102) * 246) >> 10));
  }
}

function drawRedline(row: number, col: number, mine: Rgb) {
  const steps = 2 + div(col * 5, 18);
  const up = 7 - row;
  if (up >= steps) {
    add(row, col, mine, 256 - (part(t, 0, 82) >> 2));
  } else {
    const rev =
      t < 246
        ? (ease(part(t, 41, 246)) * 614) >> 10
        : t < 328
          ? 614 - (part(t, 246, 328) >> 2)
          : t < 573
            ? 358 + ((ease(part(t, 328, 573)) * 666) >> 10)
            : ONE - ((t >> 4) & 1) * 72;
    const on = col * ONE < rev * 21;
    add(row, col, col > 15 ? RED_ZONE : hot(), on ? 256 : up === steps - 1 ? 77 : 13);
  }
  if (t > 799) leave(row, col, part(t, 799, ONE), (20 - col) * 25);
}

function drawOnFire(row: number, col: number, mine: Rgb, next: Rgb) {
  // Heights in 256ths of a light.
  const lick = (wave(t * 5 + col * 277) * 333 + wave(t * 8 + col * 130) * 230) >> 8;
  const top = div(part(t, 0, 430) * 23, 8) + lick - 384;
  const cool = part(t, 614, ONE) * 3 + lick - 640;
  const k = (7 - row) * 256;
  if (k < cool) {
    add(row, col, k > cool - 358 ? FLAME[1] : next, 256);
  } else if (k > top) {
    add(row, col, mine, 256);
  } else if (t < 563 && isLit(mine)) {
    add(row, col, FLAME[4], 220);
  } else {
    const heat = div(top - k, 7) + div(wave(t * 10 + col * 342 + row * 163), 6);
    add(row, col, FLAME[heat < 51 ? 0 : heat < 159 ? 1 : heat < 250 ? 2 : 3], 190);
  }
}

function drawLiftoffSky(row: number, col: number, mine: Rgb, next: Rgb) {
  const start = 737 + row * 15;
  const seen = part(t, start, start + 143);
  if (seen > 0) add(row, col, next, seen >> 2);
  else add(row, col, mine, 256 - (part(t, 0, 123) >> 2));
}

function drawSupernova() {
  const pull = part(t, 0, 430);
  // Every day falls into today, on a bend.
  for (let i = 0; t < 461 && i < LIGHTS; i += 1) {
    const row = div(i, COLS);
    const col = i % COLS;
    const color = colorAt(a, row, col);
    if (!isLit(color)) continue;
    const d = low(336, far(row, col));
    const p = ease(part(pull, 51 + div(d * 307, 336), 635 + div(d * 389, 336)));
    if (p === ONE) continue;
    const angle = (p * 391) >> 10;
    const sine = wave(angle);
    const cosine = wave(angle + 256);
    const dx = col - homeCol;
    const dy = row - homeRow;
    const y = homeRow * ONE + (((dx * sine + dy * cosine) * (ONE - p)) >> 8);
    const x = homeCol * ONE + (((dx * cosine - dy * sine) * (ONE - p)) >> 8);
    add((y + 512) >> 10, (x + 512) >> 10, blend(color, hot(), p), 256);
  }
  const core = 256 - div(size(t - 420) * 256, 133);
  for (let i = 0; core > 0 && i < LIGHTS; i += 1) {
    const d = far(div(i, COLS), i % COLS);
    if (d < 80) add(div(i, COLS), i % COLS, d < 32 ? glow(hot()) : hot(), (core * (320 - div(d * 16, 5))) >> 8);
  }
}

const SHOTS = [[2, 2, 5], [15, 2, 16], [8, 3, 28], [18, 3, 42], [5, 2, 51], [11, 2, 61]];
function drawFireworks() {
  SHOTS.forEach(([col, row, wait], n) => {
    const start = wait * 8;
    const color = n & 1 ? goal : hot();
    const rise = part(t, start, start + 113);
    if (rise > 0 && rise < ONE) {
      const left = ONE - rise;
      const y = 7 - (((7 - row) * (ONE - ((left * left) >> 10)) + 512) >> 10);
      cover(y, col, glow(color), 256);
      add(y + 1, col, color, 256);
      add(y + 2, col, color, 77);
    }
    const age = div((t - start - 113) * ONE, 307);
    if (age >= 0 && age <= ONE) burst(row, col, age, color, n * 163);
  });
}

function drawLiftoff() {
  const go = part(t, 307, 881);
  const smoke = part(t, 123, 635);
  for (let k = 0; smoke > 0 && smoke < ONE && k < 26; k += 1) {
    const away = (dice(k) * 11 * smoke) >> 18;
    add(7 - ((dice(k + 40) * 5 * smoke) >> 19), 10 + (k & 1 ? away : -away), k % 3 ? SMOKE : FLAME[2], 256 - div(smoke, 5));
  }
  if (t >= 819) return;
  for (let k = 0; go > 256 && k < 14; k += 1) add(((dice(k) * 4 + t * 5) & 1023) >> 7, (dice(k + 9) * 21) >> 8, WHITE, 115);

  const row = high(2 - ((34 * ((go * go) >> 10)) >> 10), go > 0 && go < 635 ? 0 : -20);
  const col = 8 + (t > 123 && t < 430 ? (t >> 4) & 1 : 0);
  stamp(ROCKET, 5, row, col, [RED, WHITE, WINDOW], -9);
  for (let y = 0; t > 123 && y < 4; y += 1) {
    for (let x = 1; x < 4; x += 1) {
      if (dice(y * 5 + x + div(t, 26) * 23) > y * 56) cover(row + 5 + y, col + x, FLAME[y === 0 ? 4 : y === 1 ? 3 : 1], 256);
    }
  }
}

// Pictures of up to 16 lights a row, two bits a light from the left: 0 nothing, else one of three colors.
const MEDAL = [0x5005, 0x5415, 0x1554, 0x550, 0x2aa8, 0xabea, 0xabea, 0x2aa8];
const CUP = [0x6aaaa9, 0x4aaaa1, 0x4aeaa1, 0x1aeaa4, 0xaaaa0, 0xff00, 0x3c00, 0x3ffc0];
const CROWN = [0x300c03, 0x100401, 0x141505, 0x155555, 0x155555, 0x2aaaaa];
const ROCKET = [0x10, 0xa8, 0xb8, 0xa8, 0x1a9];
const BOTTLE = [0x28, 0x28, 0x14, 0x55, 0x7d, 0x7d, 0x55];
const GOLD_DARK = [200, 90, 0];
const GOLD = [255, 170, 0];
const GOLD_LIGHT = [255, 230, 130];
const RIBBON = [220, 20, 20];
const BOTTLE_GREEN = [0, 110, 20];

/** width is the number of lights a row; shine is the slanted line that glints, -9 for none. */
function stamp(rows: number[], width: number, top: number, left: number, colors: readonly Rgb[], shine: number) {
  rows.forEach((bits, y) => {
    for (let x = 0; x < width; x += 1) {
      const k = (bits >> (2 * (width - 1 - x))) & 3;
      if (k > 0) cover(top + y, left + x, size(x + y - shine) < 2 ? WHITE : colors[k - 1], 256);
    }
  });
}

/** Down from above, with one small hop at the end. */
function landing() {
  const fall = part(t, 40, 300);
  const hop = part(t, 300, 420);
  return -8 + ((fall * fall) >> 17) - ((hop * (ONE - hop)) >> 17);
}

/** A glint that crosses twice. */
const glint = () => (t < 380 ? -9 : div((t - 380) * 90, ONE) % 32);

/** Bits of paper on their way down. */
function confetti(from: number) {
  for (let k = 0; k < 26; k += 1) {
    const y = div((t - from) * (18 + (k & 7)), 340) - (dice(k) >> 4);
    if (t > from && y >= 0) add(y, (dice(k + 50) * COLS) >> 8, k & 1 ? goal : hot(), 230);
  }
}

/** The days come back from the middle out. */
function comeBack() {
  for (let i = 0; t > 840 && i < LIGHTS; i += 1) leave(div(i, COLS), i % COLS, part(t, 840, ONE), size((i % COLS) - 10) * 40);
}

function drawBullseye() {
  const hit = part(t, 330, 560);
  const shake = hit > 0 && hit < ONE ? ((hit >> 7) & 1) : 0;
  for (let row = 0; row < ROWS; row += 1) {
    for (let col = 9; col < COLS; col += 1) {
      const dx = (col - 15 - shake) * 32;
      const dy = (2 * row - 7) * 16;
      const d = root(dx * dx + dy * dy);
      if (d < 136) cover(row, col, d < 32 ? GOLD : ((d - 32) >> 5) & 1 ? WHITE : RED, 200);
      if (hit > 0) add(row, col, hot(), ((256 - size(d - (hit >> 2)) * 6) * (ONE - hit)) >> 10);
    }
  }
  if (t < 60) return;
  const tip = -1 + ((part(t, 60, 330) * 16) >> 10) + shake;
  for (let k = 0; k < 9; k += 1) cover(3, tip - k, k === 0 ? SMOKE : k < 7 ? GOLD_DARK : hot(), 256);
  for (let k = 7; k < 10; k += 1) {
    cover(2, tip - k, hot(), 256);
    cover(4, tip - k, hot(), 256);
  }
  if (hit > 0) burst(3, 15, part(t, 330, 700), hot(), 40);
}

function drawMedal() {
  if (t > 330) burst(3, 3, part(t, 330, 600), hot(), 0);
  if (t > 480) burst(3, 17, part(t, 480, 750), goal, 100);
  stamp(MEDAL, 8, landing(), 6, [RIBBON, GOLD, GOLD_DARK], glint());
}

function drawChampion() {
  confetti(300);
  stamp(CUP, 12, 8 - ((ease(part(t, 40, 300)) * 8) >> 10), 4, [GOLD_DARK, GOLD, GOLD_LIGHT], glint());
}

function drawChampagne() {
  const wobble = t > 80 && t < 300 ? ((t >> 4) & 1) : 0;
  const pop = t - 300;
  stamp(BOTTLE, 4, 1, 8 + wobble, [BOTTLE_GREEN, GOLD, GOLD_LIGHT], -9);
  if (pop < 0) {
    cover(0, 9 + wobble, GOLD_DARK, 256);
    cover(0, 10 + wobble, GOLD_DARK, 256);
    return;
  }
  cover(-div(pop, 12), 10 + div(pop, 20), GOLD_DARK, 256);
  // Foam: up, over and down again on both sides.
  for (let k = 0; k < 90; k += 1) {
    const age = pop - k * 5;
    if (age < 0 || age > 220) continue;
    const y = div(age * age, 2600) - div(age * (dice(k) + 80), 6000);
    const x = 9 + (k & 1) + div((dice(k + 60) - 128) * age, 2300);
    add(y, x, k % 3 ? WHITE : GOLD, 256 - div(age, 2));
  }
}

function drawCrown() {
  if (t > 420) burst(4, 10, part(t, 420, 800), hot(), 0);
  stamp(CROWN, 11, 1 + landing(), 5, [GOLD, GOLD_DARK, RED], glint());
  for (let k = 0; k < 3; k += 1) {
    if (t > 420 + k * 70) cover(5, 7 + k * 3, k === 1 ? WHITE : WINDOW, 256);
  }
}

/** A show on a dark stage, and the days back from the middle out. */
const show = (over: () => void) => ({
  cells: drawDark,
  over: () => {
    over();
    comeBack();
  },
});
/** Per animation: every light by itself, then what moves over them. */
const DRAW: { cells?: CellDraw; over?: () => void }[] = [
  { cells: drawPulse },
  { cells: drawSpotlight },
  { cells: drawBlast, over: drawSupernova },
  { cells: drawRipple },
  show(drawBullseye),
  { cells: drawFireworksSky, over: drawFireworks },
  show(drawMedal),
  show(drawChampion),
  show(drawChampagne),
  { cells: drawRedline },
  { cells: drawOnFire },
  { cells: drawLiftoffSky, over: drawLiftoff },
  show(drawCrown),
];

const shade = (color: Rgb, level: number): Rgb => [(color[0] * level) >> 8, (color[1] * level) >> 8, (color[2] * level) >> 8];

/**
 * `from` is the board with today's light, `to` what shows afterwards; `today` is today's light. What
 * plays with the board's lights has the board's own colors; a rocket, a cup or fire has its own.
 */
export function drawCheckinAnimation(id: number, colors: AnimationColors, today: { row: number; col: number }, from: Frame, to: Frame, elapsedMs: number): Frame {
  const animation = CHECKIN_ANIMATIONS[id];
  out = newFrame();
  if (!animation || elapsedMs >= animation.ms) {
    out.set(to.subarray(0, FRAME_BYTES));
    return out;
  }
  t = div(Math.floor(elapsedMs) * ONE, animation.ms);
  shades = [shade(colors.day, 72), shade(colors.day, 164), colors.day];
  // A board can have its week's light off, or no weeks at all.
  goal = isLit(colors.goal) ? colors.goal : colors.day;
  a = from;
  b = to;
  homeRow = today.row;
  homeCol = today.col;
  const { cells, over } = DRAW[id];
  if (cells) {
    for (let row = 0; row < ROWS; row += 1) {
      for (let col = 0; col < COLS; col += 1) cells(row, col, colorAt(a, row, col), colorAt(b, row, col));
    }
  }
  over?.();
  return out;
}
