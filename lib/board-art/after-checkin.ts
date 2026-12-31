// What a board does after a check-in: an animation, then art for a while, then the habit again. The
// rules of firmware/src/after_checkin.h, for showing the same in the app. Change both together.

import { animationOn, CHECKIN_ANIMATIONS, drawCheckinAnimation, surpriseAnimation, type AnimationColors, type AnimationLevel } from "./checkin-animation";
import { type Frame } from "./draw";
import { decodePiece, dissolve, drawClock, drawNumber, drawPiece, followsClock, isStory, storyShare, WHOLE } from "./pictures";
import { NO_ANIMATION, SURPRISE, UNTIL_NEXT_DAY, type ArtSettings, type ArtShow } from "./settings";
import type { BoardPalette, PixelCellState } from "@/types/addone";

export * from "./settings";

/** After a check-in the days stay for a moment, today lit, before they turn into the art. */
const LOOK_MS = 2500;
const TURN_MS = 1800;
const BACK_MS = 1100;
/** How long a try-out stays on the board. */
export const TRY_MS = 10_000;
/** A preview shows a story's hours in this time, then its last picture for a while. */
const FAST_MS = 8000;
const FAST_ROUND_MS = 11_000;
/** So long that picture turns into the first one again. */
const FAST_BACK_MS = 800;
/** Longer than any day, and short enough for a timer. */
const DAY_MS = 100_000_000;

/** One run on a board. */
export interface ArtRun {
  animation: number | null;
  show: ArtShow;
  /** The piece's data, for "piece". */
  data: string | null;
  /** Its name, for the app. */
  title: string | null;
  hour12: boolean;
  /** Today was just done: the art waits for a look at the days. */
  checkIn: boolean;
  artMs: number;
  startedAt: number;
  /** When a story began, if that was before this run. */
  storyAt?: number;
  /** A preview: a story's hours in seconds. */
  fast?: boolean;
}

export type ArtPhase = "animation" | "look" | "turn" | "art" | "back" | "over";

/** The week line of a Goal board says how big the moment is. `before` is the board without today's light. */
export function levelOf(before: PixelCellState[][], after: PixelCellState[][], simple: boolean): AnimationLevel {
  if (simple || after[7][0] !== "weekSuccess") return "day";
  return before[7][0] === "weekSuccess" ? "extra" : "goal";
}

/** `caps` is the board's art_caps, `days` how many are done, with today. */
export function animationFor(settings: ArtSettings, level: AnimationLevel, localDate: string, caps: number, days: number): number | null {
  const wanted = settings[level];
  if (wanted === NO_ANIMATION) return null;
  const chosen = wanted === SURPRISE ? null : animationOn(caps, wanted - 1);
  // The board counts days from 1970.
  return chosen ?? surpriseAnimation(level, Math.floor(Date.parse(`${localDate}T00:00:00Z`) / 86_400_000), days, caps);
}

/** Home shows the celebration and a look at the art, then the days again: the board keeps the art. */
export const HOME_LOOK_MS = 10_000;
export const homeLook = (run: ArtRun): ArtRun => (run.artMs > HOME_LOOK_MS ? { ...run, artMs: HOME_LOOK_MS } : run);

export function startRun(input: Omit<ArtRun, "artMs" | "checkIn" | "startedAt"> & { checkIn?: boolean; minutes: number; now: number }): ArtRun | null {
  const { minutes, now, ...run } = input;
  const shows = run.show === "piece" && !run.data ? "off" : run.show;
  if (run.animation === null && shows === "off") return null;
  return { ...run, checkIn: run.checkIn ?? false, artMs: shows === "off" ? 0 : minutes === UNTIL_NEXT_DAY ? DAY_MS : minutes * 60_000, show: shows, startedAt: now };
}

/** A board's report reaches the app within this time: what is no older is happening now. */
const JUST_NOW_MS = 15_000;

/**
 * When the board began to play for a check-in the app just learned of; null when that is over.
 * A phone that slept learns of it hours later. `art: false`: only the animation can still be new.
 */
export function checkInStart(input: { inApp: boolean; now: number; playingSeconds: number | null; reportedAt: string | null }) {
  const { inApp, now, playingSeconds, reportedAt } = input;
  if (inApp) return { art: true, startedAt: now };
  const age = now - Date.parse(reportedAt ?? "");
  if (Number.isNaN(age)) return null;
  if (playingSeconds === null) return age < JUST_NOW_MS ? { art: false, startedAt: now } : null;
  const played = Math.max(0, age) + playingSeconds * 1000;
  return { art: true, startedAt: played < JUST_NOW_MS ? now : now - played };
}

