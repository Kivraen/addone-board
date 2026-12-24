// The lights at the end of the practice copy of the setup page.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { REPO_ROOT, transpileGraph } from "../web/setup/build.mjs";

const out = mkdtempSync(path.join(os.tmpdir(), "addone-practice-"));
after(() => rmSync(out, { force: true, recursive: true }));
transpileGraph([path.join(REPO_ROOT, "web/setup/src/practice.ts")], out, { extension: ".mjs" });
const { practicePixels } = await import(pathToFileURL(path.join(out, "web/setup/src/practice.mjs")).href);
const at = (pixels, row, col) => pixels.find((pixel) => pixel.row === row && pixel.col === col)?.color ?? null;

test("a press lights today in the newest column, and nothing else", () => {
  assert.deepEqual(practicePixels({ history: false, pressed: false, weekday: 3, weeklyTarget: 3 }), []);
  assert.deepEqual(practicePixels({ history: false, pressed: true, weekday: 3, weeklyTarget: 3 }), [{ col: 0, color: "#FFFFFF", row: 3 }]);
  assert.deepEqual(practicePixels({ history: false, pressed: true, weekday: 3, weeklyTarget: null }), [{ col: 0, color: "#FFFFFF", row: 0 }]);
});

test("every finished week is judged by its own days", () => {
  for (const weeklyTarget of [1, 3, 5, 7]) {
    const pixels = practicePixels({ history: true, pressed: false, weekday: 2, weeklyTarget });
    for (let col = 1; col < 21; col += 1) {
      const days = pixels.filter((pixel) => pixel.col === col && pixel.row < 7).length;
      assert.equal(at(pixels, 7, col), days >= weeklyTarget ? "#4DFF00" : "#FF2D00", `week ${col}, goal ${weeklyTarget}`);
    }
    assert.equal(pixels.filter((pixel) => pixel.col === 0 && pixel.row > 2 && pixel.row < 7).length, 0, "no days in the future");
  }
});

test("all lights lie on the board, each once", () => {
  for (const weeklyTarget of [null, 3]) {
    const pixels = practicePixels({ history: true, pressed: true, weekday: 6, weeklyTarget });
    assert.ok(pixels.every(({ col, row }) => col >= 0 && col < 21 && row >= 0 && row < 8));
    assert.equal(new Set(pixels.map(({ col, row }) => `${col}:${row}`)).size, pixels.length);
  }
});
