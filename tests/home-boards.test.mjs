import assert from "node:assert/strict";
import test from "node:test";

import { cannotReachBoards, hasNoConnection } from "../lib/home-boards.ts";

const home = { hasBoard: false, hasGivenUp: false, isAnswered: false, isError: false };

test("an empty list whose refresh failed is not shown as having no board", () => {
  assert.equal(cannotReachBoards({ ...home, isAnswered: true, isError: true }), true);
});

test("an empty list that is still good offers to set up a board", () => {
  assert.equal(cannotReachBoards({ ...home, isAnswered: true }), false);
  assert.equal(cannotReachBoards({ ...home, hasGivenUp: true, isAnswered: true }), false);
});

test("an answer that failed or takes too long is said, the first one or a refresh", () => {
  assert.equal(cannotReachBoards(home), false);
  assert.equal(cannotReachBoards({ ...home, isError: true }), true);
  assert.equal(cannotReachBoards({ ...home, hasGivenUp: true }), true);
});

test("a known board stays on screen when a refresh fails", () => {
  assert.equal(cannotReachBoards({ ...home, hasBoard: true, isAnswered: true, isError: true }), false);
});

test("a phone without internet, or a server that doesn't answer, is not a board that is offline", () => {
  const known = { hasGivenUp: false, hasLoaded: true, isCutOff: false, isError: false };
  assert.equal(hasNoConnection(known), false);
  assert.equal(hasNoConnection({ ...known, isCutOff: true }), true);
  assert.equal(hasNoConnection({ ...known, isError: true }), true);
  // A slow refresh of boards that were answered before says nothing yet; kept boards never had an answer.
  assert.equal(hasNoConnection({ ...known, hasGivenUp: true }), false);
  assert.equal(hasNoConnection({ ...known, hasGivenUp: true, hasLoaded: false }), true);
});
