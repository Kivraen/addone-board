// Cheers, without a screen: who can be cheered, what the page and the line on Home say. Pure: tested in tests/cheers.test.mjs.

import { readFriendColor } from "@/lib/friend-color";

/** The colors of the AddOne plus. The server gives each friend one of them, unless they chose their own. */
export const CHEER_COLORS = ["#FF3296", "#FF9632", "#C8FF32", "#32FFC8"] as const;

export interface ReceivedCheer {
  at: string;
  avatarUrl: string | null;
  /** Which of my boards it is for. Null: for me, on every board that shows the day. */
  boardId: string | null;
  /** They checked in today or completed this week, and I haven't cheered it yet. */
  canCheer: boolean;
  /** "#RRGGBB", as on my board. */
  color: string;
  /** The day that was cheered, YYYY-MM-DD. */
  day: string;
  handle: string | null;
  id: string;
  name: string;
  seen: boolean;
  /** How often they cheered this day. */
  times: number;
  userId: string;
  /** For the week completed on that day. */
  week: boolean;
}

/** What a cheer is about: a day, or the week a friend completed, by its Monday. */
export type CheerOf = string | { week: string };

export interface SentCheer {
  /** In milliseconds: when all five can be given again. */
  backIn?: number;
  /** The board it is for. Null: for the person, and so for all their boards. */
  boardId: string | null;
  /** Empty for a week sent just now: the server knows on which day its goal was reached. */
  day: string;
  times: number;
  userId: string;
  /** The Monday of the completed week it is for. */
  week?: string;
}

export interface Cheers {
  available: boolean;
  /** How often one check-in can be cheered. Infinity: no limit. */
  mostADay: number;
  received: ReceivedCheer[];
  sent: SentCheer[];
}

export const NO_CHEERS: Cheers = { available: false, mostADay: 1, received: [], sent: [] };

type Row = Record<string, unknown>;
const rows = (value: unknown) => (Array.isArray(value) ? value.filter((row): row is Row => typeof row === "object" && row !== null) : []);
const text = (value: unknown) => (typeof value === "string" ? value : null);
const times = (value: unknown) => (typeof value === "number" && value >= 1 ? Math.floor(value) : 1);

export function readCheers(data: unknown): Cheers {
  const answer = (typeof data === "object" && data !== null ? data : {}) as Row;
  return {
    available: answer.available === true,
    // From a server that doesn't tell: once, as before.
    mostADay: answer.a_day === null ? Infinity : times(answer.a_day),
    received: rows(answer.received).map((row) => ({
      at: text(row.at) ?? "",
      avatarUrl: text(row.avatar_url),
      boardId: text(row.board_id),
      canCheer: row.can_cheer === true,
      color: readFriendColor(row.color, row.tint),
      day: text(row.day) ?? "",
      handle: text(row.handle),
      id: text(row.id) ?? "",
      name: text(row.name) ?? "Someone",
      seen: row.seen === true,
      times: times(row.times),
      userId: text(row.user_id) ?? "",
      week: row.week === true,
    })),
    sent: rows(answer.sent).map((row) => {
      const day = text(row.day) ?? "";
      return { boardId: text(row.board_id), day, times: times(row.times), userId: text(row.user_id) ?? "", ...(row.week === true ? { week: mondayOf(day) } : null), ...(typeof row.back_in === "number" && row.back_in > 0 ? { backIn: row.back_in * 1000 } : null) };
    }),
  };
}

