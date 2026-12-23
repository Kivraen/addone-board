#!/usr/bin/env node
// Builds a web-release folder for browser/USB setup from a PlatformIO build
// (Docs/plans/r5-browser-setup-design.md 4.1-4.2). Writes the four bench parts
// and manifest.json into a new folder. It publishes nothing.
//
//   node tools/firmware-release/make-web-release.mjs \
//     --build-dir firmware/.pio/build/addone-esp32dev-public \
//     --boot-app0 <path to boot_app0.bin> \
//     --version 1.1.0 [--source-ref <git sha>] \
//     --out <new folder>
//
//   node tools/firmware-release/make-web-release.mjs check-config \
//     firmware/include/cloud_config.public.h
//
//   node tools/firmware-release/make-web-release.mjs point-latest \
//     --firmware-dir <folder holding <version>/ folders> --version 1.1.0
//
// point-latest writes <firmware-dir>/latest.json, the file the setup page
// reads first, after checking that <version>/ holds a manifest of that
// version and every part with the manifest's size and SHA-256. The same
// command with an older version is the rollback.
//
// Refuses when a part is missing, when boot_app0 is not the bench's, when a part would overlap board storage
// (0x9000-0xE000, which holds the board's identity), when the app is larger
// than its slot, when the flash settings in the image headers differ from the
// board definition, or when the image or config holds a secret-looking value.
// Findings name a rule and an offset, never the matching text.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// esp32dev board definition (platform espressif32@6.12.0, boards/esp32dev.json):
// flash_mode dio, f_flash 40000000L, flash_size 4MB.
export const FLASH_SETTINGS = Object.freeze({ mode: "dio", freq: "40m", size: "4MB" });
export const FLASH_SIZE_BYTES = 4 * 1024 * 1024;

// Board storage (nvs, partitions/addone_ota_v2.csv). No part may touch it.
export const STORAGE_RANGE = Object.freeze({ start: 0x9000, end: 0xe000 });

// The bench's parts and offsets (firmware/releases/factory-stable.json).
export const PARTS = Object.freeze([
  Object.freeze({ name: "bootloader", file: "bootloader.bin", offset: 0x1000 }),
  Object.freeze({ name: "partitions", file: "partitions.bin", offset: 0x8000 }),
  Object.freeze({ name: "boot_app0", file: "boot_app0.bin", offset: 0xe000 }),
  Object.freeze({ name: "firmware", file: "firmware.bin", offset: 0x10000 }),
]);

// boot_app0 is a fixed framework file; every bench release carries this one
// (firmware/releases/factory-stable.json, artifacts.boot_app0.sha256).
export const BOOT_APP0_SHA256 = "f94c5d786a7a8fab06ac5d10e33bf37711a6697636dc037559ea19cc410a17f0";

const ESP_IMAGE_MAGIC = 0xe9;
const FLASH_MODE_CODES = { 0: "qio", 1: "qout", 2: "dio", 3: "dout" };
const FLASH_SIZE_CODES = { 0: "1MB", 1: "2MB", 2: "4MB", 3: "8MB", 4: "16MB" };
const FLASH_FREQ_CODES = { 0x0: "40m", 0x1: "26m", 0x2: "20m", 0xf: "80m" };

export const hex = (value) => `0x${value.toString(16)}`;

export function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

// Flash settings from an ESP32 image header (bytes 2 and 3), or null.
export function readImageFlashSettings(bytes) {
  if (!bytes || bytes.length < 24 || bytes[0] !== ESP_IMAGE_MAGIC) {
    return null;
  }
  return {
    mode: FLASH_MODE_CODES[bytes[2]] ?? `unknown(${bytes[2]})`,
    size: FLASH_SIZE_CODES[bytes[3] >> 4] ?? `unknown(${bytes[3] >> 4})`,
    freq: FLASH_FREQ_CODES[bytes[3] & 0x0f] ?? `unknown(${bytes[3] & 0x0f})`,
  };
}

