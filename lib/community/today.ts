// Who has checked in today, and in which order people stand on Following and
// Everyone. Pure, so the tests can load it on its own.

import type { SharedBoard } from "../../types/addone";
import type { CommunityBoard, CommunityPerson } from "./types";

const DAY_MS = 86_400_000;

type TodayBoard = Pick<SharedBoard, "days" | "lastActivityAt" | "lastCheckInAt" | "lastSnapshotAt" | "logicalToday" | "today">;

function localDate(at: Date) {
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
}

/**
 * The board's today is lit. A live board's day already follows its own clock.
 * A community board is a picture from its last contact without a time zone: a
 * day before mine counts only when the check-in itself was made on my day, so
 * a board that has been offline since yesterday doesn't read as done.
 */
export function checkedInToday(board: TodayBoard, now = new Date()): boolean {
  if (board.days[board.today.weekIndex]?.[board.today.dayIndex] !== true) return false;
  if (board.lastActivityAt === undefined || !board.logicalToday || board.logicalToday >= localDate(now)) return true;
  return board.lastActivityAt !== null && localDate(new Date(board.lastActivityAt)) === localDate(now);
}

/**
 * It is still yesterday where they are: the board reported on my day, and stood one day before it. After my midnight
 * that goes on for hours with a friend further west.
 */
export function isBehindMe({ lastActivityAt, logicalToday }: Pick<TodayBoard, "lastActivityAt" | "logicalToday">, now = new Date()): boolean {
  const mine = localDate(now);
  return Date.parse(mine) - Date.parse(logicalToday) === DAY_MS && !!lastActivityAt && localDate(new Date(lastActivityAt)) === mine;
}

type WeekBoard = TodayBoard & Pick<SharedBoard, "boardMode" | "weeklyTarget" | "weekTargets">;

/** The Monday of this week, once the board has all its days. Null: not yet, that week is over, or a habit without a goal. */
export function completedWeek(board: WeekBoard, now = new Date()): string | null {
  const { dayIndex, weekIndex } = board.today;
  const goal = board.weekTargets?.[weekIndex] || board.weeklyTarget;
  const at = Date.parse(board.logicalToday) - dayIndex * DAY_MS;
  if (board.boardMode === "simple" || !(goal > 0) || Number.isNaN(at) || (board.days[weekIndex]?.filter(Boolean).length ?? 0) < goal) return null;
  const day = (after: number) => new Date(at + after * DAY_MS).toISOString().slice(0, 10);
  // A board that is away stays in its week.
  return localDate(now) > day(6) && !isBehindMe(board, now) ? null : day(0);
}

/** What there is to cheer: today's check-in, by its day. A completed week alone is none. */
export const cheerOf = (board: TodayBoard, now = new Date()): string | null => (checkedInToday(board, now) ? board.logicalToday : null);

/** The last day that is lit on the board, in milliseconds. A report from the board alone says nothing about its owner. */
export function lastLitDay(board: TodayBoard): number {
  const { dayIndex, weekIndex } = board.today;
  const ago = board.days.flatMap((week, of) => week.flatMap((isLit, day) => (isLit ? (of - weekIndex) * 7 + dayIndex - day : [])));
  const latest = Math.min(...ago.filter((days) => days >= 0));
  return Number.isFinite(latest) ? (Date.parse(board.logicalToday) || 0) - latest * DAY_MS : 0;
}

/** Checked in today first, the latest one at the top, then the others by their last check-in. */
export function byCheckIn<T extends TodayBoard>(boards: T[], now = new Date()): T[] {
  return boards
    .map((board) => ({ at: Date.parse(board.lastCheckInAt ?? board.lastActivityAt ?? board.lastSnapshotAt ?? "") || 0, board, day: lastLitDay(board), done: checkedInToday(board, now) }))
    .sort((a, b) => Number(b.done) - Number(a.done) || (a.done ? 0 : b.day - a.day) || b.at - a.at)
    .map(({ board }) => board);
}

export interface FollowedPerson<T> {
  /** By habit, as everywhere. */
  boards: T[];
  /** The board to show first: their latest check-in. */
  front: string;
  key: string;
}

/** The boards of one person stand in this order on every page, so each one keeps its place in the row. */
export function byHabit<T>(boards: T[], habitOf: (board: T) => string | null): T[] {
  return [...boards].sort((a, b) => (habitOf(a) ?? "").localeCompare(habitOf(b) ?? ""));
}

/**
 * Following: each person once, the latest check-in on top. `before` is the
 * list as it stands on screen: a check-in made meanwhile moves nobody under a
 * finger, and someone followed meanwhile comes first.
 */
