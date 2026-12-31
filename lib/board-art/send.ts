// The app's side of "apply_board_art": a change as the server takes it (send_board_art_from_app).

import { DAILY_PIECE, dailyName, dailyPieceId, type ArtSettings } from "./after-checkin";
import { pieceOfDay, type ArtPicture } from "./collection";
import { isMix, membersOf, mixName, readMixName, turnOf } from "./mix";

/** The piece of a mix, or of the whole collection, on this day. */
export const pieceOn = (mix: string, localDate: string, skip: (id: string) => boolean = () => false) =>
  mix === DAILY_PIECE ? pieceOfDay(localDate).id : turnOf(membersOf(mix).filter((id) => !skip(id)), localDate);

/** The one for the next check-in: today's, or tomorrow's once today is done. */
export function nextPiece(mix: string, localDate: string, done: boolean, skip?: (id: string) => boolean) {
  if (!done) return pieceOn(mix, localDate, skip);
  return pieceOn(mix, new Date(Date.parse(`${localDate}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10), skip);
}

/** What the board holds, when the owner chose several: which ones, and the one whose turn it is. */
export function heldMix(name: string | null): { held: string | null; mix: string } | null {
  const daily = dailyPieceId(name);
  return daily === null ? readMixName(name) : { held: daily, mix: DAILY_PIECE };
}

/** A piece travels with its pictures; several as the one whose turn it is. */
export function artChoice(change: Partial<ArtSettings>, piece: ArtPicture | null): Record<string, boolean | number | string> {
  const { piece: wanted, ...rest } = change;
  if (!wanted || !piece) return rest;
  const name = !isMix(wanted) ? piece.id : wanted === DAILY_PIECE ? dailyName(piece.id) : mixName(wanted, piece.id);
  return { ...rest, data: piece.data, piece: name };
}
