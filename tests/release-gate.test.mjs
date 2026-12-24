import assert from "node:assert/strict";
import test from "node:test";

import { followReleaseGate } from "../lib/release-gate.ts";

const after = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function follow(ask) {
  const seen = [];
  const stop = followReleaseGate({
    ask,
    onAnswer: (answer) => seen.push(answer),
    onUnavailable: () => seen.push("open"),
    patienceMs: 40,
  });
  return { seen, stop };
}

test("a quick answer decides, and the app isn't opened a second time", async () => {
  const { seen } = follow(async () => "too old");
  await after(80);
  assert.deepEqual(seen, ["too old"]);
});

test("without an answer the app opens, and a late one still counts", async () => {
  const { seen } = follow(async () => {
    await after(90);
    return "too old";
  });
  await after(60);
  assert.deepEqual(seen, ["open"]);
  await after(80);
  assert.deepEqual(seen, ["open", "too old"]);
});

test("a failure opens the app once, early or late", async () => {
  const early = follow(async () => Promise.reject(new Error("down")));
  const late = follow(async () => after(60).then(() => Promise.reject(new Error("down"))));
  await after(120);
  assert.deepEqual([early.seen, late.seen], [["open"], ["open"]]);
});

test("nothing is said after it is stopped", async () => {
  const { seen, stop } = follow(async () => after(20).then(() => "too old"));
  stop();
  await after(80);
  assert.deepEqual(seen, []);
});

test("a version allowed the last time opens at once, and a later no still counts", async () => {
  const seen = [];
  followReleaseGate({
    ask: async () => {
      await after(30);
      return "too old";
    },
    onAnswer: (answer) => seen.push(answer),
    onUnavailable: () => seen.push("open"),
    patienceMs: 1000,
    wasAllowed: async () => true,
  });
  await after(10);
  assert.deepEqual(seen, ["open"]);
  await after(60);
  assert.deepEqual(seen, ["open", "too old"]);
});

test("a memory read after the answer changes nothing", async () => {
  const seen = [];
  followReleaseGate({
    ask: async () => "too old",
    onAnswer: (answer) => seen.push(answer),
    onUnavailable: () => seen.push("open"),
    patienceMs: 40,
    wasAllowed: () => after(20).then(() => true),
  });
  await after(80);
  assert.deepEqual(seen, ["too old"]);
});
