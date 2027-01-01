import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import ts from "typescript";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = await mkdtemp(path.join(os.tmpdir(), "addone-board-art-"));
after(() => rm(dir, { force: true, recursive: true }));
for (const name of ["draw", "checkin-animation", "pictures", "after-checkin", "collection", "pieces", "mix", "send", "settings", "drawing", "glide"]) {
  const { outputText } = ts.transpileModule(await readFile(path.join(ROOT, `lib/board-art/${name}.ts`), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  });
  await writeFile(path.join(dir, `${name}.mjs`), outputText.replace(/from "\.\/([a-z-]+)"/g, 'from "./$1.mjs"'));
}
const load = (name) => import(pathToFileURL(path.join(dir, `${name}.mjs`)).href);
const draw = await load("draw");
const animation = await load("checkin-animation");
const pictures = await load("pictures");
const rules = await load("after-checkin");
const collection = await load("collection");
const send = await load("send");
const { PIECES } = await load("pieces");

const sum = (frame) => {
  let hash = 2166136261;
  for (const byte of frame) hash = Math.imul(hash ^ byte, 16777619) >>> 0;
  return hash.toString(16).padStart(8, "0");
};

// The same input as firmware/test/host/board_art_vectors.cpp, which wrote the numbers.
const from = draw.newFrame();
const to = draw.newFrame();
for (let i = 0; i < 168; i += 1) {
  const lit = draw.dice(i) > 110;
  const color = i < 147 ? draw.WHITE : lit ? draw.GREEN : draw.RED;
  for (let k = 0; k < 3; k += 1) {
    from[i * 3 + k] = i < 147 && !lit ? 0 : color[k];
    to[i * 3 + k] = draw.dice(i * 3 + k + 500);
  }
}
const readVectors = async (file) => new Map(
  (await readFile(path.join(ROOT, "tests/fixtures", file), "utf8")).trim().split("\n").map((line) => {
    const words = line.split(" ");
    const head = words[0] === "animation" ? 3 : words[0] === "piece" || words[0] === "surprise" ? 2 : 1;
    return [words.slice(0, head).join(" "), words.slice(head)];
  }),
);
const expected = await readVectors("board-art.txt");
// Written by firmware 2.3.0, which draws three animations that later ones don't.
const expectedEarlier = await readVectors("board-art-earlier.txt");

// White with green weeks, blue with white ones, orange with its weeks' light off.
const COLORS = [
  { day: [255, 255, 255], goal: [77, 255, 0] },
  { day: [63, 188, 255], goal: [255, 255, 255] },
  { day: [255, 122, 26], goal: [0, 0, 0] },
  { day: [255, 255, 255], goal: [0, 0, 0] },
];

test("every press animation looks the same in the app and on the board", () => {
  animation.CHECKIN_ANIMATIONS.forEach(({ earlier, ms, name }, id) => {
    (earlier ? COLORS.slice(0, 3) : COLORS).forEach((colors, board) => {
      const seen = [];
      [[2, 0, 5], [7, 13, 100], [0, 20, 1000]].forEach(([row, col, days]) => {
        for (let at = 0; at <= ms; at += Math.trunc(ms / 23)) seen.push(sum(animation.drawCheckinAnimation(id, colors, { col, row }, from, to, at, days)));
      });
      assert.deepEqual(seen, (earlier ? expectedEarlier : expected).get(`animation ${id} ${board}`), `${name}, board ${board}`);
    });
  });
  // And automatic picks the same one.
  ["day", "goal", "extra"].forEach((level, at) => {
    assert.deepEqual(Array.from({ length: 60 }, (_, day) => String(animation.surpriseAnimation(level, 20_800 + day, day, 3))), expected.get(`surprise ${at}`), level);
  });
});

