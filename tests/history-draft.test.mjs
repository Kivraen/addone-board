import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

const dir = await mkdtemp(path.join(os.tmpdir(), "addone-history-draft-"));
const FILES = { "types/addone": "types.mjs", "constants/palettes": "palettes.mjs", "lib/board-layout": "layout.mjs", "lib/runtime-board-projection": "projection.mjs", "lib/board": "board.mjs", "lib/history-draft": "draft.mjs", "lib/device-history-view": "view.mjs", "lib/history-week-targets": "targets.mjs", "lib/device-command-messages": "messages.mjs", "lib/history-save": "save.mjs" };
for (const [source, out] of Object.entries(FILES)) {
  let text = await readFile(`${source}.ts`, "utf8");
  for (const [from, to] of Object.entries(FILES)) text = text.replaceAll(`"@/${from}"`, `"./${to}"`);
  const compiled = ts.transpileModule(text, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } });
  await writeFile(path.join(dir, out), compiled.outputText);
}
const { buildHistorySave } = await import(pathToFileURL(path.join(dir, "draft.mjs")).href);
const { prepareHistorySave } = await import(pathToFileURL(path.join(dir, "save.mjs")).href);
const view = await import(pathToFileURL(path.join(dir, "view.mjs")).href);
test.after(() => rm(dir, { force: true, recursive: true }));

const MONDAY = Date.parse("2026-12-21T00:00:00Z");
const DAY = 86_400_000;
const dateGrid = Array.from({ length: 21 }, (_, week) => Array.from({ length: 7 }, (_, day) => new Date(MONDAY + (day - week * 7) * DAY).toISOString().slice(0, 10)));

/** A board with the given days done. Week 0 is Dec 21 to 27. */
function board(habitStartedOnLocal, done) {
  return { dateGrid, days: dateGrid.map((week) => week.map((date) => done.includes(date))), habitStartedOnLocal };
}
const doneOf = (device) => dateGrid.flat().filter((date, index) => device.days[Math.floor(index / 7)][index % 7]).sort();
const cleared = (updates) => updates.filter((update) => !update.isDone).map((update) => update.localDate);

test("a start moved back keeps the day that was pressed on the board meanwhile", () => {
  const before = board("2026-12-14", ["2026-12-15"]);
  const draft = board("2026-12-07", ["2026-12-08", "2026-12-15"]);
  const current = board("2026-12-07", ["2026-12-15", "2026-12-23"]);
  const { saved, updates } = buildHistorySave(before, draft, current);
  assert.deepEqual(updates, [{ isDone: true, localDate: "2026-12-08" }]);
  assert.deepEqual(doneOf(saved), ["2026-12-08", "2026-12-15", "2026-12-23"]);
});

test("a past week that has a day only on the board now is not written over as empty", () => {
  const before = board("2026-12-14", ["2026-12-15"]);
  const draft = board("2026-12-07", ["2026-12-15"]);
  const current = board("2026-12-07", ["2026-12-07", "2026-12-15"]);
  const { saved, updates } = buildHistorySave(before, draft, current);
  assert.deepEqual(cleared(updates), []);
  assert.deepEqual(doneOf(saved), ["2026-12-07", "2026-12-15"]);
});

test("a day taken out is still taken out, and an empty past week is still written", () => {
  const before = board("2026-12-07", ["2026-12-15", "2026-12-21"]);
  const draft = board("2026-12-07", ["2026-12-15"]);
  const { saved, updates } = buildHistorySave(before, draft, before);
  assert.deepEqual(cleared(updates), ["2026-12-21", "2026-12-07"]);
  assert.deepEqual(doneOf(saved), ["2026-12-15"]);
});

test("sending again to a board that changed meanwhile doesn't clear the day it has now", () => {
  const before = board("2026-12-07", ["2026-12-15", "2026-12-21"]);
  const draft = board("2026-12-07", ["2026-12-15"]);
  const changed = board("2026-12-07", ["2026-12-07", "2026-12-15", "2026-12-21"]);
  assert.deepEqual(cleared(buildHistorySave(before, draft, before).updates), ["2026-12-21", "2026-12-07"]);
  // The person's own edit goes out again, the filled-in "not done" of Dec 7 does not.
  assert.deepEqual(cleared(buildHistorySave(before, draft, changed).updates), ["2026-12-21"]);
});

test("a day marked elsewhere during a save is still there after the next save", () => {
  const extra = { today: { dayIndex: 2, weekIndex: 0 }, weekTargets: Array(21).fill(3), weeklyTarget: 3 };
  const at = (runtimeRevision, done) => ({ ...board("2026-12-07", done), ...extra, runtimeRevision });
  const before = at(10, ["2026-12-15"]);
  const draft = at(10, ["2026-12-15", "2026-12-16"]);
  // Refused: Dec 7 was marked on another phone. The second try is made from the board as it is now.
  const refreshed = at(11, ["2026-12-07", "2026-12-15"]);
  const retry = prepareHistorySave(before, draft, refreshed);
  assert.deepEqual(retry.save.updates, [{ isDone: true, localDate: "2026-12-16" }]);
  assert.deepEqual(doneOf({ days: retry.save.pendingMirror.days }), ["2026-12-07", "2026-12-15", "2026-12-16"]);
  assert.deepEqual(doneOf(retry.savedDevice), ["2026-12-07", "2026-12-15", "2026-12-16"]);

  // The board took it, its snapshot is late, and the button was pressed as well.
  const mirror = { ...retry.save.pendingMirror, madeOnRevision: 11 };
  assert.deepEqual(doneOf(view.applyPendingMirrorState(refreshed, mirror)), ["2026-12-07", "2026-12-15", "2026-12-16"]);
  const now = at(13, ["2026-12-07", "2026-12-15", "2026-12-16", "2026-12-23"]);
  const opened = view.applyPendingMirrorState(now, mirror);
  assert.deepEqual(doneOf(opened), doneOf(now));

  const next = prepareHistorySave(opened, { ...opened, days: at(13, [...doneOf(opened), "2026-12-17"]).days }, opened);
  assert.deepEqual(next.save.updates, [{ isDone: true, localDate: "2026-12-17" }]);
});

test("a draft made for the old habit is not saved to a new one", () => {
  const at = (historyEraStartedAt) => ({ ...board("2026-12-07", ["2026-12-15"]), historyEraStartedAt, today: { dayIndex: 2, weekIndex: 0 }, weekTargets: Array(21).fill(3), weeklyTarget: 3 });
  const before = at("2026-12-07T10:00:00+00:00");
  const draft = { ...before, days: board("2026-12-07", []).days };
  assert.throws(() => prepareHistorySave(before, draft, at("2026-12-23T09:00:00+00:00")), /^Error: A new habit was started on this board\.$/);
  // The same moment written another way, or a board that doesn't say, is no new habit.
  for (const same of ["2026-12-07T10:00:00Z", null]) assert.ok(prepareHistorySave(before, draft, at(same)).save.updates.length > 0);
});
