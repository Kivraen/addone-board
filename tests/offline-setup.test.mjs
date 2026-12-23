import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { writeOfflineFolder } from "../tools/firmware-release/make-offline-setup.mjs";
import { buildManifest, PARTS } from "../tools/firmware-release/make-web-release.mjs";

// The setup page as one file that runs from disk, with a made-up release in it.

const root = mkdtempSync(path.join(os.tmpdir(), "addone-offline-test-"));
after(() => rmSync(root, { force: true, recursive: true }));
const sha = (bytes, encoding) => createHash("sha256").update(bytes).digest(encoding);

const firmwareDir = path.join(root, "web-release");
const bytes = Object.fromEntries(PARTS.map((part, i) => [part.file, Buffer.alloc(64 + i, i + 1)]));
mkdirSync(path.join(firmwareDir, "9.9.9"), { recursive: true });
for (const [name, content] of Object.entries(bytes)) writeFileSync(path.join(firmwareDir, "9.9.9", name), content);
const parts = PARTS.map((part) => ({ ...part, size: bytes[part.file].length, sha256: sha(bytes[part.file], "hex") }));
writeFileSync(
  path.join(firmwareDir, "9.9.9/manifest.json"),
  JSON.stringify(buildManifest({ parts, sourceRef: "test", version: "9.9.9" })),
);
const outDir = path.join(root, "out");
writeOfflineFolder({ firmwareDir, outDir, version: "9.9.9" });
const html = readFileSync(path.join(outDir, "addone-setup.html"), "utf8");
const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]*)"/.exec(html)[1];

test("the page needs nothing beside it and may connect to nothing", () => {
  assert.match(csp, /connect-src 'none'/);
  assert.doesNotMatch(csp, /https?:|'unsafe/);
  assert.doesNotMatch(html, /<script[^>]*\ssrc=|<link\s/);
});

test("every script that runs and the styles are allowed by their hash", () => {
  const scripts = [...html.matchAll(/<script(?! type="application\/json")[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(scripts.length, 3);
  const style = /<style>([\s\S]*?)<\/style>/.exec(html)[1];
  for (const text of [...scripts, style]) assert.ok(csp.includes(`'sha256-${sha(text, "base64")}'`));
});

test("every import of every module is in the page", () => {
  const { imports } = JSON.parse(/<script type="importmap">([\s\S]*?)<\/script>/.exec(html)[1]);
  assert.ok(imports["addone/web/setup/src/main.js"]);
  for (const [name, url] of Object.entries(imports)) {
    if (name.startsWith("./vendor/")) continue;
    const code = Buffer.from(url.split(",")[1], "base64").toString("utf8");
    for (const [, , wanted] of code.matchAll(/(\bfrom\s*|\bimport\s*\(?\s*)"([^"]+)"/g)) {
      assert.ok(imports[wanted], `${name} imports ${wanted}`);
    }
  }
});

test("the release travels in the page unchanged, with no sign-in", () => {
  const files = JSON.parse(/id="page-files">([\s\S]*?)<\/script>/.exec(html)[1]);
  const read = (name) => Buffer.from(files[name], "base64");
  assert.deepEqual(JSON.parse(read("config.json")), {});
  assert.deepEqual(JSON.parse(read("firmware/latest.json")), { firmware_version: "9.9.9" });
  for (const [name, content] of Object.entries(bytes)) assert.deepEqual(read(`firmware/9.9.9/${name}`), content);
});

test("the folder holds the file for a finished board and matching checksums", () => {
  assert.deepEqual(readFileSync(path.join(outDir, "firmware.bin")), bytes["firmware.bin"]);
  const sums = readFileSync(path.join(outDir, "SHA256SUMS"), "utf8").trim().split("\n").map((line) => line.split("  "));
  assert.deepEqual(sums.map(([, name]) => name), readdirSync(outDir).filter((name) => name !== "SHA256SUMS").sort());
  for (const [sum, name] of sums) assert.equal(sum, sha(readFileSync(path.join(outDir, name)), "hex"));
});

test("a release that is not complete is refused", () => {
  assert.throws(() => writeOfflineFolder({ firmwareDir, outDir: path.join(root, "none"), version: "1.2.3" }));
});
