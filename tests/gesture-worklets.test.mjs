// The callbacks of a gesture run where the picture is drawn. The compiler moves them there by itself only when they
// are given to `Gesture.Pan()` directly; anywhere else each needs "worklet" in its first line. Without it the app still
// works, but the finger waits for everything else the app does. A browser doesn't notice.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import test from "node:test";

import { transformSync } from "@babel/core";
import ts from "typescript";

const ROOT = path.resolve(import.meta.dirname, "..");
const CALLBACK = /^on(Begin|Start|Update|Change|End|Finalize|Touches\w+)$/;

function plainCallbacks(code, filename) {
  const compiled = transformSync(code, { babelrc: false, configFile: false, cwd: ROOT, filename, parserOpts: { plugins: ["typescript", "jsx"] }, plugins: ["react-native-worklets/plugin"] }).code;
  const found = [];
  let all = 0;
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && CALLBACK.test(node.expression.name.text)) {
      all += 1;
      if (ts.isArrowFunction(node.arguments[0]) || ts.isFunctionExpression(node.arguments[0])) found.push(node.expression.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(filename, compiled, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
  return { all, found };
}

test("every gesture follows the finger without waiting for the app", async () => {
  const files = execFileSync("git", ["grep", "-lE", "Gesture\\.[A-Z]", "--", "*.tsx", "*.ts"], { cwd: ROOT, encoding: "utf8" }).trim().split("\n");
  let all = 0;
  for (const file of files) {
    const seen = plainCallbacks(await readFile(path.join(ROOT, file), "utf8"), path.join(ROOT, file));
    assert.deepEqual(seen.found, [], file);
    all += seen.all;
  }
  assert.ok(all > 5);
});

test("the check itself finds a callback that stayed behind", () => {
  const code = (first) => `const takes = (pan) => pan.onStart(() => { ${first} at.value = 1; }); export const gesture = takes(Gesture.Pan());`;
  assert.deepEqual(plainCallbacks(code(""), path.join(ROOT, "example.tsx")).found, ["onStart"]);
  assert.deepEqual(plainCallbacks(code('"worklet";'), path.join(ROOT, "example.tsx")).found, []);
});
