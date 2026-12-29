// What the app says about cheers (lib/cheers.ts).
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

const dir = await mkdtemp(path.join(os.tmpdir(), "addone-cheers-"));
for (const name of ["friend-color", "cheers"]) {
  const { outputText } = ts.transpileModule(await readFile(path.resolve(`lib/${name}.ts`), "utf8"), { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } });
  await writeFile(path.join(dir, `${name}.mjs`), outputText.replace('"@/lib/friend-color"', '"./friend-color.mjs"'));
}
const { cheerReason, cheersByTime, cheersOnBoard, cheersToday, hasCheered,  readCheers, timesCheered, whomToCheer, withoutSent, withSent } = await import(pathToFileURL(path.join(dir, "cheers.mjs")).href);
test.after(() => rm(dir, { force: true, recursive: true }));

const NOW = new Date(2026, 11, 27, 12).getTime();
const HOUR = 3_600_000;
const row = (id, person, hours, more) => ({ at: new Date(NOW - hours * HOUR).toISOString(), can_cheer: false, color: 2, day: "2026-12-24", id, name: person, seen: false, user_id: person, week: false, ...more });

test("the server's answer is read, and anything else is no cheers", () => {
  const cheers = readCheers({ available: true, received: [row("1", "Mia", 1, { can_cheer: true, week: true })], sent: [{ day: "2026-12-27", user_id: "u1", week: false }] });
  assert.deepEqual([cheers.received[0].name, cheers.received[0].canCheer, cheers.received[0].color, cheers.received[0].week], ["Mia", true, "#C8FF32", true]);
  assert.equal(hasCheered(cheers, "u1", "2026-12-27"), true);
  assert.equal(hasCheered(cheers, "u1", "2026-12-26"), false);
  for (const data of [null, undefined, "x", { received: "x", sent: [null] }]) assert.deepEqual(readCheers(data), { available: false, mostADay: 1, received: [], sent: [] });
});

test("the number on Home counts everybody who cheered today once, and starts at nothing at midnight", () => {
  // It is noon: 13 hours ago was yesterday.
  const { received } = readCheers({ received: [row("1", "Mia", 1), row("2", "Noah", 2), row("3", "Mia", 3), row("4", "Ines", 13)] });
  assert.deepEqual(cheersToday(received, NOW).map((cheer) => cheer.id), ["1", "2"]);
  assert.equal(cheersToday(received, NOW + 12 * HOUR).length, 0);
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
  assert.deepEqual(cheersByTime(received, NOW).map((group) => [group.title, group.people.length]), [["Today", 1], ["Yesterday", 1], ["Last 7 days", 1], ["Earlier", 1]]);
  assert.equal(cheerReason([received[0]]), "for your Thursday");
  assert.equal(cheerReason([{ day: "2026-12-24", times: 1, week: true }]), "for your full week");
  assert.equal(cheerReason([{ day: "", times: 1, week: false }]), "for your check-in");
  assert.equal(cheerReason([{ ...received[0], times: 3 }]), "3 cheers for your Thursday");
});

test("somebody who cheers a lot has one line under each title", () => {
  const { received } = readCheers({
    received: [
      row("1", "Mia", 1, { board_id: "gym", day: "2026-12-27", times: 5 }),
      row("2", "Noah", 2, { day: "2026-12-27" }),
      // The same day on another board.
      row("3", "Mia", 3, { board_id: "reading", day: "2026-12-27", times: 2 }),
      row("4", "Mia", 26, { day: "2026-12-26" }),
    ],
  });
  assert.deepEqual(
    cheersByTime(received, NOW).map(({ people, title }) => [title, ...people.map(({ name, reason }) => `${name} ${reason}`)]),
    [["Today", "Mia 7 cheers for your Sunday", "Noah for your Sunday"], ["Yesterday", "Mia for your Saturday"]],
  );
  const said = (...cheers) => cheerReason(cheers.map(([day, times = 1, week = false]) => ({ day, times, week })));
  assert.equal(said(["2026-12-22", 3], ["2026-12-21"]), "4 cheers for 2 days");
  assert.equal(said(["2026-12-22", 1, true], ["2026-12-22", 1]), "2 cheers for your full week");
  assert.equal(said(["2026-12-24", 6], ["2026-12-23"], ["2026-12-22"], ["2026-12-21"]), "9 cheers for 4 days");
  assert.equal(said(["2026-12-21"], ["2026-12-14"]), "2 cheers for 2 days");
  assert.equal(said(["2026-12-20", 1, true], ["2026-12-13", 2, true]), "3 cheers for 2 full weeks");
});

