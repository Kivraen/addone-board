// The pictures of a cheer. The database draws the same for the board: supabase/tests/security/103_cheers.sql reads the
// file written here. After a change on purpose: UPDATE_CHEERS=1 node --test tests/cheer-picture.test.mjs
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

const FIXTURE = path.resolve("tests/fixtures/cheers/pieces.json");
const dir = await mkdtemp(path.join(os.tmpdir(), "addone-cheer-picture-"));
await writeFile(
  path.join(dir, "picture.mjs"),
  ts.transpileModule(await readFile(path.resolve("lib/cheer-picture.ts"), "utf8"), { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText,
);
const { CHEER_PICTURES, cheerPicture, cheerPiece, cheerScene, isForBoard, landingCheers, ON_BOARD, WHITE } = await import(pathToFileURL(path.join(dir, "picture.mjs")).href);
test.after(() => rm(dir, { force: true, recursive: true }));

const pictures = (scene) => Array.from({ length: CHEER_PICTURES }, (_, picture) => cheerPicture(scene, picture));

const piece = ({ colors, ...scene }) => Buffer.from(cheerPiece(scene, colors.map((color) => `#${color}`), ON_BOARD)).toString("base64url");

const rows = (...lines) => lines.map((line) => line.padEnd(21, "0")).join("");
const WEEKLY = rows("0110110", "1011001", "0110111", "0011010", "1101100", "0010011", "0000100", "0232203");
const SIMPLE = rows("1111011", "1101111", "1111101", "0111111", "0101111", "0111011", "0111111", "0111110");
const FULL = "1".repeat(147) + "2".repeat(21);
const classic = ["ffffff", "4dff00", "ff2d00"];
const scene = (name, kind, board, lights, friends, colors = classic) => ({ name, input: { board, colors, friends, kind, lights } });
const SCENES = [
  scene("a check-in", "comet", WEEKLY, [84], [0]),
  scene("four check-ins, one of yesterday", "comet", SIMPLE, [42, 42, 21, 42], [2, 0, 1, 3]),
  scene("a day at the other edge", "comet", FULL, [20, 146], [3, 1]),
  scene("a week", "plus", WEEKLY, [84], [1], ["3fbcff", "ffffff", "000000"]),
  scene("a week, three friends, on a full board", "plus", FULL, [126], [0, 2, 3]),
  scene("a week, four friends", "plus", SIMPLE, [22], [0, 1, 2, 3]),
  scene("many friends", "sparks", WEEKLY, [84], [0, 1, 2, 3]),
  scene("many friends, a day in the middle", "sparks", FULL, [73], [1, 1, 0, 2]),
];

test("the pictures are the ones the database draws", async () => {
  const cases = SCENES.map(({ input, name }) => ({ name, input, expected: { data: piece(input) } }));
  if (process.env.UPDATE_CHEERS) await writeFile(FIXTURE, `${JSON.stringify({ cases }, null, 1)}\n`);
  assert.deepEqual(JSON.parse(await readFile(FIXTURE, "utf8")), { cases });
});

test("every cheer begins and ends with the board as it is, and leaves the day in a friend's color", () => {
  for (const { input, name } of SCENES) {
    const drawn = pictures(input);
    for (const picture of [0, 30, 31]) assert.equal(drawn[picture].join(""), input.board, name);
    for (const [index, light] of input.lights.entries()) {
      const color = drawn[29][light];
      assert.ok(color >= 7 && color <= 10, `${name}: ${color}`);
      if (input.kind === "comet" && input.lights.lastIndexOf(light) === index) assert.equal(color, 7 + input.friends[index], name);
    }
    for (const picture of drawn) assert.ok(picture.length === 168 && picture.every((color) => Number.isInteger(color) && color >= 0 && color <= WHITE), name);
  }
});

test("the app plays for the days that are lit, a week before a day, and sparks from the fifth person on", () => {
  const cells = Array.from({ length: 8 }, (_, row) => Array.from({ length: 21 }, (_, col) => (row === 7 ? "weekSuccess" : col < 2 ? "done" : "socket")));
  const cellOf = (day) => (day === "gone" ? null : { col: Number(day) % 21, row: Math.floor(Number(day) / 21) });
  const cheer = (minute, color, day, week = false, userId = `u${minute}`) => ({ id: `${minute}`, userId, at: new Date(minute * 60_000).toISOString(), color, day, week });
  const play = (cheers) => cheerScene(landingCheers(cheers, cells, cellOf), cells);
  assert.deepEqual(landingCheers([cheer(1, 0, "gone"), cheer(2, 1, "5"), cheer(3, 1, "1")], cells, cellOf).map(({ id }) => id), ["3"]);
  const { board, ...one } = play([cheer(2, 3, "1"), cheer(1, 2, "21"), cheer(0, 0, "5")]);
  assert.equal(board, "11".padEnd(21, "0").repeat(7) + "2".repeat(21));
  assert.deepEqual(one, { friends: [2, 3], kind: "comet", lights: [21, 1] });
  assert.deepEqual([play([cheer(1, 0, "0"), cheer(2, 1, "1", true)])].map(({ kind, lights }) => [kind, lights]), [["plus", [1, 0]]]);
  const five = play([1, 2, 3, 4, 5].map((minute) => cheer(minute, minute % 4, "0")));
  assert.deepEqual([five.kind, five.lights.length], ["sparks", 4]);
  // Five people, one of them for a week; and four people with five cheers.
  assert.equal(play([1, 2, 3, 4, 5].map((minute) => cheer(minute, 0, "0", minute === 1))).kind, "sparks");
  assert.equal(play([1, 2, 3, 4, 5].map((minute) => cheer(minute, 0, minute === 5 ? "1" : "0", minute === 5, `u${minute % 4}`))).kind, "plus");
  // Who cheered twice is drawn once.
  assert.deepEqual(play([cheer(1, 0, "0", false, "a"), cheer(2, 0, "1", false, "a"), cheer(3, 1, "0"), cheer(4, 2, "0"), cheer(5, 3, "0")]).friends, [0, 1, 2, 3]);
});

test("a cheer for one of my boards plays only there", () => {
  assert.deepEqual([isForBoard({ boardId: "gym" }, "gym"), isForBoard({ boardId: "gym" }, "reading"), isForBoard({ boardId: "gym" }, null), isForBoard({ boardId: null }, "gym")], [true, false, false, true]);
});
