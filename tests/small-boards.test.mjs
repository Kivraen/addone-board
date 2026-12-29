import assert from "node:assert/strict";
import test from "node:test";

import { smallBoardsOffset, smallBoardStep } from "../lib/small-boards.ts";

test("small boards that fit stand side by side in the middle", () => {
  for (const count of [2, 3, 4]) assert.deepEqual(smallBoardStep({ count, start: 15, width: 342 }), { isWhole: true, step: 77 });
  assert.equal(smallBoardStep({ count: 5, start: 0, width: 0 }).isWhole, true, "not measured yet");
});

test("with more than fit, a part of the next one always shows", () => {
  for (let width = 230; width <= 440; width += 1) {
    for (const start of [15, 19]) {
      const { isWhole, step } = smallBoardStep({ count: 5, start, width });
      if (isWhole) continue;
      const shown = (width - start) / step;
      assert.ok(shown < 5 && shown % 1 > 0.5 && shown % 1 < 0.62, `${width}: ${shown}`);
      assert.ok(step >= 60 && step <= 125, `${width}: ${step}`);
    }
  }
});

test("the row moves only when the board in front, or the one beside it, is out of view", () => {
  const row = { count: 5, end: 10, room: 300, step: 84 };
  assert.equal(smallBoardsOffset({ ...row, at: 0, index: 0 }), 0);
  assert.equal(smallBoardsOffset({ ...row, at: 0, index: 2 }), 0);
  assert.equal(smallBoardsOffset({ ...row, at: 0, index: 4 }), 130, "the last one: all the way");
  assert.equal(smallBoardsOffset({ ...row, at: 130, index: 3 }), 130);
  const back = smallBoardsOffset({ ...row, at: 130, index: 1 });
  assert.ok(back > 0 && back < 84, "a part of the first one shows");
});
