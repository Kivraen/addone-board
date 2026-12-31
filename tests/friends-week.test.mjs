import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

// Both files are pure: transpile them and load them on their own.
const dir = await mkdtemp(path.join(os.tmpdir(), "addone-week-"));
for (const name of ["today", "week"]) {
  const { outputText } = ts.transpileModule(await readFile(path.resolve(`lib/community/${name}.ts`), "utf8"), { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } });
  await writeFile(path.join(dir, `${name}.mjs`), outputText.replace('"./today"', '"./today.mjs"'));
}
const { friendWeek, weekRank, weekText } = await import(pathToFileURL(path.join(dir, "week.mjs")).href);
test.after(() => rm(dir, { force: true, recursive: true }));

// December 23, 2026 is a Wednesday.
const on = (day) => new Date(2026, 11, day, 12, 0);
const LETTERS = "MTWTFSS";
/** "MT-----": lit on Monday and Tuesday. */
const week = (lit, { day = 23, before = "MTWTFSS", ...more } = {}) => {
  const row = (text) => [...text].map((letter, index) => letter === LETTERS[index]);
  return { days: [row(lit), row(before)], logicalToday: `2026-12-${day}`, today: { dayIndex: day - 21, weekIndex: 0 }, weeklyTarget: 5, weekTargets: null, ...more };
};

test("counts the week against its goal", () => {
  const read = friendWeek(week("MT-----"), on(23));
  assert.deepEqual([read.count, read.goal, read.done, read.today, read.isTight], [2, 5, false, 2, false]);
  assert.equal(weekText(read), "2 of 5");
  assert.equal(weekText(friendWeek(week("MTW----", { weeklyTarget: 3 }), on(23))), "Goal reached");
  assert.equal(weekText(friendWeek(week("MTW----", { weekTargets: [4, 3] }), on(23))), "3 of 4");
});

test("without a goal it counts the days", () => {
  assert.equal(weekText(friendWeek(week("-T-----", { boardMode: "simple" }), on(23))), "1 day");
  assert.equal(weekText(friendWeek(week("MTW----", { boardMode: "simple" }), on(23))), "3 days");
  assert.equal(friendWeek(week("-------", { boardMode: "simple" }), on(23)).isTight, false);
});

test("says so when every day that is left is needed, and only then", () => {
  assert.equal(weekText(friendWeek(week("-------"), on(23))), "Needs every day");
  assert.equal(friendWeek(week("M------"), on(23)).isTight, false, "one day can still be missed");
  assert.equal(friendWeek(week("-------", { weeklyTarget: 6 }), on(23)).isTight, false, "the goal is out of reach");
  assert.equal(friendWeek(week("MT-----", { weeklyTarget: 7 }), on(23)).isTight, false, "nothing was missed");
  assert.equal(friendWeek(week("--W----"), on(23)).isTight, false, "today is done");
  assert.equal(weekText(friendWeek(week("MTWT---", { day: 27 }), on(27))), "Needs today");
});

test("a board that is away: the days since then have gone by", () => {
  const away = week("M------", { day: 21, lastActivityAt: on(21).toISOString() });
  const read = friendWeek(away, on(24));
  assert.deepEqual([read.count, read.today, read.done, weekText(read)], [1, 3, false, "Needs every day"]);
  const old = friendWeek(away, on(29));
  assert.deepEqual([old.count, old.today, old.done, old.days.some(Boolean)], [0, 1, false, false]);
});

test("a board that is already in tomorrow keeps its day", () => {
  assert.equal(friendWeek(week("MTW----", { day: 24 }), on(23)).today, 3);
});

test("the face stays when a friend's first board leaves the list, and another board's cheer isn't played again", async () => {
  const [list, rows, face] = await Promise.all(["friends-week", "week-list", "cheered-face"].map((name) => readFile(path.resolve(`components/cheers/${name}.tsx`), "utf8")));
  assert.match(list, /keyOf=\{\(\{ board \}\) => \(board === boards\[0\]\.board \? `top \$\{top\}` : keyOfBoard\(board\)\)\}/);
  // The place among their boards, not in the list, where a row that folds away still counts. The button starts fresh.
  assert.match(list, /const of = boards\.findIndex/);
  assert.match(rows, /<FriendButton key=\{keyOfBoard\(board\)\}/);
  assert.match(rows, /<CheeredFace cheered=\{isCheered\} of=\{keyOfBoard\(board\)\}/);
  assert.match(face, /before\.current\.of === of/);
});

test("whose week is about to be lost comes first, who has been quiet last", () => {
  const rank = (lit, more) => weekRank(friendWeek(week(lit, more), on(23)));
  assert.deepEqual([rank("-------"), rank("MT-----"), rank("MTW----"), rank("MT-----", { weeklyTarget: 2 }), rank("-------", { before: "-------" })], [0, 1, 2, 2, 3]);
});

test("just after my midnight a friend further west is still in yesterday, also when that was a Sunday", () => {
  // Monday, December 28, half past midnight here; there it is Sunday afternoon.
  const monday = new Date(2026, 11, 28, 0, 30);
  const there = week("MTWT---", { day: 27, lastActivityAt: new Date(2026, 11, 28, 0, 10).toISOString() });
  const read = friendWeek(there, monday);
  assert.deepEqual([read.count, read.today, weekText(read)], [4, 6, "Needs today"]);
  const reached = friendWeek({ ...there, weeklyTarget: 4 }, monday);
  assert.deepEqual([reached.count, reached.isReached, reached.today], [4, true, 6]);
  // The same board, not heard of since yesterday: there may be a new week by now.
  const silent = friendWeek({ ...there, lastActivityAt: new Date(2026, 11, 27, 20, 0).toISOString() }, monday);
  assert.deepEqual([silent.count, silent.today, silent.isReached], [0, 0, false]);
});
