import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

async function loadDeviceHistoryViewModule() {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "addone-device-history-view-"));

  async function writeModule(filename, contents) {
    const outputPath = path.join(tempDir, filename);
    await writeFile(outputPath, contents, "utf8");
    return outputPath;
  }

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

    return writeModule(outputFile, transpiled.outputText);
  }

  await writeModule(
    "stub-board.mjs",
    "export function resolveHabitStartLocalDate(device) { return device.habitStartedOnLocal ?? null; }\n",
  );
  await writeModule(
    "stub-runtime-board-projection.mjs",
    "export function startOfWeek(date) { return date; }\n",
  );
  await transpileIntoTemp(path.resolve("types/addone.ts"), "types-addone.mjs");
  const deviceHistoryViewPath = await transpileIntoTemp(
    path.resolve("lib/device-history-view.ts"),
    "device-history-view.mjs",
    [
      ["@/lib/board", "./stub-board.mjs"],
      ["@/lib/runtime-board-projection", "./stub-runtime-board-projection.mjs"],
      ["@/types/addone", "./types-addone.mjs"],
    ],
  );

  const deviceHistoryViewModule = await import(pathToFileURL(deviceHistoryViewPath).href);

  return {
    cleanup: async () => rm(tempDir, { force: true, recursive: true }),
    module: deviceHistoryViewModule,
  };
}

function makeDevice(overrides = {}) {
  return {
    accountRemovalDeadlineAt: null,
    accountRemovalMode: null,
    accountRemovalRequestedAt: null,
    accountRemovalState: "active",
    autoBrightness: false,
    boardId: "board-1",
    brightness: 100,
    customPalette: undefined,
    dailyMinimum: "Ten minutes",
    dateGrid: [["2026-04-07"]],
    days: [[true]],
    firmwareVersion: "test",
    habitStartedOnLocal: "2026-04-07",
    historyEraStartedAt: "2026-04-07T00:00:00.000Z",
    id: "device-1",
    isLive: true,
    isProjectedBeyondSnapshot: false,
    lastSeenAt: "2026-04-07T12:00:00.000Z",
    lastSnapshotAt: "2026-04-07T12:00:00.000Z",
    lastSyncAt: "2026-04-07T12:00:00.000Z",
    logicalToday: "2026-04-07",
    name: "Badminton",
    needsSnapshotRefresh: false,
    nextResetLabel: "Resets at midnight",
    ownerName: "Owner",
    paletteId: "classic",
    pendingOnboardingFinalization: false,
    recordedDaysTotal: 4,
    recoveryState: "ready",
    reminderEnabled: false,
    reminderTime: "19:30",
    resetTime: "00:00",
    rewardEnabled: false,
    rewardTrigger: "daily",
    rewardType: "clock",
    runtimeRevision: 42,
    successfulWeeksTotal: 1,
    syncState: "online",
    timezone: "UTC",
    today: { dayIndex: 0, weekIndex: 0 },
    weekStart: "monday",
    weekTargets: [5],
    weeklyTarget: 5,
    ...overrides,
  };
}

const { cleanup, module } = await loadDeviceHistoryViewModule();
const {
  createTodayToggleSession,
  deviceMatchesSavedHabitMetadata,
  deviceMatchesTodayToggleSession,
  resolveDeviceHistoryView,
} = module;

test("deviceMatchesSavedHabitMetadata accepts a saved routine edit when the current week target matches", () => {
  const device = makeDevice();

  assert.equal(
    deviceMatchesSavedHabitMetadata(device, {
      dailyMinimum: "Ten minutes",
      name: "Badminton",
      weeklyTarget: 5,
    }),
    true,
  );
});

test("deviceMatchesSavedHabitMetadata accepts a saved routine edit even when weekTargets are still stale", () => {
  const device = makeDevice({
    weekTargets: [3],
    weeklyTarget: 5,
  });

  assert.equal(
    deviceMatchesSavedHabitMetadata(device, {
      dailyMinimum: "Ten minutes",
      name: "Badminton",
      weeklyTarget: 5,
    }),
    true,
  );
});

test("deviceMatchesSavedHabitMetadata still rejects a device row that did not save the new weekly target", () => {
  const device = makeDevice({
    weeklyTarget: 4,
  });

  assert.equal(
    deviceMatchesSavedHabitMetadata(device, {
      dailyMinimum: "Ten minutes",
      name: "Badminton",
      weeklyTarget: 5,
    }),
    false,
  );
});

test("deviceMatchesSavedHabitMetadata ignores weekly target when the save did not edit it", () => {
  const device = makeDevice({
    weeklyTarget: 4,
  });

  assert.equal(
    deviceMatchesSavedHabitMetadata(device, {
      dailyMinimum: "Ten minutes",
      name: "Badminton",
    }),
    true,
  );
});

test("createTodayToggleSession immediately projects board and KPI state for a done toggle", () => {
  const device = makeDevice({
    days: [[false]],
    recordedDaysTotal: 3,
    successfulWeeksTotal: 0,
    weekTargets: [1],
    weeklyTarget: 1,
  });

  const session = createTodayToggleSession(device, {
    desiredState: true,
    localDate: "2026-04-07",
    startedAt: 123,
  });

  assert.equal(session.phase, "applying");
  assert.equal(session.startedAt, 123);
  assert.equal(session.rollbackSnapshot.days[0][0], false);
  assert.equal(session.rollbackSnapshot.recordedDaysTotal, 3);
  assert.equal(session.rollbackSnapshot.successfulWeeksTotal, 0);
  assert.equal(session.optimisticSnapshot.days[0][0], true);
  assert.equal(session.optimisticSnapshot.recordedDaysTotal, 4);
  assert.equal(session.optimisticSnapshot.successfulWeeksTotal, 1);
});

