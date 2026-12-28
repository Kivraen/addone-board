// Cheers, without a screen: who can be cheered, what the page and the line on Home say. Pure: tested in tests/cheers.test.mjs.

/** The colors of the AddOne plus. The server gives each friend one of them for good (0 to 3). */
export const CHEER_COLORS = ["#FF3296", "#FF9632", "#C8FF32", "#32FFC8"] as const;

export interface ReceivedCheer {
  at: string;
  avatarUrl: string | null;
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

export interface Cheers {
  available: boolean;
  received: ReceivedCheer[];
  sent: { day: string; userId: string }[];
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
    sent: rows(answer.sent).map((row) => ({ day: text(row.day) ?? "", userId: text(row.user_id) ?? "" })),
  };
}

export const cheerColor = (color: number) => CHEER_COLORS[color] ?? CHEER_COLORS[0];

/** I cheered this person for that day. */
export function hasCheered(cheers: Cheers, userId: string, day: string) {
  return cheers.sent.some((sent) => sent.userId === userId && sent.day === day);
}

/** A cheer that couldn't be sent, taken back. `before`: what was there when it was tapped. */
export function withoutSent(cheers: Cheers, before: Cheers, userIds: string[], day: string): Cheers {
  const couldCheer = new Set(before.received.filter((cheer) => cheer.canCheer).map((cheer) => cheer.id));
  return {
    ...cheers,
    received: cheers.received.map((cheer) => (userIds.includes(cheer.userId) ? { ...cheer, canCheer: couldCheer.has(cheer.id) } : cheer)),
    sent: cheers.sent.filter((sent) => !(userIds.includes(sent.userId) && sent.day === day) || before.sent.some((was) => was.userId === sent.userId && was.day === day)),
  };
}

const DAY_MS = 86_400_000;

/** The line on Home: everybody who cheered in the last 24 hours, the latest first, each person once. */
export function latestCheers(cheers: Cheers, now = Date.now()) {
  const people = new Set<string>();
  return cheers.received.filter((cheer) => {
    if (!(now - Date.parse(cheer.at) < DAY_MS) || people.has(cheer.userId)) return false;
    people.add(cheer.userId);
    return true;
  });
}

/** "Mia", "Mia and Noah", "Mia and 2 others". */
export function whoCheered(cheers: Pick<ReceivedCheer, "name">[]) {
  if (cheers.length > 2) return `${cheers[0].name} and ${cheers.length - 1} others`;
  return cheers.map((cheer) => cheer.name).join(" and ");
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
