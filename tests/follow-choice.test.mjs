import assert from "node:assert/strict";
import test from "node:test";

import { firstChoice, followsFront, followStep, switchAll, switchBoard } from "../lib/community/follow-choice.ts";

const boards = [{ habit: "Gym", id: "gym" }, { habit: "Read", id: "read" }, { habit: "Yoga", id: "yoga" }];
const none = { boards, followed: [], isFollowing: false, onlyThese: false };
const everything = { boards, followed: ["gym", "read", "yoga"], isFollowing: true, onlyThese: false };
const some = (...followed) => ({ boards, followed, isFollowing: true, onlyThese: true });

test("someone new: all boards at first, and only the one in front with one tap", () => {
  const all = firstChoice(none);
  assert.deepEqual(all, { all: true, picked: ["gym", "read", "yoga"] });
  assert.deepEqual(followStep(all, none), { label: "Follow all", step: "save" });
  const one = switchAll(all, boards, "yoga");
  assert.deepEqual(one, { all: false, picked: ["yoga"] });
  assert.equal(followStep(one, none).label, "Follow Yoga");
  // In the order of the list, whatever was tapped first.
  const two = switchBoard(one, "gym", boards);
  assert.deepEqual(two, { all: false, picked: ["gym", "yoga"] });
  assert.equal(followStep(two, none).label, "Follow 2 boards");
  assert.deepEqual(followStep(switchBoard(one, "yoga", boards), none), { label: "Follow", step: null });
  assert.deepEqual(switchAll(two, boards, "yoga"), all);
  // The one in front has gone away, or the page has none.
  assert.deepEqual(switchAll(all, boards, "gone").picked, ["gym"]);
  assert.deepEqual(switchAll(all, boards, null).picked, ["gym"]);
});

test("one board off means later ones stay out too, also with every board switched on again", () => {
  const without = switchBoard(firstChoice(everything), "read", boards);
  assert.deepEqual(without, { all: false, picked: ["gym", "yoga"] });
  const again = switchBoard(without, "read", boards);
  assert.deepEqual(again, { all: false, picked: ["gym", "read", "yoga"] });
  assert.equal(followStep(again, everything).step, "save");
});

test("already following: opens as it is, and saves only a change", () => {
  const now = some("yoga");
  assert.deepEqual(firstChoice(now), { all: false, picked: ["yoga"] });
  assert.deepEqual(followStep(firstChoice(now), now), { label: "Done", step: "close" });
  assert.deepEqual(followStep(switchAll(firstChoice(now), boards, null), now), { label: "Save", step: "save" });
  // Nothing left is "Unfollow", a button of its own.
  assert.deepEqual(followStep(switchBoard(firstChoice(now), "yoga", boards), now), { label: "Save", step: null });
  // "Follow" on another board of theirs.
  assert.deepEqual(firstChoice(now, "gym"), { all: false, picked: ["gym", "yoga"] });
  assert.equal(followStep(firstChoice(now, "gym"), now).step, "save");
  assert.equal(followStep(firstChoice(everything), everything).step, "close");
  // Their owner removed the followers of one board: it can be followed again.
  const missing = { ...everything, followed: ["gym", "yoga"] };
  assert.equal(followStep(firstChoice(missing), missing).step, "save");
});

test("the button is about the board in front, and in a list of people about the person", () => {
  assert.equal(followsFront("gym", some("gym")), true);
  assert.equal(followsFront("read", some("gym")), false);
  assert.equal(followsFront(null, some("gym")), true);
  assert.equal(followsFront(null, none), false);
});
