import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import ts from "typescript";

// The page "From friends": cheers and nudges in one list.
const dir = await mkdtemp(path.join(os.tmpdir(), "from-friends-"));
for (const name of ["friend-color", "cheers", "nudges", "from-friends"]) {
  const source = await readFile(new URL(`../lib/${name}.ts`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
  await writeFile(path.join(dir, `${name}.mjs`), outputText.replace(/"@\/lib\/([a-z-]+)"/g, '"./$1.mjs"'));
}
const load = (name) => import(pathToFileURL(path.join(dir, `${name}.mjs`)).href);
const [{ fromFriends }, { readCheers }, { readNudgeHistory }] = await Promise.all(["from-friends", "cheers", "nudges"].map(load));
test.after(() => rm(dir, { force: true, recursive: true }));

const NOW = new Date(2026, 11, 27, 12).getTime();
const at = (hours) => new Date(NOW - hours * 3_600_000).toISOString();
const cheer = (id, name, hours, board = "gym") => ({ at: at(hours), board_id: board, color: 0, day: "2026-12-27", id, name, user_id: name });
const nudge = (id, name, hours, board = "gym") => ({ at: at(hours), board_id: board, color: 1, day: "2026-12-27", id, message: `From ${name}`, name, rude: false, user_id: name });
const list = (cheers, nudges, habits) =>
  fromFriends(readCheers({ received: cheers }).received, readNudgeHistory(nudges), NOW, habits).map(({ entries, title }) => [title, ...entries.map((entry) => ("nudge" in entry ? entry.nudge.message : `${entry.cheer.name} ${entry.cheer.reason}`) + (entry.habit ? ` / ${entry.habit}` : ""))]);

test("one list: the newest first, cheers of a person together, each nudge with its words", () => {
  assert.deepEqual(list([cheer("1", "Mia", 1), cheer("2", "Mia", 5)], [nudge("a", "Noah", 2), nudge("b", "Mia", 14), nudge("c", "Noah", 0.5)]), [
    ["Today", "From Noah", "Mia 2 cheers for your Sunday", "From Noah"],
    ["Yesterday", "From Mia"],
  ]);
  assert.deepEqual(list([], []), []);
});

test("with several boards each line says for which habit, and a person has one for each", () => {
  const cheers = [cheer("1", "Mia", 1), cheer("2", "Mia", 2, "book")];
  assert.deepEqual(list(cheers, [nudge("a", "Noah", 3, "book")], { book: "Read", gym: "Gym" }), [["Today", "Mia for your Sunday / Gym", "Mia for your Sunday / Read", "From Noah / Read"]]);
  assert.deepEqual(list(cheers, [], { gym: "Gym" }), [["Today", "Mia 2 cheers for your Sunday"]]);
});

test("an answer that is no list is no nudges", () => {
  for (const data of [null, undefined, "x", {}, [null]]) assert.equal(fromFriends([], readNudgeHistory(data), NOW).flatMap(({ entries }) => entries).filter((entry) => "nudge" in entry && entry.nudge.message).length, 0);
});
