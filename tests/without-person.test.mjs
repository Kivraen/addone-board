import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import ts from "typescript";

const source = await readFile(new URL("../lib/community/without-person.ts", import.meta.url), "utf8");
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { withoutOwner, withoutPerson } = await import(`data:text/javascript,${encodeURIComponent(js)}`);

test("what a blocked person sent leaves with them, everybody else's stays", () => {
  const of = (...ids) => ids.map((userId) => ({ userId }));
  const nudges = { available: true, open: of("a", "b"), received: of("b", "a", "b"), sent: of("b") };
  assert.deepEqual(withoutPerson(nudges, "b"), { available: true, open: of("a"), received: of("a"), sent: [] });
  const cheers = { mostADay: 5, received: of("a", "b"), sent: of("a") };
  assert.deepEqual(withoutPerson(cheers, "b"), { mostADay: 5, received: of("a"), sent: of("a") });
});

test("blocking someone takes their nudges and cheers out of the app", async () => {
  const hook = await readFile(new URL("../hooks/use-community.ts", import.meta.url), "utf8");
  const block = hook.slice(hook.indexOf("const block = make("), hook.indexOf("const unblock = make("));
  for (const read of ["nudges", "cheers"]) {
    assert.match(block, new RegExp(`addOneQueryKeys\\.${read}\\(scope\\), \\(current\\) => current && withoutPerson`));
    assert.ok(block.includes(`"${read}",`), read);
  }
  // On their own page the card is there as soon as the page is gone, not "Not found" first.
  const page = await readFile(new URL("../components/community/person-screen.tsx", import.meta.url), "utf8");
  assert.match(page, /isDone: false[\s\S]+?await actions\.block\.mutateAsync/);
  assert.match(page, /if \(blocked && \(blocked\.isDone \|\| !person\)\)/);
  // And before their boards leave my lists, or the page offers Follow for as long as the reads take.
  assert.match(page, /onBlocked = \(\) => \{[\s\S]+?isDone: true[\s\S]+?block\.mutateAsync\(\{ onBlocked, userId \}\)/);
  assert.match(block, /onBlocked\?\.\(\);\s+takeOut\(userId\)/);
  // In the sample their boards too, or Home still asks to cheer them.
  assert.match(block, /\["sample-boards"\], \(current\) => current\?\.filter/);
});

test("a person's boards leave the lists at once, and a list that wasn't read stays unread", async () => {
  const board = (id, ownerUserId) => ({ id, ownerUserId });
  assert.deepEqual(withoutOwner("b")([board(1, "a"), board(2, "b"), board(3, "b"), board(4, null)]), [board(1, "a"), board(4, null)]);
  assert.equal(withoutOwner("b")(undefined), undefined);
  const hook = await readFile(new URL("../hooks/use-community.ts", import.meta.url), "utf8");
  assert.match(hook, /const unfollow = make\([\s\S]+?\], \(\w+\) => \{\s+takeOut\(/);
  assert.match(hook, /const block = make\([\s\S]+?\], \(\{ onBlocked, userId \}\) => \{\s+onBlocked\?\.\(\);\s+takeOut\(/);
});
