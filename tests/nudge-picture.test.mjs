// How a nudge blinks in the app. The pace is also in the database (play_nudges), which tells it to the board.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

const dir = await mkdtemp(path.join(os.tmpdir(), "addone-nudge-picture-"));
await writeFile(
  path.join(dir, "picture.mjs"),
  ts.transpileModule(await readFile(path.resolve("lib/nudge-picture.ts"), "utf8"), { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText,
);
const { nudgeBeatMs, nudgeLight, readNudgeBlinks } = await import(pathToFileURL(path.join(dir, "picture.mjs")).href);
test.after(() => rm(dir, { force: true, recursive: true }));

const [PINK, MINT] = ["#FF3296", "#32FFC8"];

test("each friend makes it faster, and the board is told the same pace", async () => {
  const beats = [1, 2, 3, 4].map(nudgeBeatMs);
  assert.deepEqual([...beats].sort((a, b) => b - a), beats);
  assert.equal(new Set(beats).size, 4);
  assert.equal(nudgeBeatMs(9), beats[3]);
  // Two flashes a second at most: three can hurt people sensitive to them.
  assert.ok(beats[3] >= 500);
  const files = await readFile(path.resolve("supabase/migrations/20270101100000_nudges.sql"), "utf8");
  assert.ok(files.includes(`(array[${beats.join(", ")}])[least(cardinality(friends), 4)]`));
});

test("a pulse comes up and goes out softly, one friend after the other", () => {
  const beat = nudgeBeatMs(2);
  assert.deepEqual(nudgeLight(0, [PINK, MINT]), [0, 0, 0]);
  assert.deepEqual(nudgeLight(beat * 0.4, [PINK, MINT]), [255, 50, 150]);
  assert.deepEqual(nudgeLight(beat * 1.4, [PINK, MINT]), [50, 255, 200]);
  assert.deepEqual(nudgeLight(beat * 2.4, [PINK, MINT]), [255, 50, 150]);
  // At the fastest pace, drawn sixty times a second, no step is a hard one.
  let before = 0;
  for (let at = 0; at < 2400; at += 16) {
    const now = Math.max(...nudgeLight(at, [PINK, MINT, PINK, MINT]));
    assert.ok(Math.abs(now - before) < 30, `${at}`);
    before = now;
  }
});

test("a board that says until when it blinks, blinks", () => {
  const now = Date.parse("2026-12-28T20:00:00Z");
  assert.equal(readNudgeBlinks({ id: "a", until: "2026-12-29T08:00:00Z" }, now), true);
  for (const other of [undefined, null, true, "2026-12-29T08:00:00Z", {}, { until: 5 }, { until: "soon" }, { until: "2026-12-28T19:00:00Z" }]) assert.equal(readNudgeBlinks(other, now), false);
});