// Entries of an ESP32 binary partition table (32 bytes each, starting with
// the bytes 0xAA 0x50).
export function parsePartitionTable(bytes) {
  const entries = [];
  for (let at = 0; at + 32 <= bytes.length; at += 32) {
    if (bytes[at] !== 0xaa || bytes[at + 1] !== 0x50) {
      break; // 0xFFFF ends the table, 0xEBEB is the MD5 entry
    }
    const view = Buffer.from(bytes.buffer, bytes.byteOffset + at, 32);
    const labelBytes = view.subarray(12, 28);
    const nul = labelBytes.indexOf(0);
    entries.push({
      type: view[2],
      subtype: view[3],
      offset: view.readUInt32LE(4),
      size: view.readUInt32LE(8),
      label: labelBytes.subarray(0, nul === -1 ? 16 : nul).toString("latin1"),
    });
  }
  return entries;
}

const overlaps = (a, b) => a.start < b.end && b.start < a.end;

// Checks a flash plan. `parts` are { name, offset, size }; `table` is the
// parsed partition table. Returns a list of problems (empty when safe).
export function checkFlashPlan(parts, table, { storage = STORAGE_RANGE, flashSize = FLASH_SIZE_BYTES } = {}) {
  const problems = [];
  for (const expected of PARTS) {
    const part = parts.find((p) => p.name === expected.name);
    if (!part) {
      problems.push(`missing part ${expected.name}`);
    } else if (!(part.size > 0)) {
      problems.push(`part ${expected.name} is empty`);
    } else if (part.offset !== expected.offset) {
      problems.push(`part ${expected.name} at ${hex(part.offset)}, expected ${hex(expected.offset)}`);
    }
  }
  for (const part of parts) {
    if (!PARTS.some((p) => p.name === part.name)) {
      problems.push(`unexpected part ${part.name}`);
    }
  }
  const ranges = parts
    .filter((p) => p.size > 0)
    .map((p) => ({ name: p.name, start: p.offset, end: p.offset + p.size }));
  for (const range of ranges) {
    if (overlaps(range, storage)) {
      problems.push(`part ${range.name} (${hex(range.start)}-${hex(range.end)}) overlaps board storage ${hex(storage.start)}-${hex(storage.end)}`);
    }
    if (range.end > flashSize) {
      problems.push(`part ${range.name} ends past the ${flashSize}-byte flash`);
    }
  }
  for (let i = 0; i < ranges.length; i += 1) {
    for (let j = i + 1; j < ranges.length; j += 1) {
      if (overlaps(ranges[i], ranges[j])) {
        problems.push(`parts ${ranges[i].name} and ${ranges[j].name} overlap`);
      }
    }
  }

  // The table on the board must keep storage where we protect it, and the
  // app must fit the slot it is written to.
  const nvs = (table ?? []).filter((e) => e.type === 0x01 && e.subtype === 0x02);
  if (nvs.length !== 1 || nvs[0].offset !== storage.start || nvs[0].offset + nvs[0].size !== storage.end) {
    problems.push(`partition table nvs is not exactly ${hex(storage.start)}-${hex(storage.end)}`);
  }
  const firmware = parts.find((p) => p.name === "firmware");
  const slot = (table ?? []).find((e) => e.type === 0x00 && e.offset === firmware?.offset);
  if (!slot) {
    problems.push(`partition table has no app slot at ${hex(firmware?.offset ?? 0x10000)}`);
  } else if (firmware && firmware.size > slot.size) {
    problems.push(`app is ${firmware.size} bytes, larger than its ${slot.size}-byte slot ${slot.label}`);
  }
  const otherSlots = (table ?? []).filter((e) => e.type === 0x00 && e.offset !== slot?.offset);
  for (const other of otherSlots) {
    if (other.size !== slot?.size) {
      problems.push(`app slot ${other.label} differs in size from ${slot?.label}; an OTA image could not fit`);
    }
  }
  return problems;
}

