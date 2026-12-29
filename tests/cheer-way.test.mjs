// The way of a cheer in the app: never straight, no sharp corner, never the same.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

const dir = await mkdtemp(path.join(os.tmpdir(), "addone-cheer-way-"));
const { outputText } = ts.transpileModule(await readFile(path.resolve("lib/cheer-way.ts"), "utf8"), { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } });
await writeFile(path.join(dir, "cheer-way.mjs"), outputText);
const { cheerBends, shapeOf } = await import(pathToFileURL(path.join(dir, "cheer-way.mjs")).href);
test.after(() => rm(dir, { force: true, recursive: true }));

// The same chances in every run.
let last = 7;
const random = () => (last = (last * 48271) % 2147483647) / 2147483647;

test("every way leaves towards the light, curves without a corner, and is another one", () => {
  // A small board as in People and a big one as on a person's page, with the button above or below it.
  for (const step of [12, 18])
    for (const button of [{ x: 16 * step, y: -4 * step }, { x: 10 * step, y: 16 * step }])
      for (const cell of [{ col: 0, row: 3 }, { col: 0, row: 0 }, { col: 9, row: 6 }, { col: 20, row: 2 }]) {
        const to = { x: cell.col * step, y: cell.row * step };
        const ways = new Set();
        const swings = [];
        let odd = 0;
        for (let time = 0; time < 300; time += 1) {
          const bends = cheerBends(button, to, step, random);
          const { off, turn } = shapeOf(button, bends, to);
          if (Math.abs(off) < step * 0.9 || turn > 0.3) odd += 1;
          // Off the button towards the light, never away from it.
          assert.ok((bends[0].y - button.y) * (to.y - button.y) > 0);
          if (Math.abs(to.x - button.x) > Math.abs(to.y - button.y) * 1.4) assert.ok((bends[0].x - button.x) * (to.x - button.x) > 0 && (bends[1].x - bends[0].x) * (to.x - button.x) > 0);
          swings.push(off / step);
          ways.add(JSON.stringify(bends));
        }
        swings.sort((a, b) => a - b);
        // To both sides, a little and a lot.
        assert.ok(odd <= 45 && ways.size === 300 && swings[30] < -1 && swings[269] > 1 && swings[269] - swings[30] > 3, `${JSON.stringify({ button, cell, odd, step, swings: [swings[30], swings[269]] })}`);
      }
});