test("art, clock, number and the way back look the same in the app and on the board", () => {
  const piece = Uint8Array.from({ length: 53 + 3 * 84 }, (_, i) => [1, 3, 170, 0, 3, 0, 0, 0][i] ?? draw.dice(i));
  assert.deepEqual(Array.from({ length: 62 }, (_, i) => sum(pictures.drawPiece(piece, i * 97))), expected.get("piece 1"));
  piece[4] = 1 + 64;
  assert.deepEqual(Array.from({ length: 41 }, (_, i) => sum(pictures.drawPiece(piece, i * 977))), expected.get("stars"));
  piece[4] = 1 + 64 + 128;
  assert.deepEqual(Array.from({ length: 33 }, (_, i) => sum(pictures.drawPiece(piece, i * 512 * 9, i * 512))), expected.get("story"));
  const shares = [300, 2000].flatMap((from) => {
    piece.set([from & 255, from >> 8], 2);
    return Array.from({ length: 48 }, (_, i) => {
      const minute = (i * 61) % 1440;
      return [1440 - minute, 1440 - ((minute + 1260) % 1440)].map((left) => String(pictures.storyShare(piece, i * 1_700_000, minute, left)));
    }).flat();
  });
  assert.deepEqual(shares, expected.get("share"));
  assert.deepEqual(Array.from({ length: 40 }, (_, i) => sum(pictures.drawClock((i * 7) % 24, (i * 13) % 60, COLORS[i % 3].day))), expected.get("clock"));
  assert.deepEqual(Array.from({ length: 40 }, (_, i) => sum(pictures.drawNumber(i * i * i, i * 211, COLORS[i % 3].day))), expected.get("number"));
  assert.deepEqual(Array.from({ length: 17 }, (_, i) => sum(pictures.dissolve(from, to, i * 64))), expected.get("dissolve"));
  const same = Uint8Array.from(to);
  same.set(from.subarray(63), 63);
  assert.deepEqual(Array.from({ length: 17 }, (_, i) => sum(pictures.dissolve(from, same, i * 64))), expected.get("steady"));
});

test("every piece in the collection is one the board accepts", () => {
  assert.equal(new Set(PIECES.map((piece) => piece.id)).size, PIECES.length);
  for (const piece of PIECES) {
    assert.match(piece.id, /^[a-z0-9_-]{1,32}$/);
    assert.ok(pictures.decodePiece(piece.data), piece.id);
    assert.ok(Boolean(piece.style) !== Boolean(piece.day), piece.id);
  }
  assert.equal(pictures.decodePiece("AAAA"), null);
  assert.equal(pictures.decodePiece("not base64!"), null);
});

test("nothing blinks: every piece is mostly still or drifts very slowly, and every light takes its time", () => {
  for (const { data, id } of PIECES) {
    const piece = pictures.decodePiece(data);
    const ms = piece[2] | (piece[3] << 8);
    const moves = ms * piece[1];
    const round = moves + (piece[4] >> 1) * 2000;
    const turns = new Uint8Array(168);
    const way = new Int8Array(168);
    let last = pictures.drawPiece(piece, 0);
    const seen = Array.from({ length: 168 }, (_, i) => Math.max(...last.subarray(i * 3, i * 3 + 3)));
    for (let at = 50; at <= round; at += 50) {
      const frame = pictures.drawPiece(piece, at);
      for (let i = 0; i < 168; i += 1) {
        const light = frame.subarray(i * 3, i * 3 + 3);
        assert.ok(Math.max(...light.map((v, k) => Math.abs(v - last[i * 3 + k]))) <= 60, `${id}: a light jumps`);
        const change = Math.max(...light) - seen[i];
        if (Math.abs(change) > 90 && Math.sign(change) !== way[i]) {
          way[i] = Math.sign(change);
          turns[i] += 1;
        }
        if (Math.abs(change) > 90 || Math.sign(change) === way[i]) seen[i] += change;
      }
      last = frame;
    }
    assert.ok(round >= 12_000 && Math.max(...turns) <= (18 * round) / 60_000, `${id}: a light goes on and off too often`);
  }
});

test("press animations are lively but never a strobe, and never ask for a nearly white panel", () => {
  const glow = (frame) => frame.reduce((all, v) => all + v, 0) / (504 * 255);
  animation.CHECKIN_ANIMATIONS.flatMap((one, id) => [5, 50, 100, 1000, 99_999].map((days) => ({ ...one, days, id }))).forEach(({ days, id, ms, name }) => {
    const turns = [];
    let peak = glow(from);
    let way = 0;
    for (let at = 0; at <= ms; at += 20) {
      const now = glow(animation.drawCheckinAnimation(id, COLORS[0], { col: 0, row: 2 }, from, from, at, days));
      assert.ok(now < 0.7, `${name} at ${at} ms: ${now}`);
      if (Math.abs(now - peak) > 0.1 && Math.sign(now - peak) !== way) {
        way = Math.sign(now - peak);
        turns.push(at);
      }
      if (Math.sign(now - peak) === way) peak = now;
    }
    // Three flashes a second are six turns.
    turns.forEach((at, i) => assert.ok(!(turns[i + 6] - at < 1000), `${name} flashes from ${at} ms on`));
  });
});

