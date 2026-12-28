import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const source = await readFile(new URL("../lib/case-color.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { CASE_COLORS, caseColorName, caseColorOf, caseColorStep } = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);

test("a color picked on this device wins until the account has it, speckled white too", () => {
  assert.equal(caseColorOf({ caseColor: "#C6302B", id: "a" }, {}), "#C6302B");
  assert.equal(caseColorOf({ caseColor: "#C6302B", id: "a" }, { a: "#2F62B5" }), "#2F62B5");
  assert.equal(caseColorOf({ caseColor: "#C6302B", id: "a" }, { a: null }), null);
  assert.equal(caseColorOf({ caseColor: "#C6302B", id: "a" }, { b: "#2F62B5" }), "#C6302B");
});

test("a server that doesn't know case colors means speckled white", () => {
  assert.equal(caseColorOf({ id: "a" }, {}), null);
});

test("every quick pick is a color the server takes, and any other shows its code", () => {
  for (const { color } of CASE_COLORS) assert.ok(color === null || /^#[0-9A-F]{6}$/.test(color), color);
  assert.equal(caseColorName(null), "Speckled white");
  assert.equal(caseColorName("#5AA9A3"), "#5AA9A3");
});

test("going back to the saved color while another one is on its way sends it again", () => {
  const orange = "#EE7A2B";
  const blue = "#2F62B5";
  assert.equal(caseColorStep({ account: orange, picked: blue, saving: false }), "send");
  assert.equal(caseColorStep({ account: orange, last: blue, picked: blue, saving: true }), "sent");
  assert.equal(caseColorStep({ account: orange, last: blue, picked: orange, saving: true }), "send");
  assert.equal(caseColorStep({ account: orange, last: orange, picked: orange, saving: true }), "sent");
  assert.equal(caseColorStep({ account: orange, last: orange, picked: orange, saving: false }), "arrived");
  assert.equal(caseColorStep({ account: orange, picked: null, saving: false }), "send");
});