test("resolveDeviceHistoryView renders from the optimistic toggle session until authoritative totals catch up", () => {
  const device = makeDevice({
    days: [[false]],
    recordedDaysTotal: 3,
    successfulWeeksTotal: 0,
    weekTargets: [1],
    weeklyTarget: 1,
  });
  const session = createTodayToggleSession(device, {
    desiredState: true,
    localDate: "2026-04-07",
  });

  const historyView = resolveDeviceHistoryView(device, {
    todayToggleSession: session,
  });

  assert.equal(historyView.device.days[0][0], true);
  assert.equal(historyView.currentWeekCompleted, 1);
  assert.equal(historyView.currentWeekTarget, 1);
  assert.equal(historyView.recordedDaysTotal, 4);
  assert.equal(historyView.successfulWeeksTotal, 1);
  assert.equal(historyView.isCurrentWeekSuccessful, true);
});

test("resolveDeviceHistoryView counts only visible current-week completions", () => {
  const device = makeDevice({
    dateGrid: [["2026-04-06", "2026-04-07", "2026-04-08"]],
    days: [[true, true, true]],
    habitStartedOnLocal: "2026-04-07",
    today: { dayIndex: 2, weekIndex: 0 },
    weekTargets: [2],
    weeklyTarget: 2,
  });

  const historyView = resolveDeviceHistoryView(device);

  assert.equal(historyView.currentWeekCompleted, 2);
  assert.equal(historyView.isCurrentWeekSuccessful, true);
});

test("resolveDeviceHistoryView keeps rendering the optimistic snapshot during delayed confirmation and reverts from rollback on failure", () => {
  const device = makeDevice({
    days: [[true]],
    recordedDaysTotal: 4,
    successfulWeeksTotal: 1,
    weekTargets: [1],
    weeklyTarget: 1,
  });
  const session = createTodayToggleSession(device, {
    desiredState: false,
    localDate: "2026-04-07",
  });

  const awaitingConfirmationView = resolveDeviceHistoryView(device, {
    todayToggleSession: {
      ...session,
      phase: "awaiting_confirmation",
    },
  });
  const confirmedView = resolveDeviceHistoryView(device, {
    todayToggleSession: {
      ...session,
      phase: "confirmed",
    },
  });
  const revertingView = resolveDeviceHistoryView(device, {
    todayToggleSession: {
      ...session,
      phase: "reverting",
    },
  });

  assert.equal(awaitingConfirmationView.device.days[0][0], false);
  assert.equal(awaitingConfirmationView.recordedDaysTotal, 3);
  assert.equal(awaitingConfirmationView.successfulWeeksTotal, 0);
  assert.equal(confirmedView.device.days[0][0], false);
  assert.equal(confirmedView.recordedDaysTotal, 3);
  assert.equal(confirmedView.successfulWeeksTotal, 0);
  assert.equal(revertingView.device.days[0][0], true);
  assert.equal(revertingView.recordedDaysTotal, 4);
  assert.equal(revertingView.successfulWeeksTotal, 1);
});

test("deviceMatchesTodayToggleSession requires authoritative board state and settled KPI totals", () => {
  const originalDevice = makeDevice({
    days: [[false]],
    recordedDaysTotal: 3,
    successfulWeeksTotal: 0,
    weekTargets: [1],
    weeklyTarget: 1,
  });
  const session = createTodayToggleSession(originalDevice, {
    desiredState: true,
    localDate: "2026-04-07",
  });

  const dayOnlyConfirmed = makeDevice({
    days: [[true]],
    recordedDaysTotal: 3,
    successfulWeeksTotal: 0,
    weekTargets: [1],
    weeklyTarget: 1,
  });
  const fullySettled = makeDevice({
    days: [[true]],
    recordedDaysTotal: 4,
    successfulWeeksTotal: 1,
    weekTargets: [1],
    weeklyTarget: 1,
  });

  assert.equal(deviceMatchesTodayToggleSession(originalDevice, session), false);
  assert.equal(deviceMatchesTodayToggleSession(dayOnlyConfirmed, session), false);
  assert.equal(deviceMatchesTodayToggleSession(fullySettled, session), true);
});

test("createTodayToggleSession immediately projects board and KPI state for an undo toggle", () => {
  const device = makeDevice({
    days: [[true]],
    recordedDaysTotal: 4,
    successfulWeeksTotal: 1,
    weekTargets: [1],
    weeklyTarget: 1,
  });

  const session = createTodayToggleSession(device, {
    desiredState: false,
    localDate: "2026-04-07",
  });

  assert.equal(session.optimisticSnapshot.days[0][0], false);
  assert.equal(session.optimisticSnapshot.recordedDaysTotal, 3);
  assert.equal(session.optimisticSnapshot.successfulWeeksTotal, 0);
  assert.equal(session.rollbackSnapshot.days[0][0], true);
  assert.equal(session.rollbackSnapshot.recordedDaysTotal, 4);
  assert.equal(session.rollbackSnapshot.successfulWeeksTotal, 1);
});

test.after(async () => {
  await cleanup();
});