export function phaseAt(run: ArtRun, now: number): { phase: ArtPhase; since: number } {
  let since = Math.max(0, now - run.startedAt);
  const animationMs = run.animation === null ? 0 : CHECKIN_ANIMATIONS[run.animation].ms;
  if (since < animationMs) return { phase: "animation", since };
  since -= animationMs;
  if (run.checkIn && run.artMs > 0) {
    if (since < LOOK_MS) return { phase: "look", since };
    since -= LOOK_MS;
    if (since < TURN_MS) return { phase: "turn", since };
    since -= TURN_MS;
  }
  if (run.artMs > 0 && since < run.artMs) return { phase: "art", since };
  if (run.artMs > 0 && since < run.artMs + BACK_MS) return { phase: "back", since };
  return { phase: "over", since };
}

/** When the phase after this one starts, for a timer. */
export function endOf(run: ArtRun, phase: ArtPhase) {
  const animationMs = run.animation === null ? 0 : CHECKIN_ANIMATIONS[run.animation].ms;
  const lookEnd = run.startedAt + animationMs + (run.checkIn && run.artMs > 0 ? LOOK_MS : 0);
  const artStart = lookEnd + (run.checkIn && run.artMs > 0 ? TURN_MS : 0);
  if (phase === "animation") return run.startedAt + animationMs;
  if (phase === "look") return lookEnd;
  return phase === "turn" ? artStart : artStart + run.artMs + (phase === "back" ? BACK_MS : 0);
}

const decoded = new Map<string, Uint8Array | null>();
function read(data: string) {
  if (!decoded.has(data)) decoded.set(data, decodePiece(data));
  return decoded.get(data);
}

/** A piece's picture at a moment, dark when it can't be read. A story goes by in seconds. */
export function pieceFrame(data: string, ms: number): Frame {
  const piece = read(data);
  if (!piece) return new Uint8Array(504);
  const into = ms % FAST_ROUND_MS;
  const frame = drawPiece(piece, ms, Math.min(WHOLE, Math.trunc((into * WHOLE) / FAST_MS)));
  const back = into - (FAST_ROUND_MS - FAST_BACK_MS);
  return back > 0 && isStory(piece) ? dissolve(frame, drawPiece(piece, ms, 0), Math.trunc((back * 1024) / FAST_BACK_MS)) : frame;
}

const TURN_SHOWS_MS = 5000;
/** Several pieces one after the other, for a preview. A story shows its second half, when there is most to see. */
export function turnsFrame(pieces: readonly string[], ms: number): Frame {
  if (pieces.length === 0) return new Uint8Array(504);
  const turn = Math.floor(ms / TURN_SHOWS_MS);
  const into = ms % TURN_SHOWS_MS;
  const at = (which: number, since: number) => pieceFrame(pieces[which % pieces.length], since + FAST_MS - TURN_SHOWS_MS);
  const back = into - (TURN_SHOWS_MS - FAST_BACK_MS);
  // Both stand still while one turns into the other, so that no light that is the same in both for a moment flashes.
  return pieces.length > 1 && back > 0 ? dissolve(at(turn, into - back), at(turn + 1, 0), Math.trunc((back * 1024) / FAST_BACK_MS)) : at(turn, into);
}

/** How a piece changes: "clock" with the time of day, "check-in" from there to the next day, null not over hours. */
export function storyOf(data: string): "check-in" | "clock" | null {
  const piece = read(data);
  return piece && isStory(piece) ? (followsClock(piece) ? "clock" : "check-in") : null;
}

/** The moment a standing picture shows: a story near its end, when there is most to see. */
export const stillOf = (data: string) => (storyOf(data) ? FAST_MS - 100 : 1200);

export interface ArtScene {
  /** The board as it is. */
  habit: Frame;
  /** The same just before and just after today is marked done, for a preview. */
  before: Frame;
  after: Frame;
  today: { row: number; col: number };
  colors: AnimationColors;
  /** All the days done, with today. */
  daysLit: number;
  /** The time on the board's wall. */
  clock: (now: number) => { hour: number; minute: number };
  /** The minute of the day at which its next day starts. */
  dayStart: number;
}

