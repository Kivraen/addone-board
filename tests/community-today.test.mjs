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
const { boardsOnCard, byCheckIn, checkedInToday, matchesPerson, onePerOwner, shortName, toMeet } = await import(pathToFileURL(path.join(dir, "today.mjs")).href);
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
  assert.deepEqual(ids(onePerOwner(toMeet(later, ["sam-1", "jo-1"]))), ["sam-1", "jo-1"]);
});

test("a person's card holds all their boards, and none changes place while it is read", () => {
  const item = (boardId) => ({ boardId, ownerUserId: boardId.split("-")[0] });
  const card = (first, list, before) => boardsOnCard(item(first), list.map(item), before).map((board) => board.boardId);
  assert.deepEqual(card("jo-1", ["sam-1", "jo-1", "sam-2"], []), ["jo-1"]);
  assert.deepEqual(card("sam-1", ["sam-1", "jo-1", "sam-2"], []), ["sam-1", "sam-2"]);
  // The second board is used, and a third one is read further down the list.
  assert.deepEqual(card("sam-1", ["sam-3", "sam-2", "sam-1"], ["sam-1", "sam-2"]), ["sam-1", "sam-2", "sam-3"]);
  // One was hidden since then, also when it was the first one.
  assert.deepEqual(card("sam-1", ["sam-3", "sam-1"], ["sam-1", "sam-2", "sam-3"]), ["sam-1", "sam-3"]);
  assert.deepEqual(card("sam-3", ["sam-3", "sam-2"], ["sam-1", "sam-2", "sam-3"]), ["sam-3", "sam-2"]);
});

test("Everyone leaves out who I follow, and keeps someone followed there in place", () => {
  const people = (followed) => ["f", "a", "b", "c"].map((boardId) => ({ boardId, isFollowing: followed.includes(boardId) }));
  const ids = (list) => list.map((item) => item.boardId);
  const first = ids(toMeet(people(["f"]), []));
  assert.deepEqual(first, ["a", "b", "c"]);
  // The server now lists b first, with the people I follow.
  const again = people(["f", "b"]).sort((x, y) => Number(y.isFollowing) - Number(x.isFollowing));
  assert.deepEqual(ids(toMeet(again, first)), ["a", "b", "c"]);
  assert.deepEqual(ids(toMeet(again, [])), ["a", "c"]);
});

test("a newer order from the server doesn't move who is on screen", () => {
  const list = (...names) => names.map((boardId) => ({ boardId, isFollowing: false }));
  const ids = (boards) => boards.map((item) => item.boardId);
  assert.deepEqual(ids(toMeet(list("c", "new", "a"), ["a", "b", "c"])), ["a", "c", "new"]);
});

test("two people with one first name are told apart by @username", () => {
  const names = ["Sam Rivera", "Sam Hill", "Jo Park"];
  assert.equal(shortName({ name: "Sam Hill", handle: "samhill" }, names), "@samhill");
  assert.equal(shortName({ name: "Jo Park", handle: "jo" }, names), "Jo");
  assert.equal(shortName({ name: "Sam Hill", handle: null }, names), "Sam");
});

test("a followed board is found by name, @username or habit", () => {
  const ines = { name: "Inés García", handle: "ines_g", habit: "Piano" };
  for (const text of ["ines", "garcia", "@ines", "ines_g", "piano", " PIA "]) assert.equal(matchesPerson(text, ines), true, text);
  for (const text of ["@garcia", "@piano", "sam"]) assert.equal(matchesPerson(text, ines), false, text);
});