export function followedPeople<T extends TodayBoard & { habitName: string; id: string; ownerUserId?: string | null }>(boards: T[], before: Pick<FollowedPerson<T>, "front" | "key">[] = [], now = new Date()): FollowedPerson<T>[] {
  const stood = new Map(before.map(({ front, key }, index) => [key, { front, index }]));
  return byOwner(byCheckIn(boards, now))
    .map((theirs) => {
      const key = theirs[0].ownerUserId ?? theirs[0].id;
      const front = theirs.find(({ id }) => id === stood.get(key)?.front) ?? theirs[0];
      return { boards: byHabit(theirs, (board) => board.habitName), front: front.id, key };
    })
    .sort((a, b) => (stood.get(a.key)?.index ?? -1) - (stood.get(b.key)?.index ?? -1));
}

/** Counted by person: of someone with more boards, the first one in the list stands for them. */
export function onePerOwner<T extends { ownerUserId?: string | null }>(sorted: T[]): T[] {
  const seen = new Set<string>();
  return sorted.filter(({ ownerUserId }) => {
    if (!ownerUserId) return true;
    if (seen.has(ownerUserId)) return false;
    seen.add(ownerUserId);
    return true;
  });
}

/** One list of boards for each person, in the order the first of theirs stands in. A board without a known owner is on its own. */
export function byOwner<T extends { ownerUserId?: string | null }>(boards: T[]): T[][] {
  const groups = new Map<string, T[]>();
  return boards.flatMap((board) => {
    const known = board.ownerUserId ? groups.get(board.ownerUserId) : undefined;
    if (known) {
      known.push(board);
      return [];
    }
    const group = [board];
    if (board.ownerUserId) groups.set(board.ownerUserId, group);
    return [group];
  });
}

/** Everything in `boards`, then what only `more` has. */
export function withMoreBoards<T extends { boardId: string }>(boards: T[], more: T[]): T[] {
  const known = new Set(boards.map((board) => board.boardId));
  return [...boards, ...more.filter(({ boardId }) => !known.has(boardId) && known.add(boardId))];
}

/** A person's page before it is read, from their boards on a card that is already here. */
export function personFromBoards(boards: CommunityBoard[], handle: string): CommunityPerson | undefined {
  const theirs = boards.filter((board) => board.handle?.toLowerCase() === handle);
  const [first] = theirs;
  if (!first) return undefined;
  return {
    avatarUrl: first.avatarUrl ?? null,
    displayName: first.displayName,
    handle,
    hasPublicBoards: true,
    hasRequestBoards: false,
    publicBoards: theirs,
    relation: theirs.some((board) => board.isFollowing) ? "following" : "none",
    userId: first.ownerUserId,
  };
}

/**
 * Everyone is for meeting people, so it leaves out who I already follow.
 * Who is in the list already keeps their place until the page is opened again:
 * a newer order from the server doesn't move it under the reader. That goes for
 * someone followed from it too, with the button turned to Following. If the
 * board in front goes away, another one of theirs takes the place.
 */
export function toMeet<T extends { boardId: string; isFollowing: boolean; ownerUserId: string }>(boards: T[], before: Pick<T, "boardId" | "ownerUserId">[]): T[] {
  const byId = new Map(boards.map((board) => [board.boardId, board]));
  const kept = before.flatMap(({ boardId, ownerUserId }) => byId.get(boardId) ?? boards.find((board) => board.ownerUserId === ownerUserId) ?? []);
  const keptIds = new Set(kept.map((board) => board.boardId));
  return [...kept, ...boards.filter((board) => !board.isFollowing && !keptIds.has(board.boardId))];
}

/** The boards on one person's card: the one that stands for them and their others in this list. */
export function boardsOnCard<T extends { boardId: string; habitName: string | null; ownerUserId: string }>(first: T, boards: T[]): T[] {
  return byHabit(withMoreBoards([first], boards.filter((board) => board.ownerUserId === first.ownerUserId)), (board) => board.habitName);
}

/** A followed board by its owner's name, @username or habit. */
export function matchesPerson(text: string, person: { habit: string; handle: string | null; name: string }): boolean {
  const fold = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const wanted = fold(text.trim());
  if (wanted.startsWith("@")) return fold(person.handle ?? "").startsWith(wanted.slice(1));
  return [person.name, person.handle ?? "", person.habit].some((value) => fold(value).includes(wanted));
}

/** Names that more than one of these people has: there the @username says who is who. */
export function namesOfSeveral(people: { boards: Pick<SharedBoard, "ownerName">[] }[]): Set<string> {
  const names = people.map(({ boards }) => boards[0].ownerName);
  const plain = (name: string) => name.trim().toLowerCase();
  return new Set(names.filter((name, index) => names.some((other, at) => at !== index && plain(other) === plain(name))));
}
