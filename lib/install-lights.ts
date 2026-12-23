import { STARTUP_MARK_PIXELS } from "./startup-mark";

/**
 * The lights while AddOne is being installed, as the board counts: a day falls into its week,
 * seven days become one green light, and at the end the green lights gather into the AddOne mark.
 *
 * The same progress always gives the same frame, so it holds still when the install does. Whole
 * numbers and whole rows only: the firmware can copy it line by line. At most 28 of the 168
 * lights are on, and most of them are dim green.
 */
export interface InstallLight {
  col: number;
  color: "green" | "white";
  /** 1 to 255. */
  level: number;
  row: number;
}

const COLUMNS = 21;
const BOTTOM = 7;
const DAYS = 7;
const FULL = 255;
const TRAIL = 100;
const WEEK = 115;
/** Progress runs from 0 to 10000. The weeks fill up until here, then they gather. */
const WEEKS_END = 9400;
/** Of a step's 256 parts, how many the movement takes. The rest it stands still. */
const MOVE = 208;
/** Of the gathering's 600 parts, how many bring the lights to the middle. */
const CLOSE = 400;

const div = (value: number, by: number) => Math.floor(value / by);

export function installLights(progress: number): InstallLight[] {
  const p = Math.min(10000, Math.max(0, Math.round(progress * 10000)));
  return p < WEEKS_END ? fillWeeks(p) : gather(p - WEEKS_END);
}

function fillWeeks(p: number): InstallLight[] {
  const at = p * COLUMNS * (DAYS + 1);
  const step = div(at, WEEKS_END);
  const part = div((at % WEEKS_END) * 256, WEEKS_END);
  const moved = Math.min(MOVE, part);
  const col = div(step, DAYS + 1);
  const day = step % (DAYS + 1);
  const lights: InstallLight[] = [];
  const white = (row: number, level = FULL) => lights.push({ col, color: "white", level, row });

  // While a week closes, a bright light runs back over the weeks before it.
  const wave = day === DAYS ? col - div(moved * (col + 1), MOVE) : -1;
  for (let week = 0; week < col; week += 1) lights.push({ col: week, color: "green", level: week === wave ? FULL : WEEK, row: BOTTOM });

  if (day === DAYS) {
    for (let row = div(moved * DAYS, MOVE); row < DAYS; row += 1) white(row);
    lights.push({ col, color: "green", level: FULL, row: BOTTOM });
    return lights;
  }
  for (let row = DAYS - day; row < DAYS; row += 1) white(row);
  // It falls faster and faster, onto the days below it.
  const land = DAYS - 1 - day;
  const row = Math.min(land, div(moved * moved * (land + 1), MOVE * MOVE));
  white(row);
  if (row > 0 && row < land) white(row - 1, TRAIL);
  return lights;
}

function gather(g: number): InstallLight[] {
  const [first, last] = [STARTUP_MARK_PIXELS[0][1], STARTUP_MARK_PIXELS[3][1]];
  if (g < CLOSE) {
    const from = Math.min(first, div(g * (first + 1), CLOSE));
    const to = Math.max(last, COLUMNS - 1 - div(g * (COLUMNS - last), CLOSE));
    return Array.from({ length: to - from + 1 }, (_, index) => {
      const col = from + index;
      return { col, color: "green" as const, level: g > 0 && (col === from || col === to) ? FULL : WEEK, row: BOTTOM };
    });
  }
  const up = div((g - CLOSE) * 5, 10000 - WEEKS_END - CLOSE);
  return STARTUP_MARK_PIXELS.map(([row, col]) => ({ col, color: up === 5 ? "white" : "green", level: FULL, row: Math.max(row, BOTTOM - up) }));
}
