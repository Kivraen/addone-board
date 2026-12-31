import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { detailOf, detailsOf } from "../lib/home-words.ts";

/** A check-in and taking it back: today counts at once, and "done" comes when it is saved. */
const steps = (count) => [
  { count, isDone: false, state: "notDone" },
  { count: count + 1, isDone: true, state: "applying" },
  { count: count + 1, isDone: true, state: "done" },
  { count, isDone: false, state: "applying" },
];

test("the room under the habit's name is the same all through a check-in", () => {
  for (const simple of [null, { streak: 3 }]) {
    for (let count = 0; count <= 6; count += 1) {
      const all = steps(count).map((step) => ({ ...step, simple, subtitle: "Minimum: 10 pages", target: 4 }));
      const rooms = all.map(detailsOf);
      for (const room of rooms) assert.deepEqual(room, rooms[0], `${count} days before`);
      for (const step of all) assert.ok(rooms[0].includes(detailOf(step)), `${count} days before, ${step.state}`);
      assert.equal(rooms[0].length, !simple && count >= 3 ? 3 : 2);
    }
  }
});

test("Home says today as the board shows it, not as the button does", async () => {
  const source = await readFile(new URL("../components/app/home-screen.tsx", import.meta.url), "utf8");
  assert.match(source, /isDone: doneToday,/);
});
