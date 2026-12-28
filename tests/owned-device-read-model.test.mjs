import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

let readModel;
let subscriptions;
let cleanup = async () => undefined;

before(async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "addone-owned-device-read-model-"));
  cleanup = async () => rm(tempDir, { force: true, recursive: true });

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
      compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
      fileName: sourcePath,
    });
    return writeModule(outputFile, transpiled.outputText);
  }

  await writeModule(
    "stub-board.mjs",
    "export function resolveHabitStartLocalDate(device) { return device.habitStartedOnLocal ?? null; }\n",
  );
  await writeModule("stub-runtime-board-projection.mjs", "export function startOfWeek(date) { return date; }\n");
  await transpileIntoTemp(path.resolve("types/addone.ts"), "types-addone.mjs");
  await transpileIntoTemp(path.resolve("lib/device-history-view.ts"), "device-history-view.mjs", [
    ["@/lib/board", "./stub-board.mjs"],
    ["@/lib/runtime-board-projection", "./stub-runtime-board-projection.mjs"],
    ["@/types/addone", "./types-addone.mjs"],
  ]);
  await transpileIntoTemp(path.resolve("lib/device-recovery.ts"), "device-recovery.mjs", [
    ["@/lib/owned-boards", "./owned-boards.mjs"],
    ["@/types/addone", "./types-addone.mjs"],
  ]);
  await transpileIntoTemp(path.resolve("lib/owned-boards.ts"), "owned-boards.mjs");
  const readModelPath = await transpileIntoTemp(path.resolve("lib/owned-device-read-model.ts"), "owned-device-read-model.mjs", [
    ["@/lib/device-history-view", "./device-history-view.mjs"],
    ["@/lib/device-recovery", "./device-recovery.mjs"],
    ["@/lib/owned-boards", "./owned-boards.mjs"],
    ["@/types/addone", "./types-addone.mjs"],
  ]);
  const subscriptionsPath = await transpileIntoTemp(
    path.resolve("lib/owned-device-subscriptions.ts"),
    "owned-device-subscriptions.mjs",
  );

  readModel = await import(pathToFileURL(readModelPath).href);
  subscriptions = await import(pathToFileURL(subscriptionsPath).href);
});

after(async () => {
  await cleanup();
});

const A = "device-a";
const B = "device-b";
const TODAY = "2026-04-07";
const WEEK_START = "2026-04-06";
const NOW = 1_000_000;

// One week, two days: Monday (done) and today, Tuesday (not done).
function makeDevice(overrides = {}) {
  return {
    accountRemovalState: "active",
    boardId: "board-a",
    dailyMinimum: "Ten minutes",
    dateGrid: [[WEEK_START, TODAY]],
    days: [[true, false]],
    habitStartedOnLocal: WEEK_START,
    historyEraStartedAt: "2026-04-06T00:00:00.000Z",
    id: A,
    isLive: true,
    isProjectedBeyondSnapshot: false,
    lastSeenAt: "seen-0",
    lastSnapshotAt: "snap-0",
    lastSyncAt: "sync-0",
    logicalToday: TODAY,
    name: "Badminton",
    needsSnapshotRefresh: false,
    paletteId: "classic",
    recordedDaysTotal: 4,
    recoveryState: "ready",
    resetTime: "00:00",
    runtimeRevision: 10,
    successfulWeeksTotal: 1,
    syncState: "online",
    timezone: "UTC",
    today: { dayIndex: 1, weekIndex: 0 },
    weekStart: "monday",
    weekTargets: [5],
    weeklyTarget: 5,
    ...overrides,
  };
}

function makeOverlays(overrides = {}) {
  return {
    activeDeviceId: null,
    connectivityIssueByDevice: {},
    hiddenRemovingDeviceIds: {},
    isSetupOpen: false,
    lastReadyByDevice: {},
    onboardingDeviceId: null,
    onboardingSessionId: null,
    pendingMirrorByDevice: {},
    recoveryNeededRevisionByDevice: {},
    todayToggleSessionByDevice: {},
    ...overrides,
  };
}

function resolve({ fetched = [makeDevice()], loaded = true, mode = "cloud", now = NOW, overlays = {} } = {}) {
  return readModel.resolveOwnedDeviceReadModel({ fetched, loaded, mode, now, overlays: makeOverlays(overlays) });
}

function issue(overrides = {}) {
  return {
    lastSeenAt: "seen-0",
    lastSnapshotAt: "snap-0",
    lastSyncAt: "sync-0",
    markedAt: NOW,
    phase: "checking",
    ...overrides,
  };
}

function session(overrides = {}) {
  return {
    confirmedAt: null,
    desiredState: true,
    localDate: TODAY,
    optimisticSnapshot: { days: [[true, true]], recordedDaysTotal: 5, successfulWeeksTotal: 1 },
    phase: "applying",
    rollbackSnapshot: { days: [[true, false]], recordedDaysTotal: 4, successfulWeeksTotal: 1 },
    startedAt: NOW,
    ...overrides,
  };
}

function runTable(name, cases, check) {
  for (const row of cases) {
    test(`${name}: ${row.name}`, () => check(row));
  }
}

// ---------------------------------------------------------------------------------------------
// Steps 1, 2: which boards are listed
// ---------------------------------------------------------------------------------------------

