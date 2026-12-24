import assert from "node:assert/strict";
import test from "node:test";

import { coalesce } from "../lib/coalesce.ts";

const after = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("calls close together become one, as strong as the strongest", async () => {
  const runs = [];
  const call = coalesce((isStrong) => runs.push(isStrong), 20);
  call();
  call(true);
  call();
  assert.deepEqual(runs, []);
  await after(50);
  assert.deepEqual(runs, [true]);
});

test("a later call runs again, and doesn't inherit the strength", async () => {
  const runs = [];
  const call = coalesce((isStrong) => runs.push(isStrong), 10);
  call(true);
  await after(30);
  call();
  await after(30);
  assert.deepEqual(runs, [true, false]);
});

test("calls that keep coming don't put the read off", async () => {
  const runs = [];
  const call = coalesce(() => runs.push(1), 20);
  for (let i = 0; i < 8; i += 1) {
    call();
    await after(10);
  }
  assert.ok(runs.length >= 2);
});