// The release manifest. Deterministic: no build time, sorted by offset.
export function buildManifest({ version, sourceRef, parts }) {
  if (typeof version !== "string" || !/^[0-9A-Za-z.+-]+$/.test(version)) {
    throw new Error("firmware version is missing or malformed");
  }
  const manifest = {
    schema_version: 1,
    firmware_version: version,
    chip: "esp32",
    hardware_profile: "addone-v1",
    flash: { ...FLASH_SETTINGS },
    protected_range: { start: hex(STORAGE_RANGE.start), end: hex(STORAGE_RANGE.end) },
    parts: [...parts]
      .sort((a, b) => a.offset - b.offset)
      .map((p) => ({ name: p.name, file: p.file, offset: hex(p.offset), size: p.size, sha256: p.sha256 })),
  };
  if (sourceRef !== undefined) {
    manifest.source_ref = sourceRef;
  }
  return manifest;
}

// --- latest.json -------------------------------------------------------------

// Problems with the release folder <firmwareDir>/<version>/ (empty = sound).
export function checkReleaseFolder(firmwareDir, version) {
  if (typeof version !== "string" || !/^[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(version)) {
    return ["firmware version is missing or malformed"];
  }
  const folder = path.join(firmwareDir, version);
  const manifestFile = path.join(folder, "manifest.json");
  if (!existsSync(manifestFile)) {
    return [`no manifest: ${manifestFile}`];
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
  } catch {
    return [`manifest is not JSON: ${manifestFile}`];
  }
  const problems = [];
  if (manifest?.firmware_version !== version) {
    problems.push(`manifest says version ${String(manifest?.firmware_version)}, not ${version}`);
  }
  const listed = Array.isArray(manifest?.parts) ? manifest.parts : [];
  for (const part of PARTS) {
    const entry = listed.find((item) => item?.name === part.name);
    if (!entry || entry.file !== part.file) {
      problems.push(`manifest does not list ${part.file}`);
      continue;
    }
    const file = path.join(folder, part.file);
    if (!existsSync(file)) {
      problems.push(`missing part: ${file}`);
      continue;
    }
    const bytes = readFileSync(file);
    if (bytes.length !== entry.size || sha256Hex(bytes) !== entry.sha256) {
      problems.push(`${part.file} does not match the manifest`);
    }
  }
  if (listed.length !== PARTS.length) {
    problems.push(`manifest lists ${listed.length} parts, expected ${PARTS.length}`);
  }
  return problems;
}

// Checks the folder, then swaps latest.json in one rename.
export function pointLatest(firmwareDir, version) {
  const problems = checkReleaseFolder(firmwareDir, version);
  if (problems.length > 0) {
    return problems;
  }
  const target = path.join(firmwareDir, "latest.json");
  const temp = `${target}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ firmware_version: version })}\n`);
  renameSync(temp, target);
  return [];
}

// --- secret scan -----------------------------------------------------------