runTable(
  "listing",
  [
    { name: "a plain board is listed", expected: [A] },
    {
      name: "a board still finalising onboarding is not listed",
      fetched: [makeDevice({ pendingOnboardingFinalization: true })],
      expected: [],
    },
    {
      name: "a board finalising onboarding is listed while the setup page is open for it",
      fetched: [makeDevice({ pendingOnboardingFinalization: true })],
      overlays: { isSetupOpen: true, onboardingDeviceId: A, onboardingSessionId: "session-1" },
      expected: [A],
    },
    {
      // The app was closed during setup and opened again: Home asks to finish it.
      name: "a board finalising onboarding is not listed without the setup page, also with its session kept",
      fetched: [makeDevice({ pendingOnboardingFinalization: true }), makeDevice({ id: B })],
      overlays: { onboardingDeviceId: A, onboardingSessionId: "session-1" },
      expected: [B],
    },
    {
      name: "a matching onboarding device without a session id does not list it",
      fetched: [makeDevice({ pendingOnboardingFinalization: true })],
      overlays: { isSetupOpen: true, onboardingDeviceId: A, onboardingSessionId: null },
      expected: [],
    },
    {
      name: "another board's onboarding session does not list it",
      fetched: [makeDevice({ pendingOnboardingFinalization: true })],
      overlays: { isSetupOpen: true, onboardingDeviceId: B, onboardingSessionId: "session-1" },
      expected: [],
    },
    {
      name: "a board being removed is not listed",
      overlays: { hiddenRemovingDeviceIds: { [A]: true } },
      expected: [],
    },
    {
      name: "hidden-while-removing wins over the onboarding exception",
      fetched: [makeDevice({ pendingOnboardingFinalization: true })],
      overlays: { hiddenRemovingDeviceIds: { [A]: true }, isSetupOpen: true, onboardingDeviceId: A, onboardingSessionId: "session-1" },
      expected: [],
    },
    {
      name: "demo mode lists everything, whatever the stores hold",
      mode: "demo",
      fetched: [makeDevice({ pendingOnboardingFinalization: true }), makeDevice({ id: B })],
      overlays: { hiddenRemovingDeviceIds: { [B]: true } },
      expected: [A, B],
    },
  ],
  ({ expected, fetched, mode, overlays }) => {
    const model = resolve({ fetched, mode, overlays });
    assert.deepEqual(
      model.devices.map((device) => device.id),
      expected,
    );
    // allDevices is always the fetched list, untouched.
    assert.equal(model.allDevices, fetched ?? model.allDevices);
  },
);

// ---------------------------------------------------------------------------------------------
// Step 3: conflict recovery
// ---------------------------------------------------------------------------------------------

runTable(
  "conflict recovery",
  [
    { name: "marked revision still current, live", device: {}, mark: 10, expected: ["needs_recovery", "syncing"] },
    {
      name: "marked revision still current, not live",
      device: { isLive: false, syncState: "offline" },
      mark: 10,
      expected: ["needs_recovery", "offline"],
    },
    { name: "the board moved past the marked revision", device: { runtimeRevision: 11 }, mark: 10, expected: ["ready", "online"] },
    { name: "no mark", device: {}, mark: undefined, expected: ["ready", "online"] },
    {
      name: "a board leaving the account is left alone",
      device: { accountRemovalState: "pending_device_reset" },
      mark: 10,
      expected: ["ready", "online"],
    },
    {
      name: "a board the cloud already calls recovering is left alone",
      device: { recoveryState: "recovering" },
      mark: 10,
      expected: ["recovering", "online"],
    },
  ],
  ({ device, expected, mark }) => {
    const model = resolve({
      fetched: [makeDevice(device)],
      overlays: { recoveryNeededRevisionByDevice: mark === undefined ? {} : { [A]: mark } },
    });
    assert.deepEqual([model.devices[0].recoveryState, model.devices[0].syncState], expected);
  },
);

// ---------------------------------------------------------------------------------------------
// Step 4: connectivity issue
// ---------------------------------------------------------------------------------------------

runTable(
  "connectivity issue",
  [
    { name: "young check shows syncing", device: { isLive: false, syncState: "offline" }, issue: issue(), expected: "syncing" },
    {
      name: "one millisecond short of the checking window still shows syncing",
      device: { isLive: false, syncState: "offline" },
      issue: issue({ markedAt: NOW - 9_999 }),
      expected: "syncing",
    },
    {
      name: "after the checking window a board the cloud no longer calls live shows its own state",
      device: { isLive: false, syncState: "offline" },
      issue: issue({ markedAt: NOW - 10_000 }),
      expected: "offline",
    },
    {
      name: "after the checking window a board the cloud still calls live shows syncing",
      device: { isLive: true, syncState: "online" },
      issue: issue({ markedAt: NOW - 10_000 }),
      expected: "syncing",
    },
    {
      name: "a confirmed issue skips the checking window",
      device: { isLive: false, syncState: "offline" },
      issue: issue({ phase: "confirmed" }),
      expected: "offline",
    },
    {
      name: "a confirmed issue on a board the cloud still calls live shows syncing",
      device: { isLive: true, syncState: "online" },
      issue: issue({ phase: "confirmed" }),
      expected: "syncing",
    },
    { name: "last-seen moved since the mark", device: { lastSeenAt: "seen-1" }, issue: issue(), expected: "online" },
    { name: "snapshot time moved since the mark", device: { lastSnapshotAt: "snap-1" }, issue: issue(), expected: "online" },
    { name: "sync time moved since the mark", device: { lastSyncAt: "sync-1" }, issue: issue(), expected: "online" },
    {
      name: "missing timestamps equal a mark that recorded none",
      device: { lastSeenAt: undefined, lastSyncAt: undefined },
      issue: issue({ lastSeenAt: null, lastSyncAt: null }),
      expected: "syncing",
    },
    {
      name: "a board that is not ready is left alone",
      device: { recoveryState: "needs_recovery", syncState: "offline" },
      issue: issue(),
      expected: "offline",
    },
    {
      name: "a board leaving the account is left alone",
      device: { accountRemovalState: "pending_device_reset" },
      issue: issue(),
      expected: "online",
    },
    { name: "no issue", device: {}, issue: undefined, expected: "online" },
  ],
  ({ device, expected, issue: mark }) => {
    const model = resolve({ fetched: [makeDevice(device)], overlays: { connectivityIssueByDevice: { [A]: mark } } });
    assert.equal(model.devices[0].syncState, expected);
    assert.equal(model.devices[0].recoveryState, device.recoveryState ?? "ready");
  },
);