test("a week's light that is off or nearly dark never makes a show dark", () => {
  const draw = (id, day, goal, at) => sum(animation.drawCheckinAnimation(id, { day, goal }, { col: 0, row: 2 }, from, from, at, 100));
  const gold = [255, 170, 0], white = [255, 255, 255], blue = [63, 188, 255];
  animation.CHECKIN_ANIMATIONS.forEach(({ ms, name }, id) => {
    for (let at = 0; at < ms; at += 200) {
      assert.equal(draw(id, white, [0, 0, 0], at), draw(id, white, gold, at), name);
      assert.equal(draw(id, white, [30, 0, 40], at), draw(id, white, gold, at), name);
      assert.equal(draw(id, blue, [0, 0, 0], at), draw(id, blue, white, at), name);
    }
  });
});

test("the gallery holds every piece once, and each one has its day", () => {
  const ids = PIECES.map((piece) => piece.id).sort();
  assert.deepEqual(collection.ART_SECTIONS.flatMap((section) => section.pieces.map((piece) => piece.id)).sort(), ids);
  const turns = PIECES.map((_, i) => collection.pieceOfDay(new Date(Date.UTC(2026, 11, 24 + i)).toISOString().slice(0, 10)));
  assert.deepEqual(turns.map((piece) => piece.id).sort(), ids);
  turns.forEach((piece, i) => assert.notEqual(piece.style, turns[(i + 1) % turns.length].style, `${piece.name} and the day after`));
});

test("a piece that is no longer offered keeps its name on boards that hold it", () => {
  for (const id of ["starry", "moon", "bloom", "heart", "wave", "cat", "candle", "ridge"]) {
    assert.equal(collection.pieceById(id), null);
    assert.ok(collection.earlierName(id), id);
  }
  for (const id of ["starry-2", "constructor", null]) assert.equal(collection.earlierName(id), null);
});

test("a check-in shows from start to end, and one celebration for everything counts at every level", () => {
  const always = { ...rules.DEFAULT_ART_SETTINGS, ...rules.sameAnimation(3) };
  for (const level of ["day", "goal", "extra"]) assert.equal(rules.animationFor(always, level, "2026-12-24", 1, 50), 2);
  const run = rules.startRun({ ...always, animation: 0, data: PIECES[0].data, now: 0, show: "piece", title: null });
  assert.ok(run.artMs > 25 * 3_600_000 && run.artMs < 2 ** 31); // until the next day, also when the clocks go back
  assert.equal(rules.homeLook(run).artMs, rules.HOME_LOOK_MS);
  const scene = { after: to, before: from, clock: () => ({ hour: 1, minute: 2 }), dayStart: 0, daysLit: 5, habit: from, today: { col: 0, row: 2 } };
  const step = (elapsed) => rules.storyAt(run, scene, elapsed, 1e12 + elapsed).step;
  assert.deepEqual([step(0), step(1499), step(1500), step(3399), step(3400), step(12_399), step(12_400)], ["check-in", "check-in", "celebration", "celebration", "art", "art", "check-in"]);
  assert.equal(rules.storyAt(null, scene, 2000, 0).frame(), to);
});

test("a story begins with the check-in and is complete when the next day starts", () => {
  const garden = PIECES.find((piece) => piece.id === "meadow").data;
  const lit = (frame) => frame.filter((v, i) => i % 3 === 0 && frame[i] + frame[i + 1] + frame[i + 2] > 60).length;
  // Done at 8 PM on a board whose day starts at midnight, then on one whose day starts at 3 AM.
  for (const [dayStart, hours] of [[0, 4], [180, 7]]) {
    const run = rules.startRun({ animation: null, checkIn: true, data: garden, hour12: false, minutes: 0, now: 0, show: "piece", title: null });
    const scene = { clock: (now) => { const minute = (20 * 60 + Math.floor(now / 60_000)) % 1440; return { hour: Math.floor(minute / 60), minute: minute % 60 }; }, dayStart };
    const seen = Array.from({ length: 9 }, (_, i) => lit(rules.runFrame(run, scene, 10_000 + (i * (hours * 3_600_000 - 70_000)) / 8)));
    assert.ok(seen[0] < 34 && seen[8] > 62, `${seen}`);
    seen.forEach((count, i) => assert.ok(i === 0 || count >= seen[i - 1], `${seen}`));
  }
  assert.equal(rules.storyOf(garden), "check-in");
  assert.equal(rules.storyOf(PIECES.find((piece) => piece.id === "day").data), "clock");
  assert.equal(rules.storyOf(PIECES.find((piece) => piece.id === "fireflies").data), null);
});

