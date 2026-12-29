import assert from "node:assert/strict";
import test from "node:test";

import { FRIEND_COLORS, friendColor, friendColorName, readFriendColor } from "../lib/friend-color.ts";

test("the ready-made colors stay as they are", () => {
  for (const { color } of FRIEND_COLORS) assert.equal(friendColor(color), color);
});

test("a picked color keeps its hue where that says nothing on a board", () => {
  assert.equal(friendColor("#00ffff"), "#00FFFF");
  // Nearly black and nearly white blue become a blue that is seen.
  assert.equal(friendColor("#000010"), "#0000E6");
  assert.equal(friendColor("#F0F0FF"), "#6666FF");
});

test("black, white and grey take the hue that the slider stands on", () => {
  assert.deepEqual(["#000000", "#FFFFFF", "#808080"].map((hex) => friendColor(hex, 200)), ["#5CB8E6", "#66CCFF", "#5CB8E6"]);
  assert.equal(friendColor("#FFFFFF", 360), friendColor("#FFFFFF", 0));
  assert.equal(friendColor("#00B7FF", 197), "#00B7FF");
});

test("what looks like a done day, a missed week or a reached goal moves to the nearest color that doesn't", () => {
  for (const hex of ["#FFFFFF", "#000000", "#808080", "#FF0000", "#FF3C00", "#00FF00", "#66FF00", "#FF0010"]) {
    const moved = friendColor(hex);
    assert.match(moved, /^#[0-9A-F]{6}$/);
    assert.notEqual(moved, hex);
    // Once is enough.
    const again = friendColor(moved);
    for (const at of [1, 3, 5]) assert.ok(Math.abs(Number.parseInt(moved.slice(at, at + 2), 16) - Number.parseInt(again.slice(at, at + 2), 16)) <= 2, `${hex}: ${moved}, ${again}`);
  }
});

test("a chosen color goes before the automatic one, and nothing else is believed", () => {
  assert.deepEqual([readFriendColor(2, null), readFriendColor(2, "3296ff"), readFriendColor(9, "red"), readFriendColor(null, undefined)], ["#C8FF32", "#3296FF", "#FF3296", "#FF3296"]);
  assert.deepEqual([friendColorName(null), friendColorName("#3296FF"), friendColorName("#00B7FF")], ["Automatic", "Blue", "Your own"]);
});
