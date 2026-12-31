import assert from "node:assert/strict";
import test from "node:test";

import { friendsHeight, homeRest } from "../lib/home-rest.ts";

test("without friends Home's gaps share what is free, and only so much", () => {
  assert.equal(homeRest({ below: 0, page: 540, room: 740 }), 200);
  assert.equal(homeRest({ below: 0, page: 400, room: 900 }), 280);
  assert.equal(homeRest({ below: 0, page: 540, room: 560 }), 0);
  assert.equal(homeRest({ below: 0, page: 640, room: 560 }), 0);
});

test("with friends Home gives their room back", () => {
  assert.equal(friendsHeight([]), 0);
  assert.ok(friendsHeight([2]) > friendsHeight([1]));
  assert.ok(homeRest({ below: friendsHeight([1]), page: 540, room: 800 }) < homeRest({ below: 0, page: 540, room: 800 }));
  assert.equal(homeRest({ below: friendsHeight([1, 1, 1]), page: 540, room: 740 }), 0);
});
