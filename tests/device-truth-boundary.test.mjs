import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

async function loadDeviceTruthBoundaryModule() {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "addone-device-truth-boundary-"));

  async function transpileIntoTemp(sourcePath, outputFile, replacements = []) {
    let source = await readFile(sourcePath, "utf8");
    for (const [from, to] of replacements) {
      source = source.replaceAll(from, to);
    }

    const transpiled = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.ES2022,
        target: ts.ScriptTarget.ES2022,
      },
      fileName: sourcePath,
    });

    const outputPath = path.join(tempDir, outputFile);
    await writeFile(outputPath, transpiled.outputText, "utf8");
    return outputPath;
  }

  await transpileIntoTemp(path.resolve("types/addone.ts"), "types-addone.mjs");
  await transpileIntoTemp(path.resolve("lib/device-connection.ts"), "device-connection.mjs", [
    ["@/types/addone", "./types-addone.mjs"],
  ]);
  const truthBoundaryPath = await transpileIntoTemp(path.resolve("lib/device-truth-boundary.ts"), "device-truth-boundary.mjs", [
    ["@/lib/device-connection", "./device-connection.mjs"],
  ]);

  const truthBoundaryModule = await import(pathToFileURL(truthBoundaryPath).href);

  return {
    cleanup: async () => rm(tempDir, { force: true, recursive: true }),
    module: truthBoundaryModule,
  };
}

const { cleanup, module } = await loadDeviceTruthBoundaryModule();
const {
  buildDeviceTruthBoundaryKey,
  resolveDeviceTruthBoundary,
  resolveDeviceTruthBoundaryTimestamp,
  runtimeSnapshotActivityAt,
  runtimeSnapshotIsWithinTruthBoundary,
} = module;

test("truth boundary prefers the later of factory reset or history-era start", () => {
  assert.equal(
    resolveDeviceTruthBoundaryTimestamp({
      historyEraStartedAt: "2026-04-11T17:01:00.000Z",
      lastFactoryResetAt: "2026-04-11T17:00:00.000Z",
    }),
    "2026-04-11T17:01:00.000Z",
  );
});

test("truth boundary cache key changes when board identity changes", () => {
  const previousKey = buildDeviceTruthBoundaryKey({
    boardId: "board-a",
    deviceId: "device-1",
    historyEraStartedAt: "2026-04-11T17:01:00.000Z",
    lastFactoryResetAt: "2026-04-11T17:00:00.000Z",
  });
  const nextKey = buildDeviceTruthBoundaryKey({
    boardId: "board-b",
    deviceId: "device-1",
    historyEraStartedAt: "2026-04-11T17:01:00.000Z",
    lastFactoryResetAt: "2026-04-11T17:00:00.000Z",
  });

  assert.notEqual(previousKey, nextKey);
});

test("snapshot activity uses the fresher of created_at and generated_at", () => {
  assert.equal(
    runtimeSnapshotActivityAt({
      createdAt: "2026-04-11T17:05:00.000Z",
      generatedAt: "2026-04-11T17:04:00.000Z",
    }),
    "2026-04-11T17:05:00.000Z",
  );
});

test("pre-boundary snapshots are rejected even if a device id is reused", () => {
  const boundary = resolveDeviceTruthBoundary({
    boardId: "board-b",
    deviceId: "device-1",
    historyEraStartedAt: "2026-04-11T17:02:00.000Z",
    lastFactoryResetAt: "2026-04-11T17:01:00.000Z",
  });

  assert.equal(
    runtimeSnapshotIsWithinTruthBoundary(
      {
        createdAt: "2026-04-11T16:59:00.000Z",
        generatedAt: "2026-04-11T16:59:00.000Z",
      },
      boundary.validAfter,
    ),
    false,
  );
  assert.equal(
    runtimeSnapshotIsWithinTruthBoundary(
      {
        createdAt: "2026-04-11T17:03:00.000Z",
        generatedAt: "2026-04-11T16:59:00.000Z",
      },
      boundary.validAfter,
    ),
    true,
  );
});

test.after(async () => {
  await cleanup();
});
