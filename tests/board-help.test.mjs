// The help for a board that doesn't work is written once, in hardware/help/faults.mjs. This checks that every copy is current,
// that its links lead somewhere, and that its pictures show what the firmware draws.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { GROUPS, LINKS, PROOF, symptoms } from "../hardware/help/faults.mjs";
import { DIGITS, PICTURES, START_COLOURS, TICK, lightAt } from "../hardware/help/lights.mjs";
import { outputs } from "../hardware/help/write.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(path.join(ROOT, file), "utf8");
const firmware = read("firmware/src/board_renderer.cpp");
const anchors = (text) => new Set([...text.matchAll(/^#+ (.+)$/gm)].map(([, title]) => title.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/\s/g, "-")));

test("every copy of the help is current", () => {
  const old = Object.entries(outputs()).filter(([file, text]) => !existsSync(path.join(ROOT, file)) || read(file) !== text).map(([file]) => file);
  assert.deepEqual(old, [], "Run: node hardware/help/write.mjs. Change the words in hardware/help/faults.mjs, never in the copies.");
});

test("every cause says how to tell, and how we know it", () => {
  assert.equal(new Set(symptoms.map(({ id }) => id)).size, symptoms.length);
  for (const { id, title, causes, card, pictures = [] } of symptoms) {
    for (const name of [card, ...pictures.map(([picture]) => picture)].filter(Boolean)) assert.ok(PICTURES[name], `${id}: ${name}`);
    for (const cause of causes) {
      assert.ok(cause.check && cause.proof in PROOF, `${title}: ${cause.cause}`);
      assert.equal(cause.proof === "source", Boolean(cause.source), `${title}: ${cause.cause}`);
      assert.ok(cause.fix || /nothing is (broken|lost)/.test(cause.cause), `${title}: ${cause.cause} has no way out`);
    }
  }
  assert.ok(GROUPS.length > 0);
});

test("the links of the help lead somewhere", () => {
  const files = { "FIX.md": read("hardware/FIX.md"), "README.md": read("hardware/README.md") };
  for (const [name, text] of Object.entries(files)) {
    for (const [, file, anchor] of text.matchAll(/\]\(((?:FIX|README)\.md)?#([^)]+)\)/g)) assert.ok(anchors(files[file ?? name]).has(anchor), `${name}: ${file ?? ""}#${anchor}`);
  }
  const used = read("hardware/help/faults.mjs");
  for (const place of Object.keys(LINKS)) assert.ok(used.includes(`](${place})`), `${place} is in LINKS and nothing uses it`);
  if (!existsSync(path.join(ROOT, "web/site/pages/fix.html"))) return;
  const page = read("web/site/pages/fix.html"), build = read("web/site/pages/home/guide.html") + read("web/site/pages/home/shop.html");
  for (const [, id] of page.matchAll(/href="#([^"]+)"/g)) assert.ok(page.includes(`id="${id}"`), `/fix/#${id}`);
  for (const [, id] of page.matchAll(/href="\/build\/#([^"]+)"/g)) assert.ok(build.includes(`id="${id}"`), `/build/#${id}`);
  for (const file of ["agents", "support", "start", "home/guide"]) {
    for (const [, id] of read(`web/site/pages/${file}.html`).matchAll(/href="\/fix\/#([^"]+)"/g)) assert.ok(page.includes(`id="${id}"`), `${file}: /fix/#${id}`);
  }
});

test("the pictures show what the firmware draws", () => {
  // The same lights as the real firmware sent on a simulated board on 26 December 2026, counted along the strip.
  const lit = (name) => PICTURES[name][0].map(({ row, col, colour }) => [lightAt(row, col), colour.map((part) => part.toString(16).padStart(2, "0")).join("")]).sort((a, b) => a[0] - b[0]).map((cell) => cell.join(":")).join(" ");
  assert.equal(lit("start"), "75:ff3296 85:32ffc8 91:c8ff32 99:ff9632");
  assert.equal(lit("waiting"), "0:3cd6d7 7:3cd6d7 84:4692ff 160:3cd6d7 167:3cd6d7");
  assert.equal(lit("mark-amber"), "75:e46e58 81:e46e58 82:e46e58 83:e46e58 84:e46e58 86:e46e58 91:e46e58 108:c7904a 114:c7904a 123:c7904a 126:c7904a 130:c7904a 140:c7904a");
  assert.equal(lit("tick-blue"), "75:4692ff 85:4692ff 91:4692ff 99:4692ff");
  assert.equal(lit("tick-red"), "75:ff0000 85:ff0000 91:ff0000 99:ff0000");
  // And the firmware still has them.
  const list = (name, pattern) => [...new RegExp(`${name}\\[[^=]*= \\{([\\s\\S]*?)\\n\\};`).exec(firmware)[1].matchAll(pattern)].map((match) => match.slice(1).map(Number));
  assert.deepEqual(list("kStartupCheckPixels", /\{(\d+), (\d+)\}/g), TICK);
  assert.deepEqual(list("kStartupCheckColors", /CRGB\((\d+), (\d+), (\d+)\)/g), START_COLOURS);
  assert.deepEqual([...firmware.matchAll(/^ {4}\{0b(\d{3}), 0b(\d{3}), 0b(\d{3}), 0b(\d{3}), 0b(\d{3})\}/gm)].map((match) => match.slice(1).join("")), DIGITS);
  const colour = (name) => PICTURES[name][0].at(-1).colour.join(", ");
  for (const [name, constant] of [["mark-amber", "kWifiReadyColor"], ["mark-green", "kWifiConnectedColor"], ["green", "kRecoverySuccessColor"], ["cross", "kTimeErrorColor"]]) assert.ok(firmware.includes(`${constant} = CRGB(${colour(name)});`), name);
  assert.match(firmware, /const bool evenColumn = \(col % 2\) == 0;[\s\S]{0,160}evenColumn \? row : \(Config::kPanelRows - 1\) - row;/);
  // What the fixes tell people to change.
  assert.ok(firmware.includes("FastLED.addLeds<NEOPIXEL, Config::kLedPin>") && firmware.includes("BoardRenderer::logicalToIndex_"));
});
