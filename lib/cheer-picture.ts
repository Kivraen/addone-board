// What a cheer looks like, light by light. The database draws the same for the board (cheer_piece); both are held to
// tests/fixtures/cheers/pieces.json. Pure.

import type { ReceivedCheer } from "./cheers";
import type { PixelCellState } from "@/types/addone";

export type CheerKind = "comet" | "plus" | "sparks";

export const CHEER_PICTURES = 32;
export const CHEER_PICTURE_MS = 85;

const ROWS = 8;
const COLS = 21;

/** The numbers of the colors in a picture. */
export const DARK = 0;
/** 1 to 3: a day, a completed week, a missed one, as they are; 4 to 6: the same, further back. */
const BACK = 3;
/** 7 to 10: the friends' four colors; 11 to 14: their trails. */
const FRIEND = 7;
const TRAIL = 11;
export const WHITE = 15;
/** Of 256: how bright what is further back and a trail are. A board's lights look brighter than a screen's. */
export const ON_BOARD = { back: 64, trail: 110 };
export const ON_SCREEN = { back: 96, trail: 150 };

const clamp = (value: number) => Math.min(1, Math.max(0, value));
const easeOut = (value: number) => 1 - (1 - value) * (1 - value);
const nearest = (value: number) => Math.floor(value + 0.5);
/** Always the same "chance", from 0 to 1. */
const chance = (index: number, salt: number) => (((index * 73 + salt * 151 + 17) * (index * 31 + salt * 97 + 41)) % 1009) / 1009;
const within = (value: number, first: number, last: number) => Math.min(last, Math.max(first, value));

/**
 * The way of one comet: from a light on the edge of the board, on the far side of the day (the whole side, and the top
 * and bottom rows next to it), in one sweep into the day. It always curves, up or down, early or late, a little or a
 * lot; some lean the other way first. But it never turns back, stops or has a corner.
 */
export function flight(seed: number, index: number, row: number, col: number) {
  const roll = (salt: number) => chance(seed * 4 + index, salt);
  const near = Math.min(col, COLS - 1 - col);
  // This much of the top and the bottom row: at least six columns to go, on less the sweep would be a corner.
  const along = Math.min(9, COLS - 6 - near);
  const places = 2 * along + ROWS - 2;
  // Seven places on for the next one: none twice, and neighbors come from different edges.
  const place = (Math.floor(chance(seed * 4, 12) * places) + index * 7) % places;
  const fromRow = place < along ? 0 : place < along + ROWS - 2 ? place - along + 1 : ROWS - 1;
  const inside = place < along ? along - 1 - place : place < along + ROWS - 2 ? 0 : place - along - ROWS + 2;
  const fromCol = col <= 10 ? COLS - 1 - inside : inside;
  const middle = (fromRow + row) / 2;
  // To where the board has room.
  const pull = middle < 3 ? 1 : middle > 4 ? -1 : roll(6) < 0.5 ? 1 : -1;
  const [first, second] = [0.2 + roll(10) * 0.25, 0.6 + roll(11) * 0.25];
  const wide = Math.min(1, Math.abs(col - fromCol) / 12);
  const early = wide * pull * (roll(7) < 0.25 ? -1.5 : 2 + roll(8) * 3);
  const late = wide * pull * (3 + roll(9) * 2.5);
  return {
    fromCol,
    fromRow,
    oneCol: fromCol + (col - fromCol) * first,
    oneRow: within(fromRow + (row - fromRow) * first + early, -1, 8),
    twoCol: fromCol + (col - fromCol) * second,
    twoRow: within(fromRow + (row - fromRow) * second + late, -1, 8),
  };
}

/** Where the sparks fly when a comet lands: rows down, columns to the right. How far is chance. */
export const SPARKS_FLY = [
  [-1, 0],
  [-0.6, 0.8],
  [0.2, 1],
  [0.9, 0.4],
  [0.9, -0.4],
  [0.2, -1],
  [-0.6, -0.8],
] as const;

const BESIDE = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

