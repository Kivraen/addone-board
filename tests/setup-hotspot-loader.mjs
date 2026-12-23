// Loads the hotspot pairing modules for the node tests: the pairing machine,
// both crypto ports (WebCrypto, noble) and the hotspot controller, transpiled
// into a temp folder as tests/setup-pairing-loader.mjs does. Relative imports
// get .mjs; the bare @noble/* imports are pointed at this repo's
// node_modules (the temp folder has none). Not a test file itself.

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import ts from "typescript";

const SOURCES = [
  "lib/ap-provisioning-codec.ts",
  "lib/device-session-binding.ts",
  "lib/setup/types.ts",
  "lib/setup/firmware-plan.ts",
  "lib/setup/pairing.ts",
  "lib/setup/pairing-webcrypto.ts",
  "lib/setup/pairing-noble.ts",
  "lib/setup/hotspot-pairing.ts",
];

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export async function loadHotspotModules() {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "addone-hotspot-"));
  for (const sourcePath of SOURCES) {
    const source = (await readFile(path.join(REPO_ROOT, sourcePath), "utf8"))
      .replace(/from "(\.{1,2}\/[^"]+)"/g, (_, specifier) => `from "${specifier}.mjs"`)
      .replace(/from "(@noble\/[^"]+)"/g, (_, specifier) => `from "${import.meta.resolve(specifier)}"`);
    const transpiled = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
      fileName: sourcePath,
    });
    const outPath = path.join(tempDir, sourcePath.replace(/\.ts$/, ".mjs"));
    await mkdir(path.dirname(outPath), { recursive: true });
    await writeFile(outPath, transpiled.outputText, "utf8");
  }
  const load = (name) => import(pathToFileURL(path.join(tempDir, `lib/setup/${name}.mjs`)).href);
  const vectors = JSON.parse(
    await readFile(path.join(REPO_ROOT, "firmware/test/vectors/pairing_p256_commit_sas_v1.json"), "utf8"),
  );
  return {
    cleanup: () => rm(tempDir, { force: true, recursive: true }),
    codec: await import(pathToFileURL(path.join(tempDir, "lib/ap-provisioning-codec.mjs")).href),
    hotspot: await load("hotspot-pairing"),
    noble: await load("pairing-noble"),
    pairing: await load("pairing"),
    repoRoot: REPO_ROOT,
    vectors,
    webcrypto: await load("pairing-webcrypto"),
  };
}