test("conflict recovery wins over a connectivity issue on the same board", () => {
  const model = resolve({
    fetched: [makeDevice({ isLive: false, syncState: "offline" })],
    overlays: {
      // A young check alone would show syncing.
      connectivityIssueByDevice: { [A]: issue() },
      recoveryNeededRevisionByDevice: { [A]: 10 },
    },
  });

  assert.equal(model.devices[0].recoveryState, "needs_recovery");
  assert.equal(model.devices[0].syncState, "offline");
});

// ---------------------------------------------------------------------------------------------
// Step 5: last ready state
// ---------------------------------------------------------------------------------------------

test("a recovering board keeps the content it last showed while ready", () => {
  const lastReady = makeDevice({ days: [[true, true]], name: "Before", recordedDaysTotal: 9, syncState: "syncing" });
  const recovering = makeDevice({ days: [[false, false]], name: "", recordedDaysTotal: 0, recoveryState: "recovering", syncState: "offline" });
  const model = resolve({ fetched: [recovering], overlays: { lastReadyByDevice: { [A]: lastReady } } });

  assert.deepEqual(model.devices[0].days, [[true, true]]);
  assert.equal(model.devices[0].name, "Before");
  assert.equal(model.devices[0].recordedDaysTotal, 9);
  // State fields stay the board's own.
  assert.equal(model.devices[0].recoveryState, "recovering");
  assert.equal(model.devices[0].syncState, "offline");
});

runTable(
  "last ready state is left out",
  [
    { name: "when nothing was remembered", device: { recoveryState: "recovering" }, lastReady: undefined },
    { name: "when the board is ready", device: {}, lastReady: { name: "Before" } },
    { name: "when the board needs recovery", device: { recoveryState: "needs_recovery" }, lastReady: { name: "Before" } },
    {
      name: "when the board is leaving the account",
      device: { accountRemovalState: "pending_device_reset", recoveryState: "recovering" },
      lastReady: { name: "Before" },
    },
  ],
  ({ device, lastReady }) => {
    const model = resolve({
      fetched: [makeDevice(device)],
      overlays: { lastReadyByDevice: lastReady ? { [A]: makeDevice(lastReady) } : {} },
    });
    assert.equal(model.devices[0].name, "Badminton");
  },
);

test("the next last-ready state remembers ready boards as listed, keeps the rest and forgets unlisted boards", () => {
  const rememberedB = makeDevice({ id: B, name: "B before" });
  const model = resolve({
    fetched: [
      makeDevice({ isLive: false, syncState: "offline" }),
      makeDevice({ id: B, recoveryState: "recovering" }),
      makeDevice({ id: "device-c", recoveryState: "needs_recovery" }),
    ],
    overlays: {
      connectivityIssueByDevice: { [A]: issue() },
      lastReadyByDevice: { [B]: rememberedB, "device-gone": makeDevice({ id: "device-gone" }) },
    },
  });

  assert.deepEqual(Object.keys(model.nextLastReadyByDevice).sort(), [A, B]);
  // Remembered after the connectivity overlay, before last-ready preservation.
  assert.equal(model.nextLastReadyByDevice[A].syncState, "syncing");
  assert.equal(model.nextLastReadyByDevice[B], rememberedB);
});

test("a board shown as needs_recovery by a conflict mark is not remembered as ready", () => {
  const remembered = makeDevice({ name: "Before" });
  const model = resolve({
    overlays: { lastReadyByDevice: { [A]: remembered }, recoveryNeededRevisionByDevice: { [A]: 10 } },
  });

  assert.equal(model.nextLastReadyByDevice[A], remembered);
});

test("last ready state across renders: remembered while ready, shown while recovering, replaced once ready again", () => {
  let lastReadyByDevice = {};
  const render = (device) => {
    const model = resolve({ fetched: device ? [device] : [], overlays: { lastReadyByDevice } });
    lastReadyByDevice = model.nextLastReadyByDevice;
    return model.devices[0] ?? null;
  };

  // Ready: shown as fetched, and remembered for the next render.
  assert.equal(render(makeDevice({ name: "Before", runtimeRevision: 10 })).name, "Before");
  // Recovering: the board content is the remembered one, on every render until it is ready.
  assert.equal(render(makeDevice({ name: "", recoveryState: "recovering", runtimeRevision: 11 })).name, "Before");
  assert.equal(render(makeDevice({ name: "Half restored", recoveryState: "recovering", runtimeRevision: 12 })).name, "Before");
  // Ready again: the new content shows at once and replaces what is remembered.
  assert.equal(render(makeDevice({ name: "After", runtimeRevision: 13 })).name, "After");
  assert.equal(render(makeDevice({ name: "", recoveryState: "recovering", runtimeRevision: 14 })).name, "After");
  // Gone from the list: forgotten, so a later recovery starts with nothing remembered.
  assert.equal(render(null), null);
  assert.equal(render(makeDevice({ name: "", recoveryState: "recovering", runtimeRevision: 15 })).name, "");
});

// ---------------------------------------------------------------------------------------------
// Step 6: the active board
// ---------------------------------------------------------------------------------------------

runTable(
  "active board",
  [
    { name: "the selected board", activeDeviceId: B, expected: B },
    { name: "the first listed board when nothing is selected", activeDeviceId: null, expected: A },
    { name: "the first listed board when the selection is not listed", activeDeviceId: "device-gone", expected: A },
    {
      name: "the first listed board when the selected board is hidden while removing",
      activeDeviceId: A,
      hidden: { [A]: true },
      expected: B,
    },
    { name: "none when nothing is listed", activeDeviceId: A, fetched: [], expected: null },
  ],
  ({ activeDeviceId, expected, fetched, hidden }) => {
    const model = resolve({
      fetched: fetched ?? [makeDevice(), makeDevice({ id: B })],
      overlays: { activeDeviceId, hiddenRemovingDeviceIds: hidden ?? {} },
    });
    assert.equal(model.activeDevice?.id ?? null, expected);
  },
);

