#!/usr/bin/env node
// Builds the setup page into web/setup/dist/ as plain static files.
//
//   node web/setup/build.mjs              the setup page
//   node web/setup/build.mjs --practice   a copy with a pretend board, in dist-practice/
//
// No bundler: each TypeScript file reachable from src/main.ts (the page's own
// files and the pure lib/setup modules it shares with the app) is transpiled on
// its own with the TypeScript compiler already in the repo, and keeps its place
// under dist/app-<hash>/ so relative imports still work as browser ES modules. Types
// are checked by `npm run typecheck`, not here.
//
// Module paths carry a content hash (dist/app-<hash>/...), so a browser never
// mixes modules from two builds. The vendored esptool-js bundle goes to
// dist/vendor/esptool-js-<version>/ after its sha256 is checked against
// vendor/esptool-js/VENDORED.md.
//
// The page loads nothing from other hosts. It talks to one: the Supabase
// project in setup-config.json (config.mjs), whose origin the build adds to the
// CSP connect-src and whose public values it writes to dist/config.json. The
// picture of the board is the app's own (assets/board).

import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";

import { labelsIn, measureScript } from "../measure/build.mjs";
import { readSetupConfig, setupCsp } from "./config.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, "../..");
export const ESPTOOL_VERSION = "0.7.1";
export const ESPTOOL_VENDOR_DIR = path.join(HERE, "vendor/esptool-js");
const MAIN_SCRIPT = "./app/web/setup/src/main.js";
const IMPORT_PATTERN = /(\bfrom\s*|\bimport\s*\(?\s*)"((?:\.{1,2}|@)\/[^"]+)"/g;

function resolveSource(fromFile, specifier) {
  // "@/lib/…": the app's own way to name a file from the top of the repository.
  const base = specifier.startsWith("@/") ? path.join(REPO_ROOT, specifier.slice(2)) : path.resolve(path.dirname(fromFile), specifier);
  for (const candidate of [`${base}.ts`, path.join(base, "index.ts"), base]) {
    if (existsSync(candidate) && candidate.endsWith(".ts")) return candidate;
  }
  throw new Error(`Cannot resolve ${specifier} from ${path.relative(REPO_ROOT, fromFile)}`);
}

// Transpiles every file reachable from `entries` (absolute .ts paths) into
// outDir, mirroring repo-relative paths, with ".js" import specifiers.
// Returns the repo-relative paths written.
export function transpileGraph(entries, outDir, { extension = ".js" } = {}) {
  const seen = new Set();
  const queue = [...entries];
  const written = [];
  while (queue.length > 0) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    const relative = path.relative(REPO_ROOT, file);
    if (relative.startsWith("..")) throw new Error(`${file} is outside the repository.`);
    const output = ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.ES2022,
        target: ts.ScriptTarget.ES2022,
        verbatimModuleSyntax: false,
      },
      fileName: relative,
    });
    // After transpiling: imports of types are gone, so only code is followed.
    const code = output.outputText.replace(IMPORT_PATTERN, (match, lead, specifier) => {
      const target = resolveSource(file, specifier);
      queue.push(target);
      let next = path.relative(path.dirname(file), target).replace(/\\/g, "/").replace(/\.ts$/, extension);
      if (!next.startsWith(".")) next = `./${next}`;
      return `${lead}"${next}"`;
    });
    const outPath = path.join(outDir, relative.replace(/\.ts$/, extension));
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, code, "utf8");
    written.push(relative);
  }
  return written;
}

// The sha256 VENDORED.md records for bundle.js; throws when the file differs.
export function checkVendoredEsptool() {
  const notes = readFileSync(path.join(ESPTOOL_VENDOR_DIR, "VENDORED.md"), "utf8");
  const recorded = /bundle\.js sha256: `([0-9a-f]{64})`/.exec(notes)?.[1];
  const version = /^- Version: (\S+)$/m.exec(notes)?.[1];
  const actual = createHash("sha256").update(readFileSync(path.join(ESPTOOL_VENDOR_DIR, "bundle.js"))).digest("hex");
  if (!recorded || actual !== recorded) throw new Error("vendor/esptool-js/bundle.js does not match the sha256 in VENDORED.md.");
  if (version !== ESPTOOL_VERSION) throw new Error(`VENDORED.md says esptool-js ${version}, build.mjs expects ${ESPTOOL_VERSION}.`);
  return actual;
}

