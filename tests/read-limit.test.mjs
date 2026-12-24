import assert from "node:assert/strict";
import { test } from "node:test";

import { NoAnswerError, READ_LIMIT_MS, withReadLimit } from "../lib/read-limit.ts";

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("a read without an answer fails after the limit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const read = withReadLimit(new Promise(() => {}));
  const failed = assert.rejects(read, NoAnswerError);
  t.mock.timers.tick(READ_LIMIT_MS);
  await failed;
});

test("time the app spent asleep doesn't count", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let answer;
  let failure = null;
  const read = withReadLimit(new Promise((resolve) => (answer = resolve)));
  read.catch((error) => (failure = error));
  // Two minutes pass while no timer can run.
  t.mock.timers.setTime(128_000);
  await settle();
  assert.equal(failure, null);
  t.mock.timers.tick(5_000);
  answer("boards");
  assert.equal(await read, "boards");
});