// ---------------------------------------------------------------------------------------------
// Steps 7, 8: the board as displayed
// ---------------------------------------------------------------------------------------------

runTable(
  "displayed board",
  [
    {
      name: "no overlays: the board itself",
      overlays: {},
      expected: { days: [[true, false]], freshnessState: "fully_settled", name: "Badminton", recordedDaysTotal: 4 },
    },
    {
      name: "a stale projection is reported when nothing is pending",
      device: { needsSnapshotRefresh: true },
      overlays: {},
      expected: { days: [[true, false]], freshnessState: "projected_stale", name: "Badminton", recordedDaysTotal: 4 },
    },
    {
      name: "pending mirror",
      overlays: { pendingMirror: { currentWeekStart: WEEK_START, days: [[false, false]], name: "Squash", recordedDaysTotal: 0 } },
      expected: { days: [[false, false]], freshnessState: "mirror_pending", name: "Squash", recordedDaysTotal: 0 },
    },
    {
      name: "a pending mirror made for another week is not shown, but still reported as pending",
      overlays: { pendingMirror: { currentWeekStart: "2026-03-30", days: [[false, false]], name: "Squash" } },
      expected: { days: [[true, false]], freshnessState: "mirror_pending", name: "Badminton", recordedDaysTotal: 4 },
    },
    {
      name: "today toggle session",
      overlays: { todayToggleSession: session() },
      expected: { days: [[true, true]], freshnessState: "fully_settled", name: "Badminton", recordedDaysTotal: 5 },
    },
    {
      name: "a reverting session shows the rollback",
      device: { days: [[true, true]], recordedDaysTotal: 5 },
      overlays: { todayToggleSession: session({ phase: "reverting" }) },
      expected: { days: [[true, false]], freshnessState: "fully_settled", name: "Badminton", recordedDaysTotal: 4 },
    },
    {
      name: "a session made for another local day is not shown",
      overlays: { todayToggleSession: session({ localDate: "2026-04-06" }) },
      expected: { days: [[true, false]], freshnessState: "fully_settled", name: "Badminton", recordedDaysTotal: 4 },
    },
    {
      name: "pending mirror and toggle session: the session wins days and totals, the mirror keeps the rest",
      overlays: {
        pendingMirror: { currentWeekStart: WEEK_START, days: [[false, false]], name: "Squash", recordedDaysTotal: 0 },
        todayToggleSession: session(),
      },
      expected: { days: [[true, true]], freshnessState: "mirror_pending", name: "Squash", recordedDaysTotal: 5 },
    },
    {
      name: "without a toggle session (history editor): mirror only",
      overlays: { pendingMirror: { currentWeekStart: WEEK_START, name: "Squash" } },
      expected: { days: [[true, false]], freshnessState: "mirror_pending", name: "Squash", recordedDaysTotal: 4 },
    },
  ],
  ({ device, expected, overlays }) => {
    const view = readModel.displayOwnedDevice(makeDevice(device), overlays);
    assert.deepEqual(
      {
        days: view.device.days,
        freshnessState: view.freshnessState,
        name: view.device.name,
        recordedDaysTotal: view.recordedDaysTotal,
      },
      expected,
    );
    assert.equal(view.device.recordedDaysTotal, expected.recordedDaysTotal);
  },
);

test("a board with nothing to overlay is displayed as the very same object", () => {
  const device = makeDevice();
  assert.equal(readModel.displayOwnedDevice(device, {}).device, device);
  assert.equal(readModel.displayOwnedDevice(device, { pendingMirror: { currentWeekStart: "2026-03-30", name: "Squash" } }).device, device);
});

test("the displayed week figures follow the toggle session", () => {
  const view = readModel.displayOwnedDevice(makeDevice({ weekTargets: [2], weeklyTarget: 2 }), { todayToggleSession: session() });

  assert.equal(view.currentWeekCompleted, 2);
  assert.equal(view.currentWeekTarget, 2);
  assert.equal(view.isCurrentWeekSuccessful, true);
});

function displayedById({ deviceId, fetched, overlays }) {
  const full = makeOverlays(overlays);
  const model = readModel.resolveOwnedDeviceReadModel({ fetched, loaded: true, mode: "cloud", now: NOW, overlays: full });
  return readModel.displayOwnedDeviceById(model, full, deviceId);
}

test("recovery, pending mirror and toggle session together: each keeps its own fields", () => {
  const view = displayedById({
    deviceId: A,
    fetched: [makeDevice({ isLive: false, syncState: "offline" })],
    overlays: {
      connectivityIssueByDevice: { [A]: issue() },
      pendingMirrorByDevice: { [A]: { currentWeekStart: WEEK_START, name: "Squash" } },
      recoveryNeededRevisionByDevice: { [A]: 10 },
      todayToggleSessionByDevice: { [A]: session() },
    },
  });

  assert.equal(view.device.recoveryState, "needs_recovery");
  assert.equal(view.device.syncState, "offline");
  assert.equal(view.device.name, "Squash");
  assert.deepEqual(view.device.days, [[true, true]]);
  assert.equal(view.recordedDaysTotal, 5);
});

test("a pending mirror is shown on top of a recovering board's last ready state", () => {
  const view = displayedById({
    deviceId: A,
    fetched: [makeDevice({ days: [[false, false]], name: "", recoveryState: "recovering" })],
    overlays: {
      lastReadyByDevice: { [A]: makeDevice({ dailyMinimum: "Before minimum", name: "Before" }) },
      pendingMirrorByDevice: { [A]: { currentWeekStart: WEEK_START, days: [[true, true]] } },
    },
  });

  assert.deepEqual(view.device.days, [[true, true]]);
  assert.equal(view.device.name, "Before");
  assert.equal(view.device.dailyMinimum, "Before minimum");
  assert.equal(view.device.recoveryState, "recovering");
});

