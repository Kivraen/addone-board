import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

const dir = await mkdtemp(path.join(os.tmpdir(), "addone-open-on-people-"));
const { outputText } = ts.transpileModule(await readFile(path.resolve("lib/community/open-on-people.ts"), "utf8"), { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } });
await writeFile(path.join(dir, "open.mjs"), outputText);
const { askedBoard, askForBoard, forgetAskedBoard, onAskedBoard, withAskedPerson } = await import(pathToFileURL(path.join(dir, "open.mjs")).href);
test.after(() => rm(dir, { force: true, recursive: true }));

const people = ["ann", "ben", "cleo", "dan"].map((key) => ({ boards: [{ id: `${key}-1` }, { id: `${key}-2` }], key }));
const keys = (result) => [result.people.map(({ key }) => key).join(" "), result.cardCount];

test("the person of the tapped board is always a card", () => {
  assert.deepEqual(keys(withAskedPerson(people, 2, null)), ["ann ben cleo dan", 2]);
  // A card already: nobody moves, the page goes there.
  assert.deepEqual(keys(withAskedPerson(people, 2, "ben-2")), ["ann ben cleo dan", 2]);
  // Only a line: a card on top, and nobody else loses theirs.
  assert.deepEqual(keys(withAskedPerson(people, 2, "dan-1")), ["dan ann ben cleo", 3]);
  // Unfollowed meanwhile.
  assert.deepEqual(keys(withAskedPerson(people, 2, "eve-1")), ["ann ben cleo dan", 2]);
});

test("a second tap on the same board counts, and leaving People ends it", () => {
  let heard = 0;
  const stop = onAskedBoard(() => (heard += 1));
  askForBoard("ann-1");
  const first = askedBoard();
  askForBoard("ann-1");
  assert.equal(askedBoard().id, "ann-1");
  assert.notEqual(askedBoard().at, first.at);
  forgetAskedBoard();
  forgetAskedBoard();
  assert.equal(askedBoard(), null);
  assert.equal(heard, 3);
  stop();
});