// Printable ASCII runs (tab and line breaks included) of at least `min`
// bytes, with their offsets.
export function extractStrings(bytes, min = 8) {
  const found = [];
  let start = -1;
  for (let i = 0; i <= bytes.length; i += 1) {
    const b = i < bytes.length ? bytes[i] : 0;
    const printable = (b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d;
    if (printable && start === -1) {
      start = i;
    } else if (!printable && start !== -1) {
      if (i - start >= min) {
        found.push({ offset: start, text: Buffer.from(bytes.subarray(start, i)).toString("latin1") });
      }
      start = -1;
    }
  }
  return found;
}

const SECRET_RULES = [
  // A key header with a key body. mbedTLS carries bare headers for parsing.
  { rule: "pem-private-key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----\s*[A-Za-z0-9+/=\s]{64,}/ },
  { rule: "supabase-secret-key", re: /sb_secret_[A-Za-z0-9_-]{8,}/ },
  { rule: "service-role-mention", re: /service_role/ },
  { rule: "github-token", re: /(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/ },
];
// Any payload: one with leading whitespace does not start with "eyJ".
const JWT_RE = /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{10,}/g;

function jwtRole(token) {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    return typeof payload?.role === "string" ? payload.role : null;
  } catch {
    return null;
  }
}

// Secret-looking values in a list of { offset, text }. A JWT is allowed only
// when its role is "anon" (the Supabase public key, design 9 question 4).
// Findings carry the rule and offset only.
export function findSecretLikeStrings(strings) {
  const findings = [];
  for (const { offset, text } of strings) {
    for (const { rule, re } of SECRET_RULES) {
      const match = re.exec(text);
      if (match) {
        findings.push({ rule, offset: offset + match.index });
      }
    }
    for (const match of text.matchAll(JWT_RE)) {
      if (jwtRole(match[0]) !== "anon") {
        findings.push({ rule: "jwt-not-anon", offset: offset + match.index });
      }
    }
  }
  return findings;
}

// --- public config check ---------------------------------------------------

const MUST_BE_EMPTY = ["kMqttBrokerUsername", "kMqttBrokerPassword", "kBootstrapWifiSsid", "kBootstrapWifiPassword"];

function codeLines(text) {
  // Drop block comments and whole-line // comments. Strings keep their "//".
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("//"));
}

// Line number (from 1) of a character offset.
export function lineOf(text, offset) {
  return text.slice(0, offset).split("\n").length;
}

// Checks the text of cloud_config.public.h. Returns a list of problems.
// A second layer: cloud_config.h static_asserts the empty values at compile
// time. `allowPlaceholders` is for checking the example's shape only.
export function checkPublicConfig(text, { allowPlaceholders = false } = {}) {
  const problems = [];
  const lines = codeLines(text);
  for (const name of MUST_BE_EMPTY) {
    const re = new RegExp(`\\bconstexpr\\s+const\\s+char\\s*\\*\\s*${name}\\s*=\\s*(.*?)\\s*;`);
    const hits = lines.map((line) => re.exec(line)).filter(Boolean);
    const mentions = lines.filter((line) => new RegExp(`\\b${name}\\b`).test(line));
    if (hits.length !== 1 || mentions.length !== 1) {
      problems.push(`${name} must be declared exactly once`);
    } else if (hits[0][1] !== '""') {
      problems.push(`${name} must be empty ("")`);
    }
  }
  const boolIs = (name, value) =>
    lines.some((line) => new RegExp(`\\bconstexpr\\s+bool\\s+${name}\\s*=\\s*${value}\\s*;`).test(line));
  if (!boolIs("kMqttAllowInsecureTls", "false")) {
    problems.push("kMqttAllowInsecureTls must be false");
  }
  if (!boolIs("kMqttUseTls", "true")) {
    problems.push("kMqttUseTls must be true");
  }
  if (lines.some((line) => /#\s*define\s+ADDONE_IDENTITY_ENV_LABEL\b/.test(line))) {
    problems.push("ADDONE_IDENTITY_ENV_LABEL must not be set in the public config");
  }
  if (lines.some((line) => /#\s*define\s+ADDONE_DEBUG_LOG_RPC_BODIES\b/.test(line))) {
    problems.push("ADDONE_DEBUG_LOG_RPC_BODIES must not be set in the public config");
  }
  if (!allowPlaceholders) {
    text.split(/\r?\n/).forEach((line, index) => {
      if (/"[^"]*your-/.test(line)) {
        problems.push(`placeholder value on line ${index + 1}; fill in the real public value`);
      }
    });
  }
  // The whole text at once, so multi-line PEM blocks are seen.
  for (const finding of findSecretLikeStrings([{ offset: 0, text }])) {
    problems.push(`secret-looking value (${finding.rule}) on line ${lineOf(text, finding.offset)}`);
  }
  return problems;
}

// --- CLI -------------------------------------------------------------------

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`${arg} needs a value`);
      }
      args[arg.slice(2)] = value;
      i += 1;
    } else {
      args._.push(arg);
    }
  }
  return args;
}

function fail(lines) {
  for (const line of [].concat(lines)) {
    console.error(`make-web-release: ${line}`);
  }
  process.exit(1);
}

function runCheckConfig(file) {
  if (!file || !existsSync(file)) {
    fail(`config not found: ${file ?? "(none given)"}`);
  }
  const problems = checkPublicConfig(readFileSync(file, "utf8"));
  if (problems.length > 0) {
    fail(problems);
  }
  console.log(`public config ok: ${file}`);
}

function runPointLatest(args) {
  const firmwareDir = args["firmware-dir"];
  if (!firmwareDir || !args.version) {
    fail("usage: point-latest --firmware-dir <dir> --version <v>");
  }
  const problems = pointLatest(firmwareDir, args.version);
  if (problems.length > 0) {
    fail(problems);
  }
  console.log(`latest.json in ${firmwareDir} now names ${args.version}`);
}