test("a pending mirror's week is checked against the recovering board's last ready week", () => {
  const view = displayedById({
    deviceId: A,
    fetched: [makeDevice({ dateGrid: [["2026-04-13", "2026-04-14"]], recoveryState: "recovering" })],
    overlays: {
      lastReadyByDevice: { [A]: makeDevice() },
      pendingMirrorByDevice: { [A]: { currentWeekStart: WEEK_START, name: "Squash" } },
    },
  });

  assert.equal(view.device.name, "Squash");
});

test("each board gets its own pending mirror and toggle session", () => {
  const overlays = {
    pendingMirrorByDevice: { [B]: { name: "Squash" } },
    todayToggleSessionByDevice: { [A]: session() },
  };
  const fetched = [makeDevice(), makeDevice({ id: B })];

  const first = displayedById({ deviceId: A, fetched, overlays });
  const second = displayedById({ deviceId: B, fetched, overlays });

  assert.deepEqual([first.device.name, first.device.days], ["Badminton", [[true, true]]]);
  assert.deepEqual([second.device.name, second.device.days], ["Squash", [[true, false]]]);
});

runTable(
  "displayed board by id",
  [
    { name: "an unknown id falls back to the active board", deviceId: "device-gone", activeDeviceId: B, expected: B },
    { name: "no id falls back to the active board", deviceId: undefined, activeDeviceId: B, expected: B },
    { name: "a board hidden while removing falls back to the active board", deviceId: A, hidden: { [A]: true }, expected: B },
    { name: "nothing listed displays nothing", deviceId: A, fetched: [], expected: null },
  ],
  ({ activeDeviceId = null, deviceId, expected, fetched, hidden = {} }) => {
    const view = displayedById({
      deviceId,
      fetched: fetched ?? [makeDevice(), makeDevice({ id: B })],
      overlays: { activeDeviceId, hiddenRemovingDeviceIds: hidden },
    });
    assert.equal(view?.device.id ?? null, expected);
  },
);

// ---------------------------------------------------------------------------------------------
// Cleanup decisions
// ---------------------------------------------------------------------------------------------

runTable(
  "stale conflict recovery marks",
  [
    { name: "kept while the marked revision is still current", device: {}, stale: false },
    { name: "dropped when the board moved to another revision", device: { runtimeRevision: 11 }, stale: true },
    { name: "dropped when the cloud itself reports a recovery state", device: { recoveryState: "needs_recovery" }, stale: true },
    { name: "dropped when the board is leaving the account", device: { accountRemovalState: "pending_device_reset" }, stale: true },
    { name: "dropped when the board is gone", fetched: [], stale: true },
    { name: "dropped when the board is hidden while removing", device: {}, hidden: { [A]: true }, stale: true },
    { name: "kept in demo mode whatever the board says", device: { runtimeRevision: 11 }, mode: "demo", stale: false },
  ],
  ({ device, fetched, hidden = {}, mode, stale }) => {
    const model = resolve({
      fetched: fetched ?? [makeDevice(device)],
      mode,
      overlays: { hiddenRemovingDeviceIds: hidden, recoveryNeededRevisionByDevice: { [A]: 10 } },
    });
    assert.deepEqual(model.stale.conflictRecoveryMarks, stale ? [A] : []);
  },
);

runTable(
  "marks of boards being removed",
  [
    { name: "kept until the board has left", device: {}, stale: false },
    { name: "kept while it is being reset", device: { accountRemovalState: "pending_device_reset", pendingOnboardingFinalization: true }, stale: false },
    // Otherwise Home would neither show the board nor offer to finish its setup, and load forever.
    { name: "dropped once the board joined again", device: { pendingOnboardingFinalization: true }, stale: true },
    { name: "kept while there is no answer yet", device: { pendingOnboardingFinalization: true }, loaded: false, stale: false },
  ],
  ({ device, loaded, stale }) => {
    const model = resolve({ fetched: [makeDevice(device)], loaded, overlays: { hiddenRemovingDeviceIds: { [A]: true } } });
    assert.deepEqual(model.stale.hiddenRemovals, stale ? [A] : []);
    assert.deepEqual(model.devices, []);
  },
);

runTable(
  "stale connectivity issues",
  [
    { name: "kept while nothing moved", device: {}, stale: false },
    { name: "kept after the checking window, too", device: {}, issue: issue({ markedAt: NOW - 60_000 }), stale: false },
    { name: "dropped when a timestamp moved", device: { lastSeenAt: "seen-1" }, stale: true },
    { name: "dropped when the board is no longer ready", device: { recoveryState: "recovering" }, stale: true },
    { name: "dropped when the board is leaving the account", device: { accountRemovalState: "pending_device_reset" }, stale: true },
    { name: "dropped when the board is gone", fetched: [], stale: true },
    { name: "dropped when the entry is empty", device: {}, issue: undefined, stale: true },
    { name: "kept in demo mode", device: { lastSeenAt: "seen-1" }, mode: "demo", stale: false },
  ],
  ({ device, fetched, mode, stale, ...row }) => {
    const model = resolve({
      fetched: fetched ?? [makeDevice(device)],
      mode,
      overlays: { connectivityIssueByDevice: { [A]: "issue" in row ? row.issue : issue() } },
    });
    assert.deepEqual(model.stale.connectivityIssues, stale ? [A] : []);
  },
);

test("a conflict mark does not make the connectivity issue stale: staleness is judged on the fetched board", () => {
  const model = resolve({
    overlays: { connectivityIssueByDevice: { [A]: issue() }, recoveryNeededRevisionByDevice: { [A]: 10 } },
  });

  assert.equal(model.devices[0].recoveryState, "needs_recovery");
  assert.deepEqual(model.stale.connectivityIssues, []);
  assert.deepEqual(model.stale.conflictRecoveryMarks, []);
});

