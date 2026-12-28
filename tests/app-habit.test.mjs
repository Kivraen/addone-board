// A habit without a board: what a new board does with it.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

const dir = await mkdtemp(path.join(os.tmpdir(), "addone-app-habit-"));
after(() => rm(dir, { force: true, recursive: true }));
const file = path.join(dir, "app-habit.mjs");
const options = { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } };
await writeFile(path.join(dir, "device-command-messages.mjs"), ts.transpileModule(await readFile("lib/device-command-messages.ts", "utf8"), options).outputText);
await writeFile(
  file,
  ts.transpileModule(await readFile("lib/app-habit.ts", "utf8"), options).outputText.replaceAll("@/lib/device-command-messages", "./device-command-messages.mjs"),
);
const { APP_HABIT_REFUSALS, appHabitForNewBoard, appHabitMoveProblem, BoardHasDaysError, createAppHabitStarter, isMoveAskedAgain } = await import(pathToFileURL(file).href);
const { plainProblem } = await import(pathToFileURL(path.join(dir, "device-command-messages.mjs")).href);

const ADDED = "2026-12-26T10:00:00Z";
const days = Array.from({ length: 21 }, () => Array(7).fill(false));
const habit = { accountRemovalState: "active", boardId: "habit-days", days, id: "habit", inApp: true, name: "Read", recordedDaysTotal: 12 };
const board = { accountRemovalState: "active", boardId: "empty", days, id: "board", lastReportAt: "2026-12-26T10:00:04+00:00", name: "Main habit", recordedDaysTotal: 0 };

test("an empty new board takes the habit from the app without a question", () => {
  assert.deepEqual(appHabitForNewBoard([habit, board], board, ADDED), { boardId: "habit-days", deviceId: "habit", name: "Read", way: "move" });
  // Started a minute ago, nothing pressed yet: it moves all the same.
  assert.equal(appHabitForNewBoard([{ ...habit, recordedDaysTotal: 0 }, board], board, ADDED).way, "move");
});

test("a board with days of its own is asked about, because a move replaces them", () => {
  const lit = days.map((week, back) => (back === 3 ? [true, ...week.slice(1)] : week));
  // The count can be older than the report, and the report older than the count.
  for (const own of [{ recordedDaysTotal: 3 }, { days: lit }, { dayLog: { "2026-12-01": true } }, { lastReportAt: null, recordedDaysTotal: 3 }]) {
    const used = { ...board, ...own };
    assert.equal(appHabitForNewBoard([habit, used], used, ADDED).way, "ask", JSON.stringify(own).slice(0, 40));
  }
  assert.equal(appHabitForNewBoard([habit, board], { ...board, dayLog: { "2026-12-01": false } }, ADDED).way, "move");
});

test("a board that hasn't said which days it holds is waited for, never taken as empty", () => {
  for (const lastReportAt of [null, undefined, ADDED, "2026-12-26T09:59:59Z", "not a date"]) {
    assert.equal(appHabitForNewBoard([habit, board], { ...board, lastReportAt }, ADDED).way, "wait", String(lastReportAt));
  }
  for (const addedAt of [null, undefined, ""]) assert.equal(appHabitForNewBoard([habit, board], board, addedAt).way, "wait", String(addedAt));
});

test("without a habit in the app nothing changes for a new board", () => {
  assert.equal(appHabitForNewBoard([board], board, ADDED), null);
  assert.equal(appHabitForNewBoard([{ ...habit, inApp: false }, board], board, ADDED), null);
  assert.equal(appHabitForNewBoard([{ ...habit, accountRemovalState: "pending_device_reset" }, board], board, ADDED), null);
  assert.equal(appHabitForNewBoard([habit], habit, ADDED), null, "the habit is no new board for itself");
});

test("a move the server refuses is told in words, and days on the board are asked about", async () => {
  const sql = await readFile("supabase/migrations/20261226120000_app_habit.sql", "utf8");
  const days = "This board has days of its own.";
  const gone = "This habit is no longer in the app.";
  for (const said of [days, gone]) assert.ok(sql.includes(`raise exception '${said}'`), said);
  assert.ok(appHabitMoveProblem(days) instanceof BoardHasDaysError);
  assert.match(plainProblem(appHabitMoveProblem(days), "?"), /stays in the app/);
  assert.equal(appHabitMoveProblem(gone) instanceof BoardHasDaysError, false);
  assert.match(plainProblem(appHabitMoveProblem(gone), "?"), /isn’t in the app anymore/);
  assert.equal(appHabitMoveProblem("Device not found."), null);
});

test("every way start_app_habit says no has its words", async () => {
  const sql = await readFile("supabase/migrations/20261226120000_app_habit.sql", "utf8");
  const said = new Set([...sql.matchAll(/jsonb_build_object\('status', '([a-z_]+)'/g)].map((match) => match[1]).filter((status) => status !== "ok"));
  assert.deepEqual([...said].sort(), Object.keys(APP_HABIT_REFUSALS).sort());
});

test("what was typed last counts, also when the answer of the first start got lost", async () => {
  const read = { dailyMinimum: "10 pages", habitName: "Read", weeklyTarget: 3 };
  const changed = { ...read, weeklyTarget: 5 };
  const lost = () => Promise.reject(new Error("Failed to fetch"));
  const ok = () => Promise.resolve({ deviceId: "habit", status: "ok" });
  const run = (...answers) => {
    const saved = [];
    const saves = [];
    const start = createAppHabitStarter({
      save: (...args) => {
        saved.push(args);
        return (saves.shift() ?? ok)();
      },
      start: () => answers.shift()(),
    });
    return { saved, saves, start };
  };

  // A habit that was there before, on another phone, is left as it is.
  const first = run(ok, ok);
  assert.equal((await first.start(read)).deviceId, "habit");
  await first.start(changed);
  assert.deepEqual(first.saved, []);

  const again = run(lost, lost, ok);
  await assert.rejects(again.start(read));
  await assert.rejects(again.start({ ...read, weeklyTarget: 4 }));
  assert.equal((await again.start(changed)).status, "ok");
  assert.deepEqual(again.saved, [["habit", changed]]);

  // Saving failed as well: the next try saves again.
  const twice = run(lost, ok, ok);
  twice.saves.push(lost);
  await assert.rejects(twice.start(read));
  await assert.rejects(twice.start(changed));
  await twice.start(changed);
  assert.deepEqual(twice.saved, [["habit", changed], ["habit", changed]]);

  const refused = run(lost, () => Promise.resolve({ deviceId: null, status: "full" }));
  await assert.rejects(refused.start(read));
  assert.equal((await refused.start(changed)).status, "full");
  assert.deepEqual(refused.saved, []);
});

test("a move is asked again only when the board has this very habit from the app", () => {
  const move = { replacesDays: false };
  assert.equal(isMoveAskedAgain({ boardId: "habit-days" }, "habit-days", move), true);
  assert.equal(isMoveAskedAgain({ boardId: "empty" }, "habit-days", move), false);
  assert.equal(isMoveAskedAgain({ boardId: "habit-days" }, "habit-days", undefined), false, "days from another board");
  assert.equal(isMoveAskedAgain({ boardId: null }, null, move), false);
});

test("the answer of a lost start is remembered for the account, not for the page", async () => {
  const hook = await readFile("hooks/use-app-habit.ts", "utf8");
  assert.match(hook, /^const starters = new Map/m);
  assert.doesNotMatch(hook, /useState\(create/);
});
