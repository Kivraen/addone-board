import assert from "node:assert/strict";
import test from "node:test";

import { PULLS_AT_MOST, pulledTo, shortPull } from "../lib/short-pull.ts";

for (const end of [0, 120]) {
  test(`a page that scrolls ${end} points gives way a little past its ends, and not in between`, () => {
    const { inputRange, outputRange } = shortPull(end);
    assert.equal(inputRange.length, outputRange.length);
    inputRange.forEach((at, i) => {
      if (i) assert.ok(at > inputRange[i - 1], "positions only grow");
      const past = at < 0 ? at : Math.max(0, at - end);
      if (past === 0) assert.equal(outputRange[i], 0);
      // The page stands at -position, moved by the output.
      const seen = Math.abs(-past + outputRange[i]);
      assert.ok(seen <= PULLS_AT_MOST, `${at}: ${seen}`);
      const wanted = past > 0 && end === 0 ? 0 : pulledTo(Math.abs(past));
      assert.ok(Math.abs(seen - wanted) < 1e-9);
    });
  });
}
