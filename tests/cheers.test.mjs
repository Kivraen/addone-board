// What the app says about cheers (lib/cheers.ts).
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

const dir = await mkdtemp(path.join(os.tmpdir(), "addone-cheers-"));
await writeFile(
  path.join(dir, "cheers.mjs"),
  ts.transpileModule(await readFile(path.resolve("lib/cheers.ts"), "utf8"), { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText,
);
const { cheerReason, cheersByTime, hasCheered, latestCheers, readCheers, whoCheered, withoutSent } = await import(pathToFileURL(path.join(dir, "cheers.mjs")).href);
test.after(() => rm(dir, { force: true, recursive: true }));

const NOW = new Date(2026, 11, 27, 12).getTime();
const HOUR = 3_600_000;
const row = (id, person, hours, more) => ({ at: new Date(NOW - hours * HOUR).toISOString(), can_cheer: false, color: 2, day: "2026-12-24", id, name: person, seen: false, user_id: person, week: false, ...more });

test("the server's answer is read, and anything else is no cheers", () => {
  const cheers = readCheers({ available: true, received: [row("1", "Mia", 1, { can_cheer: true, week: true })], sent: [{ day: "2026-12-27", user_id: "u1", week: false }] });
  assert.deepEqual([cheers.received[0].name, cheers.received[0].canCheer, cheers.received[0].color, cheers.received[0].week], ["Mia", true, 2, true]);
  assert.equal(hasCheered(cheers, "u1", "2026-12-27"), true);
  assert.equal(hasCheered(cheers, "u1", "2026-12-26"), false);
  for (const data of [null, undefined, "x", { received: "x", sent: [null] }]) assert.deepEqual(readCheers(data), { available: false, received: [], sent: [] });
});

test("Home names everybody of the last 24 hours once", () => {
  const cheers = readCheers({ received: [row("1", "Mia", 1), row("2", "Noah", 2), row("3", "Mia", 3), row("4", "Ines", 25)] });
  assert.deepEqual(latestCheers(cheers, NOW).map((cheer) => cheer.id), ["1", "2"]);
  const names = (...list) => whoCheered(list.map((name) => ({ name })));
  assert.deepEqual([names("Mia"), names("Mia", "Noah"), names("Mia", "Noah", "Ines")], ["Mia", "Mia and Noah", "Mia and 2 others"]);
});

test("the page goes by calendar day and says what was cheered", () => {
  const { received } = readCheers({ received: [row("1", "Mia", 1), row("2", "Mia", 13), row("3", "Mia", 72), row("4", "Mia", 400)] });
  assert.deepEqual(cheersByTime(received, NOW).map((group) => [group.title, group.cheers.length]), [["Today", 1], ["Yesterday", 1], ["Last 7 days", 1], ["Earlier", 1]]);
  assert.equal(cheerReason(received[0]), "for your Thursday");
  assert.equal(cheerReason({ day: "2026-12-24", week: true }), "for your full week");
  assert.equal(cheerReason({ day: "", week: false }), "for your check-in");
});

test("a cheer that failed is taken back, and only that one", () => {
  const before = readCheers({ available: true, received: [row("1", "Mia", 1, { can_cheer: true })], sent: [{ day: "2026-12-27", user_id: "Ines" }] });
  const now = { ...before, received: [{ ...readCheers({ received: [row("2", "Noah", 0)] }).received[0] }, { ...before.received[0], canCheer: false }], sent: [...before.sent, { day: "2026-12-27", userId: "Mia" }, { day: "2026-12-27", userId: "Leo" }] };
  const after = withoutSent(now, before, ["Mia"], "2026-12-27");
  assert.deepEqual(after.received.map((cheer) => [cheer.id, cheer.canCheer]), [["2", false], ["1", true]]);
  assert.deepEqual(after.sent.map((sent) => sent.userId), ["Ines", "Leo"]);
});
