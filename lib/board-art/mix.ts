// Several pieces at once: the owner marks what they like, and another one of them comes each day.
// The board keeps one piece, so its name there (up to 32 of a-z, 0-9, "_" and "-") says which one it
// is and which others belong to it. That way every phone of the owner knows them, without an account setting.
//
//   on the board  "mix_" + the piece it holds (2) + the pieces (base 32, five to a letter) + "_" + drawings (4 each)
//   in the app    the same without the piece it holds, so that only another choice looks like one

import { pieceById, PIECE_NUMBERS } from "./collection";
import { isDrawingId } from "./drawing";
import { DAILY_PIECE } from "./settings";

const PREFIX = "mix_";
const KEY = 4;
/** So many drawings fit into the name. */
export const MIX_DRAWINGS = 4;

const OFFERED = PIECE_NUMBERS.filter((id) => pieceById(id));
/** A drawing in a mix goes by the end of its id: unknown on another phone, but never lost there. */
const keyOf = (drawingId: string) => drawingId.slice(3).slice(-KEY).padStart(KEY, "0");
const keysIn = (text: string): string[] => text.match(/.{4}/g) ?? [];
export const sameMember = (one: string, other: string) => one === other || (isDrawingId(one) && isDrawingId(other) && keyOf(one) === keyOf(other));

/** What to keep for these pieces and drawings: null for none, the id for one, DAILY_PIECE for the whole collection. */
export function mixOf(ids: readonly string[]): string | null {
  const numbers = PIECE_NUMBERS.flatMap((id, number) => (ids.includes(id) ? [number] : []));
  const drawings = ids.filter(isDrawingId);
  if (numbers.length + drawings.length < 2) return ids[0] ?? null;
  if (drawings.length === 0 && OFFERED.every((id) => ids.includes(id))) return DAILY_PIECE;
  const fives = Array.from({ length: Math.floor(Math.max(0, ...numbers) / 5) + 1 }, () => 0);
  for (const number of numbers) fives[Math.floor(number / 5)] |= 1 << (number % 5);
  const keys = [...new Set(drawings.map(keyOf))].sort().slice(0, MIX_DRAWINGS);
  return `${PREFIX}${fives.map((five) => five.toString(32)).join("")}${keys.length > 0 ? `_${keys.join("")}` : ""}`;
}

/** The pieces and drawings of a choice. A drawing is "my-" and its key; a piece from a later app is "#" and its number. */
export function membersOf(piece: string | null): string[] {
  if (piece === DAILY_PIECE) return OFFERED;
  if (!piece?.startsWith(PREFIX)) return piece ? [piece] : [];
  const [fives, keys = ""] = piece.slice(PREFIX.length).split("_");
  const pieces = [...fives].flatMap((letter, at) =>
    [0, 1, 2, 3, 4].flatMap((bit) => {
      if (!((Number.parseInt(letter, 32) >> bit) & 1)) return [];
      const number = at * 5 + bit;
      const id = PIECE_NUMBERS[number];
      // One that is no longer offered leaves every mix.
      return id === undefined ? [`#${number}`] : pieceById(id) ? [id] : [];
    }),
  );
  return [...pieces, ...keysIn(keys).map((key) => `my-${key}`)];
}

export const isMix = (piece: string | null) => piece === DAILY_PIECE || Boolean(piece?.startsWith(PREFIX));

/** The name under which a mix goes to the board with the piece it is to hold. */
export function mixName(mix: string, held: string) {
  const [, keys = ""] = mix.slice(PREFIX.length).split("_");
  const at = isDrawingId(held) ? `z${Math.max(0, keysIn(keys).indexOf(keyOf(held)))}` : Math.max(0, PIECE_NUMBERS.indexOf(held)).toString(36).padStart(2, "0");
  return PREFIX + at + mix.slice(PREFIX.length);
}

/** The mix behind a name on the board, and the piece it holds; null for any other name. */
export function readMixName(name: string | null): { held: string | null; mix: string } | null {
  if (!name || !/^mix_[0-9a-z]{2}[0-9a-v]+(_([0-9a-z]{4}){1,4})?$/.test(name)) return null;
  const at = name.slice(PREFIX.length, PREFIX.length + 2);
  const mix = PREFIX + name.slice(PREFIX.length + 2);
  if (!at.startsWith("z")) return { held: PIECE_NUMBERS[Number.parseInt(at, 36)] ?? null, mix };
  const key = mix.split("_")[2]?.slice(Number(at[1]) * KEY, (Number(at[1]) + 1) * KEY);
  return { held: key ? `my-${key}` : null, mix };
}

const DAY_MS = 86_400_000;
/** The same shuffle on every phone. */
function shuffled(ids: readonly string[], seed: number) {
  const order = [...ids];
  let state = seed;
  for (let left = order.length - 1; left > 0; left -= 1) {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    const at = ((mixed ^ (mixed >>> 14)) >>> 0) % (left + 1);
    [order[left], order[at]] = [order[at], order[left]];
  }
  return order;
}

/** Whose turn it is: at random, but each one once before any comes again, and never the same two days running. */
export function turnOf(members: readonly string[], localDate: string): string | null {
  const count = members.length;
  if (count === 0) return null;
  const day = Math.floor(Date.parse(`${localDate}T00:00:00Z`) / DAY_MS);
  if (count < 3) return members[day % count];
  const seed = [...members.join()].reduce((hash, letter) => Math.imul(hash ^ letter.charCodeAt(0), 16777619), 2166136261);
  const round = Math.floor(day / count);
  const order = shuffled(members, seed ^ Math.imul(round, 0x9e3779b1));
  const last = shuffled(members, seed ^ Math.imul(round - 1, 0x9e3779b1))[count - 1];
  if (order[0] === last) [order[0], order[1]] = [order[1], order[0]];
  return order[day % count];
}
