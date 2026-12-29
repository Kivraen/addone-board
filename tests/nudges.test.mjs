import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

const dir = await mkdtemp(path.join(os.tmpdir(), "addone-nudges-"));
for (const name of ["friend-color", "nudges"]) {
  const { outputText } = ts.transpileModule(await readFile(path.resolve(`lib/${name}.ts`), "utf8"), { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } });
  await writeFile(path.join(dir, `${name}.mjs`), outputText.replace('"@/lib/friend-color"', '"./friend-color.mjs"'));
}
const { arrivesBy, isBoardOffline, blinksOnBoard, showsNudge, cleanNudge, decidesWeek, NO_NUDGES, NUDGE_LINES, NUDGE_MAX, lightsOnBoard, nudgeProblem, nudgesOnBoard, isHidden, openNudge, readNudges, sentToday, lightOnBoard, nudgeLook, NUDGE_NOTES, nudgeTold, weekLine } = await import(pathToFileURL(path.join(dir, "nudges.mjs")).href);
test.after(() => rm(dir, { force: true, recursive: true }));

test("a message is one line of at most 80 characters, in any words", () => {
  assert.equal(cleanNudge("  Come on,\n you!  "), "Come on, you!");
  for (const fine of [...NUDGE_LINES, "Wait... what? 5.30 pm, ok.Go!", "😀".repeat(NUDGE_MAX), "Come. Now"]) assert.equal(nudgeProblem(fine), null, fine);
  assert.match(nudgeProblem("x".repeat(NUDGE_MAX + 1)), /80/);
  for (const said of ["https://a.b", "see example.com/x", "me@example.org", "Move your ass, damn it"]) assert.equal(nudgeProblem(said), null, said);
});

test("the week is decided today when every day left is needed, from Wednesday on", () => {
  const day = (todayRow, goal, done, isDoneToday = false) => decidesWeek({ done, goal, isDoneToday, todayRow });
  assert.deepEqual([day(5, 4, 2), day(6, 3, 2), day(2, 7, 2)], [true, true, true]);
  // A day to spare, out of reach, Tuesday, done today, done for the week.
  assert.deepEqual([day(3, 4, 2), day(6, 4, 2), day(1, 7, 1), day(6, 3, 2, true), day(6, 3, 3)], [false, false, false, false, false]);
});

test("what the server says is read with care", () => {
  for (const data of [null, "x", {}, { open: "x", received: [null, 1] }]) assert.deepEqual(readNudges(data), NO_NUDGES);
  const nudges = readNudges({
    allowed: false,
    available: true,
    open: [{ board_id: "b1", day: "2026-12-27", name: "Mia", user_id: "u1" }],
    received: [{ avatar_url: null, board_id: "mine", color: 2, day: "2026-12-27", handle: "noah", id: "n1", message: "Go!", name: "Noah", user_id: "u2" }],
    sent: [{ board_id: "b2", day: "2026-12-27", user_id: "u3" }],
  });
  assert.equal(nudges.allowed, false);
  assert.deepEqual([openNudge(nudges, "b1")?.name, openNudge(nudges, "b2"), openNudge(nudges, null)], ["Mia", undefined, undefined]);
  assert.deepEqual([sentToday(nudges, "b2"), sentToday(nudges, "b1")], [true, false]);
  assert.deepEqual([nudgesOnBoard(nudges, "mine").length, nudgesOnBoard(nudges, "other").length, nudgesOnBoard(nudges, null).length], [1, 0, 0]);
  // Switched off for everyone: no button, whatever else it says.
  assert.deepEqual([openNudge({ ...nudges, available: false }, "b1"), sentToday({ ...nudges, available: false }, "b2")], [undefined, false]);
});

test("offensive words wait for a tap, unless I want to see them", () => {
  const read = (hides, rude) => {
    const nudges = readNudges({ available: true, hides_words: hides, received: [{ board_id: "mine", id: "n1", message: "Go!", rude }] });
    return isHidden(nudges, nudges.received[0]);
  };
  assert.deepEqual([read(true, true), read(true, false), read(false, true)], [true, false, false]);
  // A server without the switch.
  assert.deepEqual([read(undefined, undefined), readNudges({}).hidesWords], [false, undefined]);
});

test("what can't be seen is taken out, and an emoji of several parts stays whole", () => {
  assert.equal(cleanNudge("f\u200Buck"), "fuck");
  assert.equal(cleanNudge("f\u200Duck"), "fuck");
  assert.deepEqual(["\u200B", " \u3164 ", "\u200D\u200D", "\uFE0F"].map(cleanNudge), ["", "", "", ""]);
  assert.equal(cleanNudge("Go 👩‍🚀 ❤️‍🔥!"), "Go 👩‍🚀 ❤️‍🔥!");
});

test("a nudge keeps its place while cheers are off", () => {
  const nudges = { ...NO_NUDGES, available: true, open: [{ boardId: "b1", day: "2026-12-27", name: "Mia", userId: "u" }], sent: [{ boardId: "b2", day: "2026-12-27", state: "sent", userId: "v" }] };
  assert.deepEqual([showsNudge(nudges, "b1"), showsNudge(nudges, "b2"), showsNudge(nudges, "b3"), showsNudge({ ...nudges, available: false }, "b1")], [true, true, false, false]);
});