test("the size of the moment picks the animation", () => {
  const cells = (first, others) => Array.from({ length: 8 }, (_, row) => Array.from({ length: 21 }, (_, col) => (row === 7 ? (col ? others : first) : "socket")));
  const open = cells("socket", "weekFail");
  assert.equal(rules.levelOf(open, open, false), "day");
  assert.equal(rules.levelOf(open, cells("weekSuccess", "weekFail"), false), "goal");
  assert.equal(rules.levelOf(cells("weekSuccess", "weekFail"), cells("weekSuccess", "weekFail"), false), "extra");
  assert.equal(rules.levelOf(open, cells("weekSuccess", "weekFail"), true), "day");
  const settings = { ...rules.DEFAULT_ART_SETTINGS, day: 6, goal: rules.NO_ANIMATION };
  assert.equal(rules.animationFor(settings, "day", "2026-12-23", 3, 7), 5);
  assert.equal(rules.animationFor(settings, "goal", "2026-12-23", 3, 7), null);
  assert.equal(animation.CHECKIN_ANIMATIONS[rules.animationFor(settings, "extra", "2026-12-23", 3, 7)].level, "extra");
});

test("automatic is a surprise: each one once in a round, never the same two days running, and a number every 50 days", () => {
  const dayOf = (at) => new Date(Date.UTC(2026, 11, 31) + at * 86_400_000).toISOString().slice(0, 10);
  for (const level of ["day", "goal", "extra"]) {
    const turns = Array.from({ length: 600 }, (_, at) => rules.animationFor(rules.DEFAULT_ART_SETTINGS, level, dayOf(at), 3, 7));
    assert.ok(turns.every((id, at) => id !== turns[at - 1] && animation.CHECKIN_ANIMATIONS[id].level === level && !animation.CHECKIN_ANIMATIONS[id].earlier));
    const all = new Set(turns);
    assert.ok([...all].every((id) => Math.abs(turns.filter((turn) => turn === id).length - 600 / all.size) <= 2), level);
    assert.ok(new Set(Array.from({ length: 40 }, (_, at) => turns.slice(at * all.size, (at + 1) * all.size).join())).size > 10, "the order changes");
    for (const days of [50, 100, 1000, 12_350]) assert.equal(animation.CHECKIN_ANIMATIONS[rules.animationFor(rules.DEFAULT_ART_SETTINGS, level, dayOf(0), 3, days)].name, "Day counter");
  }
});

test("a board with older firmware keeps its list and its order, a new one plays the new drawing of a choice", () => {
  assert.deepEqual(animation.animationsOn(1), Array.from({ length: 13 }, (_, id) => id));
  assert.deepEqual(animation.animationsOn(3), [0, 1, 2, 4, 5, 6, 7, 8, 11, 12, 13, 14, 15, 16, 17, 18]);
  // As firmware 2.3.0 counts: by the date alone.
  const older = Array.from({ length: 5 }, (_, day) => animation.surpriseAnimation("day", 20_800 + day, 50, 2));
  assert.deepEqual(older, [0, 1, 2, 3, 4]);
  const chosen = (id, caps) => rules.animationFor({ ...rules.DEFAULT_ART_SETTINGS, day: id + 1 }, "day", "2026-12-31", caps, 7);
  assert.deepEqual([3, 9, 10].map((id) => chosen(id, 2)), [3, 9, 10]);
  assert.equal(chosen(3, 3), 13);
  for (const id of [9, 10]) assert.equal(animation.CHECKIN_ANIMATIONS[chosen(id, 3)].level, "day"); // no longer there: automatic
});