function runRelease(args) {
  const buildDir = args["build-dir"];
  const outDir = args.out;
  if (!buildDir || !outDir || !args.version) {
    fail("usage: --build-dir <dir> --out <new dir> --version <v> [--boot-app0 <file>] [--source-ref <ref>]");
  }
  if (args.floor !== undefined) {
    fail("--floor is not supported: the floor string in the image proves nothing");
  }
  const sources = {
    bootloader: path.join(buildDir, "bootloader.bin"),
    partitions: path.join(buildDir, "partitions.bin"),
    boot_app0: args["boot-app0"] ?? path.join(buildDir, "boot_app0.bin"),
    firmware: path.join(buildDir, "firmware.bin"),
  };
  const missing = PARTS.filter((p) => !existsSync(sources[p.name])).map((p) => `missing part ${p.name}: ${sources[p.name]}`);
  if (missing.length > 0) {
    fail(missing);
  }

  const bytes = Object.fromEntries(PARTS.map((p) => [p.name, readFileSync(sources[p.name])]));
  const parts = PARTS.map((p) => ({ ...p, size: bytes[p.name].length, sha256: sha256Hex(bytes[p.name]) }));
  const problems = checkFlashPlan(parts, parsePartitionTable(bytes.partitions));
  if (sha256Hex(bytes.boot_app0) !== BOOT_APP0_SHA256) {
    problems.push("boot_app0.bin is not the bench's boot_app0 (SHA-256 differs)");
  }

  for (const name of ["bootloader", "firmware"]) {
    const settings = readImageFlashSettings(bytes[name]);
    if (!settings) {
      problems.push(`${name}.bin is not an ESP32 image`);
    } else if (settings.mode !== FLASH_SETTINGS.mode || settings.size !== FLASH_SETTINGS.size || settings.freq !== FLASH_SETTINGS.freq) {
      problems.push(`${name}.bin header says ${settings.mode}/${settings.freq}/${settings.size}, board is ${FLASH_SETTINGS.mode}/${FLASH_SETTINGS.freq}/${FLASH_SETTINGS.size}`);
    }
  }

  // The mark the board itself checks (kFirmwareMark in include/config.h).
  const marks = [...bytes.firmware.toString("latin1").matchAll(/ADDONE-FIRMWARE\|[^|\0]+\|([^|\0]+)\|/g)].map((match) => match[1]);
  if (marks.length !== 1 || marks[0] !== args.version) {
    problems.push(`version ${args.version} is not in firmware.bin (it says ${marks.join(", ") || "nothing"})`);
  }
  for (const part of PARTS) {
    for (const finding of findSecretLikeStrings(extractStrings(bytes[part.name]))) {
      problems.push(`secret-looking value (${finding.rule}) in ${part.file} at ${hex(finding.offset)}`);
    }
  }

  let manifest;
  try {
    manifest = buildManifest({ version: args.version, sourceRef: args["source-ref"], parts });
  } catch (error) {
    problems.push(error.message);
  }
  if (problems.length > 0) {
    fail(problems);
  }

  if (existsSync(outDir) && readdirSync(outDir).length > 0) {
    fail(`output folder is not empty: ${outDir}`);
  }
  mkdirSync(outDir, { recursive: true });
  for (const part of PARTS) {
    writeFileSync(path.join(outDir, part.file), bytes[part.name]);
  }
  writeFileSync(path.join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`web release ${manifest.firmware_version} written to ${outDir}`);
  for (const part of manifest.parts) {
    console.log(`  ${part.offset.padEnd(8)} ${part.file.padEnd(15)} ${String(part.size).padStart(8)}  ${part.sha256}`);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args._[0] === "check-config") {
      runCheckConfig(args._[1]);
    } else if (args._[0] === "point-latest" && args._.length === 1) {
      runPointLatest(args);
    } else if (args._.length === 0) {
      runRelease(args);
    } else {
      fail(`unknown command ${args._[0]}`);
    }
  } catch (error) {
    fail(error.message);
  }
}
