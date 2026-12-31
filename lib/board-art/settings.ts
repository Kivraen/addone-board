// What an owner chooses for after a check-in, and how a board reports it.

export type ArtShow = "off" | "clock" | "number" | "piece";
export type PressLevel = "day" | "goal" | "extra";

/** As the board reports it (snapshot settings.art) and takes it ("apply_board_art"). */
export const SURPRISE = 0;
export const NO_ANIMATION = 255;
/** In place of a piece: the whole collection, another one every day. Some of it is a mix (mix.ts). */
export const DAILY_PIECE = "daily";
/** In place of minutes: the art stays until the next day begins, or a press ends it. */
export const UNTIL_NEXT_DAY = 0;
export const ART_MINUTES = [UNTIL_NEXT_DAY, 60, 30, 15, 5];

export interface ArtSettings {
  show: ArtShow;
  minutes: number;
  /** One per level: SURPRISE, NO_ANIMATION or an animation's number + 1. */
  day: number;
  goal: number;
  extra: number;
  hour12: boolean;
  /** A piece's id, DAILY_PIECE, or a mix of several (mix.ts). */
  piece: string | null;
}

export const DEFAULT_ART_SETTINGS: ArtSettings = { day: SURPRISE, extra: SURPRISE, goal: SURPRISE, hour12: false, minutes: UNTIL_NEXT_DAY, piece: null, show: "off" };

/** What a board reported: its choice, and since when it plays. */
export interface BoardArtReport {
  /** Seconds since the check-in when the report was made; null: nothing plays. */
  playingSeconds: number | null;
  settings: ArtSettings;
}

/** What the page offers for the celebration: automatic, one for every check-in, or none. */
export const sameAnimation = (value: number) => ({ day: value, extra: value, goal: value });

/**
 * The daily piece goes to the board under this name plus its own, so that the board's report says both
 * which piece it holds and that the owner wants another one every day.
 */
const DAILY_PREFIX = "daily_";
export const dailyName = (pieceId: string) => DAILY_PREFIX + pieceId;
/** The piece of a daily name; null for any other. */
export const dailyPieceId = (name: string | null) => (name?.startsWith(DAILY_PREFIX) ? name.slice(DAILY_PREFIX.length) : null);

/** Reads settings.art of a snapshot; whatever is missing or odd is as on a new board. */
export function readBoardArt(value: unknown): BoardArtReport | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const art = value as Record<string, unknown>;
  const number = (key: "day" | "extra" | "goal" | "minutes", from: number, to: number) => {
    const given = art[key];
    return typeof given === "number" && Number.isInteger(given) && given >= from && given <= to ? given : DEFAULT_ART_SETTINGS[key];
  };
  return {
    playingSeconds: typeof art.playing_s === "number" && art.playing_s >= 0 ? art.playing_s : null,
    settings: {
      day: number("day", 0, 255),
      extra: number("extra", 0, 255),
      goal: number("goal", 0, 255),
      hour12: art.hour12 === true,
      minutes: number("minutes", 0, 60),
      piece: typeof art.piece === "string" ? art.piece : null,
      show: art.show === "clock" || art.show === "number" || art.show === "piece" ? art.show : "off",
    },
  };
}