export interface CheerScene {
  /** 168 digits, row by row: 0 dark, 1 a day, 2 a completed week, 3 a missed one. */
  board: string;
  /** The color of each cheer: its place in `tints`, 0 to 3. One to fifteen of them. */
  friends: number[];
  kind: CheerKind;
  /** The light each cheer lands in: row * 21 + column. */
  lights: number[];
  /** 0 to 999: where on the edge the comets start and how they curve, another way for each. */
  seed?: number;
  /** The four colors, "#RRGGBB". Without them, the automatic ones. */
  tints?: string[];
}

/** One of the 32 pictures as numbers of colors. The first and the last two are the board as it is. */
export function cheerPicture(scene: CheerScene, picture: number): number[] {
  const lit = Array.from(scene.board, Number);
  if (picture < 1 || picture > 29) return lit;
  const drawn = lit.map((kind) => (kind === 0 ? DARK : kind + BACK));
  const put = (row: number, col: number, color: number) => {
    const [r, c] = [nearest(row), nearest(col)];
    if (r >= 0 && r < ROWS && c >= 0 && c < COLS) drawn[r * COLS + c] = color;
  };
  const { friends, lights } = scene;
  const homeRow = Math.floor(lights[0] / COLS);
  const homeCol = lights[0] % COLS;

  if (scene.kind === "comet") {
    // A light in the friend's color sweeps across the board into its day and bursts there. The next one follows a third of a second later.
    const fly = friends.length === 1 ? 13 : 9;
    // The more there are, the closer they follow each other, so that the last one has time to burst.
    const startOf = (index: number) => (friends.length < 5 ? index * 4 : friends.length === 5 ? index * 3 : Math.min(index * 2, Math.floor((index * 14) / (friends.length - 1))));
    const lands = 1 + startOf(friends.length - 1) + fly;
    // Once the last one has burst, the days are back at once, and only its light keeps the color a little longer.
    if (picture > lands + 4) lit.forEach((kind, light) => (drawn[light] = kind));
    lights.forEach((light) => put(Math.floor(light / COLS), light % COLS, 1));
    // From ten on, a ring in all four colors runs over the board when the last one lands; from fifteen on, to its end.
    const reach = friends.length >= 15 ? 5 : friends.length >= 10 ? 3 : 0;
    const ring = picture - lands;
    if (reach > 0 && ring >= 0 && ring < 5)
      drawn.forEach((_, light) => {
        const [row, col] = [Math.floor(light / COLS), light % COLS];
        const far = (row - homeRow) ** 2 + (col - homeCol) ** 2;
        if (far >= (1 + ring * reach) ** 2 && far < (3 + ring * reach) ** 2) put(row, col, (ring < 4 ? FRIEND : TRAIL) + ((row + col + ring) % 4));
      });
    for (const [index, friend] of friends.entries()) {
      const at = picture - 1 - startOf(index);
      const [row, col] = [Math.floor(lights[index] / COLS), lights[index] % COLS];
      if (at < 0) continue;
      const seed = scene.seed ?? 0;
      const { fromCol, fromRow, oneCol, oneRow, twoCol, twoRow } = flight(seed, index, row, col);
      if (at >= fly) {
        const since = at - fly;
        const flown = since / 5;
        const out = flown * (2 - flown);
        if (since > 0 && since < 5)
          for (const [spark, [down, right]] of SPARKS_FLY.entries()) {
            const far = (1.5 + chance(seed * 4 + index, 20 + spark) * 2.5) * out;
            // They sink a little.
            put(row + down * far + flown * flown, col + right * far, (since < 3 ? FRIEND : TRAIL) + friend);
          }
        if (since < 2) for (const [r, c] of BESIDE) put(row + r, col + c, FRIEND + friend);
      }
      for (let tail = friends.length > 5 ? 7 : 12; tail >= 0; tail -= 1) {
        const way = (at - tail * 0.165) / fly;
        if (way < 0 || way >= 1) continue;
        const near = way * (0.85 + 0.15 * way);
        const left = 1 - near;
        const [a, b, c, d] = [left * left * left, 3 * left * left * near, 3 * left * near * near, near * near * near];
        put(within(a * fromRow + b * oneRow + c * twoRow + d * row, 0, ROWS - 1), a * fromCol + b * oneCol + c * twoCol + d * col, (tail < 2 ? FRIEND : TRAIL) + friend);
      }
      if (at >= fly) put(row, col, FRIEND + friend);
    }
    return drawn;
  }

  if (scene.kind === "plus") {
    // The day's light flies to the middle, four lights build the AddOne plus around it, and all of it lands in the day.
    const back = clamp((picture - 19) / 6);
    if (back < 1) {
      const away = back ** 1.8;
      const out = easeOut(clamp((picture - 1) / 5)) * (1 - away);
      const midRow = homeRow + (3 - homeRow) * out;
      const midCol = homeCol + (9 - homeCol) * out;
      const block = (row: number, col: number, size: number, color: number) => {
        for (let r = 0; r < size; r += 1) for (let c = 0; c < size; c += 1) put(row + r, col + c, color);
      };
      const arms = [
        [-2, 0, -5, 9],
        [0, 2, 3, 24],
        [2, 0, 10, 9],
        [0, -2, 3, -4],
      ];
      for (const [index, [row, col, fromRow, fromCol]] of arms.entries()) {
        const near = easeOut(clamp((picture - 3 - index * 1.6) / 5));
        if (near <= 0) continue;
        const friend = friends[index % friends.length];
        const toRow = midRow + row * (1 - away);
        const toCol = midCol + col * (1 - away);
        if (near < 1) {
          const behind = easeOut(clamp((picture - 4.2 - index * 1.6) / 5));
          block(fromRow + (toRow - fromRow) * behind, fromCol + (toCol - fromCol) * behind, 2, TRAIL + friend);
        }
        block(fromRow + (toRow - fromRow) * near, fromCol + (toCol - fromCol) * near, back > 0.7 ? 1 : 2, FRIEND + friend);
      }
      block(midRow, midCol, picture > 2 && back < 0.7 ? 2 : 1, WHITE);
      return drawn;
    }
    const friend = friends[(picture - 25) % friends.length];
    if (picture < 28) for (const [r, c] of BESIDE) put(homeRow + r, homeCol + c, (picture < 27 ? FRIEND : TRAIL) + friend);
    put(homeRow, homeCol, FRIEND + friend);
    return drawn;
  }

  // Sparks in all four colors light up everywhere and rush into the day.
  const SPARKS = 40;
  let landed = -1;
  for (let index = 0; index < SPARKS; index += 1) {
    if (picture < 1 + (index / SPARKS) * 9) continue;
    const row = Math.floor(chance(index, 1) * ROWS);
    let col = Math.floor(chance(index, 2) * COLS);
    if (Math.abs(col - homeCol) < 3) col = (col + 10) % COLS;
    const way = (picture - 10 - (Math.abs(col - homeCol) / COLS) * 5 - chance(index, 3) * 1.5) / 7;
    if (way >= 1) landed = index;
    else if (way <= 0) put(row, col, picture < 2.2 + (index / SPARKS) * 9 ? WHITE : FRIEND + (index % 4));
    else
      for (let tail = 2; tail >= 0; tail -= 1) {
        const near = clamp(way - tail * 0.15) ** 1.8;
        put(row + (homeRow - row) * near ** 0.8, col + (homeCol - col) * near, (tail > 0 ? TRAIL : FRIEND) + (index % 4));
      }
  }
  if (picture >= 23 && picture < 27) for (const [index, [r, c]] of BESIDE.entries()) put(homeRow + r, homeCol + c, (picture < 25 ? FRIEND : TRAIL) + ((picture + index) % 4));
  put(homeRow, homeCol, landed < 0 ? 1 : FRIEND + (landed % 4));
  return drawn;
}