test("a friend's board stops blinking with its day, and mine shows only the lights the board shows, in its order", () => {
  const nudges = readNudges({
    available: true,
    blinks: [{ board_id: "b1", colors: [0], until: "2026-12-29T08:00:00.123456+00:00" }, { board_id: "b2", colors: [1], until: null }],
    received: [{ id: "3", board_id: "b1", color: 2 }, { id: "2", board_id: "b1", color: 1, dark: true }, { id: "1", board_id: "b1", color: 0, dark: false }],
  });
  const end = Date.parse("2026-12-29T08:00:00Z");
  assert.deepEqual([end - 1, end + 1000].map((now) => blinksOnBoard(nudges, "b1", false, now)), [["#FF3296"], []]);
  assert.deepEqual(blinksOnBoard(nudges, "b2", false, end + 1000), ["#FF9632"]);
  assert.deepEqual([nudgesOnBoard(nudges, "b1"), lightsOnBoard(nudges, "b1")].map((all) => all.map(({ id }) => id)), [["3", "2", "1"], ["1", "3"]]);
});

test("a friend's board blinks in the colors the server names, until today is done", () => {
  const nudges = readNudges({ available: true, blinks: [{ board_id: "b1", colors: [2, 0, 9, "x"], tints: [null, "3296ff"] }, { board_id: "b2" }], sent: [{ board_id: "b3", day: "2026-12-27", user_id: "u" }] });
  assert.deepEqual(blinksOnBoard(nudges, "b1", false), ["#C8FF32", "#3296FF", "#FF3296", "#FF3296"]);
  // Done, without colors, stopped by a press, no board, nudges off.
  assert.deepEqual([blinksOnBoard(nudges, "b1", true), blinksOnBoard(nudges, "b2", false), blinksOnBoard(nudges, "b3", false), blinksOnBoard(nudges, null, false), blinksOnBoard({ ...nudges, available: false }, "b1", false)], [[], [], [], [], []]);
  // A server that doesn't tell yet: at least my own.
  const before = readNudges({ available: true, sent: [{ board_id: "b3", day: "2026-12-27", user_id: "u" }] });
  assert.deepEqual([blinksOnBoard(before, "b3", false), blinksOnBoard(before, "b1", false)], [["#FF3296"], []]);
});

test("the button tells what became of a nudge", () => {
  const at = Date.parse("2026-12-31T09:40:00");
  const nudges = readNudges({
    available: true,
    blinks: [],
    mine: false,
    sent: ["lit", "waiting", "seen", "sent", "blocked"].map((state, index) => ({ at: new Date(at).toISOString(), board_id: `s${index}`, day: "2026-12-31", state, user_id: "u" })),
  });
  const later = at + 10 * 60_000;
  assert.deepEqual(nudges.sent.map((sent) => nudgeLook(sent, true, later)), ["lit", "waiting", "seen", "sent", "sent"]);
  assert.deepEqual([nudgeLook(nudges.sent[3], true, at + 1_000), nudgeLook(undefined, true), nudgeLook(undefined, false)], ["going", "ready", "first"]);
  // A phone whose clock is behind doesn't keep it on its way.
  assert.deepEqual([nudgeLook(nudges.sent[3], true, at - 10 * 60_000), arrivesBy(nudges.sent[3], at), arrivesBy(nudges.sent[0], at)], ["sent", at + 90_000, null]);
  // The line under the board says it only when there is something to say.
  assert.deepEqual([NUDGE_NOTES.seen, NUDGE_NOTES.ready, NUDGE_NOTES.first], ["Nudge seen", null, null]);
  assert.deepEqual([nudgeTold(nudges.sent[0]), nudgeTold(undefined)], ["Nudged at 9:40 AM · Again tomorrow", "Do yours first"]);
  // A server from before says neither when nor what.
  assert.equal(nudgeTold(readNudges({ sent: [{ board_id: "b", day: "2026-12-31", user_id: "u" }] }).sent[0]), "Nudged · Again tomorrow");
  // On the picture of the board: dimmed until it is there, and a trace of it once a press stopped it, until the check-in.
  const light = (board, from = nudges, done = false) => lightOnBoard(from, board, done, "#3296FF", later);
  assert.deepEqual(["s1", "s2", "s3"].map((board) => light(board)), ["waits", "stopped", "waits"].map((is) => ({ colors: ["#3296FF"], is })));
  assert.deepEqual([light("s2", nudges, true), light("s3", nudges, true), light("none")], [null, null, null]);
  const blinks = (...colors) => ({ ...nudges, blinks: ["s0", "s2", "s3"].map((boardId) => ({ boardId, colors })) });
  assert.deepEqual([light("s0", blinks("#3296FF"))?.is, light("s3", blinks("#3296FF"))?.is], ["blinks", "waits"]);
  // Another friend's light blinks there already.
  assert.deepEqual([light("s3", blinks("#FF3296", "#3296FF"))?.is, light("s2", blinks("#FF3296"))], ["blinks", { colors: ["#FF3296"], is: "blinks" }]);
  assert.equal(nudges.mine, false);
});

test("their week is told where the message is written", () => {
  const line = (done, goal, todayRow) => weekLine("Run", { done, goal, todayRow });
  assert.deepEqual([line(3, 4, 6), line(2, 6, 3), line(1, 5, 1), line(3, 0, 3)], ["Run: today decides the week", "Run: the week needs all 4 days left", "Run: 1 of 5 days this week", "Run: not done today"]);
});

test("a friend's board that is offline is named, also without nudges", () => {
  const nudges = readNudges({ available: false, offline: ["b1", 7] });
  assert.deepEqual([isBoardOffline(nudges, "b1"), isBoardOffline(nudges, "b2"), isBoardOffline(nudges, null)], [true, false, false]);
  // It waits for a board that is away; a server from before tells nothing.
  assert.equal(isBoardOffline(readNudges({ available: true, sent: [{ board_id: "b3", state: "waiting" }] }), "b3"), true);
  assert.equal(isBoardOffline(readNudges({}), "b1"), false);
});
