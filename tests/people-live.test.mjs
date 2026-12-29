import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { boardOf, spacedReads, waitForRead } from "../lib/people-live.ts";

const after = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("the first change is read at once, the next a second later", () => {
  assert.equal(waitForRead([], 1_000_000), 0);
  assert.equal(waitForRead([1_000_000], 1_000_300), 700);
  assert.equal(waitForRead([1_000_000], 1_002_000), 0);
});

test("a friend who taps all day doesn't use up the 360 reads an hour", () => {
  let now = 0;
  let count = 0;
  const reads = [];
  while (now < 3_600_000) {
    now += waitForRead(reads, now) || 1;
    if (waitForRead(reads, now) > 0) continue;
    reads.push(now);
    count += 1;
  }
  assert.ok(count > 200 && count <= 250, `${count} reads`);
});

test("changes while a read waits go into that read", async () => {
  const runs = [];
  const { stop, tell } = spacedReads((boards) => runs.push([...boards]));
  tell("a");
  await after(20);
  tell("b");
  tell("c");
  tell("b");
  await after(200);
  assert.deepEqual(runs, [["a"]]);
  await after(950);
  assert.deepEqual(runs, [["a"], ["b", "c"]]);
  tell("d");
  stop();
  await after(1_100);
  assert.equal(runs.length, 2);
});

test("a message that isn't about a board is left alone", () => {
  assert.equal(boardOf({ payload: { board: "b1" } }), "b1");
  for (const message of [null, {}, { payload: null }, { payload: { board: 3 } }, { payload: { board: "" } }]) assert.equal(boardOf(message), null);
});

test("the app listens where the database talks", async () => {
  const hook = await readFile("hooks/use-people-live.ts", "utf8");
  const migration = await readFile("supabase/migrations/20270111100000_tell_open_apps.sql", "utf8");
  assert.match(hook, /\.channel\(`user:\$\{userId\}`, \{ config: \{ private: true \} \}\)/);
  assert.match(migration, /realtime\.send\(p_payload, p_event, 'user:' \|\| p_user::text, true\)/);
  for (const event of ["board", "cheer", "nudge"]) {
    assert.ok(hook.includes(`{ event: "${event}" }`), event);
    assert.ok(migration.includes(`'${event}'`), event);
  }
});