/** In one show. */
const MOST_LIGHTS = 15;
const FRIENDS = ["#FF3296", "#FF9632", "#C8FF32", "#32FFC8"];
const bytes = (color: string, share = 256) => [1, 3, 5].map((at) => (Number.parseInt(color.slice(at, at + 2), 16) * share) >> 8);
/** Fades from picture to picture; eight seconds of rest, so that a board ends it before it starts again. */
const FADES_AND_RESTS = 9;

/** A cheer as a piece of art (firmware/src/board_art.h). `colors`: a day, a completed week, a missed one, "#RRGGBB". */
export function cheerPiece(scene: CheerScene, colors: string[], shares: { back: number; trail: number }): Uint8Array {
  const tints = scene.tints ?? FRIENDS;
  const palette = [
    [0, 0, 0],
    ...colors.map((color) => bytes(color)),
    ...colors.map((color) => bytes(color, shares.back)),
    ...tints.map((color) => bytes(color)),
    ...tints.map((color) => bytes(color, shares.trail)),
    [255, 255, 255],
  ];
  const piece = [1, CHEER_PICTURES, CHEER_PICTURE_MS & 255, CHEER_PICTURE_MS >> 8, FADES_AND_RESTS, ...palette.flat()];
  for (let picture = 0; picture < CHEER_PICTURES; picture += 1) {
    const lights = cheerPicture(scene, picture);
    for (let light = 0; light < lights.length; light += 2) piece.push(lights[light] * 16 + lights[light + 1]);
  }
  return Uint8Array.from(piece);
}