test("a run plays its animation, then the art, then goes back to the days", () => {
  const run = rules.startRun({ animation: 0, data: PIECES[0].data, hour12: false, minutes: 5, now: 1000, show: "piece", title: "" });
  const phase = (ms) => rules.phaseAt(run, 1000 + ms).phase;
  assert.deepEqual([phase(0), phase(1899), phase(1900), phase(301_899), phase(301_900), phase(303_000)], ["animation", "animation", "art", "art", "back", "over"]);
  assert.equal(rules.endOf(run, "animation"), 2900);
  assert.equal(rules.endOf(run, "back"), 304_000);
  // After a check-in: a look at the days with today lit, then they turn into the art.
  const after = rules.startRun({ animation: 0, checkIn: true, data: PIECES[0].data, hour12: false, minutes: 5, now: 0, show: "piece", title: "" });
  const at = (ms) => rules.phaseAt(after, ms).phase;
  assert.deepEqual([at(1899), at(1900), at(4399), at(4400), at(6199), at(6200), at(306_199), at(306_200), at(307_300)], ["animation", "look", "look", "turn", "turn", "art", "art", "back", "over"]);
  assert.deepEqual(["animation", "look", "turn", "art", "back"].map((phase) => rules.endOf(after, phase)), [1900, 4400, 6200, 306_200, 307_300]);
  assert.equal(rules.phaseAt(rules.startRun({ ...after, minutes: 5, now: 0, show: "off" }), 1900).phase, "over");
  // The table keeps the days' light until they turn into the art, and gets it back with them.
  assert.deepEqual([0, 4399, 5300, 6200, 306_199, 306_750, 307_300].map((ms) => rules.daysLight(after, ms)), [1, 1, 0.5, 0, 0, 0.5, 1]);
  assert.equal(rules.startRun({ ...run, animation: null, minutes: 5, now: 0, show: "off" }), null);
});

test("a board's report is read, and anything odd is as on a new board", () => {
  const settings = { day: 3, extra: 255, goal: 0, hour12: true, minutes: 30, piece: "daily_rocket", show: "piece" };
  assert.deepEqual(rules.readBoardArt(settings), { playingSeconds: null, settings });
  assert.equal(rules.dailyPieceId("daily_rocket"), "rocket");
  assert.equal(rules.dailyPieceId("rocket"), null);
  assert.equal(rules.readBoardArt(undefined), null);
  const odd = { day: "3", extra: 900, goal: -1, hour12: 1, minutes: 61, piece: 7, show: "film" };
  assert.deepEqual(rules.readBoardArt(odd), { playingSeconds: null, settings: rules.DEFAULT_ART_SETTINGS });
});

