#!/usr/bin/env node
// Puts the setup page and one firmware release into a single HTML file that
// works from a computer's own disk: no server, no internet, no install. It
// keeps AddOne installable after every website is gone. It publishes nothing.
//
//   node tools/firmware-release/make-offline-setup.mjs \
//     --firmware-dir web-release --version 2.0.0 --out <new folder>
//
// <firmware-dir> is the folder make-web-release.mjs filled, with latest.json.
// Writes addone-setup.html, firmware.bin (for the board's own Wi-Fi page),
// READ-ME-FIRST.txt, the licences and SHA256SUMS.
//
// Browsers do not load modules or files next to a page opened from disk, so
// everything is inside the page: modules as data: URLs named by an import map,
// and the page's own files answered by a small fetch(). The page has no
// sign-in, and its CSP lets it connect to nothing.

import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildPage, ESPTOOL_VERSION, REPO_ROOT } from "../../web/setup/build.mjs";
import { pointLatest } from "./make-web-release.mjs";

const IMPORT_PATTERN = /(\bfrom\s*|\bimport\s*\(?\s*)"(\.{1,2}\/[^"]+)"/g;
const sha256 = (bytes, encoding) => createHash("sha256").update(bytes).digest(encoding);
const dataUrl = (type, bytes) => `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;
// "</script" and "<!--" inside a script element would end or change it.
const inlineJson = (value) => JSON.stringify(value).replace(/</g, "\\u003c");

function replaceOnce(text, pattern, value, what) {
  if (!pattern.test(text)) throw new Error(`index.html has no ${what}.`);
  return text.replace(pattern, () => value);
}

// Every file the page fetches, by its path beside the page.
function pageFiles(dist, firmwareDir, version) {
  const files = { "config.json": readFileSync(path.join(dist, "config.json")) };
  files["firmware/latest.json"] = readFileSync(path.join(firmwareDir, "latest.json"));
  const folder = path.join(firmwareDir, version);
  const manifest = JSON.parse(readFileSync(path.join(folder, "manifest.json"), "utf8"));
  for (const name of ["manifest.json", ...manifest.parts.map((part) => part.file)]) {
    files[`firmware/${version}/${name}`] = readFileSync(path.join(folder, name));
  }
  return files;
}

// Runs before the modules. Anything not in the page fails as a missing file would.
const FETCH_FROM_PAGE = `
const files = JSON.parse(document.getElementById("page-files").textContent);
const base = new URL(".", location.href).href;
window.fetch = async (input) => {
  const url = String(input);
  const name = url.startsWith(base) ? decodeURIComponent(url.slice(base.length)) : "";
  if (!Object.hasOwn(files, name)) return new Response(null, { status: 404 });
  const text = atob(files[name]);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i);
  return new Response(bytes);
};
`;

export function buildOfflinePage({ firmwareDir, version }) {
  const problems = pointLatest(firmwareDir, version);
  if (problems.length > 0) throw new Error(problems.join("\n"));
  const dist = mkdtempSync(path.join(os.tmpdir(), "addone-offline-"));
  try {
    const { appDir, modules } = buildPage(dist, { config: null });

    // A data: module has no folder, so relative imports become names in the map.
    const imports = {};
    const photo = dataUrl("image/webp", readFileSync(path.join(dist, "board-front.webp")));
    for (const source of modules) {
      const file = source.replace(/\.ts$/, ".js");
      let code = readFileSync(path.join(dist, appDir, file), "utf8").replace(
        IMPORT_PATTERN,
        (_, lead, specifier) => `${lead}"addone/${path.posix.join(path.posix.dirname(file), specifier)}"`,
      );
      if (file.endsWith("/board-view.js")) code = replaceOnce(code, /"\.\/board-front\.webp"/, JSON.stringify(photo), "photo in board-view");
      imports[`addone/${file}`] = dataUrl("text/javascript", code);
    }
    const esptool = `vendor/esptool-js-${ESPTOOL_VERSION}/bundle.js`;
    imports[`./${esptool}`] = dataUrl("text/javascript", readFileSync(path.join(dist, esptool)));

    const files = Object.fromEntries(
      Object.entries(pageFiles(dist, firmwareDir, version)).map(([name, bytes]) => [name, bytes.toString("base64")]),
    );
    const css = readFileSync(path.join(dist, "styles.css"), "utf8");
    const importMap = inlineJson({ imports });
    const start = 'import "addone/web/setup/src/main.js";';
    const hash = (text) => `'sha256-${sha256(text, "base64")}'`;
    const csp = [
      "default-src 'none'",
      `script-src ${hash(FETCH_FROM_PAGE)} ${hash(importMap)} ${hash(start)} data:`,
      `style-src ${hash(css)}`,
      "img-src data:",
      "connect-src 'none'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
    ].join("; ");

    let html = readFileSync(path.join(dist, "index.html"), "utf8");
    html = replaceOnce(html, /(?<=http-equiv="Content-Security-Policy"\s+content=")[^"]*/, csp, "Content-Security-Policy");
    html = replaceOnce(html, /<link rel="stylesheet"[^>]*>/, `<style>${css}</style>`, "stylesheet");
    // The modules travel inside this file, so there is nothing to load ahead.
    html = html.replace(/\s*<link rel="modulepreload"[^>]*>/g, "");
    html = replaceOnce(
      html,
      /<script type="module"[^>]*><\/script>/,
      `<script type="application/json" id="page-files">${inlineJson(files)}</script>
    <script>${FETCH_FROM_PAGE}</script>
    <script type="importmap">${importMap}</script>
    <script type="module">${start}</script>`,
      "module script",
    );
    return html;
  } finally {
    rmSync(dist, { force: true, recursive: true });
  }
}

const readMe = (version) => `AddOne ${version}: install a board without the internet

