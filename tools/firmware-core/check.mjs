#!/usr/bin/env node
// Is the core of the firmware still what the community speaks? (Docs/CORE.md)
//
//   node tools/firmware-core/check.mjs          what differs from the core, if anything
//   node tools/firmware-core/check.mjs --list   the core files, one per line
//   node tools/firmware-core/check.mjs --write  maintainers only: record the core as it is now
//
// core.json holds a fingerprint of each core file and of the core functions in
// firmware_app.cpp, and the values in config.h that must stay. A match means the
// core is untouched. It says nothing about whether the rest of the firmware works.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RECORD = new URL("core.json", import.meta.url);
const DEFAULT_ROOT = fileURLToPath(new URL("../..", import.meta.url));

const fingerprint = (text) => createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex");

// The text of a function at the left margin: from its first line to the "}" that ends it.
export function functionText(source, name) {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((line) => /^[A-Za-z]/.test(line) && !line.trimEnd().endsWith(";") && line.includes(`${name}(`));
  if (start < 0) return null;
  const end = lines.findIndex((line, at) => at >= start && (line === "}" || (at === start && /\{.*\}$/.test(line))));
  return end < 0 ? null : lines.slice(start, end + 1).join("\n");
}

export function constantValue(source, name) {
  const constant = new RegExp(`^constexpr [^\\n]*\\b${name} = ([^;]+);`, "m").exec(source)?.[1].trim();
  // A #define may have one value per build: all of them, in order.
  const defines = [...source.matchAll(new RegExp(`^#define ${name} (.+)$`, "gm"))].map((match) => match[1].trim());
  return constant ?? (defines.length > 0 ? defines.join(", ") : null);
}

// The version in every build of platformio.ini that people install.
function badVersions(root) {
  const text = readFileSync(path.join(root, "firmware/platformio.ini"), "utf8");
  return [...text.matchAll(/ADDONE_FIRMWARE_VERSION=\\"([^"\\]*)\\"/g)]
    .map((match) => match[1])
    .filter((version) => !/^([2-9]|[1-9]\d+)\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version));
}

export function checkCore(root = DEFAULT_ROOT, record = JSON.parse(readFileSync(RECORD, "utf8"))) {
  const problems = [];
  const read = (file) => (existsSync(path.join(root, file)) ? readFileSync(path.join(root, file), "utf8") : null);
  for (const [file, expected] of Object.entries(record.files)) {
    const text = read(file);
    if (text === null) problems.push(`${file} is missing`);
    else if (fingerprint(text) !== expected) problems.push(`${file} was changed`);
  }
  for (const [file, functions] of Object.entries(record.functions)) {
    const source = read(file) ?? "";
    for (const [name, expected] of Object.entries(functions)) {
      const text = functionText(source, name);
      if (text === null) problems.push(`${name} in ${file} is missing`);
      else if (fingerprint(text) !== expected) problems.push(`${name} in ${file} was changed`);
    }
  }
  for (const [file, constants] of Object.entries(record.constants)) {
    const source = read(file) ?? "";
    for (const [name, expected] of Object.entries(constants)) {
      const value = constantValue(source, name);
      if (value !== expected) problems.push(`${name} in ${file} is ${value ?? "missing"}, the core has ${expected}`);
    }
  }
  for (const version of badVersions(root)) problems.push(`firmware version "${version}" in platformio.ini must be 2.0.0 or higher and look like 2.0.1 or 2.0.1-mine.1`);
  return problems;
}

export function recordCore(root, record) {
  const read = (file) => readFileSync(path.join(root, file), "utf8");
  const need = (value, what) => {
    if (value === null) throw new Error(`${what} not found`);
    return value;
  };
  const map = (object, change) => Object.fromEntries(Object.keys(object).sort().map((key) => [key, change(key)]));
  return {
    ...record,
    files: map(record.files, (file) => fingerprint(read(file))),
    functions: map(record.functions, (file) => map(record.functions[file], (name) => fingerprint(need(functionText(read(file), name), name)))),
    constants: map(record.constants, (file) => map(record.constants[file], (name) => need(constantValue(read(file), name), name))),
  };
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const record = JSON.parse(readFileSync(RECORD, "utf8"));
  if (process.argv.includes("--list")) {
    console.log(Object.keys(record.files).join("\n"));
  } else if (process.argv.includes("--write")) {
    writeFileSync(RECORD, `${JSON.stringify(recordCore(DEFAULT_ROOT, record), null, 2)}\n`);
    console.log(`Core ${record.core_version} recorded. Raise core_version if the board and the server now say something different.`);
  } else {
    const problems = checkCore();
    if (problems.length === 0) {
      console.log(`Core ${record.core_version}: unchanged.
This compares the core with its record. It does not run the firmware, and it cannot see
code elsewhere that works around the core. Next: firmware/test/host/run.sh, then build.
It is no promise that a changed board can join an account.`);
    } else {
      console.log(`Core ${record.core_version}: ${problems.length} difference${problems.length === 1 ? "" : "s"}.\n`);
      for (const problem of problems) console.log(`  ${problem}`);
      console.log(`
What this means: the board can work on its own, but it may stop working with the app and
with friends.

What to do next:
  1. Not on purpose? Put the original back, for example: git checkout <last good commit> -- <file>
  2. On purpose? First look for a way to do it outside the core. Docs/CORE.md says what is free.
  3. No other way? Ask the owner of the board if joining later matters to them. If not, go ahead.
Don't run --write to make this message go away. It is for the maintainers of the core.`);
      process.exitCode = 1;
    }
  }
}
