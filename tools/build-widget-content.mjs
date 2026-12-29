#!/usr/bin/env node
// Builds lib/widget-moments.ts and what it imports into one file for the edge function widget-content, which can't
// load the app's "@/" imports. The file is checked in; tests/widget-content.test.mjs fails when it is out of date.
//
//   node tools/build-widget-content.mjs

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const { minify } = require("terser");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const BUNDLE = path.join(ROOT, "supabase/functions/_shared/widget-moments.js");

export async function buildBundle() {
  const files = [];
  const modules = [];
  const add = (file) => {
    if (files.includes(file)) return files.indexOf(file);
    const id = files.push(file) - 1;
    const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      fileName: file,
    });
    modules[id] = outputText.replace(/require\("([^"]+)"\)/g, (_, name) => {
      const found = name.startsWith("@/") ? path.join(ROOT, `${name.slice(2)}.ts`) : "";
      if (!existsSync(found)) throw new Error(`${path.relative(ROOT, file)} imports ${name}: the server has only the app's own plain files.`);
      return `require(${add(found)})`;
    });
    return id;
  };
  add(path.join(ROOT, "lib/widget-moments.ts"));
  const source = `const l=[],m=[${modules.map((code) => `(exports,require)=>{${code}\n}`).join(",")}];
const r=i=>{if(!l[i]){l[i]={};m[i](l[i],r)}return l[i]};export const widgetMoments=r(0).widgetMoments;`;
  const { code } = await minify(source, { compress: { passes: 2 }, format: { comments: false, max_line_len: 200 }, module: true });
  return `// Made by tools/build-widget-content.mjs from lib/widget-moments.ts. Do not edit.\n${code}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const code = await buildBundle();
  writeFileSync(BUNDLE, code);
  console.log(`${path.relative(ROOT, BUNDLE)}: ${code.length} bytes`);
}
