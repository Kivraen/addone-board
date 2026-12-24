// Loads the pure lib/setup modules for node tests: each file is transpiled
// with TypeScript into a temp folder that mirrors lib/, and relative imports
// get the .mjs extension. Not a test file itself.

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import ts from "typescript";

const SOURCES = [
  "lib/device-session-binding.ts",
  "lib/device-timezone.ts",
  "lib/habit-details.ts",
  "lib/setup/habit.ts",
  "lib/setup/local.ts",
  "lib/setup/types.ts",
  "lib/setup/serial-protocol.ts",
  "lib/setup/firmware-plan.ts",
  "lib/setup/wifi-change-way-out.ts",
  "lib/setup/machine.ts",
  "lib/setup/adapters/demo.ts",
];

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export async function loadSetupModules() {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "addone-setup-"));
  for (const sourcePath of SOURCES) {
    const source = (await readFile(path.join(REPO_ROOT, sourcePath), "utf8")).replace(
      /from "(\.{1,2}\/[^"]+)"/g,
      (_, specifier) => `from "${specifier}.mjs"`,
    );
    const transpiled = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
      fileName: sourcePath,
    });
    const outPath = path.join(tempDir, sourcePath.replace(/\.ts$/, ".mjs"));
    await mkdir(path.dirname(outPath), { recursive: true });
    await writeFile(outPath, transpiled.outputText, "utf8");
  }
  const load = (name) => import(pathToFileURL(path.join(tempDir, `lib/setup/${name}.mjs`)).href);
  return {
    repoRoot: REPO_ROOT,
    types: await load("types"),
    cleanup: () => rm(tempDir, { force: true, recursive: true }),
    demo: await load("adapters/demo"),
    local: await load("local"),
    machine: await load("machine"),
    plan: await load("firmware-plan"),
    serial: await load("serial-protocol"),
    timezone: await load("../device-timezone"),
    wayOut: await load("wifi-change-way-out"),
  };
}
