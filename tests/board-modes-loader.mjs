// Loads the pure board-mode modules for node tests: each file is transpiled with
// TypeScript into a temp folder, and "@/a/b" imports are rewritten to sibling
// files. Not a test file itself.

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import ts from "typescript";

const SOURCES = [
  "types/addone.ts",
  "constants/palettes.ts",
  "lib/owned-boards.ts",
  "lib/board-layout.ts",
  "lib/board-recipe.ts",
  "lib/runtime-board-projection.ts",
  "lib/accent.ts",
  "lib/board.ts",
  "lib/board-stats.ts",
  "lib/board-frame.ts",
  "lib/device-connection.ts",
  "lib/device-timezone.ts",
  "lib/habit-details.ts",
  "lib/device-settings.ts",
  "lib/friend-color.ts",
  "lib/cheers.ts",
  "lib/nudges.ts",
  "lib/home-widget.ts",
  "lib/device-history-view.ts",
  "lib/simple-history.ts",
  "lib/demo-board-modes.ts",
  "lib/mock-data.ts",
  "lib/celebration-transitions.ts",
  "lib/community/board-entity.ts",
];

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputName = (specifier) => `${specifier.replaceAll("/", "__")}.mjs`;

export async function loadBoardModeModules() {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "addone-board-modes-"));
  for (const sourcePath of SOURCES) {
    const source = (await readFile(path.join(REPO_ROOT, sourcePath), "utf8")).replace(
      /from "@\/([^"]+)"/g,
      (_, specifier) => `from "./${outputName(specifier)}"`,
    );
    const transpiled = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
      fileName: sourcePath,
    });
    await writeFile(path.join(tempDir, outputName(sourcePath.replace(/\.ts$/, ""))), transpiled.outputText, "utf8");
  }

  const load = (name) => import(pathToFileURL(path.join(tempDir, outputName(`lib/${name}`))).href);
  return {
    board: await load("board"),
    boardFrame: await load("board-frame"),
    communityEntity: await load("community/board-entity"),
    cleanup: () => rm(tempDir, { force: true, recursive: true }),
    demo: await load("demo-board-modes"),
    homeWidget: await load("home-widget"),
    historyView: await load("device-history-view"),
    layout: await load("board-layout"),
    mockData: await load("mock-data"),
    recipe: await load("board-recipe"),
    projection: await load("runtime-board-projection"),
    simpleHistory: await load("simple-history"),
    stats: await load("board-stats"),
    transitions: await load("celebration-transitions"),
  };
}

export async function readFixtureCases(relativeDir) {
  const { readdir } = await import("node:fs/promises");
  const dir = path.join(REPO_ROOT, "tests/fixtures", relativeDir);
  const files = (await readdir(dir)).filter((file) => file.endsWith(".json")).sort();
  const cases = [];
  for (const file of files) {
    const parsed = JSON.parse(await readFile(path.join(dir, file), "utf8"));
    for (const entry of parsed.cases ?? []) {
      cases.push({ ...entry, file });
    }
  }

  return cases;
}