runTable(
  "stale pending mirrors",
  [
    { name: "kept while the board has not caught up", device: {}, mirror: { currentWeekStart: WEEK_START, name: "Squash" }, stale: false },
    { name: "dropped when the board matches it", device: { name: "Squash" }, mirror: { currentWeekStart: WEEK_START, name: "Squash" }, stale: true },
    { name: "dropped when it was made for another week", device: {}, mirror: { currentWeekStart: "2026-03-30", name: "Squash" }, stale: true },
    {
      name: "kept when the board has no date grid to compare weeks with",
      device: { dateGrid: undefined },
      mirror: { currentWeekStart: WEEK_START, name: "Squash" },
      stale: false,
    },
    { name: "dropped when the board is gone", fetched: [], mirror: { name: "Squash" }, stale: true },
    { name: "dropped when the entry is empty", device: {}, mirror: undefined, stale: true },
    { name: "kept in demo mode", device: { name: "Squash" }, mirror: { name: "Squash" }, mode: "demo", stale: false },
    {
      name: "judged on the last ready state while the board recovers: kept although the raw board matches",
      device: { name: "Squash", recoveryState: "recovering" },
      lastReady: makeDevice(),
      mirror: { currentWeekStart: WEEK_START, name: "Squash" },
      stale: false,
    },
    {
      name: "a recovering board with nothing remembered is judged as fetched",
      device: { name: "Squash", recoveryState: "recovering" },
      mirror: { currentWeekStart: WEEK_START, name: "Squash" },
      stale: true,
    },
  ],
  ({ device, fetched, lastReady, mirror, mode, stale }) => {
    const model = resolve({
      fetched: fetched ?? [makeDevice(device)],
      mode,
      overlays: { lastReadyByDevice: lastReady ? { [A]: lastReady } : {}, pendingMirrorByDevice: { [A]: mirror } },
    });
    assert.deepEqual(model.stale.pendingMirrors, stale ? [A] : []);
  },
);

runTable(
  "stale today toggle sessions",
  [
    { name: "kept while the board has not confirmed", device: {}, session: session(), stale: false },
    { name: "dropped when the board shows the optimistic state", device: { days: [[true, true]], recordedDaysTotal: 5 }, session: session(), stale: true },
    {
      name: "kept when the cell matches but the totals have not caught up",
      device: { days: [[true, true]], recordedDaysTotal: 4 },
      session: session(),
      stale: false,
    },
    { name: "a reverting session is dropped when the board shows the rollback", device: {}, session: session({ phase: "reverting" }), stale: true },
    { name: "dropped when the board's day rolled over", device: {}, session: session({ localDate: "2026-04-06" }), stale: true },
    { name: "dropped when the board has no date grid", device: { dateGrid: undefined }, session: session(), stale: true },
    { name: "dropped when the board is gone", fetched: [], session: session(), stale: true },
    { name: "an empty entry is ignored", device: {}, session: undefined, stale: false },
    { name: "also judged in demo mode", device: {}, session: session({ localDate: "2026-04-06" }), mode: "demo", stale: true },
  ],
  ({ device, fetched, mode, session: entry, stale }) => {
    const model = resolve({
      fetched: fetched ?? [makeDevice(device)],
      mode,
      overlays: { todayToggleSessionByDevice: { [A]: entry } },
    });
    assert.deepEqual(model.stale.todayToggleSessions, stale ? [A] : []);
  },
);

test("a toggle session and a pending mirror on one board are judged independently", () => {
  const model = resolve({
    fetched: [makeDevice({ days: [[true, true]], recordedDaysTotal: 5 })],
    overlays: {
      pendingMirrorByDevice: { [A]: { currentWeekStart: WEEK_START, name: "Squash" } },
      todayToggleSessionByDevice: { [A]: session() },
    },
  });

  assert.deepEqual(model.stale.todayToggleSessions, [A]);
  assert.deepEqual(model.stale.pendingMirrors, []);
});

test("nothing is stale and nothing changes for a settled list", () => {
  const model = resolve({ overlays: { activeDeviceId: A } });

  assert.deepEqual(model.stale, { conflictRecoveryMarks: [], connectivityIssues: [], hiddenRemovals: [], pendingMirrors: [], todayToggleSessions: [] });
  assert.equal(model.activeDeviceIdCorrection, null);
});

// Cold start: the persisted conflict marks and selected board must survive until the list is
// actually loaded. "Not loaded" covers the first fetch in flight and a first fetch that failed
// with nothing cached (the hook passes loaded = query has data); "loaded and empty" is an
// account that really has no boards, which is still cleaned up.
const EVERY_ENTRY_ON_A = {
  activeDeviceId: A,
  connectivityIssueByDevice: { [A]: issue() },
  pendingMirrorByDevice: { [A]: { name: "Squash" } },
  recoveryNeededRevisionByDevice: { [A]: 10 },
  todayToggleSessionByDevice: { [A]: session() },
};
const NOTHING_STALE = { conflictRecoveryMarks: [], connectivityIssues: [], hiddenRemovals: [], pendingMirrors: [], todayToggleSessions: [] };
const EVERYTHING_ON_A_STALE = {
  conflictRecoveryMarks: [A],
  connectivityIssues: [A],
  hiddenRemovals: [],
  pendingMirrors: [A],
  todayToggleSessions: [A],
};

