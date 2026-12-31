import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

// lib/community/today.ts is pure: transpile it and load it on its own.
const dir = await mkdtemp(path.join(os.tmpdir(), "addone-today-"));
const source = await readFile(path.resolve("lib/community/today.ts"), "utf8");
await writeFile(
  path.join(dir, "today.mjs"),
  ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText,
);
const { boardsOnCard, byCheckIn, byHabit, byOwner, checkedInToday, cheerOf, completedWeek, followedPeople, matchesPerson, namesOfSeveral, onePerOwner, personFromBoards, toMeet, withMoreBoards } = await import(pathToFileURL(path.join(dir, "today.mjs")).href);
test.after(() => rm(dir, { force: true, recursive: true }));

const now = new Date(2026, 11, 23, 8, 0);
const at = (day, hour) => new Date(2026, 11, day, hour, 0).toISOString();
const board = (lit, more = {}) => ({ days: [[lit, false]], today: { weekIndex: 0, dayIndex: 0 }, logicalToday: "2026-12-23", ...more });

test("a live board follows its own day", () => {
  assert.equal(checkedInToday(board(true, { logicalToday: "2026-12-22" }), now), true);
  assert.equal(checkedInToday(board(false), now), false);
});

test("a community board that is offline since yesterday has not checked in today", () => {
  assert.equal(checkedInToday(board(true, { logicalToday: "2026-12-22", lastActivityAt: at(22, 22) }), now), false);
  assert.equal(checkedInToday(board(true, { logicalToday: "2026-12-22", lastActivityAt: null }), now), false);
});

test("a check-in on my day counts, also where it is still yesterday", () => {
  assert.equal(checkedInToday(board(true, { logicalToday: "2026-12-22", lastActivityAt: at(23, 2) }), now), true);
  assert.equal(checkedInToday(board(true, { lastActivityAt: at(23, 7) }), now), true);
});

test("the latest check-in comes first, who hasn't yet comes last", () => {
  const list = [
    board(false, { id: "waiting", lastSnapshotAt: at(23, 8) }),
    board(true, { id: "early", lastActivityAt: at(23, 5) }),
    board(true, { id: "late", lastSnapshotAt: at(23, 7) }),
  ];
  assert.deepEqual(byCheckIn(list, now).map((item) => item.id), ["late", "early", "waiting"]);
});

test("a board that only reported again doesn't pass a later check-in", () => {
  const list = [
    board(true, { id: "reported", lastActivityAt: at(23, 8), lastCheckInAt: at(23, 5) }),
    board(true, { id: "pressed", lastActivityAt: at(23, 7), lastCheckInAt: at(23, 7) }),
  ];
  assert.deepEqual(byCheckIn(list, now).map((item) => item.id), ["pressed", "reported"]);
});

test("who hasn't checked in yet stands by their last check-in, not by when the board was last online", () => {
  const twoWeeks = (thisWeek, lastWeek, more) => ({ days: [thisWeek, lastWeek], today: { weekIndex: 0, dayIndex: 2 }, logicalToday: "2026-12-23", ...more });
  const none = [false, false, false];
  const list = [
    twoWeeks(none, none, { id: "never", lastSnapshotAt: at(23, 8) }),
    twoWeeks(none, [false, false, true], { id: "last-week", lastSnapshotAt: at(23, 8) }),
    twoWeeks([false, true, false], none, { id: "yesterday", lastActivityAt: at(23, 1) }),
    // Offline for days: its today is not mine.
    twoWeeks([false, true, false], none, { id: "old-picture", logicalToday: "2026-12-20", lastActivityAt: at(20, 1) }),
  ];
  assert.deepEqual(byCheckIn(list, now).map((item) => item.id), ["yesterday", "old-picture", "last-week", "never"]);
});

