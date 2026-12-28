// Who has checked in today, and in which order people stand on Following and
// Everyone. Pure, so the tests can load it on its own.

import type { SharedBoard } from "../../types/addone";

type TodayBoard = Pick<SharedBoard, "days" | "lastActivityAt" | "lastSnapshotAt" | "logicalToday" | "today">;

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

/** Checked in first, the latest one at the top, then the ones still to come. */
export function byCheckIn<T extends TodayBoard>(boards: T[], now = new Date()): T[] {
  const latest = (board: T) => Date.parse(board.lastActivityAt ?? board.lastSnapshotAt ?? "") || 0;
  return boards
    .map((board) => ({ board, done: checkedInToday(board, now) }))
    .sort((a, b) => Number(b.done) - Number(a.done) || latest(b.board) - latest(a.board))
    .map(({ board }) => board);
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

/**
 * Everyone is for meeting people, so it leaves out who I already follow.
 * Who is in the list already keeps their place until the page is opened again:
 * a newer order from the server doesn't move it under the reader. That goes for
 * someone followed from it too, with the button turned to Following.
 */
export function toMeet<T extends { boardId: string; isFollowing: boolean }>(boards: T[], before: string[]): T[] {
  const byId = new Map(boards.map((board) => [board.boardId, board]));
  const kept = new Set(before);
  return [...before.flatMap((boardId) => byId.get(boardId) ?? []), ...boards.filter((board) => !board.isFollowing && !kept.has(board.boardId))];
}

/**
 * The boards on one person's card: the one that stands for them, then their
 * others in this list. `before` is the card as it was: a newer order from the
 * server doesn't move a board under the reader, and one read later goes last.
 */
export function boardsOnCard<T extends { boardId: string; ownerUserId: string }>(first: T, boards: T[], before: string[]): T[] {
  const theirs = new Map(boards.filter((board) => board.ownerUserId === first.ownerUserId).map((board) => [board.boardId, board]));
  theirs.set(first.boardId, first);
  const order = new Set([first.boardId, ...before, ...theirs.keys()]);
  return [...order].flatMap((boardId) => theirs.get(boardId) ?? []);
}

/** First names in a small space; the @username where two people share one. */
export function shortName(person: { handle: string | null; name: string }, everyone: string[]): string {
  const first = (name: string) => name.trim().split(/\s+/)[0] ?? name;
  const mine = first(person.name);
  return person.handle && everyone.filter((name) => first(name) === mine).length > 1 ? `@${person.handle}` : mine;
}

/** A followed board by its owner's name, @username or habit. */
export function matchesPerson(text: string, person: { habit: string; handle: string | null; name: string }): boolean {
  const fold = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const wanted = fold(text.trim());
  if (wanted.startsWith("@")) return fold(person.handle ?? "").startsWith(wanted.slice(1));
  return [person.name, person.handle ?? "", person.habit].some((value) => fold(value).includes(wanted));
}
