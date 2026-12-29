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
const { CHEER_PICTURES, cheerPicture, cheerPiece, cheerScene, flight, isForBoard, landingCheers, ON_BOARD, WHITE } = await import(pathToFileURL(path.join(dir, "picture.mjs")).href);
test.after(() => rm(dir, { force: true, recursive: true }));

const pictures = (scene) => Array.from({ length: CHEER_PICTURES }, (_, picture) => cheerPicture(scene, picture));

const piece = ({ colors, ...scene }) => Buffer.from(cheerPiece(scene, colors.map((color) => `#${color}`), ON_BOARD)).toString("base64url");

const rows = (...lines) => lines.map((line) => line.padEnd(21, "0")).join("");
const WEEKLY = rows("0110110", "1011001", "0110111", "0011010", "1101100", "0010011", "0000100", "0232203");
const SIMPLE = rows("1111011", "1101111", "1111101", "0111111", "0101111", "0111011", "0111111", "0111110");
const FULL = "1".repeat(147) + "2".repeat(21);
const classic = ["ffffff", "4dff00", "ff2d00"];
const scene = (name, kind, board, lights, friends, colors = classic, seed = 0) => ({ name, input: { board, colors, friends, kind, lights, seed } });
const SCENES = [
  scene("a check-in", "comet", WEEKLY, [84], [0]),
  scene("four check-ins, one of yesterday", "comet", SIMPLE, [42, 42, 21, 42], [2, 0, 1, 3]),
  scene("a day at the other edge", "comet", FULL, [20, 146], [3, 1]),
  ...[1, 2, 3, 500, 999].map((seed) => scene(`a check-in, flight ${seed}`, "comet", WEEKLY, [21 * (seed % 7)], [seed % 4], classic, seed)),
  ...[7, 640].map((seed) => scene(`four check-ins, flight ${seed}`, "comet", SIMPLE, [42, 42, 21, 42], [0, 1, 2, 3], classic, seed)),
  scene("five of one friend", "comet", WEEKLY, [84, 84, 84, 84, 84], [2, 2, 2, 2, 2], classic, 12),
  scene("five of two friends", "comet", SIMPLE, [42, 21, 42, 21, 42], [0, 1, 0, 1, 0], classic, 77),
  scene("six lights", "comet", WEEKLY, Array(6).fill(84), [0, 1, 0, 0, 0, 0], classic, 31),
  scene("ten lights of two friends", "comet", WEEKLY, Array(10).fill(84), [0, 1, 0, 1, 0, 1, 0, 1, 0, 1], classic, 410),
  scene("fifteen friends", "comet", FULL, Array(15).fill(63), Array.from({ length: 15 }, (_, index) => index % 4), classic, 808),
  scene("fifteen lights at the edge", "comet", SIMPLE, Array(15).fill(42), Array.from({ length: 15 }, (_, index) => index % 3), classic, 9),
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

test("every cheer starts on the edge of the far side, never inside the board, and flies in one sweep, never straight", () => {
  const starts = new Set();
  for (const day of [0, 63, 126, 73 + 10, 73, 73 + 1, 9]) {
    const [row, col] = [Math.floor(day / 21), day % 21];
    const ways = new Set();
    for (let seed = 0; seed < 1000; seed += 1) {
      const way = flight(seed, seed % 4, row, col);
      const fromEdge = col <= 10 ? 20 - way.fromCol : way.fromCol;
      assert.ok(fromEdge === 0 || ([0, 7].includes(way.fromRow) && fromEdge <= 8 && Math.abs(way.fromCol - col) >= 6), `${day} ${seed}`);
      starts.add(`${way.fromRow} ${fromEdge}`);
      // Picture by picture: how far it gets from the straight line, and how sharply it turns. It never flies back.
      const [down, right] = [row - way.fromRow, col - way.fromCol];
      const at = Array.from({ length: 14 }, (_, step) => {
        const near = (step / 13) * (0.85 + (0.15 * step) / 13);
        const on = (from, one, two, to) => (1 - near) ** 3 * from + 3 * (1 - near) ** 2 * near * one + 3 * (1 - near) * near * near * two + near ** 3 * to;
        return [on(way.fromRow, way.oneRow, way.twoRow, row), on(way.fromCol, way.oneCol, way.twoCol, col)];
      });
      const off = Math.max(...at.map(([y, x]) => Math.abs(right * (y - way.fromRow) - (x - way.fromCol) * down) / Math.hypot(down, right)));
      const steps = at.slice(1).map(([y, x], index) => [y - at[index][0], (x - at[index][1]) * Math.sign(right)]);
      const turn = Math.max(...steps.slice(1).map(([y, x], index) => Math.abs(Math.atan2(y, x) - Math.atan2(...steps[index]))));
      assert.ok(off > (Math.abs(right) < 12 ? 0.3 : 0.5) && turn < 0.7 && steps.every(([y, x]) => x > 0 && Math.hypot(y, x) > (Math.abs(right) < 12 ? 0.2 : 0.35)), `${day} ${seed}: ${off} ${turn}`);
      if (seed < 100) ways.add(cheerPicture({ board: "0".repeat(168), friends: [0], kind: "comet", lights: [day], seed }, 7).join());
    }
    assert.ok(ways.size > 60, `${day}: ${ways.size}`);
  }
  assert.equal(starts.size, 24);
  // Fifteen at once: no two from the same place.
  for (const col of [0, 10, 20]) assert.equal(new Set(Array.from({ length: 15 }, (_, index) => { const way = flight(3, index, 3, col); return `${way.fromRow} ${way.fromCol}`; })).size, 15);
});

test("the board is dimmed only while cheers fly", () => {
  for (const count of [1, 2, 3, 4, 5]) {
    const drawn = pictures({ board: FULL, friends: [0, 1, 2, 3, 0].slice(0, count), kind: "comet", lights: Array(count).fill(63), seed: 5 });
    const dimmed = drawn.map((lights) => lights.filter((color) => color >= 4 && color <= 6).length > 0);
    // From the first picture to a moment after the last one has landed.
    assert.deepEqual([dimmed.indexOf(true), dimmed.lastIndexOf(true)], [1, { 1: 18, 5: 26 }[count] ?? count * 4 + 10]);
  }
});

test("the app plays for the days that are lit, a week before a day, and everybody in one show", () => {
  const cells = Array.from({ length: 8 }, (_, row) => Array.from({ length: 21 }, (_, col) => (row === 7 ? "weekSuccess" : col < 2 ? "done" : "socket")));
  const cellOf = (day) => (day === "gone" ? null : { col: Number(day) % 21, row: Math.floor(Number(day) / 21) });
  const cheer = (minute, color, day, week = false, userId = `u${minute}`) => ({ id: `${minute}`, userId, at: new Date(minute * 60_000).toISOString(), color: `#00000${color}`, day, times: 1, week });
  const play = (cheers) => cheerScene(landingCheers(cheers, cells, cellOf), cells);
  assert.deepEqual(landingCheers([cheer(1, 0, "gone"), cheer(2, 1, "5"), cheer(3, 1, "1")], cells, cellOf).map(({ id }) => id), ["3"]);
  const { board, ...one } = play([cheer(2, 3, "1"), cheer(1, 2, "21"), cheer(0, 0, "5")]);
  assert.equal(board, "11".padEnd(21, "0").repeat(7) + "2".repeat(21));
  // Each friend in their own color, whatever it is.
  assert.deepEqual(one, { friends: [0, 1], kind: "comet", lights: [21, 1], seed: 0, tints: ["#000002", "#000003", "#C8FF32", "#32FFC8"] });
  assert.deepEqual([play([cheer(1, 0, "0"), cheer(2, 1, "1", true)])].map(({ kind, lights }) => [kind, lights]), [["plus", [1, 0]]]);
  const five = play([1, 2, 3, 4, 5].map((minute) => cheer(minute, minute % 4, "0")));
  assert.deepEqual([five.kind, five.lights.length], ["comet", 5]);
  // Without a color of their own: all four colors, as on the board. With one of their own: the first four's, in turns.
  const crowd = (own) => play([1, 2, 3, 4, 5].map((minute) => ({ ...cheer(minute, 0, "0"), color: minute === 5 && own ? own : "#FF3296" }))).tints;
  assert.deepEqual(crowd(null), ["#FF3296", "#FF9632", "#C8FF32", "#32FFC8"]);
  assert.deepEqual(crowd("#00B7FF"), ["#FF3296", "#FF3296", "#FF3296", "#FF3296"]);
  // Five people, one of them for a week; and four people with five cheers.
  assert.equal(play([1, 2, 3, 4, 5].map((minute) => cheer(minute, 0, "0", minute === 1))).kind, "comet");
  assert.equal(play([1, 2, 3, 4, 5].map((minute) => cheer(minute, 0, minute === 5 ? "1" : "0", minute === 5, `u${minute % 4}`))).kind, "plus");
  // Everybody once, before anybody's second.
  assert.deepEqual(play([cheer(1, 0, "0", false, "a"), cheer(2, 0, "1", false, "a"), cheer(3, 1, "0"), cheer(4, 2, "0"), cheer(5, 3, "0")]).friends, [0, 1, 2, 3, 0]);
  // Three who tapped on, fifteen who tapped once, and fifty.
  assert.deepEqual(play([1, 2, 3].map((minute) => ({ ...cheer(minute, minute, "0"), times: 9 }))).friends, Array(5).fill([0, 1, 2]).flat());
  const people = (count, times) => play(Array.from({ length: count }, (_, minute) => ({ ...cheer(minute, 0, "0"), times }))).friends;
  // Who doesn't fit in isn't in the show, so the app keeps them for the next one.
  const crowd50 = landingCheers(Array.from({ length: 50 }, (_, minute) => cheer(minute, 0, "0")), cells, cellOf);
  assert.deepEqual(crowd50.map(({ id }) => Number(id)), Array.from({ length: 15 }, (_, index) => index));
  assert.deepEqual([people(15, 1).length, people(50, 5).length], [15, 15]);
  assert.deepEqual(people(50, 5).slice(0, 6), [0, 1, 2, 3, 0, 1]);
  // Again and again: each friend once, then the rest, five of one at most, each into its own light.
  const many = play([{ ...cheer(1, 0, "0"), times: 9 }, { ...cheer(2, 1, "1"), times: 2 }]);
  assert.deepEqual([many.kind, many.friends], ["comet", [0, 1, 0, 1, 0, 0, 0]]);
  assert.deepEqual([many.lights[2], many.lights[3]], [many.lights[0], many.lights[1]]);
  assert.deepEqual(play([{ ...cheer(1, 0, "0"), times: 3 }]).friends, [0, 0, 0]);
});

test("a cheer for one of my boards plays only there", () => {
  assert.deepEqual([isForBoard({ boardId: "gym" }, "gym"), isForBoard({ boardId: "gym" }, "reading"), isForBoard({ boardId: "gym" }, null), isForBoard({ boardId: null }, "gym")], [true, false, false, true]);
});