function artFrame(run: ArtRun, scene: ArtScene, now: number, since: number): Frame {
  if (run.show === "piece" && run.data) {
    const piece = read(run.data);
    if (!piece || run.fast || !isStory(piece)) return pieceFrame(run.data, since);
    const time = scene.clock(now);
    const minute = time.hour * 60 + time.minute;
    return drawPiece(piece, since, storyShare(piece, Math.max(0, now - (run.storyAt ?? run.startedAt)), minute, 1440 - ((minute - scene.dayStart + 1440) % 1440)));
  }
  if (run.show === "number") return drawNumber(scene.daysLit, since, scene.colors.day);
  if (run.show === "off") return scene.habit;
  const { hour, minute } = scene.clock(now);
  return drawClock(run.hour12 ? ((hour + 11) % 12) + 1 : hour, minute, scene.colors.day);
}

export function runFrame(run: ArtRun, scene: ArtScene, now: number): Frame {
  const { phase, since } = phaseAt(run, now);
  if (phase === "over" || phase === "look") return scene.habit;
  if (phase === "animation") return drawCheckinAnimation(run.animation ?? 0, scene.colors, scene.today, scene.habit, scene.habit, since, scene.daysLit);
  const art = artFrame(run, scene, now, phase === "turn" ? 0 : since);
  if (phase === "turn") return dissolve(scene.habit, art, Math.trunc((since * 1024) / TURN_MS));
  if (phase === "art") return art;
  return dissolve(art, scene.habit, Math.trunc(((since - run.artMs) * 1024) / BACK_MS));
}

/** How much of the days' light is on the table, 0 to 1: it goes and comes back with them. */
export function daysLight(run: ArtRun, now: number) {
  const { phase, since } = phaseAt(run, now);
  if (phase === "turn") return 1 - since / TURN_MS;
  if (phase === "back") return (since - run.artMs) / BACK_MS;
  return phase === "art" ? 0 : 1;
}

/** The steps of a preview: today is marked done, the celebration, the art. */
export type StoryStep = "check-in" | "celebration" | "art";
const STORY_PAUSE_MS = 1500;
const STORY_ART_MS = 9000;

/** A check-in from start to end, again and again, for the page that explains it. */
export function storyAt(run: ArtRun | null, scene: ArtScene, elapsed: number, now: number): { frame: () => Frame; step: StoryStep } {
  const short = run && { ...run, artMs: Math.min(run.artMs, STORY_ART_MS), fast: true };
  const after = { ...scene, habit: scene.after };
  const at = elapsed % (STORY_PAUSE_MS + (short ? endOf({ ...short, startedAt: 0 }, "back") : 0) + STORY_PAUSE_MS);
  if (at < STORY_PAUSE_MS) return { frame: () => scene.before, step: "check-in" };
  const playing = short && { ...short, startedAt: now - (at - STORY_PAUSE_MS) };
  const phase = playing ? phaseAt(playing, now).phase : "over";
  return {
    frame: () => (playing ? runFrame(playing, after, now) : scene.after),
    step: phase === "art" || phase === "turn" ? "art" : phase === "animation" || (phase === "look" && short?.animation !== null) ? "celebration" : "check-in",
  };
}

const rgb = (color: string) => {
  const value = Number.parseInt(color.replace("#", ""), 16) || 0;
  return [value >> 16, (value >> 8) & 255, value & 255];
};

/** What a celebration needs of a board's colors. A Simple board has no weeks, so no light for them. */
export const animationColors = (palette: BoardPalette, simple: boolean): AnimationColors => ({ day: rgb(palette.dayOn), goal: rgb(simple ? palette.dayOn : palette.weekSuccess) });

/** The board's own lights as a frame. */
export function habitFrame(cells: PixelCellState[][], palette: BoardPalette): Frame {
  const colors: Partial<Record<PixelCellState, number[]>> = { done: rgb(palette.dayOn), weekFail: rgb(palette.weekFail), weekSuccess: rgb(palette.weekSuccess) };
  const frame = new Uint8Array(504);
  cells.forEach((row, r) => row.forEach((state, c) => {
    const color = colors[state];
    if (color) frame.set(color, (r * 21 + c) * 3);
  }));
  return frame;
}

/** The frame with one light set to a color, or off. */
export function withLight(frame: Frame, at: { row: number; col: number }, color: string | null): Frame {
  const copy = new Uint8Array(frame);
  copy.set(color ? rgb(color) : [0, 0, 0], (at.row * 21 + at.col) * 3);
  return copy;
}