runTable(
  "cleanup by list load state",
  [
    {
      name: "not loaded yet (first fetch in flight): nothing is stale and the selection is kept",
      fetched: [],
      loaded: false,
      expectedStale: NOTHING_STALE,
      expectedCorrection: null,
    },
    {
      name: "errored with no data: nothing is stale and the selection is kept",
      fetched: [],
      loaded: false,
      expectedStale: NOTHING_STALE,
      expectedCorrection: null,
    },
    {
      name: "loaded and empty: every entry is stale and the selection is cleared",
      fetched: [],
      loaded: true,
      expectedStale: EVERYTHING_ON_A_STALE,
      expectedCorrection: { deviceId: null },
    },
    {
      name: "loaded without the selected board: its entries are stale and the selection moves to the first board",
      fetched: [makeDevice({ id: B })],
      loaded: true,
      expectedStale: EVERYTHING_ON_A_STALE,
      expectedCorrection: { deviceId: B },
    },
    {
      name: "loaded with the selected board: nothing is stale and the selection is kept",
      fetched: [makeDevice()],
      loaded: true,
      expectedStale: NOTHING_STALE,
      expectedCorrection: null,
    },
    {
      name: "not loaded with nothing selected: no correction to the first board either",
      fetched: [],
      loaded: false,
      overlays: { activeDeviceId: null },
      expectedStale: NOTHING_STALE,
      expectedCorrection: null,
    },
  ],
  ({ expectedCorrection, expectedStale, fetched, loaded, overlays = {} }) => {
    const model = resolve({ fetched, loaded, overlays: { ...EVERY_ENTRY_ON_A, ...overlays } });
    assert.deepEqual(model.stale, expectedStale);
    assert.deepEqual(model.activeDeviceIdCorrection, expectedCorrection);
  },
);

test("not loaded still displays nothing: no active board while the list is unknown", () => {
  const model = resolve({ fetched: [], loaded: false, overlays: EVERY_ENTRY_ON_A });
  assert.equal(model.activeDevice, null);
  assert.deepEqual(model.devices, []);
});

test("the owner hook reads the load state from the query's data, not its status", async () => {
  const source = await readFile(path.resolve("hooks/use-devices.ts"), "utf8");
  assert.match(source, /hasAnswer = devicesQuery\.data !== undefined && devicesQuery\.dataUpdatedAt > 0;/);
  assert.match(source, /loaded: mode === "demo" \|\| hasAnswer/);
});

runTable(
  "selected board correction",
  [
    { name: "none when the selection is listed", activeDeviceId: B, expected: null },
    { name: "the first listed board when nothing is selected", activeDeviceId: null, expected: { deviceId: A } },
    { name: "the first listed board when the selection is not listed", activeDeviceId: "device-gone", expected: { deviceId: A } },
    { name: "cleared when nothing is listed", activeDeviceId: A, fetched: [], expected: { deviceId: null } },
    { name: "none when nothing is listed and nothing is selected", activeDeviceId: null, fetched: [], expected: null },
    { name: "never in demo mode", activeDeviceId: "device-gone", mode: "demo", expected: null },
  ],
  ({ activeDeviceId, expected, fetched, mode }) => {
    const model = resolve({ fetched: fetched ?? [makeDevice(), makeDevice({ id: B })], mode, overlays: { activeDeviceId } });
    assert.deepEqual(model.activeDeviceIdCorrection, expected);
  },
);

test("the read model changes none of its inputs", () => {
  const fetched = [makeDevice({ isLive: false }), makeDevice({ id: B, recoveryState: "recovering" })];
  const overlays = makeOverlays({
    connectivityIssueByDevice: { [A]: issue() },
    lastReadyByDevice: { [B]: makeDevice({ id: B }) },
    pendingMirrorByDevice: { [A]: { name: "Squash" } },
    recoveryNeededRevisionByDevice: { [A]: 10 },
    todayToggleSessionByDevice: { [A]: session() },
  });
  const before = JSON.stringify({ fetched, overlays });

  const model = readModel.resolveOwnedDeviceReadModel({ fetched, loaded: true, mode: "cloud", now: NOW, overlays });
  readModel.displayOwnedDeviceById(model, overlays, A);

  assert.equal(JSON.stringify({ fetched, overlays }), before);
});

// ---------------------------------------------------------------------------------------------
// Subscription plan
// ---------------------------------------------------------------------------------------------

function describeChannel(channel) {
  return {
    bindings: channel.bindings.map(
      (binding) => `${binding.table}|${binding.filter}|${binding.refresh}${binding.revalidateSession ? "|revalidate" : ""}`,
    ),
    name: channel.name,
    refreshOnSubscribed: channel.refreshOnSubscribed,
  };
}

test("subscription ids key is sorted, de-duplicated and skips missing ids", () => {
  assert.equal(subscriptions.subscriptionIdsKey(["b", null, "a", "b", undefined, ""]), "a,b");
  assert.equal(subscriptions.subscriptionIdsKey([]), "");
});

runTable(
  "user channel is not opened",
  [
    { name: "when signed out", params: { signedIn: false } },
    { name: "before the legal documents are accepted", params: { legalAccepted: false } },
    { name: "without a user id", params: { userId: null } },
  ],
  ({ params }) => {
    assert.equal(
      subscriptions.planUserChannel({
        instanceId: "abc123-1",
        legalAccepted: true,
        listedDeviceIdsKey: "d1",
        signedIn: true,
        userId: "u1",
        ...params,
      }),
      null,
    );
  },
);

test("user channel: memberships always, devices and snapshots once boards are listed", () => {
  const withoutBoards = subscriptions.planUserChannel({
    instanceId: "abc123-1",
    legalAccepted: true,
    listedDeviceIdsKey: "",
    signedIn: true,
    userId: "u1",
  });
  assert.deepEqual(describeChannel(withoutBoards), {
    bindings: ["device_memberships|user_id=eq.u1|restart_in_flight|revalidate"],
    name: "addone-user:u1:abc123-1",
    refreshOnSubscribed: null,
  });

  const withBoards = subscriptions.planUserChannel({
    instanceId: "abc123-2",
    legalAccepted: true,
    listedDeviceIdsKey: "d1,d2",
    signedIn: true,
    userId: "u1",
  });
  assert.deepEqual(describeChannel(withBoards), {
    bindings: [
      "device_memberships|user_id=eq.u1|restart_in_flight|revalidate",
      "devices|id=in.(d1,d2)|restart_in_flight",
      "device_runtime_snapshots|device_id=in.(d1,d2)|restart_in_flight",
    ],
    name: "addone-user:u1:abc123-2",
    refreshOnSubscribed: null,
  });
});

