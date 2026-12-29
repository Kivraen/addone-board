// Nudges, without a screen: what the server tells, what may be written, what Home says. Pure: tested in tests/nudges.test.mjs.
// The rules are in Docs/AddOne_V1_Canonical_Spec.md, "Nudges". The server decides who can be nudged (nudge_day).

import { readFriendColor } from "@/lib/friend-color";

export const NUDGE_MAX = 80;
/** A nudge I give, in the app, unless I chose a color. On their board it has the color I have there. */
export const NUDGE_COLOR = "#FF3296";

/** One tap instead of writing. They fill the field, so they can be changed. */
export const NUDGE_LINES = ["I did mine. Your turn!", "I believe in you.", "Five minutes still count.", "Don’t make me come over."] as const;

export interface ReceivedNudge {
  avatarUrl: string | null;
  boardId: string;
  /** "#RRGGBB": the color this friend has on my board, as with a cheer. */
  color: string;
  /** I turned this friend's flashes off, or all on that board: the message is there, the light isn't. */
  dark: boolean;
  day: string;
  handle: string | null;
  id: string;
  message: string;
  name: string;
  /** It has an offensive word. */
  rude?: boolean;
  userId: string;
}

/** One of the last 30 days, waiting or not. `at`: when it came. */
export type PastNudge = ReceivedNudge & { at: string };

/** A friend's board with today missing and the week not complete, that I haven't nudged today. */
export interface OpenNudge {
  boardId: string;
  day: string;
  name: string;
  userId: string;
}

/**
 * What became of it. `lit`: their board blinks. `waiting`: it isn't on their board, which can't be reached just now.
 * `seen`: a press stopped the light. `sent`: only their phone has it, or the server doesn't tell yet.
 */
export type NudgeState = "lit" | "seen" | "sent" | "waiting";

export interface SentNudge {
  /** When, in ms. Undefined: from a server that doesn't tell yet. */
  at?: number;
  boardId: string;
  day: string;
  state: NudgeState;
  userId: string;
}

/** A friend's board that blinks, for whoever nudged it: their colors, "#RRGGBB", the first one first. */
export interface BoardBlink {
  boardId: string;
  colors: string[];
  /** When that board's day ends, in ms. Undefined: from a server that doesn't tell yet. */
  until?: number;
}

export interface Nudges {
  available: boolean;
  /** Whether friends can nudge me. */
  allowed: boolean;
  /** Whether I see messages with offensive words only after a tap. Undefined: from a server that doesn't have the switch yet. */
  hidesWords?: boolean;
  /** Undefined: from a server that doesn't tell yet. */
  blinks?: BoardBlink[];
  /** Whether I did mine: only then can I nudge. Undefined: from a server that doesn't ask. */
  mine?: boolean;
  /** Friends' boards that are offline, also while nudges are off. Undefined: from a server that doesn't tell yet. */
  offline?: string[];
  open: OpenNudge[];
  /** For today, while today isn't done. */
  received: ReceivedNudge[];
  /** Of today, on the clock of each board. */
  sent: SentNudge[];
}

export const NO_NUDGES: Nudges = { allowed: true, available: false, open: [], received: [], sent: [] };

const STATES: NudgeState[] = ["lit", "seen", "sent", "waiting"];

type Row = Record<string, unknown>;
const rows = (value: unknown) => (Array.isArray(value) ? value.filter((row): row is Row => typeof row === "object" && row !== null) : []);
const text = (value: unknown) => (typeof value === "string" ? value : null);

const about = (row: Row) => ({ boardId: text(row.board_id) ?? "", day: text(row.day) ?? "", userId: text(row.user_id) ?? "" });
const readReceived = (row: Row): ReceivedNudge => ({
  ...about(row),
  avatarUrl: text(row.avatar_url),
  color: readFriendColor(row.color, row.tint),
  dark: row.dark === true,
  handle: text(row.handle),
  id: text(row.id) ?? "",
  message: text(row.message) ?? "",
  name: text(row.name) ?? "Someone",
  ...(row.rude === true ? { rude: true } : null),
});

