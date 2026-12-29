// Cheers, without a screen: who can be cheered, what the page and the line on Home say. Pure: tested in tests/cheers.test.mjs.

/** The colors of the AddOne plus. The server gives each friend one of them for good (0 to 3). */
export const CHEER_COLORS = ["#FF3296", "#FF9632", "#C8FF32", "#32FFC8"] as const;

export interface ReceivedCheer {
  at: string;
  avatarUrl: string | null;
  /** Which of my boards it is for. Null: for me, on every board that shows the day. */
  boardId: string | null;
  /** They checked in today or completed this week, and I haven't cheered it yet. */
  canCheer: boolean;
  color: number;
  /** The day that was cheered, YYYY-MM-DD. */
  day: string;
  handle: string | null;
  id: string;
  name: string;
  seen: boolean;
  userId: string;
  /** For the week completed on that day. */
  week: boolean;
}

export interface SentCheer {
  /** The board it is for. Null: for the person, and so for all their boards. */
  boardId: string | null;
  day: string;
  userId: string;
}

export interface Cheers {
  available: boolean;
  received: ReceivedCheer[];
  sent: SentCheer[];
}

export const NO_CHEERS: Cheers = { available: false, received: [], sent: [] };

type Row = Record<string, unknown>;
const rows = (value: unknown) => (Array.isArray(value) ? value.filter((row): row is Row => typeof row === "object" && row !== null) : []);
const text = (value: unknown) => (typeof value === "string" ? value : null);

export function readCheers(data: unknown): Cheers {
  const answer = (typeof data === "object" && data !== null ? data : {}) as Row;
  return {
    available: answer.available === true,
    received: rows(answer.received).map((row) => ({
      at: text(row.at) ?? "",
      avatarUrl: text(row.avatar_url),
      boardId: text(row.board_id),
      canCheer: row.can_cheer === true,
      color: typeof row.color === "number" ? row.color : 0,
      day: text(row.day) ?? "",
      handle: text(row.handle),
      id: text(row.id) ?? "",
      name: text(row.name) ?? "Someone",
      seen: row.seen === true,
      userId: text(row.user_id) ?? "",
      week: row.week === true,
    })),
    sent: rows(answer.sent).map((row) => ({ boardId: text(row.board_id), day: text(row.day) ?? "", userId: text(row.user_id) ?? "" })),
  };
}

export const cheerColor = (color: number) => CHEER_COLORS[color] ?? CHEER_COLORS[0];

/** I cheered that day on this board, or the person for it. Without a board: any of theirs. */
export function hasCheered(cheers: Cheers, userId: string, day: string, boardId?: string | null) {
  return cheers.sent.some((sent) => sent.userId === userId && sent.day === day && (!boardId || !sent.boardId || sent.boardId === boardId));
}

const isSame = (a: SentCheer, b: SentCheer) => a.userId === b.userId && a.day === b.day && a.boardId === b.boardId;

/** A cheer that couldn't be sent, taken back. `before`: what was there when it was tapped. */
export function withoutSent(cheers: Cheers, before: Cheers, failed: SentCheer[]): Cheers {
  const couldCheer = new Set(before.received.filter((cheer) => cheer.canCheer).map((cheer) => cheer.id));
  return {
    ...cheers,
    received: cheers.received.map((cheer) => (failed.some((sent) => sent.userId === cheer.userId) ? { ...cheer, canCheer: couldCheer.has(cheer.id) } : cheer)),
    sent: cheers.sent.filter((sent) => !failed.some((gone) => isSame(gone, sent)) || before.sent.some((was) => isSame(was, sent))),
  };
}

const DAY_MS = 86_400_000;

/** The cheers one of my boards shows: its own, and those for me. */
export function cheersOnBoard(received: ReceivedCheer[], boardId: string | null) {
  return received.filter((cheer) => !cheer.boardId || cheer.boardId === boardId);
}

/** The badge on Home: everybody who cheered in the last 24 hours, the latest first, each person once. */
export function latestCheers(received: ReceivedCheer[], now = Date.now()) {
  const people = new Set<string>();
  return received.filter((cheer) => {
    if (!(now - Date.parse(cheer.at) < DAY_MS) || people.has(cheer.userId)) return false;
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

/** The page, newest first: Today, Yesterday, This week, Earlier. */
export function cheersByTime(received: ReceivedCheer[], now = Date.now()) {
  const titles = ["Today", "Yesterday", "Last 7 days", "Earlier"];
  const groups = titles.map((title): { cheers: ReceivedCheer[]; title: string } => ({ cheers: [], title }));
  for (const cheer of received) {
    const back = Math.round((localDay(now) - localDay(Date.parse(cheer.at) || now)) / DAY_MS);
    groups[back <= 0 ? 0 : back === 1 ? 1 : back < 7 ? 2 : 3].cheers.push(cheer);
  }
  return groups.filter((group) => group.cheers.length > 0);
}

/** What they cheered. */
export function cheerReason(cheer: Pick<ReceivedCheer, "day" | "week">) {
  if (cheer.week) return "for your full week";
  const date = new Date(`${cheer.day}T12:00:00Z`);
  return Number.isNaN(date.getTime()) ? "for your check-in" : `for your ${date.toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long" })}`;
}