/** The Monday of that day's week, "YYYY-MM-DD". */
export function mondayOf(day: string) {
  const at = Date.parse(`${day}T00:00:00Z`);
  return Number.isNaN(at) ? "" : new Date(at - ((new Date(at).getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10);
}

/** How often I cheered that day or week on this board, or the person for it. Without a board: any of theirs. */
export function timesCheered(cheers: Cheers, userId: string, of: CheerOf, boardId?: string | null) {
  const isIt = (sent: SentCheer) => (typeof of === "string" ? sent.day === of : sent.week === of.week);
  return cheers.sent.reduce((sum, sent) => (sent.userId === userId && isIt(sent) && (!boardId || !sent.boardId || sent.boardId === boardId) ? sum + sent.times : sum), 0);
}

export const hasCheered = (cheers: Cheers, userId: string, of: CheerOf, boardId?: string | null) => timesCheered(cheers, userId, of, boardId) > 0;

const isSame = (a: SentCheer, b: SentCheer) => a.userId === b.userId && a.boardId === b.boardId && (a.day && b.day ? a.day === b.day : a.week === b.week);

/** With these cheers sent, too. */
export function withSent(cheers: Cheers, sent: SentCheer[]): Cheers {
  return {
    ...cheers,
    received: cheers.received.map((cheer) => (sent.some(({ userId }) => userId === cheer.userId) ? { ...cheer, canCheer: false } : cheer)),
    sent: sent.reduce((all, next) => (all.some((was) => isSame(was, next)) ? all.map((was) => (isSame(was, next) ? { ...was, times: was.times + next.times } : was)) : [...all, next]), cheers.sent),
  };
}

/** Cheers that couldn't be sent, taken back. `before`: what was there when the first of them was tapped. */
export function withoutSent(cheers: Cheers, before: Cheers, failed: SentCheer[]): Cheers {
  const couldCheer = new Set(before.received.filter((cheer) => cheer.canCheer).map((cheer) => cheer.id));
  return {
    ...cheers,
    received: cheers.received.map((cheer) => (failed.some((sent) => sent.userId === cheer.userId) ? { ...cheer, canCheer: couldCheer.has(cheer.id) } : cheer)),
    sent: cheers.sent.flatMap((sent) => {
      const gone = failed.find((one) => isSame(one, sent));
      if (!gone) return [sent];
      const left = Math.max(sent.times - gone.times, before.sent.find((was) => isSame(was, sent))?.times ?? 0);
      return left > 0 ? [{ ...sent, times: left }] : [];
    }),
  };
}

const DAY_MS = 86_400_000;

/** The cheers one of my boards shows: its own, and those for me. */
export function cheersOnBoard(received: ReceivedCheer[], boardId: string | null) {
  return received.filter((cheer) => !cheer.boardId || cheer.boardId === boardId);
}

/** The number on Home: everybody who cheered today, by the phone's calendar, the latest first, each person once. */
export function cheersToday(received: ReceivedCheer[], now = Date.now()) {
  const people = new Set<string>();
  return received.filter((cheer) => {
    if (!(Date.parse(cheer.at) >= localDay(now)) || people.has(cheer.userId)) return false;
    people.add(cheer.userId);
    return true;
  });
}

/** "Mia", "Mia and Noah", "Mia and 2 others", by first name; each person once, also with two boards. */
export function whomToCheer(friends: { name: string; userId: string }[]) {
  const names = [...new Map(friends.map(({ name, userId }) => [userId, name.trim()])).values()];
  const short = names.map((name) => name.split(/\s+/)[0]);
  // Two of the same first name: then in full.
  const said = names.map((name, index) => (short.filter((other) => other === short[index]).length > 1 ? name : short[index]));
  return said.length > 2 ? `${said[0]} and ${said.length - 1} others` : said.join(" and ");
}

const localDay = (at: number) => {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
};

/** All cheers of one person under one title of the page. `at`: the latest. */
export type CheersOfPerson = Pick<ReceivedCheer, "at" | "avatarUrl" | "boardId" | "canCheer" | "handle" | "name" | "userId"> & { reason: string };

export const TIME_TITLES = ["Today", "Yesterday", "Last 7 days", "Earlier"] as const;

/** Under which of them it stands. */
export function timeTitle(at: string, now = Date.now()) {
  const back = Math.round((localDay(now) - localDay(Date.parse(at) || now)) / DAY_MS);
  return TIME_TITLES[back <= 0 ? 0 : back === 1 ? 1 : back < 7 ? 2 : 3];
}

/** Newest first, under its titles. Each person once under each, however often they cheered. `byBoard`: once for each of my boards. */
export function cheersByTime(received: ReceivedCheer[], now = Date.now(), byBoard = false) {
  const keyOf = (cheer: ReceivedCheer) => (byBoard ? `${cheer.userId} ${cheer.boardId ?? ""}` : cheer.userId);
  const groups = TIME_TITLES.map((title) => ({ cheers: received.filter((cheer) => timeTitle(cheer.at, now) === title), title }));
  return groups
    .filter((group) => group.cheers.length > 0)
    .map(({ cheers, title }) => ({
      people: [...new Set(cheers.map(keyOf))].map((key): CheersOfPerson => {
        const theirs = cheers.filter((cheer) => keyOf(cheer) === key);
        const { at, avatarUrl, boardId, canCheer, handle, name, userId } = theirs[0];
        return { at, avatarUrl, boardId, canCheer, handle, name, reason: cheerReason(theirs), userId };
      }),
      title,
    }));
}

/**
 * What one person cheered, and how often: "for your Monday", "3 cheers for your Monday", "4 cheers for 2 days".
 * Short, because "Cheer back" can stand beside it.
 */
export function cheerReason(cheers: Pick<ReceivedCheer, "day" | "times" | "week">[]) {
  const count = cheers.reduce((sum, cheer) => sum + cheer.times, 0);
  const often = count > 1 ? `${count} cheers ` : "";
  // The same day on two boards is one day.
  const days = [...new Set(cheers.map(({ day }) => day))];
  if (days.length > 1) return `${often}for ${days.length} ${cheers.every(({ week }) => week) ? "full weeks" : "days"}`;
  // A full week says more than the day that completed it.
  if (cheers.some(({ week }) => week)) return `${often}for your full week`;
  const date = new Date(`${days[0]}T12:00:00Z`);
  return `${often}for your ${Number.isNaN(date.getTime()) ? "check-in" : date.toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long" })}`;
}