test("Following stands still while it is open: a check-in and someone new move nobody", () => {
  const sam = [board(false, { id: "sam-1", ownerUserId: "sam" }), board(true, { id: "sam-2", ownerUserId: "sam", lastActivityAt: at(23, 6) })];
  const jo = board(true, { id: "jo-1", ownerUserId: "jo", lastActivityAt: at(23, 5) });
  const named = (list) => list.map((item) => ({ habitName: item.id, ...item }));
  const short = (people) => people.map(({ boards, front, key }) => [key, front, boards.map(({ id }) => id).join()]);
  const opened = followedPeople(named([jo, ...sam]), [], now);
  // The board checked in is in front, and keeps its place in the row.
  assert.deepEqual(short(opened), [["sam", "sam-2", "sam-1,sam-2"], ["jo", "jo-1", "jo-1"]]);

  const later = [{ ...jo, lastActivityAt: at(23, 7) }, { ...sam[0], days: [[true]], lastActivityAt: at(23, 7) }, sam[1], board(false, { id: "new", ownerUserId: "ines" })];
  assert.deepEqual(short(followedPeople(named(later), opened, now)), [["ines", "new", "new"], ["sam", "sam-2", "sam-1,sam-2"], ["jo", "jo-1", "jo-1"]]);
  assert.deepEqual(short(followedPeople(named(later), [], now)).map(([key]) => key), ["jo", "sam", "ines"]);
  // The board in front is gone.
  assert.deepEqual(short(followedPeople(named([jo, sam[0]]), opened, now)), [["sam", "sam-1", "sam-1"], ["jo", "jo-1", "jo-1"]]);
});

test("someone with two boards counts once, as checked in when one of them is", () => {
  const list = [
    board(false, { id: "sam-1", ownerUserId: "sam", lastSnapshotAt: at(23, 8) }),
    board(true, { id: "jo", ownerUserId: "jo", lastActivityAt: at(23, 5) }),
    board(true, { id: "sam-2", ownerUserId: "sam", lastActivityAt: at(23, 7) }),
    board(false, { id: "unknown-1", ownerUserId: null }),
    board(false, { id: "unknown-2" }),
  ];
  assert.deepEqual(onePerOwner(byCheckIn(list, now)).map((item) => item.id), ["sam-2", "jo", "unknown-1", "unknown-2"]);
});

test("Everyone shows a person once, in place", () => {
  const list = [
    { boardId: "sam-1", ownerUserId: "sam", isFollowing: false },
    { boardId: "jo-1", ownerUserId: "jo", isFollowing: false },
    { boardId: "sam-2", ownerUserId: "sam", isFollowing: false },
  ];
  const ids = (boards) => boards.map((item) => item.boardId);
  assert.deepEqual(ids(onePerOwner(toMeet(list, []))), ["sam-1", "jo-1"]);
  // Sam's other board is used next: the card under the reader stays the one it was.
  const later = [list[2], list[0], list[1]];
  assert.deepEqual(ids(onePerOwner(toMeet(later, [list[0], list[1]]))), ["sam-1", "jo-1"]);
  // The board in front was hidden: another one of Sam's stands in the same place.
  assert.deepEqual(ids(onePerOwner(toMeet([list[1], list[2]], [list[0], list[1]]))), ["sam-2", "jo-1"]);
  // Both are gone, and with them Sam.
  assert.deepEqual(ids(onePerOwner(toMeet([list[1]], [list[0], list[1]]))), ["jo-1"]);
});

test("a person's card holds all their boards, in the same order as everywhere", () => {
  const item = (boardId) => ({ boardId, habitName: boardId, ownerUserId: boardId.split("-")[0] });
  const card = (first, list) => boardsOnCard(item(first), list.map(item)).map((board) => board.boardId);
  assert.deepEqual(card("jo-1", ["sam-1", "jo-1", "sam-2"]), ["jo-1"]);
  // Whichever was used last, and also when the first one isn't in the list.
  assert.deepEqual(card("sam-2", ["sam-3", "jo-1", "sam-2", "sam-1"]), ["sam-1", "sam-2", "sam-3"]);
  assert.deepEqual(card("sam-2", ["sam-1"]), ["sam-1", "sam-2"]);
  assert.deepEqual(byHabit([{ habit: "Yoga" }, { habit: null }, { habit: "Élan" }, { habit: "gym" }], ({ habit }) => habit).map(({ habit }) => habit), [null, "Élan", "gym", "Yoga"]);
});

test("Everyone leaves out who I follow, and keeps someone followed there in place", () => {
  const people = (followed) => ["f", "a", "b", "c"].map((boardId) => ({ boardId, isFollowing: followed.includes(boardId), ownerUserId: boardId }));
  const ids = (list) => list.map((item) => item.boardId);
  const first = toMeet(people(["f"]), []);
  assert.deepEqual(ids(first), ["a", "b", "c"]);
  // The server now lists b first, with the people I follow.
  const again = people(["f", "b"]).sort((x, y) => Number(y.isFollowing) - Number(x.isFollowing));
  assert.deepEqual(ids(toMeet(again, first)), ["a", "b", "c"]);
  assert.deepEqual(ids(toMeet(again, [])), ["a", "c"]);
});

