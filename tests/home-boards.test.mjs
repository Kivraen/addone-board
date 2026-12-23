import assert from "node:assert/strict";
import test from "node:test";

import { cannotReachBoards } from "../lib/home-boards.ts";

const home = { hasBoard: false, hasGivenUp: false, hasLoaded: false, isError: false };

test("an empty list whose refresh failed is not shown as having no board", () => {
  assert.equal(cannotReachBoards({ ...home, hasLoaded: true, isError: true }), true);
});

test("an empty list that is still good offers to set up a board", () => {
  assert.equal(cannotReachBoards({ ...home, hasLoaded: true }), false);
  assert.equal(cannotReachBoards({ ...home, hasGivenUp: true, hasLoaded: true }), false);
});

test("a first answer that failed or takes too long is said", () => {
  assert.equal(cannotReachBoards(home), false);
  assert.equal(cannotReachBoards({ ...home, isError: true }), true);
  assert.equal(cannotReachBoards({ ...home, hasGivenUp: true }), true);
});

test("a known board stays on screen when a refresh fails", () => {
  assert.equal(cannotReachBoards({ ...home, hasBoard: true, hasLoaded: true, isError: true }), false);
});
