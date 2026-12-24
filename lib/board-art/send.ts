// The app's side of "apply_board_art": a change as the server takes it (send_board_art_from_app).

import { DAILY_PIECE, dailyName, type ArtSettings } from "./after-checkin";
import { pieceOfDay, type ArtPicture, type ArtPiece } from "./collection";

/** The daily piece for the next check-in: today's, or tomorrow's once today is done. */
export function nextDailyPiece(localDate: string, done: boolean): ArtPiece {
  if (!done) return pieceOfDay(localDate);
  return pieceOfDay(new Date(Date.parse(`${localDate}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10));
}

/** A piece travels with its pictures; "another one every day" as the piece whose turn it is. */
export function artChoice(change: Partial<ArtSettings>, piece: ArtPicture | null): Record<string, boolean | number | string> {
  const { piece: wanted, ...rest } = change;
  if (!wanted || !piece) return rest;
  return { ...rest, data: piece.data, piece: wanted === DAILY_PIECE ? dailyName(piece.id) : piece.id };
}
