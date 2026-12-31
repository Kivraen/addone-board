import assert from "node:assert/strict";
import test from "node:test";

import { inMyOrder, moved, placeAt, pullAt, withAbsent, withHomeApart, withoutHome } from "../lib/community/order.ts";

const sort = (items, ids) => inMyOrder(items, (item) => item, ids);

test("my order, and whoever is new comes last", () => {
  assert.deepEqual(sort(["a", "b", "c", "d"], ["c", "a"]), ["c", "a", "b", "d"]);
  assert.deepEqual(sort(["a", "b"], ["gone", "b", "a"]), ["b", "a"]);
  assert.deepEqual(sort(["a", "b"], []), ["a", "b"]);
});

test("Home and People each go on with the one order they had", () => {
  const kept = withHomeApart({ of: { me: { ids: ["b", "a"], isOn: true, notHome: ["c"] }, other: { ids: [], isOn: false } } });
  assert.deepEqual(kept.of.me, { ids: ["b", "a"], isOn: true, notHome: ["c"], home: { ids: ["b", "a"], isOn: true } });
  assert.deepEqual(kept.of.other.home, { ids: [], isOn: false });
  assert.deepEqual(withHomeApart({}), { of: {} });
});

test("moves one up or down", () => {
  assert.deepEqual(moved(["a", "b", "c"], 2, 0), ["c", "a", "b"]);
  assert.deepEqual(moved(["a", "b", "c"], 0, 1), ["b", "a", "c"]);
});

test("who isn't on screen keeps a place", () => {
  assert.deepEqual(withAbsent(["c", "a"], ["a", "b", "c"]), ["c", "a", "b"]);
  assert.deepEqual(withAbsent(["b", "a"], ["x", "y", "a", "b"]), ["x", "y", "b", "a"]);
  assert.deepEqual(withAbsent(["a", "b"], []), ["a", "b"]);
});

test("somebody leaves Home once and comes back whole", () => {
  assert.deepEqual(withoutHome([], "a", false), ["a"]);
  assert.deepEqual(withoutHome(["a"], "a", false), ["a"]);
  assert.deepEqual(withoutHome(["a", "b"], "a", true), ["b"]);
  assert.deepEqual(withoutHome(["b"], "a", true), ["b"]);
});

test("a held row passes another one at half its height, whatever its own", () => {
  assert.equal(placeAt(-5, [70, 140]), 0);
  assert.equal(placeAt(36, [70, 140]), 1);
  assert.equal(placeAt(139, [70, 140]), 1);
  assert.equal(placeAt(141, [70, 140]), 2);
  // At rest everybody keeps their place, a tall row among small ones and a small one below a tall one.
  for (const heights of [[68, 130, 68, 68], [130, 68, 68], [68, 68, 130]]) {
    heights.forEach((_, at) => {
      const edge = heights.slice(0, at).reduce((sum, height) => sum + height, 0);
      assert.equal(placeAt(edge, heights.filter((_height, other) => other !== at)), at);
    });
  }
  assert.equal(placeAt(20, []), 0);
});

test("a row held at the edge makes the page scroll, faster towards the edge and not past the list", () => {
  const seen = { bottom: 700, top: 60 };
  const long = { bottom: 1000, top: -300 };
  assert.equal(pullAt(400, seen, long), 0);
  assert.ok(pullAt(660, seen, long) > 0);
  assert.ok(pullAt(690, seen, long) > pullAt(660, seen, long));
  assert.equal(pullAt(760, seen, long), pullAt(700, seen, long));
  assert.ok(pullAt(80, seen, long) < 0);
  assert.equal(pullAt(690, seen, { bottom: 700, top: -300 }), 0);
  assert.equal(pullAt(80, seen, { bottom: 1000, top: 60 }), 0);
});
