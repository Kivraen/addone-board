import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { STARTUP_MARK_COLOR, STARTUP_MARK_PIXELS, startupMarkCells } from "../lib/startup-mark.ts";

const renderer = await readFile(new URL("../firmware/src/board_renderer.cpp", import.meta.url), "utf8");

test("the app draws the AddOne mark with the board's own four lights and color", () => {
  const list = /kStartupCheckPixels\[4\] = \{([\s\S]*?)\n\};/.exec(renderer)[1];
  const pixels = [...list.matchAll(/\{(\d+), (\d+)\}/g)].map((match) => [Number(match[1]), Number(match[2])]);
  assert.equal(pixels.length, 4);
  assert.deepEqual(STARTUP_MARK_PIXELS, pixels);

  const color = /kOnboardingLogoColor = CRGB\((\d+), (\d+), (\d+)\)/.exec(renderer).slice(1).map(Number);
  assert.equal(STARTUP_MARK_COLOR, `#${color.map((part) => part.toString(16).padStart(2, "0")).join("").toUpperCase()}`);

  const lit = startupMarkCells.flatMap((row, r) => row.flatMap((cell, c) => (cell === "done" ? [`${r},${c}`] : [])));
  assert.deepEqual(lit.sort(), pixels.map((pixel) => pixel.join(",")).sort());
});