test("a newer order from the server doesn't move who is on screen", () => {
  const list = (...names) => names.map((boardId) => ({ boardId, isFollowing: false, ownerUserId: boardId }));
  const ids = (boards) => boards.map((item) => item.boardId);
  assert.deepEqual(ids(toMeet(list("c", "new", "a"), list("a", "b", "c"))), ["a", "c", "new"]);
});

test("Following shows each person once, with all their boards", () => {
  const list = [
    { id: "sam-1", ownerUserId: "sam" },
    { id: "jo-1", ownerUserId: "jo" },
    { id: "unknown-1", ownerUserId: null },
    { id: "sam-2", ownerUserId: "sam" },
    { id: "unknown-2" },
  ];
  assert.deepEqual(byOwner(list).map((theirs) => theirs.map((item) => item.id)), [["sam-1", "sam-2"], ["jo-1"], ["unknown-1"], ["unknown-2"]]);
  assert.deepEqual(byOwner([]), []);
});

test("a board that I see twice is there once, as the first list has it", () => {
  const boards = withMoreBoards([{ boardId: "a", from: "everyone" }], [{ boardId: "b", from: "mine" }, { boardId: "a", from: "mine" }, { boardId: "b", from: "again" }]);
  assert.deepEqual(boards, [{ boardId: "a", from: "everyone" }, { boardId: "b", from: "mine" }]);
});

test("a followed board is found by name, @username or habit", () => {
  const ines = { name: "Inés García", handle: "ines_g", habit: "Piano" };
  for (const text of ["ines", "garcia", "@ines", "ines_g", "piano", " PIA "]) assert.equal(matchesPerson(text, ines), true, text);
  for (const text of ["@garcia", "@piano", "sam"]) assert.equal(matchesPerson(text, ines), false, text);
});

test("a person's page starts with what the cards already show, and only with that person", () => {
  const shown = (boardId, handle, more = {}) => ({ boardId, displayName: "Leo", handle, isFollowing: false, ownerUserId: `u-${handle}`, ...more });
  const person = personFromBoards([shown("a", "Leo"), shown("b", "mia"), shown("c", "leo"), shown("d", null)], "leo");
  assert.deepEqual(person.publicBoards.map(({ boardId }) => boardId), ["a", "c"]);
  assert.equal(person.relation, "none");
  assert.equal(personFromBoards([shown("a", "leo", { isFollowing: true })], "leo").relation, "following");
  assert.equal(personFromBoards([shown("b", "mia")], "leo"), undefined);
});

test("only a check-in of today can be cheered, also in a completed week", () => {
  const now = new Date(2026, 11, 31, 12);
  const week = (lit, more = {}) => ({ boardMode: "goal", days: [[0, 1, 2, 3, 4, 5, 6].map((day) => lit.includes(day))], logicalToday: "2026-12-31", today: { weekIndex: 0, dayIndex: 3 }, weekTargets: null, weeklyTarget: 2, ...more });
  assert.deepEqual([cheerOf(week([0, 2]), now), cheerOf(week([0, 2, 3]), now), cheerOf(week([3]), now)], [null, "2026-12-31", "2026-12-31"]);
  // Complete; not enough days; no goal; a lower goal kept for this week.
  assert.deepEqual([week([0, 2]), week([0]), week([0, 2], { boardMode: "simple" }), week([0], { weekTargets: [1] })].map((board) => completedWeek(board, now)), ["2026-12-28", null, null, "2026-12-28"]);
  // Away since then: its week counts until Sunday.
  assert.deepEqual([completedWeek(week([0, 2]), new Date(2027, 0, 3, 23)), completedWeek(week([0, 2]), new Date(2027, 0, 4, 1))], ["2026-12-28", null]);
});

test("a name that two people have is told apart", () => {
  const person = (...names) => ({ boards: names.map((ownerName) => ({ ownerName })) });
  assert.deepEqual([...namesOfSeveral([person("Sam Rivera", "Sam Rivera"), person("Alex Kim"), person("alex kim ")])], ["Alex Kim", "alex kim "]);
  assert.equal(namesOfSeveral([person("Sam Rivera", "Sam Rivera"), person("Alex Kim")]).size, 0);
});
