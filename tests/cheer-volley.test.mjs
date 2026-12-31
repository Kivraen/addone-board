// Quick taps on Cheer (lib/cheer-volley.ts).
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

const dir = await mkdtemp(path.join(os.tmpdir(), "addone-volley-"));
const { outputText } = ts.transpileModule(await readFile(path.resolve("lib/cheer-volley.ts"), "utf8"), { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } });
await writeFile(path.join(dir, "volley.mjs"), outputText);
const { addTap, allBackAt, backAfterMs, CHEERS, cheersLeft, forgetCheers, learnCheers, sendTapsNow, VOLLEY_REST_MS, waitingTaps, watchCheers } = await import(pathToFileURL(path.join(dir, "volley.mjs")).href);
test.after(() => rm(dir, { force: true, recursive: true }));

const target = (userId) => ({ boardId: "gym", day: "2026-12-28", userId });

const settled = () => new Promise(setImmediate);

test("quick taps go out together, a moment after the last", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
  const sent = [];
  const send = async (times) => sent.push(times) && times;
  const first = addTap(target("a"), send);
  t.mock.timers.tick(300);
  assert.equal(addTap(target("a"), send), null);
  // Another friend has their own.
  const other = addTap(target("b"), send);
  t.mock.timers.tick(200);
  assert.equal(addTap(target("a"), send), null);
  assert.deepEqual(waitingTaps().map(({ times, userId }) => [userId, times]), [["a", 3], ["b", 1]]);
  assert.deepEqual([cheersLeft(target("a")), cheersLeft(target("b")), cheersLeft(target("nobody"))], [2, 4, 5]);
  t.mock.timers.tick(VOLLEY_REST_MS - 200);
  assert.deepEqual(sent, [1]);
  t.mock.timers.tick(200);
  assert.deepEqual(sent, [1, 3]);
  assert.deepEqual([await first, await other, waitingTaps()], [3, 1, []]);
});

test("each tap uses one of five, the fifth goes out at once, and one comes back every five minutes", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 3_000_000 });
  let told = 0;
  const stop = watchCheers(() => (told += 1));
  const sent = [];
  const send = async (times) => sent.push([Date.now() - 3_000_000, times]) && times;
  // Fifty taps, five a second.
  const answers = [];
  for (let tap = 0; tap < 50; tap += 1) {
    answers.push(addTap(target("e"), send));
    t.mock.timers.tick(200);
    await settled();
  }
  assert.deepEqual(sent, [[800, 5]]);
  assert.equal(answers.filter((answer) => answer === "empty").length, 45);
  assert.equal(allBackAt(target("e")), 3_000_000 + CHEERS * backAfterMs());
  assert.equal(told, 5);
  // From the first tap on.
  for (let back = 1; back <= 5; back += 1) {
    t.mock.timers.tick(3_000_000 + back * backAfterMs() - 1 - Date.now());
    assert.equal(cheersLeft(target("e")), back - 1);
    t.mock.timers.tick(1);
    assert.deepEqual([cheersLeft(target("e")), told], [back, 5 + back]);
  }
  assert.equal(allBackAt(target("e")), 0);
  // One that came back can be given right away.
  for (let tap = 0; tap < 5; tap += 1) void addTap(target("e"), send);
  t.mock.timers.tick(backAfterMs());
  assert.notEqual(addTap(target("e"), send), "empty");
  assert.deepEqual([cheersLeft(target("e")), sent.length], [0, 3]);
  stop();
});

test("who never stops sends one every five minutes", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 20_000_000 });
  const sent = [];
  for (let tap = 0; tap < 7_200; tap += 1) {
    void addTap(target("f"), async (times) => sent.push(times) && times);
    t.mock.timers.tick(500);
    await settled();
  }
  assert.equal(sent.reduce((sum, times) => sum + times, 0), 5 + 11);
});

test("after a start the server tells how many are left; what this phone knows is newer", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 40_000_000 });
  learnCheers([{ ...target("g"), backIn: 650_000, times: 7 }, { ...target("h"), times: 1 }]);
  assert.deepEqual([cheersLeft(target("g")), cheersLeft(target("h"))], [2, 5]);
  learnCheers([{ ...target("g"), backIn: 1_500_000, times: 7 }]);
  assert.equal(cheersLeft(target("g")), 2);
});

test("they go out at once when the app leaves the screen, and a failure reaches the first tap", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 2_000_000 });
  const failed = addTap(target("c"), () => Promise.reject(new Error("offline")));
  sendTapsNow();
  await assert.rejects(failed, /offline/);
  assert.deepEqual(waitingTaps(), []);
  // Five that didn't arrive are back at once.
  const five = addTap(target("d"), () => Promise.reject(new Error("offline")));
  for (let tap = 1; tap < CHEERS; tap += 1) assert.equal(addTap(target("d"), async () => 0), null);
  assert.equal(addTap(target("d"), async () => 0), "empty");
  await assert.rejects(five, /offline/);
  assert.equal(cheersLeft(target("d")), 5);
});

test("the next person on this phone has their own five", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 50_000_000 });
  const sent = [];
  void addTap(target("k"), async (times) => sent.push(times) && times);
  let told = 0;
  const stop = watchCheers(() => (told += 1));
  forgetCheers();
  assert.deepEqual([cheersLeft(target("k")), allBackAt(target("k")), waitingTaps(), told], [5, 0, [], 1]);
  t.mock.timers.tick(10 * backAfterMs());
  assert.deepEqual([sent, told], [[], 1]);
  stop();
});

test("the server says how fast they come back, and as many stay missing", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 60_000_000 });
  t.after(() => (forgetCheers(), learnCheers([], 5 * 60_000)));
  const send = async (times) => times;
  for (let tap = 0; tap < 3; tap += 1) void addTap(target("m"), send);
  assert.equal(allBackAt(target("m")), 60_000_000 + 15 * 60_000);
  learnCheers([{ ...target("n"), backIn: 120_000, times: 2 }], 60_000);
  assert.deepEqual([cheersLeft(target("m")), allBackAt(target("m")), cheersLeft(target("n"))], [2, 60_000_000 + 3 * 60_000, 3]);
  t.mock.timers.tick(60_000);
  assert.deepEqual([cheersLeft(target("m")), cheersLeft(target("n"))], [3, 4]);
});
