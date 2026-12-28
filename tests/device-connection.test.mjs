import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

async function loadDeviceConnectionModule() {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "addone-device-connection-"));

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
  const deviceConnectionPath = await transpileIntoTemp(path.resolve("lib/device-connection.ts"), "device-connection.mjs", [
    ["@/types/addone", "./types-addone.mjs"],
  ]);

  const deviceConnectionModule = await import(pathToFileURL(deviceConnectionPath).href);

  return {
    cleanup: async () => rm(tempDir, { force: true, recursive: true }),
    module: deviceConnectionModule,
  };
}

function isoMsAgo(milliseconds) {
  return new Date(Date.now() - milliseconds).toISOString();
}

const { cleanup, module } = await loadDeviceConnectionModule();
const { connectionGraceState, newestActivityTimestamp } = module;

test("newestActivityTimestamp prefers the freshest valid timestamp", () => {
  const staleTimestamp = isoMsAgo(120_000);
  const freshTimestamp = isoMsAgo(5_000);

  assert.equal(newestActivityTimestamp(staleTimestamp, freshTimestamp), freshTimestamp);
  assert.equal(newestActivityTimestamp(null, staleTimestamp), staleTimestamp);
  assert.equal(newestActivityTimestamp(null, undefined), null);
});

test("connectionGraceState stays online when a fresher snapshot timestamp exists", () => {
  const staleSeenAt = isoMsAgo(120_000);
  const freshSnapshotAt = isoMsAgo(5_000);

  assert.equal(
    connectionGraceState({
      accountRemovalState: "active",
      lastSeenAt: staleSeenAt,
      lastSnapshotAt: freshSnapshotAt,
      lastSyncAt: staleSeenAt,
    }),
    "online",
  );
});

test("connectionGraceState still turns offline when all activity is stale", () => {
  const staleTimestamp = isoMsAgo(120_000);

  assert.equal(
    connectionGraceState({
      accountRemovalState: "active",
      lastSeenAt: staleTimestamp,
      lastSnapshotAt: staleTimestamp,
      lastSyncAt: staleTimestamp,
    }),
    "offline",
  );
});

test.after(async () => {
  await cleanup();
});

test("a habit in the app is never offline for want of a board, and gone once it is being removed", () => {
  const quiet = { lastSeenAt: null, lastSnapshotAt: isoMsAgo(30 * 86_400_000), lastSyncAt: null };
  assert.equal(connectionGraceState(quiet), "offline");
  assert.equal(connectionGraceState({ ...quiet, inApp: true }), "online");
  assert.equal(connectionGraceState({ ...quiet, accountRemovalState: "pending_device_reset", inApp: true }), "offline");
});