Keep this folder. It is everything you need to set up a board, even if every
AddOne website is gone.

AddOne is a personal project, shared as it is and without any warranty. You
build and use it at your own risk, and as far as the law allows, the maker is
not liable for any injury, damage or loss.

NEW BOARD, over USB
1. If the board is already wired, unplug its 5 V supply. Never connect USB while
   the supply is plugged in. A board you are still building keeps the panel's 5V
   and GPIO 5 plugs off until its first power-on. A finished board keeps them on.
   Don't run a finished board from a computer's USB port at full brightness.
2. Open addone-setup.html in Chrome or Edge on a computer.
3. Plug the board in with a USB data cable and follow the page.

FINISHED BOARD, over its own Wi-Fi
1. Hold the button for 5 seconds and join the Wi-Fi that starts with "AddOne-".
2. Open http://192.168.4.1 and send it firmware.bin.
3. If the board shows the same code as the page, press the button once.

SHA256SUMS lists each file's checksum.
`;

export function writeOfflineFolder({ firmwareDir, version, outDir }) {
  if (existsSync(outDir) && readdirSync(outDir).length > 0) throw new Error(`output folder is not empty: ${outDir}`);
  const html = buildOfflinePage({ firmwareDir, version });
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, "addone-setup.html"), html);
  copyFileSync(path.join(firmwareDir, version, "firmware.bin"), path.join(outDir, "firmware.bin"));
  writeFileSync(path.join(outDir, "READ-ME-FIRST.txt"), readMe(version).replace(/\n/g, "\r\n"));
  const license = path.join(REPO_ROOT, "LICENSE"); // only the public copy has one
  if (existsSync(license)) copyFileSync(license, path.join(outDir, "LICENSE"));
  copyFileSync(path.join(REPO_ROOT, "web/setup/vendor/esptool-js/LICENSE"), path.join(outDir, "LICENSE-esptool-js"));
  copyFileSync(path.join(REPO_ROOT, "web/setup/vendor/esptool-js/LICENSE-bundled"), path.join(outDir, "LICENSE-esptool-js-bundled"));
  const sums = readdirSync(outDir).sort().map((name) => `${sha256(readFileSync(path.join(outDir, name)), "hex")}  ${name}\n`);
  writeFileSync(path.join(outDir, "SHA256SUMS"), sums.join(""));
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = {};
  for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, "")] = process.argv[i + 1];
  if (!args["firmware-dir"] || !args.version || !args.out) {
    console.error("usage: --firmware-dir <dir> --version <v> --out <new folder>");
    process.exit(1);
  }
  try {
    writeOfflineFolder({ firmwareDir: args["firmware-dir"], outDir: args.out, version: args.version });
    console.log(`offline setup ${args.version} written to ${args.out}`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
