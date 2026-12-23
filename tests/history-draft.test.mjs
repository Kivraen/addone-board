import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

const dir = await mkdtemp(path.join(os.tmpdir(), "addone-history-draft-"));
const FILES = { "types/addone": "types.mjs", "constants/palettes": "palettes.mjs", "lib/board-layout": "layout.mjs", "lib/runtime-board-projection": "projection.mjs", "lib/board": "board.mjs", "lib/history-draft": "draft.mjs" };
for (const [source, out] of Object.entries(FILES)) {
  let text = await readFile(`${source}.ts`, "utf8");
  for (const [from, to] of Object.entries(FILES)) text = text.replaceAll(`"@/${from}"`, `"./${to}"`);
  const compiled = ts.transpileModule(text, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } });
  await writeFile(path.join(dir, out), compiled.outputText);
}
const { buildHistorySave } = await import(pathToFileURL(path.join(dir, "draft.mjs")).href);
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