/** The nudges I got, the newest first. */
export const readNudgeHistory = (data: unknown): PastNudge[] => rows(data).map((row) => ({ ...readReceived(row), at: text(row.at) ?? "" }));

export function readNudges(data: unknown): Nudges {
  const answer = (typeof data === "object" && data !== null ? data : {}) as Row;
  return {
    allowed: answer.allowed !== false,
    available: answer.available === true,
    ...(Array.isArray(answer.blinks)
      ? {
          blinks: rows(answer.blinks).map((row) => ({
            boardId: text(row.board_id) ?? "",
            colors: Array.isArray(row.colors) ? row.colors.slice(0, 4).map((color, at) => readFriendColor(color, Array.isArray(row.tints) ? row.tints[at] : null)) : [],
            ...(Number.isFinite(Date.parse(text(row.until) ?? "")) ? { until: Date.parse(text(row.until) ?? "") } : null),
          })),
        }
      : null),
    ...(typeof answer.hides_words === "boolean" ? { hidesWords: answer.hides_words } : null),
    ...(typeof answer.mine === "boolean" ? { mine: answer.mine } : null),
    ...(Array.isArray(answer.offline) ? { offline: answer.offline.filter((id): id is string => typeof id === "string") } : null),
    open: rows(answer.open).map((row) => ({ ...about(row), name: text(row.name) ?? "Someone" })),
    received: rows(answer.received).map(readReceived),
    sent: rows(answer.sent).map((row) => ({
      ...about(row),
      ...(Number.isFinite(Date.parse(text(row.at) ?? "")) ? { at: Date.parse(text(row.at) ?? "") } : null),
      state: STATES.find((state) => state === row.state) ?? "sent",
    })),
  };
}

/** As it is sent: one line, without spaces around it. The server cleans it the same way. */
export function cleanNudge(message: string) {
  const line = message
    .replace(/\s+/g, " ")
    // What can't be seen, or turns the writing around. The joiner U+200D stays only where it joins the parts of an emoji.
    // eslint-disable-next-line no-control-regex, no-misleading-character-class
    .replace(/[\u0001-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFEFF\uFFA0]/g, "")
    .replace(/(^|[\p{L}\p{N}\p{P}\s])\u200D+/gu, "$1")
    .trim();
  return /^[\s\u200D\uFE00-\uFE0F]*$/.test(line) ? "" : line;
}

/** Friends write what they want, links too: only the length counts. A link stays plain text. */
export function nudgeProblem(message: string): string | null {
  const clean = cleanNudge(message);
  if ([...clean].length > NUDGE_MAX) return `At most ${NUDGE_MAX} characters.`;
  return null;
}

/** The week is decided today: every day that is left is needed, and today isn't done. Not before Wednesday. */
export function decidesWeek({ done, goal, isDoneToday, todayRow }: { done: number; goal: number; isDoneToday: boolean; todayRow: number }) {
  return goal > 0 && !isDoneToday && todayRow >= 2 && done < goal && goal - done === 7 - todayRow;
}

/** Whether the place of the Cheer button is about a nudge for this board: one I can send, or one sent today. */
export const showsNudge = (nudges: Nudges, boardId: string | null | undefined) => openNudge(nudges, boardId) !== undefined || sentToday(nudges, boardId);

export const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

/** Under the name, where the message is written. `goal` 0: a habit without one. */
export function weekLine(habit: string, { done, goal, todayRow }: { done: number; goal: number; todayRow: number }) {
  const left = 7 - todayRow;
  if (goal <= 0) return `${habit}: not done today`;
  if (decidesWeek({ done, goal, isDoneToday: false, todayRow })) return `${habit}: ${left === 1 ? "today decides the week" : `the week needs all ${left} days left`}`;
  return `${habit}: ${done} of ${goal} days this week`;
}

/** The nudges on one of my boards, the newest first. */
export const nudgesOnBoard = (nudges: Nudges, boardId: string | null) => (boardId ? nudges.received.filter((nudge) => nudge.boardId === boardId) : []);

/** Shown only after a tap on "Show". */
export const isHidden = (nudges: Nudges, nudge: ReceivedNudge) => nudges.hidesWords === true && nudge.rude === true;

