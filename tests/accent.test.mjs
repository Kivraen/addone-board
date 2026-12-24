import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

import ts from "typescript";

async function load(path) {
  const { outputText } = ts.transpileModule(await readFile(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);
}

const { accentOf, contrast, NEUTRAL_ACCENT, onAccent } = await load("lib/accent.ts");
const { boardPalettes } = await load("constants/palettes.ts");

test("the accent is the board's day colour, and white for a white board or none", () => {
  assert.equal(accentOf({ dayOn: "#3FBCFF" }), "#3FBCFF");
  assert.equal(accentOf({ dayOn: "#7DFF00" }), "#7DFF00");
  assert.equal(accentOf({ dayOn: "#FFFFFF" }), NEUTRAL_ACCENT);
  assert.equal(accentOf(null), NEUTRAL_ACCENT);
  // Someone's changed board can hold anything.
  assert.equal(accentOf({ dayOn: "blue" }), NEUTRAL_ACCENT);
  assert.equal(accentOf({ dayOn: undefined }), NEUTRAL_ACCENT);
});

test("every day colour gives an accent that can be read, and a mark on it that can be read", () => {
  const steps = ["00", "33", "66", "99", "CC", "FF"];
  const colors = [...boardPalettes.map((palette) => palette.dayOn), ...steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => `#${r}${g}${b}`)))];
  for (const color of colors) {
    const accent = accentOf({ dayOn: color });
    for (const ground of ["#090A0B", "#131417", "#1C1D20"]) {
      assert.ok(contrast(accent, ground) >= 4.5, `${color} gives ${accent}, too dark on ${ground}`);
    }
    assert.ok(contrast(accent, onAccent(accent)) >= 4.5, `the mark on ${accent}`);
  }
});

test("a dark colour keeps its hue: blue gets lighter, not grey", () => {
  const [r, , b] = accentOf({ dayOn: "#0000FF" }).match(/[0-9A-F]{2}/g).map((part) => parseInt(part, 16));
  assert.ok(b - r > 80);
});

test("the old turquoise is gone from the app", () => {
  const files = execFileSync("git", ["ls-files", "app", "components", "constants", "hooks", "lib", "providers", "web/app", "web/setup/styles.css", "widgets"], { encoding: "utf8" })
    .split("\n")
    .filter((file) => /\.(tsx?|mjs|css)$/.test(file));
  return Promise.all(
    files.map(async (file) => {
      const source = await readFile(file, "utf8").catch(() => "");
      assert.doesNotMatch(source, /#A5F6CE|165, ?246, ?206|accentAmber|accentSuccess/i, file);
    }),
  );
});