const KINDS: Partial<Record<PixelCellState, string>> = { done: "1", weekFail: "3", weekSuccess: "2" };

/** A board as the digits of a picture: see CheerScene. */
export const boardDigits = (cells: PixelCellState[][]) => cells.map((row) => row.map((state) => KINDS[state] ?? "0").join("")).join("");

/** `times`: how many of them are new. */
type Cheer = Pick<ReceivedCheer, "at" | "color" | "day" | "id" | "times" | "userId" | "week">;

/** A cheer for one of my boards plays only there. */
export const isForBoard = (cheer: Pick<ReceivedCheer, "boardId">, boardId: string | null) => !cheer.boardId || cheer.boardId === boardId;

/** The cheers whose day is lit on this board, with its light: they can play. A week first. */
export function landingCheers(cheers: Cheer[], cells: PixelCellState[][], cellOf: (day: string) => { col: number; row: number } | null) {
  return cheers
    .flatMap((cheer) => {
      const cell = cellOf(cheer.day);
      return cell && cells[cell.row]?.[cell.col] === "done" ? [{ ...cheer, light: cell.row * COLS + cell.col }] : [];
    })
    .sort((a, b) => Number(b.week) - Number(a.week) || Date.parse(a.at) - Date.parse(b.at))
    // Fifteen people fit in one show; the others stay for the next.
    .filter((cheer, _, all) => [...new Set(all.map(({ userId }) => userId))].indexOf(cheer.userId) < MOST_LIGHTS);
}

/** What plays for them, as the server decides it for the real board. At least one. */
export function cheerScene(landing: ReturnType<typeof landingCheers>, cells: PixelCellState[][], seed = 0): CheerScene {
  const people = landing.filter((cheer, index) => landing.findIndex((other) => other.userId === cheer.userId) === index);
  // Each friend once, then who cheered again: at most five of one, fifteen in all.
  const often = (person: Cheer) => landing.reduce((sum, cheer) => (cheer.userId === person.userId ? sum + cheer.times : sum), 0);
  const comets = [1, 2, 3, 4, 5].flatMap((turn) => people.flatMap((person, index) => (often(person) >= turn ? [index] : []))).slice(0, MOST_LIGHTS);
  // Four colors in a picture: from the fifth friend on they take turns.
  const isAutomatic = people.every((cheer) => FRIENDS.includes(cheer.color));
  return {
    board: boardDigits(cells),
    friends: comets.map((index) => (isAutomatic ? FRIENDS.indexOf(people[index].color) : index % 4)),
    // A completed week, too. The plus is no longer played; the database can still draw it.
    kind: "comet",
    lights: comets.map((index) => people[index].light),
    seed,
    tints: isAutomatic ? FRIENDS : [...people.slice(0, 4).map((cheer) => cheer.color), ...FRIENDS.slice(people.length)],
  };
}
