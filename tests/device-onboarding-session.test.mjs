import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

async function loadDeviceOnboardingSessionModule() {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "addone-device-onboarding-session-"));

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
  const modulePath = await transpileIntoTemp(
    path.resolve("lib/device-onboarding-session.ts"),
    "device-onboarding-session.mjs",
    [["@/types/addone", "./types-addone.mjs"]],
  );

  return {
    cleanup: async () => rm(tempDir, { force: true, recursive: true }),
    module: await import(pathToFileURL(modulePath).href),
  };
}

const { cleanup, module } = await loadDeviceOnboardingSessionModule();
const { claimedSessionShouldHideDevice, normalizeDeviceOnboardingFlowKind, sessionEndsWithin } = module;

test("claimed onboarding sessions still hide the device until finalized", () => {
  assert.equal(
    claimedSessionShouldHideDevice({
      finalizedAt: null,
      flowKind: "onboarding",
    }),
    true,
  );

  assert.equal(
    claimedSessionShouldHideDevice({
      finalizedAt: "2026-04-11T18:00:00.000Z",
      flowKind: "onboarding",
    }),
    false,
  );
});

test("claimed recovery sessions never hide the device", () => {
  assert.equal(
    claimedSessionShouldHideDevice({
      finalizedAt: null,
      flowKind: "recovery",
    }),
    false,
  );
});

test("flow kind normalization defaults unknown values to onboarding", () => {
  assert.equal(normalizeDeviceOnboardingFlowKind("recovery"), "recovery");
  assert.equal(normalizeDeviceOnboardingFlowKind("unexpected"), "onboarding");
  assert.equal(normalizeDeviceOnboardingFlowKind(null), "onboarding");
});

test("a setup that is about to run out is not resumed", () => {
  const now = Date.parse("2026-04-11T18:00:00.000Z");
  const fiveMinutes = 5 * 60_000;
  const endsWithin = (minutesLeft, status = "awaiting_ap", withinMs = fiveMinutes) =>
    sessionEndsWithin({ expiresAt: new Date(now + minutesLeft * 60_000).toISOString(), status }, withinMs, now);

  assert.equal(endsWithin(20), false);
  assert.equal(endsWithin(5), true, "the limit itself counts");
  assert.equal(endsWithin(3), true);
  assert.equal(endsWithin(3, "awaiting_cloud"), true);
  assert.equal(endsWithin(-1), true, "already over");
  assert.equal(endsWithin(3, "claimed"), false, "a claimed one no longer runs out");
  assert.equal(endsWithin(3, "awaiting_ap", null), false, "no limit asked for");
  assert.equal(sessionEndsWithin({ expiresAt: "", status: "awaiting_ap" }, fiveMinutes, now), false);
});

test.after(async () => {
  await cleanup();
});
