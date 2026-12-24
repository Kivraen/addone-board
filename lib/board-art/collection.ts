// The art to choose from: which pieces there are and how they are grouped.

import { PIECES } from "./pieces";

export type ArtStyle = "night" | "nature" | "cozy";

const ART_STYLES: readonly { id: ArtStyle; name: string }[] = [
  { id: "night", name: "Night" },
  { id: "nature", name: "Nature" },
  { id: "cozy", name: "Cozy" },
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
  "starry", "tree", "moon", "heart", "eclipse", "bloom", "rocket", "wave", "earth",
  "candle", "ridge", "fireflies", "comet", "day", "cat", "boat", "snow",
].flatMap((id) => byId.get(id) ?? []);

/** Another piece every day. */
export function pieceOfDay(localDate: string): ArtPiece {
  return TURNS[Math.floor(Date.parse(`${localDate}T00:00:00Z`) / 86_400_000) % TURNS.length];
}