runTable(
  "owned channels are not opened",
  [
    { name: "when signed out", params: { signedIn: false } },
    { name: "without a user id", params: { userId: undefined } },
  ],
  ({ params }) => {
    assert.deepEqual(
      subscriptions.planOwnedChannels({
        instanceId: "abc123",
        ownedDeviceIdsKey: "d1",
        signedIn: true,
        userId: "u1",
        ...params,
      }),
      [],
    );
  },
);

test("owned channels: one membership channel, one per device, each exactly once", () => {
  const channels = subscriptions.planOwnedChannels({
    instanceId: "abc123",
    ownedDeviceIdsKey: "d1,d2",
    signedIn: true,
    userId: "u1",
  });

  assert.deepEqual(channels.map(describeChannel), [
    {
      bindings: ["device_memberships|user_id=eq.u1|keep_in_flight"],
      name: "owned-devices-memberships:u1:abc123",
      refreshOnSubscribed: "keep_in_flight",
    },
    {
      bindings: ["devices|id=eq.d1|keep_in_flight", "device_runtime_snapshots|device_id=eq.d1|keep_in_flight"],
      name: "owned-device-runtime:d1:abc123",
      refreshOnSubscribed: null,
    },
    {
      bindings: ["devices|id=eq.d2|keep_in_flight", "device_runtime_snapshots|device_id=eq.d2|keep_in_flight"],
      name: "owned-device-runtime:d2:abc123",
      refreshOnSubscribed: null,
    },
  ]);
  assert.equal(new Set(channels.map((channel) => channel.name)).size, channels.length);
});

test("owned channels with no boards yet: the membership channel alone, so a first board is noticed", () => {
  const channels = subscriptions.planOwnedChannels({
    instanceId: "abc123",
    ownedDeviceIdsKey: "",
    signedIn: true,
    userId: "u1",
  });

  assert.deepEqual(
    channels.map((channel) => channel.name),
    ["owned-devices-memberships:u1:abc123"],
  );
});

test("two runs of the same plan share no channel name, so a re-created channel is never the one still leaving", () => {
  const plan = (instanceId) => [
    subscriptions.planUserChannel({ instanceId, legalAccepted: true, listedDeviceIdsKey: "d1", signedIn: true, userId: "u1" }),
    ...subscriptions.planOwnedChannels({ instanceId, ownedDeviceIdsKey: "d1", signedIn: true, userId: "u1" }),
  ];
  const first = plan("abc123-1");
  const second = plan("abc123-2");

  assert.equal(first.length, 3);
  // Same tables and filters...
  assert.deepEqual(
    first.map((channel) => describeChannel(channel).bindings),
    second.map((channel) => describeChannel(channel).bindings),
  );
  // ...under entirely different names.
  const firstNames = new Set(first.map((channel) => channel.name));
  assert.deepEqual(
    second.filter((channel) => firstNames.has(channel.name)),
    [],
  );
});

test("the provider takes a new instance id for every effect run that opens channels", async () => {
  const providerSource = await readFile(path.resolve("providers/cloud-realtime-provider.tsx"), "utf8");

  assert.equal([...providerSource.matchAll(/instanceId: nextInstanceId\(\)/g)].length, 2);
  assert.match(providerSource, /channelRunRef\.current \+= 1/);
});

// ---------------------------------------------------------------------------------------------
// One owner, one display path (source checks)
// ---------------------------------------------------------------------------------------------

test("the device hooks open no realtime channels; the provider is the only owner", async () => {
  const hookSource = await readFile(path.resolve("hooks/use-devices.ts"), "utf8");
  const providerSource = await readFile(path.resolve("providers/cloud-realtime-provider.tsx"), "utf8");

  assert.doesNotMatch(hookSource, /\.channel\(/);
  assert.doesNotMatch(hookSource, /getSupabaseClient/);
  assert.match(providerSource, /useOwnedDeviceListOwner\(\)/);
  assert.match(providerSource, /planUserChannel\(/);
  assert.match(providerSource, /planOwnedChannels\(/);
});

test("the store clean-up runs only in the list owner, not in useDevices", async () => {
  const hookSource = await readFile(path.resolve("hooks/use-devices.ts"), "utf8");
  const ownerStart = hookSource.indexOf("export function useOwnedDeviceListOwner()");
  const ownerEnd = hookSource.indexOf("export function useDisplayedDevice(");
  assert.ok(ownerStart > 0 && ownerEnd > ownerStart);

  const outsideOwner = hookSource.slice(0, ownerStart) + hookSource.slice(ownerEnd);
  assert.doesNotMatch(outsideOwner, /model\.stale/);
  assert.doesNotMatch(outsideOwner, /activeDeviceIdCorrection/);
  assert.match(hookSource.slice(ownerStart, ownerEnd), /model\.stale\.pendingMirrors/);
});

test("screens take the displayed board from the device hooks, not from the overlay stores", async () => {
  for (const screen of ["components/app/home-screen.tsx", "app/(app)/devices/[deviceId]/history.tsx"]) {
    const source = await readFile(path.resolve(screen), "utf8");

    assert.match(source, /useDisplayedDevice\(/, screen);
    assert.doesNotMatch(source, /device-history-sync-store/, screen);
    assert.doesNotMatch(source, /pendingMirrorByDevice|todayToggleSessionByDevice/, screen);
    assert.doesNotMatch(source, /resolveDeviceHistoryView|buildDeviceHistoryView/, screen);
  }
});

test("the pure modules import nothing from React, React Native, Supabase, zustand or expo", async () => {
  for (const modulePath of ["lib/owned-device-read-model.ts", "lib/owned-device-subscriptions.ts"]) {
    const source = await readFile(path.resolve(modulePath), "utf8");
    const imports = [...source.matchAll(/from\s+"([^"]+)"/g)].map((match) => match[1]);

    for (const specifier of imports) {
      assert.doesNotMatch(specifier, /^(react|react-native|zustand|expo)(\/|$|-)|supabase|^@\/(store|hooks|providers)\//, `${modulePath} imports ${specifier}`);
    }
  }
});