test("a drawing is a piece the board takes, and drawing on it works", async () => {
  const drawing = await load("drawing");
  let lights = drawing.drawLine(drawing.EMPTY_DRAWING, { col: 1, row: 0 }, { col: 20, row: 7 }, 3);
  assert.equal(lights.length, 168);
  assert.equal(lights[1], "3");
  assert.equal(lights[167], "3");
  assert.equal([...lights].filter((light) => light === "3").length, 20); // no gaps
  lights = drawing.fillFrom(lights, { col: 0, row: 7 }, 15);
  assert.equal(lights[7 * 21], "f");
  assert.equal(lights[20], "0"); // the line holds the color back
  assert.equal(drawing.fillFrom(lights, { col: 0, row: 7 }, 15), lights);
  const piece = pictures.decodePiece(drawing.drawingData(lights));
  assert.ok(piece);
  const frame = pictures.drawPiece(piece, 123_456);
  const color = (i) => `#${[0, 1, 2].map((k) => frame[i * 3 + k].toString(16).padStart(2, "0")).join("")}`;
  assert.deepEqual([color(0 + 7 * 21), color(1), color(20)], [drawing.DRAWING_COLORS[15], drawing.DRAWING_COLORS[3], "#000000"].map((c) => c.toLowerCase()));
  // An own color takes a place no light uses, and a standard color comes back to a free one.
  const standard = drawing.DRAWING_COLORS;
  const first = drawing.placeColor(standard, lights, "#FF5A00");
  assert.equal(first.index, 14); // brown, the last one, is in the drawing
  assert.equal(first.colors[14], "#FF5A00");
  assert.equal(standard[14], "#0A5014");
  assert.deepEqual(drawing.placeColor(first.colors, lights, "#FF5A00"), first);
  assert.deepEqual(drawing.placeColor(standard, lights, "#FFD200"), { colors: standard, index: 3 });
  const withOwn = drawing.drawLine(lights, { col: 5, row: 0 }, { col: 5, row: 0 }, first.index);
  assert.equal(drawing.placeColor(first.colors, withOwn, "#0A5014").index, 13); // its own place is taken now
  assert.equal(drawing.placeColor(first.colors, lights, "#0A5014").index, 14);
  const full = drawing.EMPTY_DRAWING.slice(15) + "123456789abcdef";
  assert.equal(drawing.placeColor(standard, full, "#FF5A00"), null);
  assert.equal(drawing.placeColor(standard, full, "#000000").index, 0);
  // Changed later, it changes in every light. "Off" stays off.
  const own = drawing.swapColor(standard, "#8C4600", "#FF5A00");
  assert.equal(own[15], "#FF5A00");
  assert.deepEqual([...drawing.swapColor(standard, "#000000", "#FFFFFF")], [...standard]);
  assert.equal(drawing.looksSame({ colors: standard, lights }, { colors: own, lights }), false);
  assert.equal(drawing.looksSame({ colors: standard, lights }, { colors: first.colors, lights }), true); // only an unused place changed
  // Made into a color that is there already: both are one area again, and a place is free for another color.
  const merged = drawing.swapColor(standard, "#8C4600", "#FFFFFF");
  const joined = drawing.joinColors(full, merged);
  assert.equal(joined.slice(-15), "123456789abcde1");
  assert.equal(drawing.placeColor(merged, joined, "#FF5A00").index, 15);
  assert.equal(drawing.looksSame({ colors: merged, lights: full }, { colors: merged, lights: joined }), true);
  assert.equal(drawing.joinColors(full, standard), full);
  assert.deepEqual(drawing.ownColors(["#111111", "#FFD200"], undefined, ["#222222", "#111111"]), ["#111111", "#222222"]);
  assert.equal(drawing.ownColors(Array.from({ length: 12 }, (_, at) => `#0000${at + 10}`)).length, 7);
  const adjusted = pictures.drawPiece(pictures.decodePiece(drawing.drawingData(lights, own)), 0);
  assert.deepEqual([...adjusted.slice(7 * 21 * 3, 7 * 21 * 3 + 3)], [255, 90, 0]);
  assert.deepEqual([...adjusted.slice(3, 6)], [255, 210, 0]);
  // Another phone gets the same drawing back from what the board was sent.
  assert.deepEqual(drawing.readDrawing("my-1", "Drawing 1", drawing.drawingData(lights)), { fromBoard: true, id: "my-1", lights, name: "Drawing 1" });
  assert.deepEqual(drawing.readDrawing("my-1", "Drawing 1", drawing.drawingData(lights, own)), { colors: [...own], fromBoard: true, id: "my-1", lights, name: "Drawing 1" });
  assert.equal(drawing.readDrawing("starry", "Starry night", drawing.drawingData(lights)), null);
  assert.equal(drawing.readDrawing("my-1", "Drawing 1", "nonsense"), null);
  assert.equal(drawing.nextDrawingName([{ name: "Drawing 1" }, { name: "Drawing 3" }]), "Drawing 2");
  assert.match(drawing.newDrawingId(1_800_000_000_000), /^my-[a-z0-9]{1,29}$/);
});

test("a choice goes to the board with the piece's pictures, the daily one under its own name", () => {
  const rocket = collection.pieceById("rocket");
  assert.deepEqual(send.artChoice({ minutes: 30 }, null), { minutes: 30 });
  assert.deepEqual(send.artChoice({ piece: "rocket", show: "piece" }, rocket), { data: rocket.data, piece: "rocket", show: "piece" });
  assert.deepEqual(send.artChoice({ piece: rules.DAILY_PIECE }, rocket), { data: rocket.data, piece: "daily_rocket" });
  // Not shown yet today: today's piece. Shown: the one for tomorrow.
  assert.equal(send.nextPiece(rules.DAILY_PIECE, "2026-12-31", false), collection.pieceOfDay("2026-12-31").id);
  assert.equal(send.nextPiece(rules.DAILY_PIECE, "2026-12-31", true), collection.pieceOfDay("2027-01-01").id);
  // The board and the server take names of up to 32 letters, and these pictures.
  for (const { id, data } of PIECES) {
    assert.match(rules.dailyName(id), /^[a-z0-9_-]{1,32}$/);
    assert.ok(data.length >= 183 && data.length <= 3655 && /^[A-Za-z0-9_-]+$/.test(data), id);
  }
});

