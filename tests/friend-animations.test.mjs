// The friend animations: the app's list against the ones the database accepts
// and the board draws, and which of them a board is offered.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";

import { loadBoardModeModules } from "./board-modes-loader.mjs";

let m;

before(async () => {
  m = await loadBoardModeModules();
});

after(async () => {
  await m?.cleanup();
});

const ids = (options) => options.map((option) => option.id);

test("the app offers exactly the animations the database accepts", async () => {
  const migration = await readFile("supabase/migrations/20261223120000_twelve_new_animations.sql", "utf8");
  const list = migration.match(/select p_transition in \(([^)]+)\)/)[1].match(/[a-z_]+/g);
  assert.equal(list.length, 28);
  assert.deepEqual(ids(m.transitions.CELEBRATION_TRANSITION_OPTIONS).sort(), [...list].sort());
});

test("the newer animations are offered only to a board that reports them", () => {
  const { transitionOptionsFor } = m.transitions;
  assert.equal(transitionOptionsFor({ animationCaps: 1 }).length, 28);
  for (const board of [undefined, null, {}, { animationCaps: 0 }]) {
    const offered = ids(transitionOptionsFor(board));
    assert.equal(offered.length, 16);
    assert.ok(!offered.includes("aurora"));
  }
});

test("one already chosen stays in the list on an older board", () => {
  const offered = ids(m.transitions.transitionOptionsFor({ animationCaps: 0 }, "aurora"));
  assert.equal(offered.length, 17);
  assert.ok(offered.includes("aurora"));
});

test("animation_caps is read like the other capability numbers", () => {
  assert.equal(m.recipe.readCaps(1), 1);
  assert.equal(m.recipe.readCaps("2"), 2);
  for (const value of [undefined, null, "x", -1, 0]) assert.equal(m.recipe.readCaps(value), 0);
});