/** Those whose light the board shows, in its order. */
export const lightsOnBoard = (nudges: Nudges, boardId: string | null) => nudgesOnBoard(nudges, boardId).filter((nudge) => !nudge.dark).reverse();

export const openNudge = (nudges: Nudges, boardId: string | null | undefined) => (nudges.available ? nudges.open.find((open) => open.boardId === boardId) : undefined);
export const sentToday = (nudges: Nudges, boardId: string | null | undefined) => sentNudge(nudges, boardId) !== undefined;
export const sentNudge = (nudges: Nudges, boardId: string | null | undefined) => (nudges.available ? nudges.sent.find((sent) => sent.boardId === boardId) : undefined);

/** Their board has it by then, or can't blink. */
const ARRIVES_MS = 90_000;
/** It left just now, and what became of it isn't known yet. The phone's clock can be behind the server's, or ahead. */
export const isOnItsWay = ({ at, state }: SentNudge, now = Date.now()) => state === "sent" && at !== undefined && Math.abs(now - at) < ARRIVES_MS;
/** When it stops being on its way, in ms. */
export const arrivesBy = (sent: SentNudge, now = Date.now()) => (sent.at !== undefined && isOnItsWay(sent, now) ? sent.at + ARRIVES_MS : null);

/** What the button shows. `ready`: I can send one. `first`: I haven't done mine. `going`: it left just now. */
export type NudgeLook = NudgeState | "first" | "going" | "ready";
export const nudgeLook = (sent: SentNudge | undefined, canNudge: boolean, now = Date.now()): NudgeLook => (sent ? (isOnItsWay(sent, now) ? "going" : sent.state) : canNudge ? "ready" : "first");

/** A few words for the line that says "Not yet today". Null: the button says enough. */
export const NUDGE_NOTES: Record<NudgeLook, string | null> = { first: null, going: "Nudge on its way", lit: "Nudge blinking", ready: null, seen: "Nudge seen", sent: "Nudged", waiting: "Nudge waiting" };

/** Their board is offline: whether today is done there, nobody knows. */
export const isBoardOffline = (nudges: Nudges, boardId: string | null | undefined) => Boolean(boardId) && (nudges.offline?.includes(boardId ?? "") === true || sentNudge(nudges, boardId)?.state === "waiting");

/** In place of that line for a moment, after a tap on the button. */
export function nudgeTold(sent: SentNudge | undefined) {
  if (!sent) return "Do yours first";
  const time = sent.at ? new Date(sent.at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : null;
  return `Nudged${time ? ` at ${time}` : ""} · Again tomorrow`;
}

const NOBODY: string[] = [];
const ONLY_ME = [NUDGE_COLOR];
/** In whose colors a friend's board blinks in the app, as the real one does. Nobody's once today is done, or that board's day is over. */
export function blinksOnBoard(nudges: Nudges, boardId: string | null | undefined, done: boolean, now = Date.now()) {
  if (!nudges.available || done || !boardId) return NOBODY;
  if (nudges.blinks) return nudges.blinks.find((blink) => blink.boardId === boardId && now < (blink.until ?? Infinity))?.colors ?? NOBODY;
  return sentToday(nudges, boardId) ? ONLY_ME : NOBODY;
}

/** Today's light on the picture of a friend's board. `waits`: mine isn't there yet. `stopped`: a press stopped mine. */
export type BoardLight = { colors: string[]; is: "blinks" | "stopped" | "waits" };

/** Null: as the board is. Others' lights that blink there already come before mine that waits. */
export function lightOnBoard(nudges: Nudges, boardId: string | null | undefined, done: boolean, mine: string, now = Date.now()): BoardLight | null {
  if (done) return null;
  const colors = blinksOnBoard(nudges, boardId, done, now);
  const sent = sentNudge(nudges, boardId);
  // Without a time it comes from a server that doesn't tell what became of it.
  if (sent?.at !== undefined && (sent.state === "sent" || sent.state === "waiting") && colors.length <= 1) return { colors: [mine], is: "waits" };
  if (colors.length) return { colors, is: "blinks" };
  return sent?.state === "seen" ? { colors: [mine], is: "stopped" } : null;
}