test("a check-in the app hears of late joins the board's art where it is, or shows nothing", () => {
  const now = Date.parse("2026-12-24T18:00:00Z");
  const start = (minutesAgo, playingSeconds, inApp = false) =>
    rules.checkInStart({ inApp, now, playingSeconds, reportedAt: new Date(now - minutesAgo * 60_000).toISOString() });
  assert.deepEqual(start(300, null, true), { art: true, startedAt: now }); // done in the app itself
  assert.deepEqual(start(0.05, 1), { art: true, startedAt: now });
  assert.deepEqual(start(0.05, null), { art: false, startedAt: now }); // a short animation, already over
  assert.equal(start(300, null), null);
  assert.equal(start(5, null), null); // the art ended five minutes ago
  const joined = start(5, 2);
  assert.equal(joined.startedAt, now - 302_000);
  const run = (startedAt) => rules.startRun({ animation: 0, data: null, hour12: false, minutes: 15, now: startedAt, show: "clock", title: null });
  assert.equal(rules.phaseAt(run(joined.startedAt), now).phase, "art");
  assert.equal(rules.phaseAt(run(start(60, 2).startedAt), now).phase, "over");
  assert.equal(rules.checkInStart({ inApp: false, now, playingSeconds: 3, reportedAt: null }), null);
});

test("the clock knows boards with a fixed distance to UTC, too", async () => {
  const { deviceClock } = await import("../lib/device-timezone.ts");
  const now = Date.parse("2026-12-24T18:20:07.500Z");
  assert.deepEqual(deviceClock("UTC+05:45")(now), { hour: 0, minute: 5 });
  const angeles = deviceClock("America/Los_Angeles");
  assert.deepEqual(angeles(now), { hour: 10, minute: 20 });
  assert.deepEqual(angeles(now + 60_000), { hour: 10, minute: 21 });
});

test("the preview's day starts over without a jump", () => {
  for (const { data, id } of PIECES.filter(({ data }) => rules.storyOf(data))) {
    let last = rules.pieceFrame(data, 10_000);
    for (let at = 10_020; at <= 11_100; at += 20) {
      const frame = rules.pieceFrame(data, at);
      assert.ok(Math.max(...frame.map((v, k) => Math.abs(v - last[k]))) <= 60, `${id}: a light jumps at ${at}`);
      last = frame;
    }
  }
});

test("several pieces fit into the name the board keeps, and every phone reads the same ones back", async () => {
  const mix = await load("mix");
  const ids = PIECES.map(({ id }) => id);
  assert.equal(mix.mixOf([]), null);
  assert.equal(mix.mixOf(["rocket"]), "rocket"); // one alone goes as it always did
  assert.equal(mix.mixOf(["my-mjx1abcd"]), "my-mjx1abcd");
  assert.equal(mix.mixOf([...ids].reverse()), rules.DAILY_PIECE);
  assert.deepEqual([...mix.membersOf(rules.DAILY_PIECE)].sort(), [...ids].sort());
  for (const some of [["heart-2", "rocket"], ["rocket", "heart-2", "my-mjx1abcd"], ["my-mjx1abcd", "my-mjx2wxyz"], [...ids, "my-1", "my-mjx1abcd", "my-mjx2wxyz", "my-mjx30000"]]) {
    const chosen = mix.mixOf(some);
    assert.equal(mix.mixOf([...some].reverse()), chosen); // the order of the taps doesn't matter
    assert.ok(mix.isMix(chosen));
    const members = mix.membersOf(chosen);
    assert.equal(members.length, some.length);
    assert.ok(some.every((id) => members.some((member) => mix.sameMember(member, id))));
    assert.equal(mix.mixOf(members), chosen);
    for (const held of some) {
      const { piece } = send.artChoice({ piece: chosen }, { data: "x", id: held, name: "" });
      assert.match(piece, /^[a-z0-9_-]{1,32}$/);
      const read = send.heldMix(piece);
      assert.equal(read.mix, chosen);
      assert.ok(mix.sameMember(read.held, held));
    }
  }
  // The boards of today, with "New every day", have the whole collection.
  assert.deepEqual(send.heldMix("daily_rocket"), { held: "rocket", mix: rules.DAILY_PIECE });
  for (const name of [null, "rocket", "my-mjx1abcd", "mix_", "mix_06", "mix_06zz", "mix_0612_abc"]) assert.equal(send.heldMix(name), null, String(name));
  // A piece that only a later app knows is kept.
  assert.deepEqual(mix.membersOf("mix_0000000000g"), ["#54"]);
});

