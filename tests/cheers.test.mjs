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
const { cheerReason, cheersByTime, cheersOnBoard, hasCheered, latestCheers, readCheers, whomToCheer, withoutSent } = await import(pathToFileURL(path.join(dir, "cheers.mjs")).href);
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

test("the badge on Home counts everybody of the last 24 hours once", () => {
  const cheers = readCheers({ received: [row("1", "Mia", 1), row("2", "Noah", 2), row("3", "Mia", 3), row("4", "Ines", 25)] });
  assert.deepEqual(latestCheers(cheers.received, NOW).map((cheer) => cheer.id), ["1", "2"]);
});

test("a board shows its own cheers and those for the person", () => {
  const received = [{ id: "1", boardId: "a" }, { id: "2", boardId: "b" }, { id: "3", boardId: null }];
  assert.deepEqual(cheersOnBoard(received, "a").map((cheer) => cheer.id), ["1", "3"]);
  assert.deepEqual(cheersOnBoard(received, null).map((cheer) => cheer.id), ["3"]);
});

test("Home names whom to cheer, each person once", () => {
  const names = (...list) => whomToCheer(list.map(([name, userId = name]) => ({ name, userId })));
  assert.equal(names(), "");
  assert.equal(names(["Mia Berg"]), "Mia");
  assert.equal(names(["Mia Berg"], ["Noah"]), "Mia and Noah");
  assert.equal(names(["Mia"], ["Noah"], ["Ines"]), "Mia and 2 others");
  // Two boards of one person, and two people with one first name.
  assert.equal(names(["Mia", "1"], ["Mia", "1"]), "Mia");
  assert.equal(names(["Mia Berg", "1"], ["Mia Lind", "2"]), "Mia Berg and Mia Lind");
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
  const now = { ...before, received: [{ ...readCheers({ received: [row("2", "Noah", 0)] }).received[0] }, { ...before.received[0], canCheer: false }], sent: [...before.sent, { boardId: null, day: "2026-12-27", userId: "Mia" }, { boardId: null, day: "2026-12-27", userId: "Leo" }] };
  const after = withoutSent(now, before, [{ boardId: null, day: "2026-12-27", userId: "Mia" }]);
  assert.deepEqual(after.received.map((cheer) => [cheer.id, cheer.canCheer]), [["2", false], ["1", true]]);
  assert.deepEqual(after.sent.map((sent) => sent.userId), ["Ines", "Leo"]);
});

test("a cheer is for one board, and one for the person counts for all of theirs", () => {
  const day = "2026-12-27";
  const cheers = readCheers({ available: true, sent: [{ board_id: "gym", day, user_id: "Mia" }, { board_id: null, day, user_id: "Noah" }] });
  assert.deepEqual([hasCheered(cheers, "Mia", day, "gym"), hasCheered(cheers, "Mia", day, "reading"), hasCheered(cheers, "Mia", day)], [true, false, true]);
  assert.deepEqual([hasCheered(cheers, "Noah", day, "gym"), hasCheered(cheers, "Noah", day, "reading")], [true, true]);
  // Taken back on one board, the other stays.
  const reading = { boardId: "reading", day, userId: "Mia" };
  assert.deepEqual(withoutSent({ ...cheers, sent: [...cheers.sent, reading] }, cheers, [reading]).sent, cheers.sent);
});

test("the buttons on a person's card and page are for the board they stand on", async () => {
  for (const file of ["community-board-card", "followed-board-card"]) {
    const code = await readFile(path.resolve(`components/community/${file}.tsx`), "utf8");
    const buttons = code.match(/<CheerButton [^>]*>/g) ?? [];
    assert.ok(buttons.length > 0, `${file} has a Cheer button`);
    for (const button of buttons) {
      const board = /boardId=\{(\w+\.boardId)\}/.exec(button)?.[1];
      assert.ok(board, `${file}: the button names its board`);
      assert.match(button, new RegExp(`hasCheered\\([^)]*, ${board.replace(".", "\\.")}\\)`), `${file}: "Cheered" is about the same board`);
    }
  }
});
