// The art to choose from: which pieces there are and how they are grouped.

import { PIECES } from "./pieces";

export type ArtStyle = "night" | "nature" | "journeys" | "calm";

const ART_STYLES: readonly { id: ArtStyle; name: string }[] = [
  { id: "night", name: "Night" },
  { id: "nature", name: "Nature" },
  { id: "journeys", name: "Journeys" },
  { id: "calm", name: "Calm" },
];

/** Anything a board can keep: a piece from here, or somebody's own drawing. */
export interface ArtPicture {
  id: string;
  name: string;
  data: string;
}

export interface ArtPiece extends ArtPicture {
  style: ArtStyle;
}

const byId = new Map<string, ArtPiece>(PIECES.map((piece) => [piece.id, piece]));
export const pieceById = (id: string | null | undefined) => (id ? byId.get(id) ?? null : null);

export const ART_SECTIONS = ART_STYLES.map(({ id, name }) => ({ id, pieces: PIECES.filter((piece) => piece.style === id), title: name }));

// Every piece once, never the same style two days running, also from the last to the first (tested).
const TURNS = [
  "starry-2", "meadow", "castle", "moon-2", "seasons", "lotus", "saturn", "tree", "roadtrip", "butterfly", "eclipse", "wave-2",
  "balloons", "earth", "rainbow", "heart-2", "comet", "day", "boat", "rocket", "fireflies", "snow", "dino",
].flatMap((id) => byId.get(id) ?? []);

/** No longer offered, but boards keep what they were sent: it needs its name until the owner picks another. */
const EARLIER: Readonly<Record<string, string>> = {
  bloom: "Garden",
  candle: "Candle",
  cat: "Night cat",
  heart: "Heart, earlier version",
  moon: "Moonrise, earlier version",
  ridge: "Blue ridge",
  "silk-cool": "Silk, cool",
  "silk-warm": "Silk, warm",
  starry: "Starry night, earlier version",
  wave: "Great wave, earlier version",
  wire: "Birds on a wire",
};
export const earlierName = (id: string | null) => (id && Object.hasOwn(EARLIER, id) ? EARLIER[id] : null);

/**
 * Each piece's number in a mix (mix.ts), on boards in use: add new ones at the end, and leave one that
 * is no longer offered where it is.
 */
export const PIECE_NUMBERS: readonly string[] = [
  "starry-2", "moon-2", "saturn", "eclipse", "earth", "comet", "rocket", "meadow", "seasons", "tree", "lotus", "butterfly",
  "wave-2", "rainbow", "fireflies", "snow", "day", "castle", "roadtrip", "balloons", "boat", "dino", "heart-2",
];

/** Another piece every day, for who likes them all. */
export function pieceOfDay(localDate: string): ArtPiece {
  return TURNS[Math.floor(Date.parse(`${localDate}T00:00:00Z`) / 86_400_000) % TURNS.length];
}
