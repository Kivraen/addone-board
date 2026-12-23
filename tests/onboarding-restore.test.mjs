import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

async function loadOnboardingRestoreModule() {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "addone-onboarding-restore-"));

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
  await transpileIntoTemp(path.resolve("lib/board-layout.ts"), "board-layout.mjs");
  await transpileIntoTemp(path.resolve("lib/board-recipe.ts"), "board-recipe.mjs", [
    ["@/lib/board-layout", "./board-layout.mjs"],
    ["@/types/addone", "./types-addone.mjs"],
  ]);
  await writeFile(
    path.join(tempDir, "device-settings.mjs"),
    "export function sanitizeCustomPalette(value) { return value ?? undefined; }\n",
    "utf8",
  );
  const modulePath = await transpileIntoTemp(
    path.resolve("lib/onboarding-restore.ts"),
    "onboarding-restore.mjs",
    [
      ["@/lib/board-recipe", "./board-recipe.mjs"],
      ["@/lib/device-settings", "./device-settings.mjs"],
      ["@/types/addone", "./types-addone.mjs"],
    ],
  );

  return {
    cleanup: async () => rm(tempDir, { force: true, recursive: true }),
    module: await import(pathToFileURL(modulePath).href),
  };
}

function makeRestoreSource(overrides = {}) {
  return {
    boardId: "board-1",
    capturedAt: "2026-04-11T18:00:00.000Z",
    dateGrid: Array.from({ length: 21 }, (_, weekIndex) =>
      Array.from({ length: 7 }, (_, dayIndex) => `2026-04-${String(11 - weekIndex).padStart(2, "0")}`),
    ),
    days: Array.from({ length: 21 }, () => Array.from({ length: 7 }, () => false)),
    habitStartedOnLocal: "2026-03-15",
    logicalToday: "2026-04-11",
    recordedDaysTotal: 12,
    settings: {
      autoBrightness: false,
      brightness: 100,
      customPalette: undefined,
      dailyMinimum: "Play 10 minutes",
      name: "Piano",
      paletteId: "classic",
      resetTime: "00:00",
      rewardEnabled: false,
      rewardTrigger: "daily",
      rewardType: "clock",
      timezone: "America/Los_Angeles",
      weeklyTarget: 3,
    },
    sourceDeviceId: "device-1",
    sourceDeviceName: "AddOne",
    sourceRuntimeRevision: 42,
    successfulWeeksTotal: 4,
    today: { dayIndex: 5, weekIndex: 0 },
    weekTargets: Array.from({ length: 21 }, () => 3),
    ...overrides,
  };
}

const { cleanup, module } = await loadOnboardingRestoreModule();
const { buildRestoreSnapshotCommand } = module;

test("exact restore command carries board identity, habit start, and week targets", () => {
  const source = makeRestoreSource();
  const command = buildRestoreSnapshotCommand(source);

  assert.equal(command.boardId, "board-1");
  assert.equal(command.currentWeekStart, source.dateGrid[0][0]);
  assert.equal(command.habitStartedOnLocal, "2026-03-15");
  assert.equal(command.sourceRuntimeRevision, 42);
  assert.equal(command.todayRow, 5);
  assert.deepEqual(command.weekTargets, source.weekTargets);
  assert.equal(command.settings.weekly_target, 3);
});

test("a restore leaves the board's light sensor choice alone", () => {
  const manual = buildRestoreSnapshotCommand(makeRestoreSource()).settings;
  assert.equal("ambient_auto" in manual, false);
  assert.equal(manual.brightness, 100);

  const source = makeRestoreSource();
  const automatic = buildRestoreSnapshotCommand({ ...source, settings: { ...source.settings, autoBrightness: true } }).settings;
  assert.equal("ambient_auto" in automatic, false);
  assert.equal("brightness" in automatic, false);
});

test("an old board's restore sends no recipe, no anchor and no day log", () => {
  const command = buildRestoreSnapshotCommand(makeRestoreSource());
  assert.equal(command.settings.recipe, undefined);
  assert.equal(command.settings.anchor_date, undefined);
  assert.equal(command.dayLog, null);
});

test("a Simple board's restore sends its recipe, era start and day log back", () => {
  const grid = Array.from({ length: 21 }, (_, weekIndex) =>
    Array.from({ length: 7 }, (_, dayIndex) => {
      const date = new Date(Date.UTC(2026, 3, 6 - weekIndex * 7 + dayIndex));
      return date.toISOString().slice(0, 10);
    }),
  );
  const days = grid.map((week) => week.map((date) => date === "2026-04-10"));
  const command = buildRestoreSnapshotCommand(
    makeRestoreSource({
      anchorDate: "2026-01-02",
      boardMode: "simple",
      dateGrid: grid,
      // 2025-11-10 is older than the grid; 2026-04-11 is on the grid, where the grid (not done) wins.
      dayLog: { "2025-11-10": true, "2026-04-11": true },
      days,
      recipeCaps: 1,
    }),
  );
  assert.equal(command.settings.recipe.id, "simple");
  assert.equal(command.settings.anchor_date, "2026-01-02");
  assert.equal(command.dayLog.end, "2026-04-11");
  assert.equal(command.dayLog.n, 168);
  // Bit 0 is 2026-04-11 (grid: not done), bit 1 is 2026-04-10 (grid: done), bit 152 is 2025-11-10 (log).
  assert.equal(command.dayLog.bits.slice(0, 2), "02");
  assert.equal(command.dayLog.bits.slice(38, 40), "01");
  assert.equal(command.dayLog.bits.length, 42);
});

test.after(async () => {
  await cleanup();
});
