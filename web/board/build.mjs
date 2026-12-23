#!/usr/bin/env node
// Builds web/board/wifi.ts and what it imports into firmware/src/home_wifi_js.h:
// one gzipped script the board serves as /wifi.js. The header is checked in;
// tests/board-page.test.mjs fails when it is out of date.
//
//   node web/board/build.mjs

import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const { minify } = require("terser");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const HEADER = path.join(ROOT, "firmware/src/home_wifi_js.h");

function resolve(from, name) {
  if (name.startsWith(".")) {
    const file = path.resolve(path.dirname(from), name);
    return path.extname(file) ? file : `${file}.ts`;
  }
  return fileURLToPath(import.meta.resolve(name));
}

export async function buildScript() {
  const files = [];
  const modules = [];
  const add = (file) => {
    if (files.includes(file)) return files.indexOf(file);
    const id = files.push(file) - 1;
    const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      fileName: file,
    });
    modules[id] = outputText.replace(/require\("([^"]+)"\)/g, (_, name) => `require(${add(resolve(file, name))})`);
    return id;
  };
  add(path.join(ROOT, "web/board/wifi.ts"));
  const source = `(()=>{const l=[],m=[${modules.map((code) => `(exports,require)=>{${code}\n}`).join(",")}];
const r=i=>{if(!l[i]){l[i]={};m[i](l[i],r)}return l[i]};r(0)})()`;
  const { code } = await minify(source, { compress: { passes: 2 }, format: { comments: false } });
  return `/* Contains @noble/curves, @noble/hashes and @noble/ciphers, (c) Paul Miller, MIT license. */\n${code}`;
}

export function headerFor(code) {
  const bytes = [...gzipSync(code, { level: 9 })];
  bytes[9] = 255;  // the system byte differs between computers
  const lines = [];
  for (let i = 0; i < bytes.length; i += 24) lines.push(`    ${bytes.slice(i, i + 24).join(",")},`);
  return `#pragma once

// Made by web/board/build.mjs from web/board/wifi.ts. Do not edit.
// Gzipped; ${code.length} bytes unpacked.

#include <stdint.h>

namespace HomePage {

constexpr uint8_t kWifiJs[] = {
${lines.join("\n")}
};

} // namespace HomePage
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const code = await buildScript();
  writeFileSync(HEADER, headerFor(code));
  console.log(`${path.relative(ROOT, HEADER)}: ${code.length} bytes, ${gzipSync(code, { level: 9 }).length} gzipped`);
}
