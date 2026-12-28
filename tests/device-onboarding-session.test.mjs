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
const { claimedBoardStep, claimedSessionShouldHideDevice, normalizeDeviceOnboardingFlowKind, sessionEndsWithin } = module;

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

const claimed = { claimedAt: "2026-04-11T18:00:00.000Z", deviceId: "new", finalizedAt: null, id: "setup", status: "claimed" };
/** Plays one list after another, as the app reads them; returns the step after each. */
function stepsFor(lists, { activeDeviceId = null, isInFront = true, session = claimed } = {}) {
  let missing = null;
  return lists.map(([lastAnswerAt, ...deviceIds]) => {
    const next = claimedBoardStep({ activeDeviceId, deviceIds, isInFront, lastAnswerAt, missing, session });
    missing = next.missing;
    return next.step;
  });
}

test("back in the app long after the board joined: the old list says nothing, the next one has the board", () => {
  // `claimedAt` is months ago here, however long someone was away.
  assert.deepEqual(stepsFor([[100], [100], [200, "new"]]), ["load", "load", "select"]);
  // A second board, and a habit in the app: another one stays on screen until the new one is there.
  for (const other of ["first-board", "app-habit"]) {
    assert.deepEqual(stepsFor([[100, other], [200, other, "new"]], { activeDeviceId: other }), ["load", "select"]);
  }
  assert.deepEqual(stepsFor([[200, "first-board", "new"]], { activeDeviceId: "new" }), [null]);
});

test("a list that is slow, fails or was asked for before the board joined never ends the setup", () => {
  assert.deepEqual(stepsFor([[0], [0], [0]]), ["load", "load", "load"], "no list yet");
  assert.deepEqual(stepsFor([[100], [100], [100], [100]]), ["load", "load", "load", "load"], "no newer answer");
  assert.deepEqual(stepsFor([[100], [200], [300, "new"]]), ["load", "load", "select"], "the first answer was under way already");
  assert.deepEqual(stepsFor([[0], [200], [300, "new"]]), ["load", "load", "select"]);
});

test("a board that left the account ends the setup, also with other boards there", () => {
  assert.deepEqual(stepsFor([[100], [200], [300], [400]]), ["load", "load", "gone", "gone"]);
  assert.deepEqual(stepsFor([[100, "first-board"], [200, "first-board"], [300, "first-board"]], { activeDeviceId: "first-board" }), ["load", "load", "gone"]);
  // It was there and went to another account later: the count starts then.
  assert.deepEqual(stepsFor([[100, "new"], [200], [300], [400]], { activeDeviceId: "new" }), [null, "load", "load", "gone"]);
  // Deleted altogether: the setup has no board any more.
  assert.deepEqual(stepsFor([[100, "first-board"], [200, "first-board"], [300, "first-board"]], { session: { ...claimed, deviceId: null } }), ["load", "load", "gone"]);
});

test("with another page over it, setup leaves the choice of the board to that page", () => {
  // A link opened the first board over "Loading your board": both choosing would go on without end.
  const covered = { activeDeviceId: "first-board", isInFront: false };
  assert.deepEqual(stepsFor([[100, "first-board"], [200, "first-board", "new"]], covered), ["load", null]);
  assert.deepEqual(stepsFor([[100, "first-board"], [200, "first-board"], [300, "first-board"]], covered), ["load", "load", "load"]);
  // Back in front it goes on, with what the lists said meanwhile.
  const missing = { answers: 2, lastAnswerAt: 300, sessionId: "setup" };
  const back = { activeDeviceId: "first-board", isInFront: true, lastAnswerAt: 300, missing, session: claimed };
  assert.equal(claimedBoardStep({ ...back, deviceIds: ["first-board", "new"] }).step, "select");
  assert.equal(claimedBoardStep({ ...back, deviceIds: ["first-board"] }).step, "gone");
});

test("only a claimed setup that isn't finished follows its board, and each setup counts for itself", () => {
  for (const session of [null, { ...claimed, status: "awaiting_cloud" }, { ...claimed, finalizedAt: "2026-04-11T18:01:00.000Z" }]) {
    assert.deepEqual(stepsFor([[100], [200], [300]], { session }), [null, null, null]);
  }
  const missing = { answers: 1, lastAnswerAt: 200, sessionId: "earlier" };
  assert.deepEqual(claimedBoardStep({ activeDeviceId: null, deviceIds: [], isInFront: true, lastAnswerAt: 300, missing, session: claimed }), {
    missing: { answers: 0, lastAnswerAt: 300, sessionId: "setup" },
    step: "load",
  });
});

test.after(async () => {
  await cleanup();
});
