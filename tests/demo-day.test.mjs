import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import ts from "typescript";

const { outputText } = ts.transpileModule(await readFile(path.resolve("lib/community/demo-day.ts"), "utf8"), { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } });
const { demoDay } = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);

test("the sample's day is the one on this phone, in the evening in America and in the morning in Asia", () => {
  const before = process.env.TZ;
  try {
    process.env.TZ = "America/Los_Angeles";
    assert.equal(demoDay(Date.parse("2026-12-30T03:00:00Z")), "2026-12-29");
    assert.equal(demoDay(Date.parse("2027-01-01T03:00:00Z"), 1), "2026-12-30");
    process.env.TZ = "Asia/Tokyo";
    assert.equal(demoDay(Date.parse("2026-12-29T20:00:00Z")), "2026-12-30");
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});