// The modules main.js imports from its first line on; import() is left for later.
function preloads(outDir, appDir) {
  const first = `${appDir}/web/setup/src/main.js`, seen = new Set([first]);
  for (const file of seen) {
    for (const [, name] of readFileSync(path.join(outDir, file), "utf8").matchAll(/^(?:import|export)\b[^;"]*"(\.[^"]+)"/gm)) seen.add(path.posix.join(path.posix.dirname(file), name));
  }
  seen.delete(first);
  return [...seen].map((file) => `    <link rel="modulepreload" href="./${file}" />\n`).join("");
}

const CSP_META = /(<meta\s+http-equiv="Content-Security-Policy"\s+content=")([^"]*)(")/;

// appSignIn: the copy the web app serves at /setup/ on its own address (web/app/build.mjs).
// It uses the app's sign-in, so a signed-in person is not asked again.
// measureId: the Google Analytics ID of the site this copy belongs to (web/measure), or null for no analytics.
// practice: a copy that only shows the practice board, for people who want to look before they build.
// It has no server, no firmware and no analytics.
export function buildPage(outDir = path.join(HERE, "dist"), { appSignIn = false, practice = false, config = practice ? null : readSetupConfig(), measureId = null } = {}) {
  checkVendoredEsptool();
  rmSync(outDir, { force: true, recursive: true });
  mkdirSync(outDir, { recursive: true });
  const staging = path.join(outDir, "app");
  const written = transpileGraph([path.join(HERE, "src/main.ts")], staging);
  const hash = createHash("sha256");
  for (const relative of [...written].sort()) {
    const out = relative.replace(/\.ts$/, ".js");
    hash.update(`${out}\0`).update(readFileSync(path.join(staging, out))).update("\0");
  }
  const appDir = `app-${hash.digest("hex").slice(0, 12)}`;
  renameSync(staging, path.join(outDir, appDir));

  const html = readFileSync(path.join(HERE, "index.html"), "utf8");
  if (!html.includes(`src="${MAIN_SCRIPT}"`)) throw new Error(`index.html must load ${MAIN_SCRIPT}.`);
  if (!CSP_META.test(html)) throw new Error("index.html must carry a Content-Security-Policy meta tag.");
  const source = (name) => readFileSync(path.join(HERE, "src", name), "utf8");
  const measure = measureId && measureScript({ area: "setup", id: measureId, words: labelsIn([source("main.ts")], { wordLists: [source("copy.ts")] }) });
  if (measure) writeFileSync(path.join(outDir, measure.name), measure.code, "utf8");
  const marked = practice
    ? html
        .replace('<html lang="en">', '<html lang="en" data-practice="yes">')
        .replace(/<title>[^<]*<\/title>/, "<title>Try the AddOne setup</title>")
    : html;
  if (practice && !marked.includes('<html lang="en" data-practice="yes">')) throw new Error("index.html must start with <html lang=\"en\">.");
  const page = marked
    .replace(`src="${MAIN_SCRIPT}"`, `src="./${appDir}/web/setup/src/main.js"`)
    // Every module the page starts with at once, instead of one level of imports after the other.
    .replace("  </head>", `${preloads(outDir, appDir)}  </head>`)
    .replace("</head>", measure ? `  <script src="./${measure.name}" defer></script>\n  </head>` : "</head>")
    .replace(CSP_META, (_, lead, _old, tail) => `${lead}${setupCsp(config?.origin ?? null, { measure: Boolean(measure) })}${tail}`);
  writeFileSync(path.join(outDir, "index.html"), page, "utf8");
  writeFileSync(
    path.join(outDir, "config.json"),
    `${JSON.stringify(config ? { ...(appSignIn ? { appSignIn } : {}), supabaseAnonKey: config.supabaseAnonKey, supabaseUrl: config.supabaseUrl } : {}, null, 2)}\n`,
    "utf8",
  );
  copyFileSync(path.join(HERE, "styles.css"), path.join(outDir, "styles.css"));
  copyFileSync(path.join(REPO_ROOT, "assets/board/board-front.webp"), path.join(outDir, "board-front.webp"));
  copyFileSync(path.join(HERE, "app-home.webp"), path.join(outDir, "app-home.webp"));
  const vendorOut = path.join(outDir, `vendor/esptool-js-${ESPTOOL_VERSION}`);
  mkdirSync(vendorOut, { recursive: true });
  copyFileSync(path.join(ESPTOOL_VENDOR_DIR, "bundle.js"), path.join(vendorOut, "bundle.js"));
  for (const name of ["LICENSE", "LICENSE-bundled"]) copyFileSync(path.join(ESPTOOL_VENDOR_DIR, name), path.join(vendorOut, name));
  return { appDir, modules: written, origin: config?.origin ?? null };
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const practice = process.argv[2] === "--practice";
  const outDir = path.join(HERE, practice ? "dist-practice" : "dist");
  const { appDir, modules, origin } = buildPage(outDir, { practice });
  console.log(`${practice ? "practice" : "setup"} page built: ${modules.length} modules in ${appDir}, esptool-js ${ESPTOOL_VERSION}, ${origin ? `cloud ${origin}` : "no sign-in"} -> ${path.relative(process.cwd(), outDir)}`);
}