test("piece numbers are on boards in use: they never move", () => {
  assert.deepEqual(collection.PIECE_NUMBERS.slice(0, 23), [
    "starry-2", "moon-2", "saturn", "eclipse", "earth", "comet", "rocket", "meadow", "seasons", "tree", "lotus", "butterfly",
    "wave-2", "rainbow", "fireflies", "snow", "day", "castle", "roadtrip", "balloons", "boat", "dino", "heart-2",
  ]);
  assert.ok(PIECES.every(({ id }) => collection.PIECE_NUMBERS.includes(id)));
  assert.equal(new Set(collection.PIECE_NUMBERS).size, collection.PIECE_NUMBERS.length);
});

test("several take turns at random: each once in a round, never the same two days running", async () => {
  const mix = await load("mix");
  const day = (at) => new Date(Date.parse("2026-12-31T00:00:00Z") + at * 86_400_000).toISOString().slice(0, 10);
  const orders = new Set();
  for (const count of [2, 3, 5, 6, 12]) {
    const members = mix.membersOf(mix.mixOf(PIECES.slice(0, count).map(({ id }) => id)));
    const turns = Array.from({ length: count * 40 }, (_, at) => mix.turnOf(members, day(at)));
    assert.ok(turns.every((id, at) => id !== turns[at - 1]), `${count}: the same one twice`);
    const start = (count - (Math.floor(Date.parse(day(0)) / 86_400_000) % count)) % count;
    for (let at = start; at + count <= turns.length; at += count) {
      assert.equal(new Set(turns.slice(at, at + count)).size, count);
      if (count === 5) orders.add(turns.slice(at, at + count).join());
    }
  }
  assert.ok(orders.size > 20, "the order changes from round to round");
  // A drawing deleted on this phone has no turn there.
  assert.equal(send.pieceOn(mix.mixOf(["rocket", "my-mjx1abcd"]), day(0), (id) => id.startsWith("my-")), "rocket");
});

test("a collection's preview goes from piece to piece without a jump", () => {
  const some = PIECES.slice(0, 3).map(({ data }) => data);
  let last = rules.turnsFrame(some, 0);
  for (let at = 20; at <= 16_000; at += 20) {
    const frame = rules.turnsFrame(some, at);
    assert.ok(Math.max(...frame.map((v, k) => Math.abs(v - last[k]))) <= 60, `a light jumps at ${at}`);
    last = frame;
  }
  assert.ok(rules.turnsFrame([], 0).every((light) => light === 0));
});

test("one picture gives way to the next light by light, without a jump or a flash", async () => {
  const { GLIDE_MS, glideFrame, QUICK_GLIDE_MS } = await load("glide");
  const header = await readFile(path.join(ROOT, "firmware/src/after_checkin.h"), "utf8");
  const board = (name) => Number(header.match(new RegExp(`${name} = (\\d+);`))[1]);
  assert.deepEqual([GLIDE_MS, QUICK_GLIDE_MS], [board("kGlideMs"), board("kPressGlideMs")]);
  assert.deepEqual(glideFrame(from, to, 0), from);
  assert.deepEqual(glideFrame(from, to, 1), to);
  assert.deepEqual(glideFrame(to, to, 0.5), to);
  const nearly = to.map((value) => Math.max(0, value - 20));
  let last = from;
  for (let step = 1; step <= 200; step += 1) {
    const frame = glideFrame(from, to, step / 200);
    // In one step of 5 ms at most a sixth of the way.
    assert.ok(frame.every((value, at) => Math.abs(value - last[at]) <= 40), `step ${step}`);
    last = frame;
    // Nearly the same color: it never goes dark in between.
    assert.ok(glideFrame(nearly, to, step / 200).every((value, at) => value >= nearly[at] - 1 && value <= to[at]), `step ${step}`);
  }
});
