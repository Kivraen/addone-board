import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

import { checkCore, functionText } from "../tools/firmware-core/check.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const [VERSION] = readFileSync(path.join(root, "firmware/platformio.ini"), "utf8").match(/ADDONE_FIRMWARE_VERSION=\\"[\d.]+\\"/);
let copy;

before(() => {
  copy = mkdtempSync(path.join(tmpdir(), "firmware-core-"));
});
beforeEach(() => {
  for (const part of ["src", "include", "partitions", "platformio.ini"]) {
    cpSync(path.join(root, "firmware", part), path.join(copy, "firmware", part), { recursive: true });
  }
});
after(() => rmSync(copy, { force: true, recursive: true }));

function change(file, from, to) {
  const target = path.join(copy, "firmware", file);
  const text = readFileSync(target, "utf8");
  assert.ok(text.includes(from), `${file} has ${from}`);
  writeFileSync(target, text.replace(from, to));
}

test("the firmware here has the recorded core (Docs/CORE.md: a change to it needs --write, and a new version if the messages changed)", () => {
  assert.deepEqual(checkCore(root), []);
});

test("changing the lights, the pins and the version is free", () => {
  change("src/board_renderer.cpp", "CRGB(255, 45, 0)", "CRGB(255, 0, 255)");
  change("include/config.h", "kButtonPin = 33", "kButtonPin = 32");
  change("include/config.h", "kDefaultBrightnessPercent = 25", "kDefaultBrightnessPercent = 60");
  change("src/firmware_app.cpp", "void FirmwareApp::tickFriendCelebration_() {", "void extraScreen() {\n}\n\nvoid FirmwareApp::tickFriendCelebration_() {");
  change("platformio.ini", VERSION, 'ADDONE_FIRMWARE_VERSION=\\"2.0.1-mine.1\\"');
  assert.deepEqual(checkCore(copy), []);
});

test("Windows line ends are no change", () => {
  const target = path.join(copy, "firmware/src/day_log.cpp");
  writeFileSync(target, readFileSync(target, "utf8").replace(/\n/g, "\r\n"));
  assert.deepEqual(checkCore(copy), []);
});

test("a change to the core is named", () => {
  change("src/day_log.h", "kWindowDays = 168", "kWindowDays = 100");
  change("src/firmware_app.cpp", 'doc["weekly_target"] = settings.weeklyTarget;', "");
  change("include/config.h", "kPanelCols = 21", "kPanelCols = 32");
  rmSync(path.join(copy, "firmware/src/identity_proof.cpp"));
  change("platformio.ini", VERSION, 'ADDONE_FIRMWARE_VERSION=\\"my version\\"');
  const problems = checkCore(copy).join("\n");
  for (const part of ["day_log.h was changed", "identity_proof.cpp is missing", "buildSettingsJson in", "kPanelCols in firmware/include/config.h is 32, the core has 21", '"my version"']) {
    assert.ok(problems.includes(part), `${part}\n---\n${problems}`);
  }
});

test("a version below 2.0.0 is named", () => {
  change("platformio.ini", VERSION, 'ADDONE_FIRMWARE_VERSION=\\"1.9.0\\"');
  assert.match(checkCore(copy).join("\n"), /"1\.9\.0"/);
});

test("the check also runs through a linked folder", () => {
  const link = path.join(copy, "linked");
  symlinkSync(root, link);
  assert.match(execFileSync(process.execPath, [path.join(link, "tools/firmware-core/check.mjs")], { encoding: "utf8" }), /^Core 1: unchanged/);
});

test("the floor a board's identity rests on is part of the core", () => {
  change("include/config.h", '#define ADDONE_IDENTITY_MIN_FIRMWARE_VERSION "2.0.0"', '#define ADDONE_IDENTITY_MIN_FIRMWARE_VERSION "1.0.0"');
  assert.match(checkCore(copy).join("\n"), /ADDONE_IDENTITY_MIN_FIRMWARE_VERSION/);
});

test("a function is found whole, not where it is called", () => {
  const source = "void other();\nvoid other() {\n  wanted(1);\n}\nint wanted(int a,\n           int b) {\n  if (a) {\n  }\n  return b;\n}\n";
  assert.equal(functionText(source, "wanted"), "int wanted(int a,\n           int b) {\n  if (a) {\n  }\n  return b;\n}");
});