test("a cheer that failed is taken back, and only that one", () => {
  const before = readCheers({ available: true, received: [row("1", "Mia", 1, { can_cheer: true })], sent: [{ day: "2026-12-27", user_id: "Ines" }] });
  const now = { ...before, received: [{ ...readCheers({ received: [row("2", "Noah", 0)] }).received[0] }, { ...before.received[0], canCheer: false }], sent: [...before.sent, { boardId: null, day: "2026-12-27", times: 1, userId: "Mia" }, { boardId: null, day: "2026-12-27", times: 1, userId: "Leo" }] };
  const after = withoutSent(now, before, [{ boardId: null, day: "2026-12-27", times: 1, userId: "Mia" }]);
  assert.deepEqual(after.received.map((cheer) => [cheer.id, cheer.canCheer]), [["2", false], ["1", true]]);
  assert.deepEqual(after.sent.map((sent) => sent.userId), ["Ines", "Leo"]);
});

test("a cheer is for one board, and one for the person counts for all of theirs", () => {
  const day = "2026-12-27";
  const cheers = readCheers({ available: true, sent: [{ board_id: "gym", day, user_id: "Mia" }, { board_id: null, day, user_id: "Noah" }] });
  assert.deepEqual([hasCheered(cheers, "Mia", day, "gym"), hasCheered(cheers, "Mia", day, "reading"), hasCheered(cheers, "Mia", day)], [true, false, true]);
  assert.deepEqual([hasCheered(cheers, "Noah", day, "gym"), hasCheered(cheers, "Noah", day, "reading")], [true, true]);
  // Taken back on one board, the other stays.
  const reading = { boardId: "reading", day, times: 1, userId: "Mia" };
  assert.deepEqual(withoutSent({ ...cheers, sent: [...cheers.sent, reading] }, cheers, [reading]).sent, cheers.sent);
});

test("a check-in can be cheered as often as the server allows", () => {
  const most = (more) => readCheers({ available: true, ...more }).mostADay;
  // One from before says nothing about it: once.
  assert.deepEqual([most({}), most({ a_day: null }), most({ a_day: 3 }), most({ a_day: 0 }), most({ a_day: "9" })], [1, Infinity, 3, 1, 1]);
  const [day, gym] = ["2026-12-27", { boardId: "gym", day: "2026-12-27", userId: "Mia" }];
  const before = readCheers({ a_day: null, available: true, received: [row("1", "Mia", 1, { can_cheer: true, times: 4 })], sent: [{ board_id: "gym", day, times: 2, user_id: "Mia" }] });
  assert.equal(before.received[0].times, 4);
  // Three more taps, on a row that is there, and one on another board.
  const now = withSent(before, [{ ...gym, times: 1 }, { ...gym, times: 2 }, { ...gym, boardId: "reading", times: 1 }]);
  assert.deepEqual([timesCheered(now, "Mia", day, "gym"), timesCheered(now, "Mia", day, "reading"), timesCheered(now, "Mia", day), now.sent.length], [5, 1, 6, 2]);
  assert.equal(now.received[0].canCheer, false);
  // They couldn't be sent: what was there before stays.
  const after = withoutSent(now, before, [{ ...gym, times: 3 }]);
  assert.deepEqual([timesCheered(after, "Mia", day, "gym"), timesCheered(after, "Mia", day, "reading"), after.received[0].canCheer], [2, 1, true]);
});

test("the buttons on a person's card and page are for the board they stand on", async () => {
  for (const file of ["community-board-card", "followed-board-card"]) {
    const code = await readFile(path.resolve(`components/community/${file}.tsx`), "utf8");
    const buttons = code.match(/<FriendButton [^>]*>/g) ?? [];
    assert.ok(buttons.length > 0, `${file} has a Cheer button`);
    for (const button of buttons) {
      const board = /boardId=\{(\w+\.boardId)\}/.exec(button)?.[1];
      assert.ok(board, `${file}: the button names its board`);
      assert.match(button, new RegExp(`hasCheered\\([^)]*, ${board.replace(".", "\\.")}\\)`), `${file}: "Cheered" is about the same board`);
    }
  }
});

test("a week is cheered apart from the days in it", () => {
  const week = { week: "2026-12-28" };
  // Reached on Tuesday and cheered then; and a plain check-in on that Monday.
  const cheers = readCheers({ a_day: null, available: true, sent: [{ board_id: "gym", day: "2026-12-29", times: 2, user_id: "Mia", week: true }, { board_id: "gym", day: "2026-12-28", times: 1, user_id: "Noah", week: false }] });
  assert.deepEqual([timesCheered(cheers, "Mia", week, "gym"), timesCheered(cheers, "Mia", "2026-12-29", "gym"), hasCheered(cheers, "Mia", "2026-12-31", "gym")], [2, 2, false]);
  assert.equal(hasCheered(cheers, "Noah", week, "gym"), false);
  // One more tap: with what the server told, not beside it.
  const more = withSent(cheers, [{ boardId: "gym", day: "", times: 1, userId: "Mia", ...week }]);
  assert.deepEqual([more.sent.length, timesCheered(more, "Mia", week, "gym")], [2, 3]);
  assert.deepEqual(withoutSent(more, cheers, [{ boardId: "gym", day: "", times: 1, userId: "Mia", ...week }]).sent, cheers.sent);
});
