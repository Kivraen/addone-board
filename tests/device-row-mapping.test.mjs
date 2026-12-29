import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before, mock } from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

// The mapping module and every module it imports are pure, so the real ones are
// loaded here (no stubs). "@/a/b" imports are rewritten to sibling files.
const SOURCES = [
  "types/addone.ts",
  "constants/palettes.ts",
  "lib/board-layout.ts",
  "lib/board-art/settings.ts",
  "lib/board-recipe.ts",
  "lib/nudge-picture.ts",
  "lib/celebration-transitions.ts",
  "lib/device-connection.ts",
  "lib/device-onboarding-session.ts",
  "lib/device-truth-boundary.ts",
  "lib/runtime-board-projection.ts",
  "lib/supabase/device-row-mapping.ts",
];

let mapping;
let cleanup = async () => undefined;

// Wednesday. Monday 2026-04-06 starts the week.
const NOW = Date.parse("2026-04-08T15:00:00.000Z");
const WEEK_START = "2026-04-06";
const TODAY = "2026-04-08";

before(async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "addone-device-row-mapping-"));
  cleanup = async () => rm(tempDir, { force: true, recursive: true });

  const outputName = (specifier) => `${specifier.replaceAll("/", "__")}.mjs`;
  for (const sourcePath of SOURCES) {
    const source = (await readFile(path.resolve(sourcePath), "utf8")).replace(
      /from "@\/([^"]+)"/g,
      (_, specifier) => `from "./${outputName(specifier)}"`,
    );
    const transpiled = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
      fileName: sourcePath,
    });
    await writeFile(path.join(tempDir, outputName(sourcePath.replace(/\.ts$/, ""))), transpiled.outputText, "utf8");
  }

  mapping = await import(pathToFileURL(path.join(tempDir, outputName("lib/supabase/device-row-mapping"))).href);
  mock.timers.enable({ apis: ["Date"], now: NOW });
});

after(async () => {
  mock.timers.reset();
  await cleanup();
});

// ---------------------------------------------------------------------------
// Row builders. Column sets follow supabase/migrations (devices,
// device_memberships, device_runtime_snapshots, device_onboarding_sessions) and
// the row shapes of list_device_history_metrics_for_user /
// list_shared_board_history_metrics_for_user / list_shared_board_owners.
// ---------------------------------------------------------------------------

const DEVICE_ID = "7d1f1c1e-0000-4000-8000-000000000001";
const OTHER_DEVICE_ID = "7d1f1c1e-0000-4000-8000-000000000002";
const BOARD_ID = "b0a4d000-0000-4000-8000-000000000001";

function ago(ms) {
  return new Date(NOW - ms).toISOString();
}

const SECONDS = 1000;
const DAYS = 86_400_000;

function makeDeviceRow(overrides = {}) {
  return {
    account_removal_completed_at: null,
    account_removal_completion: null,
    account_removal_deadline_at: null,
    account_removal_mode: null,
    account_removal_requested_at: null,
    account_removal_state: "active",
    ambient_auto: true,
    board: { history_era_started_at: ago(30 * DAYS) },
    board_id: BOARD_ID,
    brightness: 70,
    created_at: ago(90 * DAYS),
    day_reset_time: "00:00:00",
    device_auth_token_hash: "hash",
    firmware_channel: "stable",
    firmware_version: "2.3.1",
    hardware_profile: "addone-v1",
    hardware_uid: "AO_A1B2C3D4E5F6",
    id: DEVICE_ID,
    last_factory_reset_at: null,
    last_runtime_revision: 12,
    last_seen_at: ago(10 * SECONDS),
    last_snapshot_at: ago(20 * SECONDS),
    last_snapshot_hash: "hash-12",
    last_sync_at: ago(10 * SECONDS),
    name: "AddOne",
    case_color: null,
    palette_custom: {},
    palette_preset: "classic",
    recovery_state: "ready",
    reset_epoch: 3,
    reward_artwork_id: null,
    reward_enabled: false,
    reward_trigger: "daily",
    reward_type: "clock",
    timezone: "UTC",
    updated_at: ago(10 * SECONDS),
    week_start: "monday",
    weekly_target: 4,
    ...overrides,
  };
}

// What migration 20261212101000 hands a viewer: the same row with identity,
// claim, reset and removal columns blanked.
function maskForViewer(device) {
  return {
    ...device,
    account_removal_completed_at: null,
    account_removal_completion: null,
    account_removal_deadline_at: null,
    account_removal_mode: null,
    account_removal_requested_at: null,
    account_removal_state: "active",
    device_auth_token_hash: null,
    hardware_uid: null,
    last_factory_reset_at: null,
    recovery_state: "ready",
    reset_epoch: 0,
  };
}

function emptyBoardDays() {
  return Array.from({ length: 21 }, () => Array.from({ length: 7 }, () => false));
}

// Each snapshot marks a different cell of the current week so tests can tell
// from the mapped board which snapshot was used.
function makeSnapshotRow(overrides = {}) {
  const { markDayIndex = 0, ...rest } = overrides;
  const boardDays = emptyBoardDays();
  boardDays[0][markDayIndex] = true;
  return {
    board_days: boardDays,
    board_hash: "hash-12",
    created_at: ago(20 * SECONDS),
    current_week_start: WEEK_START,
    device_id: DEVICE_ID,
    generated_at: ago(20 * SECONDS),
    history_era: 1,
    id: `snapshot-${rest.revision ?? 12}`,
    revision: 12,
    settings: {},
    today_row: 2,
    week_targets: Array.from({ length: 21 }, () => 3),
    ...rest,
  };
}

function makeMetricsRow(overrides = {}) {
  return {
    current_daily_minimum: "Ten pages",
    current_habit_name: "Read",
    current_habit_started_on_local: "2026-03-10",
    current_weekly_target: 5,
    device_id: DEVICE_ID,
    history_era_started_at: ago(30 * DAYS),
    recorded_days_total: 17,
    successful_weeks_total: 2,
    visible_week_targets: Array.from({ length: 21 }, (_, index) => (index === 0 ? 5 : 6)),
    ...overrides,
  };
}

function makeOwnedMembership(device, overrides = {}) {
  return {
    device,
    device_id: device?.id ?? DEVICE_ID,
    reminder_enabled: true,
    reminder_time: "20:15:00",
    ...overrides,
  };
}

function makeViewerMembership(device, overrides = {}) {
  return {
    celebration_dwell_seconds: 6,
    celebration_enabled: false,
    celebration_transition: "column_wipe",
    celebration_transition_speed: "balanced",
    device,
    device_id: device?.id ?? DEVICE_ID,
    id: "membership-viewer-1",
    ...overrides,
  };
}

function makeClaimedSession(overrides = {}) {
  return {
    claimed_at: ago(60 * SECONDS),
    created_at: ago(120 * SECONDS),
    device_id: DEVICE_ID,
    finalized_at: null,
    flow_kind: "onboarding",
    id: "session-1",
    ...overrides,
  };
}

function mapOwned({ cache, claimedSessions = [], device = makeDeviceRow(), membership, metrics = [], snapshots = [] } = {}) {
  const result = mapping.mapOwnedDevices({
    cache: cache ?? mapping.createDeviceMappingCache(),
    claimedSessions,
    currentUserName: "Alex",
    memberships: [membership ?? makeOwnedMembership(device)],
    metrics,
    snapshots,
  });
  return { cache: result.cache, device: result.devices[0], devices: result.devices };
}

function mapShared({ cache, device = makeDeviceRow(), membership, metrics = [], owners, snapshots = [] } = {}) {
  const result = mapping.mapSharedBoards({
    cache: cache ?? mapping.createDeviceMappingCache(),
    memberships: [membership ?? makeViewerMembership(device)],
    metrics,
    owners: owners ?? [
      { device_id: device.id, owner_avatar_url: "https://example.test/a.png", owner_display_name: "Olena", owner_user_id: "user-owner" },
    ],
    snapshots,
  });
  return { board: result.boards[0], boards: result.boards, cache: result.cache };
}

// Index of the lit cell in the current week, or null when the board is empty.
function markedDayIndex(mapped) {
  const index = mapped.days[0].indexOf(true);
  return index === -1 ? null : index;
}

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

// ---------------------------------------------------------------------------
// Whole-object shape
// ---------------------------------------------------------------------------

test("an owned device maps to the full AddOneDevice shape", () => {
  const device = makeDeviceRow();
  const { device: mapped } = mapOwned({
    device,
    metrics: [makeMetricsRow()],
    snapshots: [makeSnapshotRow({ markDayIndex: 1 })],
  });

  const { dateGrid, days, weekTargets, ...scalars } = mapped;
  assert.deepEqual(scalars, {
    // A snapshot without a recipe: Goal mode, on firmware that cannot switch modes.
    anchorDate: null,
    boardMode: "goal",
    dayLog: null,
    animationCaps: 0,
    knowsTimeZones: false,
    recipeCaps: 0,
    accountRemovalDeadlineAt: null,
    accountRemovalMode: null,
    accountRemovalRequestedAt: null,
    accountRemovalState: "active",
    art: null,
    artCaps: 0,
    autoBrightness: true,
    boardId: BOARD_ID,
    brightness: 70,
    caseColor: null,
    customPalette: {},
    dailyMinimum: "Ten pages",
    firmwareVersion: "2.3.1",
    habitStartedOnLocal: "2026-03-10",
    hardwareUid: "AO_A1B2C3D4E5F6", // the owner's recovery compares it with the board's /info
    inApp: false,
    historyEraStartedAt: device.board.history_era_started_at,
    id: DEVICE_ID,
    isLive: true,
    isProjectedBeyondSnapshot: false,
    lastSeenAt: device.last_seen_at,
    lastSnapshotAt: device.last_snapshot_at,
    lastReportAt: makeSnapshotRow().created_at,
    lastSyncAt: device.last_sync_at,
    logicalToday: TODAY,
    name: "Read",
    needsSnapshotRefresh: false,
    nextResetLabel: "Resets at midnight",
    nudgeBlinks: false,
    nudgeStopped: null,
    ownedSince: null,
    ownerName: "Alex",
    paletteId: "classic",
    pendingOnboardingFinalization: false,
    pendingOnboardingSessionId: null,
    recordedDaysTotal: 17,
    recoveryState: "ready",
    reminderEnabled: true,
    reminderTime: "20:15",
    resetTime: "00:00",
    rewardEnabled: false,
    rewardTrigger: "daily",
    rewardType: "clock",
    runtimeRevision: 12,
    successfulWeeksTotal: 2,
    syncState: "online",
    timezone: "UTC",
    today: { dayIndex: 2, weekIndex: 0 },
    weekStart: "monday",
    weeklyTarget: 4,
  });
  assert.equal(dateGrid.length, 21);
  assert.deepEqual(dateGrid[0], ["2026-04-06", "2026-04-07", "2026-04-08", "2026-04-09", "2026-04-10", "2026-04-11", "2026-04-12"]);
  assert.deepEqual(days[0], [false, true, false, false, false, false, false]);
  assert.deepEqual(weekTargets, [5, ...Array.from({ length: 20 }, () => 6)]);
});

test("a shared board maps to the full SharedBoard shape", () => {
  const device = makeDeviceRow();
  const { board } = mapShared({
    device: maskForViewer(device),
    metrics: [makeMetricsRow()],
    snapshots: [makeSnapshotRow({ markDayIndex: 1 })],
  });

  const { dateGrid, days, weekTargets, ...scalars } = board;
  assert.deepEqual(scalars, {
    anchorDate: null,
    boardId: device.board_id,
    boardMode: "goal",
    dayLog: null,
    ownerUserId: "user-owner",
    animationCaps: 0,
    knowsTimeZones: false,
    recipeCaps: 0,
    celebrationDwellSeconds: 6,
    celebrationEnabled: false,
    celebrationTransition: "column_wipe",
    celebrationTransitionSpeed: "balanced",
    customPalette: {},
    habitName: "Read",
    habitStartedOnLocal: "2026-03-10",
    id: DEVICE_ID,
    lastSnapshotAt: device.last_snapshot_at,
    logicalToday: TODAY,
    ownerAvatarUrl: "https://example.test/a.png",
    ownerName: "Olena",
    paletteId: "classic",
    recordedDaysTotal: 17,
    successfulWeeksTotal: 2,
    syncState: "online",
    today: { dayIndex: 2, weekIndex: 0 },
    viewerMembershipId: "membership-viewer-1",
    weeklyTarget: 5,
  });
  assert.equal(dateGrid.length, 21);
  assert.deepEqual(days[0], [false, true, false, false, false, false, false]);
  assert.deepEqual(weekTargets, [5, ...Array.from({ length: 20 }, () => 6)]);
});

// ---------------------------------------------------------------------------
// Authoritative snapshot
// ---------------------------------------------------------------------------

const snapshotChoiceCases = [
  {
    name: "no snapshot: the device row's revision and an empty board",
    device: { last_runtime_revision: 12 },
    snapshots: [],
    expected: { marked: null, revision: 12 },
  },
  {
    name: "no snapshot and no revision on the row: revision 0",
    device: { last_runtime_revision: null },
    snapshots: [],
    expected: { marked: null, revision: 0 },
  },
  {
    name: "the snapshot whose time equals devices.last_snapshot_at wins over a newer first row and a revision match",
    device: { last_runtime_revision: 14, last_snapshot_at: ago(40 * SECONDS) },
    snapshots: [
      { created_at: ago(5 * SECONDS), generated_at: ago(5 * SECONDS), markDayIndex: 0, revision: 15 },
      { created_at: ago(20 * SECONDS), generated_at: ago(20 * SECONDS), markDayIndex: 1, revision: 14 },
      { created_at: ago(40 * SECONDS), generated_at: ago(40 * SECONDS), markDayIndex: 3, revision: 13 },
    ],
    expected: { marked: 3, revision: 13 },
  },
  {
    name: "the time match compares instants, not text (+00:00 against Z)",
    device: { last_runtime_revision: 0, last_snapshot_at: "2026-04-08T14:59:20+00:00" },
    snapshots: [
      { created_at: ago(5 * SECONDS), generated_at: ago(5 * SECONDS), markDayIndex: 0, revision: 15 },
      { created_at: "2026-04-08T14:59:20.000Z", generated_at: "2026-04-08T14:59:20.000Z", markDayIndex: 4, revision: 13 },
    ],
    expected: { marked: 4, revision: 13 },
  },
  {
    name: "a snapshot's time is the newer of created_at and generated_at",
    device: { last_runtime_revision: 0, last_snapshot_at: ago(30 * SECONDS) },
    snapshots: [
      { created_at: ago(5 * SECONDS), generated_at: ago(5 * SECONDS), markDayIndex: 0, revision: 15 },
      { created_at: ago(30 * SECONDS), generated_at: ago(45 * SECONDS), markDayIndex: 5, revision: 13 },
    ],
    expected: { marked: 5, revision: 13 },
  },
  {
    name: "no time match: the snapshot with devices.last_runtime_revision",
    device: { last_runtime_revision: 14, last_snapshot_at: ago(33 * SECONDS) },
    snapshots: [
      { created_at: ago(5 * SECONDS), generated_at: ago(5 * SECONDS), markDayIndex: 0, revision: 15 },
      { created_at: ago(20 * SECONDS), generated_at: ago(20 * SECONDS), markDayIndex: 1, revision: 14 },
    ],
    expected: { marked: 1, revision: 14 },
  },
  {
    name: "no time on the row: the snapshot with devices.last_runtime_revision",
    device: { last_runtime_revision: 14, last_snapshot_at: null },
    snapshots: [
      { created_at: ago(5 * SECONDS), generated_at: ago(5 * SECONDS), markDayIndex: 0, revision: 15 },
      { created_at: ago(20 * SECONDS), generated_at: ago(20 * SECONDS), markDayIndex: 1, revision: 14 },
    ],
    expected: { marked: 1, revision: 14 },
  },
  {
    name: "neither matches: the first snapshot given (newest first)",
    device: { last_runtime_revision: 99, last_snapshot_at: ago(33 * SECONDS) },
    snapshots: [
      { created_at: ago(5 * SECONDS), generated_at: ago(5 * SECONDS), markDayIndex: 6, revision: 15 },
      { created_at: ago(20 * SECONDS), generated_at: ago(20 * SECONDS), markDayIndex: 1, revision: 14 },
    ],
    expected: { marked: 6, revision: 15 },
  },
  {
    name: "revision 0 on the row never matches by revision",
    device: { last_runtime_revision: 0, last_snapshot_at: null },
    snapshots: [
      { created_at: ago(5 * SECONDS), generated_at: ago(5 * SECONDS), markDayIndex: 6, revision: 15 },
      { created_at: ago(20 * SECONDS), generated_at: ago(20 * SECONDS), markDayIndex: 1, revision: 0 },
    ],
    expected: { marked: 6, revision: 15 },
  },
  {
    name: "another device's snapshots are ignored even when they match",
    device: { last_runtime_revision: 14, last_snapshot_at: ago(20 * SECONDS) },
    snapshots: [
      { created_at: ago(20 * SECONDS), device_id: OTHER_DEVICE_ID, generated_at: ago(20 * SECONDS), markDayIndex: 1, revision: 14 },
    ],
    expected: { marked: null, revision: 14 },
  },
  {
    name: "factory reset: a snapshot from before the reset is ignored even though it matches the row",
    device: { last_factory_reset_at: ago(60 * SECONDS), last_runtime_revision: 14, last_snapshot_at: ago(90 * SECONDS) },
    snapshots: [{ created_at: ago(90 * SECONDS), generated_at: ago(90 * SECONDS), markDayIndex: 1, revision: 14 }],
    expected: { marked: null, revision: 14 },
  },
  {
    name: "factory reset: only snapshots from after the reset are candidates",
    device: { last_factory_reset_at: ago(60 * SECONDS), last_runtime_revision: 14, last_snapshot_at: ago(90 * SECONDS) },
    snapshots: [
      { created_at: ago(30 * SECONDS), generated_at: ago(30 * SECONDS), markDayIndex: 2, revision: 1 },
      { created_at: ago(90 * SECONDS), generated_at: ago(90 * SECONDS), markDayIndex: 1, revision: 14 },
    ],
    expected: { marked: 2, revision: 1 },
  },
  {
    name: "factory reset: a snapshot at exactly the reset time is kept",
    device: { last_factory_reset_at: ago(60 * SECONDS), last_runtime_revision: 0, last_snapshot_at: null },
    snapshots: [{ created_at: ago(60 * SECONDS), generated_at: ago(60 * SECONDS), markDayIndex: 2, revision: 1 }],
    expected: { marked: 2, revision: 1 },
  },
  {
    name: "factory reset: generated before the reset but stored after it counts as after",
    device: { last_factory_reset_at: ago(60 * SECONDS), last_runtime_revision: 0, last_snapshot_at: null },
    snapshots: [{ created_at: ago(50 * SECONDS), generated_at: ago(70 * SECONDS), markDayIndex: 2, revision: 1 }],
    expected: { marked: 2, revision: 1 },
  },
  {
    name: "new history era on the board: a snapshot from the previous era is ignored",
    device: { board: { history_era_started_at: ago(60 * SECONDS) }, last_runtime_revision: 14, last_snapshot_at: ago(90 * SECONDS) },
    snapshots: [{ created_at: ago(90 * SECONDS), generated_at: ago(90 * SECONDS), markDayIndex: 1, revision: 14 }],
    expected: { marked: null, revision: 14 },
  },
  {
    name: "the boundary is the later of factory reset and history era (era later)",
    device: {
      board: { history_era_started_at: ago(60 * SECONDS) },
      last_factory_reset_at: ago(10 * DAYS),
      last_runtime_revision: 0,
      last_snapshot_at: null,
    },
    snapshots: [
      { created_at: ago(30 * SECONDS), generated_at: ago(30 * SECONDS), markDayIndex: 2, revision: 2 },
      { created_at: ago(90 * SECONDS), generated_at: ago(90 * SECONDS), markDayIndex: 1, revision: 14 },
    ],
    expected: { marked: 2, revision: 2 },
  },
  {
    name: "the boundary is the later of factory reset and history era (reset later)",
    device: {
      board: { history_era_started_at: ago(10 * DAYS) },
      last_factory_reset_at: ago(60 * SECONDS),
      last_runtime_revision: 14,
      last_snapshot_at: null,
    },
    snapshots: [{ created_at: ago(90 * SECONDS), generated_at: ago(90 * SECONDS), markDayIndex: 1, revision: 14 }],
    expected: { marked: null, revision: 14 },
  },
  {
    name: "the history era on the metrics row overrides the board's when deciding the boundary",
    device: { board: { history_era_started_at: ago(10 * DAYS) }, last_runtime_revision: 14, last_snapshot_at: null },
    metrics: { history_era_started_at: ago(60 * SECONDS) },
    snapshots: [{ created_at: ago(90 * SECONDS), generated_at: ago(90 * SECONDS), markDayIndex: 1, revision: 14 }],
    expected: { marked: null, revision: 14 },
  },
  {
    name: "no reset and no era anywhere: every snapshot of the device is a candidate",
    device: { board: null, last_factory_reset_at: null, last_runtime_revision: 0, last_snapshot_at: null },
    snapshots: [{ created_at: ago(400 * DAYS), generated_at: ago(400 * DAYS), markDayIndex: 1, revision: 14 }],
    expected: { marked: null, revision: 14, staleWeek: true },
  },
  {
    name: "an unreadable history era is dropped, leaving no boundary at all",
    device: { board: { history_era_started_at: ago(10 * DAYS) }, last_factory_reset_at: null, last_runtime_revision: 14 },
    metrics: { history_era_started_at: "not-a-timestamp" },
    snapshots: [{ created_at: ago(5 * SECONDS), generated_at: ago(5 * SECONDS), markDayIndex: 1, revision: 15 }],
    expected: { marked: 1, revision: 15 },
  },
];

for (const testCase of snapshotChoiceCases) {
  test(`authoritative snapshot: ${testCase.name}`, () => {
    const device = makeDeviceRow(testCase.device);
    const metrics = testCase.metrics ? [makeMetricsRow(testCase.metrics)] : [];
    const snapshots = testCase.snapshots.map((overrides) => makeSnapshotRow(overrides));

    const owned = mapOwned({ device, metrics, snapshots }).device;
    assert.equal(owned.runtimeRevision, testCase.expected.revision);
    if (!testCase.expected.staleWeek) {
      assert.equal(markedDayIndex(owned), testCase.expected.marked);
    }

    // Shared boards go through the same choice on the same rows.
    const shared = mapShared({ device, metrics, snapshots }).board;
    assert.deepEqual(shared.days, owned.days);
  });
}

test("authoritative snapshot: the chosen snapshot is remembered and reused when a later load has none", () => {
  const device = makeDeviceRow({ last_runtime_revision: 14, last_snapshot_at: ago(20 * SECONDS) });
  const first = mapOwned({
    device,
    snapshots: [makeSnapshotRow({ created_at: ago(20 * SECONDS), generated_at: ago(20 * SECONDS), markDayIndex: 3, revision: 14 })],
  });
  assert.equal(markedDayIndex(first.device), 3);

  const second = mapOwned({ cache: first.cache, device, snapshots: [] });
  assert.equal(second.device.runtimeRevision, 14);
  assert.equal(markedDayIndex(second.device), 3);

  // Without the returned cache there is nothing to fall back to.
  const cold = mapOwned({ device, snapshots: [] });
  assert.equal(markedDayIndex(cold.device), null);
});

test("authoritative snapshot: a remembered snapshot is not reused across a factory reset, a new era or a new board", () => {
  const device = makeDeviceRow();
  const warm = mapOwned({ device, snapshots: [makeSnapshotRow({ markDayIndex: 3 })] });

  const crossings = {
    "factory reset": makeDeviceRow({ last_factory_reset_at: ago(5 * SECONDS) }),
    "new board": makeDeviceRow({ board_id: "b0a4d000-0000-4000-8000-000000000002" }),
    "new history era": makeDeviceRow({ board: { history_era_started_at: ago(5 * SECONDS) } }),
  };

  for (const [label, changedDevice] of Object.entries(crossings)) {
    const after = mapOwned({ cache: warm.cache, device: changedDevice, snapshots: [] });
    assert.equal(markedDayIndex(after.device), null, label);
  }

  // Same boundary: still reused.
  assert.equal(markedDayIndex(mapOwned({ cache: warm.cache, device, snapshots: [] }).device), 3);
});

test("authoritative snapshot: a snapshot that fails the boundary does not replace the remembered one", () => {
  const device = makeDeviceRow({ last_factory_reset_at: ago(60 * SECONDS), last_runtime_revision: 0, last_snapshot_at: null });
  const warm = mapOwned({
    device,
    snapshots: [makeSnapshotRow({ created_at: ago(30 * SECONDS), generated_at: ago(30 * SECONDS), markDayIndex: 2, revision: 1 })],
  });

  const next = mapOwned({
    cache: warm.cache,
    device,
    snapshots: [makeSnapshotRow({ created_at: ago(90 * SECONDS), generated_at: ago(90 * SECONDS), markDayIndex: 5, revision: 40 })],
  });
  assert.equal(next.device.runtimeRevision, 1);
  assert.equal(markedDayIndex(next.device), 2);
});

test("authoritative snapshot: owned and shared mapping share one remembered snapshot per boundary", () => {
  const device = makeDeviceRow();
  const warm = mapOwned({ device, snapshots: [makeSnapshotRow({ markDayIndex: 3 })] });

  // Same row (same boundary key): the shared mapping finds the owned mapping's snapshot.
  assert.equal(markedDayIndex(mapShared({ cache: warm.cache, device, snapshots: [] }).board), 3);

  // A viewer's row has last_factory_reset_at blanked. For a board that was
  // never reset that is the same key; for a board that was reset it is not.
  assert.equal(markedDayIndex(mapShared({ cache: warm.cache, device: maskForViewer(device), snapshots: [] }).board), 3);

  const resetDevice = makeDeviceRow({ last_factory_reset_at: ago(10 * DAYS) });
  const warmReset = mapOwned({ device: resetDevice, snapshots: [makeSnapshotRow({ markDayIndex: 3 })] });
  assert.equal(markedDayIndex(mapShared({ cache: warmReset.cache, device: maskForViewer(resetDevice), snapshots: [] }).board), null);
});

test("the cache passed in is never changed; the next cache is returned", () => {
  const device = makeDeviceRow();
  const emptyCache = deepFreeze(mapping.createDeviceMappingCache());

  const remembered = mapping.rememberHistoryMetrics(emptyCache, "owned", [device], [makeMetricsRow()]);
  assert.notEqual(remembered, emptyCache);
  assert.deepEqual(emptyCache, mapping.createDeviceMappingCache());
  deepFreeze(remembered);

  const owned = mapOwned({ cache: remembered, device, snapshots: [makeSnapshotRow()] });
  assert.equal(Object.keys(remembered.runtimeSnapshotByBoundaryKey).length, 0);
  assert.equal(Object.keys(owned.cache.runtimeSnapshotByBoundaryKey).length, 1);
  assert.deepEqual(owned.cache.ownedHistoryMetricsByBoundaryKey, remembered.ownedHistoryMetricsByBoundaryKey);
  deepFreeze(owned.cache);

  const shared = mapShared({ cache: owned.cache, device, snapshots: [makeSnapshotRow({ revision: 13 })] });
  assert.equal(Object.values(owned.cache.runtimeSnapshotByBoundaryKey)[0].revision, 12);
  assert.equal(Object.values(shared.cache.runtimeSnapshotByBoundaryKey)[0].revision, 13);
});

test("a mapping cache is keyed by device, board, history era and factory reset", () => {
  const device = makeDeviceRow({ last_factory_reset_at: "2026-04-01T00:00:00.000Z", board: { history_era_started_at: "2026-03-01T00:00:00.000Z" } });
  const { cache } = mapOwned({ device, snapshots: [makeSnapshotRow({ created_at: ago(SECONDS), generated_at: ago(SECONDS) })] });
  assert.deepEqual(Object.keys(cache.runtimeSnapshotByBoundaryKey), [
    `${DEVICE_ID}:${BOARD_ID}:2026-03-01T00:00:00.000Z:2026-04-01T00:00:00.000Z`,
  ]);

  const bare = makeDeviceRow({ board: null, board_id: null, last_factory_reset_at: null });
  const bareResult = mapOwned({ device: bare, snapshots: [makeSnapshotRow()] });
  assert.deepEqual(Object.keys(bareResult.cache.runtimeSnapshotByBoundaryKey), [`${DEVICE_ID}:no-board:no-era:no-reset`]);
});

// ---------------------------------------------------------------------------
// History metric fallbacks
// ---------------------------------------------------------------------------

test("metrics present: habit fields, totals and visible week targets come from the metrics row", () => {
  const device = makeDeviceRow({ name: "AddOne", weekly_target: 4 });
  const metrics = [makeMetricsRow()];
  const snapshots = [makeSnapshotRow()];

  const owned = mapOwned({ device, metrics, snapshots }).device;
  assert.equal(owned.name, "Read");
  assert.equal(owned.dailyMinimum, "Ten pages");
  assert.equal(owned.habitStartedOnLocal, "2026-03-10");
  assert.equal(owned.recordedDaysTotal, 17);
  assert.equal(owned.successfulWeeksTotal, 2);
  assert.equal(owned.historyEraStartedAt, metrics[0].history_era_started_at);
  // The owner's weeklyTarget is the live device setting; the current week's target is in weekTargets[0].
  assert.equal(owned.weeklyTarget, 4);
  assert.deepEqual(owned.weekTargets, [5, ...Array.from({ length: 20 }, () => 6)]);

  const shared = mapShared({ device, metrics, snapshots }).board;
  assert.equal(shared.habitName, "Read");
  // A viewer's weeklyTarget is the current week's target from the metrics row.
  assert.equal(shared.weeklyTarget, 5);
  assert.deepEqual(shared.weekTargets, owned.weekTargets);
});

test("no metrics and nothing remembered: device-row fallbacks and snapshot week targets", () => {
  const device = makeDeviceRow({ name: "AddOne", weekly_target: 4 });
  const snapshots = [makeSnapshotRow()];

  const owned = mapOwned({ device, snapshots }).device;
  assert.equal(owned.name, "AddOne");
  assert.equal(owned.dailyMinimum, "");
  assert.equal(owned.habitStartedOnLocal, null);
  assert.equal(owned.recordedDaysTotal, 0);
  assert.equal(owned.successfulWeeksTotal, 0);
  assert.equal(owned.historyEraStartedAt, device.board.history_era_started_at);
  assert.equal(owned.weeklyTarget, 4);
  // Current week: the device's target. Earlier weeks: what the snapshot recorded.
  assert.deepEqual(owned.weekTargets, [4, ...Array.from({ length: 20 }, () => 3)]);

  const shared = mapShared({ device, snapshots }).board;
  assert.equal(shared.habitName, "AddOne");
  assert.equal(shared.weeklyTarget, 4);
  assert.deepEqual(shared.weekTargets, owned.weekTargets);
});

test("no metrics, no snapshot: week targets are unknown (null)", () => {
  assert.equal(mapOwned().device.weekTargets, null);
  assert.equal(mapShared().board.weekTargets, null);
});

test("no metrics in this load: the remembered metrics row for the same boundary is used", () => {
  const device = makeDeviceRow();
  const cache = mapping.rememberHistoryMetrics(mapping.createDeviceMappingCache(), "owned", [device], [makeMetricsRow()]);

  const owned = mapOwned({ cache, device, metrics: [] }).device;
  assert.equal(owned.name, "Read");
  assert.equal(owned.dailyMinimum, "Ten pages");
  assert.equal(owned.recordedDaysTotal, 17);

  // A metrics row in this load beats the remembered one.
  const fresh = mapOwned({ cache, device, metrics: [makeMetricsRow({ current_habit_name: "Run" })] }).device;
  assert.equal(fresh.name, "Run");
});

test("remembered metrics are kept apart for owned devices and shared boards", () => {
  const device = makeDeviceRow();
  const empty = mapping.createDeviceMappingCache();
  const ownedCache = mapping.rememberHistoryMetrics(empty, "owned", [device], [makeMetricsRow()]);
  const sharedCache = mapping.rememberHistoryMetrics(empty, "shared", [device], [makeMetricsRow()]);

  assert.equal(mapShared({ cache: ownedCache, device }).board.habitName, "AddOne");
  assert.equal(mapOwned({ cache: sharedCache, device }).device.name, "AddOne");
  assert.equal(mapShared({ cache: sharedCache, device }).board.habitName, "Read");
});

test("remembered metrics are not used across a factory reset or a new history era", () => {
  const device = makeDeviceRow();
  const cache = mapping.rememberHistoryMetrics(mapping.createDeviceMappingCache(), "owned", [device], [makeMetricsRow()]);

  assert.equal(mapOwned({ cache, device: makeDeviceRow({ last_factory_reset_at: ago(SECONDS) }) }).device.name, "AddOne");
  assert.equal(mapOwned({ cache, device: makeDeviceRow({ board: { history_era_started_at: ago(SECONDS) } }) }).device.name, "AddOne");
});

test("metrics are remembered under the era on the metrics row and recalled under the era on the board", () => {
  const boardEra = ago(30 * DAYS);
  const device = makeDeviceRow({ board: { history_era_started_at: boardEra } });
  const empty = mapping.createDeviceMappingCache();

  // Same era on both: recall hits.
  const matching = mapping.rememberHistoryMetrics(empty, "owned", [device], [makeMetricsRow({ history_era_started_at: boardEra })]);
  assert.equal(mapping.recallHistoryMetrics(matching, "owned", [device]).rows.length, 1);

  // No era on the metrics row: stored under the board's era, recall hits.
  const noRowEra = mapping.rememberHistoryMetrics(empty, "owned", [device], [makeMetricsRow({ history_era_started_at: null })]);
  assert.equal(mapping.recallHistoryMetrics(noRowEra, "owned", [device]).rows.length, 1);

  // The metrics row is ahead of the embedded board row: recall misses until the board row catches up.
  const newerEra = ago(SECONDS);
  const ahead = mapping.rememberHistoryMetrics(empty, "owned", [device], [makeMetricsRow({ history_era_started_at: newerEra })]);
  assert.equal(mapping.recallHistoryMetrics(ahead, "owned", [device]).rows.length, 0);
  const caughtUp = makeDeviceRow({ board: { history_era_started_at: newerEra } });
  assert.equal(mapping.recallHistoryMetrics(ahead, "owned", [caughtUp]).rows.length, 1);
});

test("rememberHistoryMetrics ignores rows for devices it was not given", () => {
  const device = makeDeviceRow();
  const cache = mapping.rememberHistoryMetrics(
    mapping.createDeviceMappingCache(),
    "owned",
    [device],
    [makeMetricsRow({ device_id: OTHER_DEVICE_ID })],
  );
  assert.deepEqual(cache, mapping.createDeviceMappingCache());
});

test("recallHistoryMetrics reports whether every device had a remembered row", () => {
  const first = makeDeviceRow();
  const second = makeDeviceRow({ board_id: "b0a4d000-0000-4000-8000-000000000002", id: OTHER_DEVICE_ID });
  const empty = mapping.createDeviceMappingCache();

  assert.deepEqual(mapping.recallHistoryMetrics(empty, "shared", [first, second]), { isComplete: false, rows: [] });
  assert.deepEqual(mapping.recallHistoryMetrics(empty, "shared", []), { isComplete: true, rows: [] });

  const firstRow = makeMetricsRow();
  const partial = mapping.rememberHistoryMetrics(empty, "shared", [first, second], [firstRow]);
  assert.deepEqual(mapping.recallHistoryMetrics(partial, "shared", [first, second]), { isComplete: false, rows: [firstRow] });

  const secondRow = makeMetricsRow({ device_id: OTHER_DEVICE_ID });
  const full = mapping.rememberHistoryMetrics(partial, "shared", [first, second], [secondRow]);
  assert.deepEqual(mapping.recallHistoryMetrics(full, "shared", [first, second]), { isComplete: true, rows: [firstRow, secondRow] });
  assert.deepEqual(mapping.recallHistoryMetrics(full, "owned", [first, second]), { isComplete: false, rows: [] });
});

const metricsNullCases = [
  { name: "blank habit name", metrics: { current_habit_name: "   " }, expected: { name: "AddOne" } },
  { name: "null habit name", metrics: { current_habit_name: null }, expected: { name: "AddOne" } },
  { name: "habit name is trimmed", metrics: { current_habit_name: "  Read  " }, expected: { name: "Read" } },
  { name: "null daily minimum", metrics: { current_daily_minimum: null }, expected: { dailyMinimum: "" } },
  { name: "null start date", metrics: { current_habit_started_on_local: null }, expected: { habitStartedOnLocal: null } },
  { name: "null totals", metrics: { recorded_days_total: null, successful_weeks_total: null }, expected: { recordedDaysTotal: 0, successfulWeeksTotal: 0 } },
  { name: "numeric strings for totals", metrics: { recorded_days_total: "17", successful_weeks_total: "2" }, expected: { recordedDaysTotal: 17, successfulWeeksTotal: 2 } },
  {
    name: "null era on the metrics row falls back to the board's",
    device: { board: { history_era_started_at: "2026-03-01T00:00:00.000Z" } },
    metrics: { history_era_started_at: null },
    expected: { historyEraStartedAt: "2026-03-01T00:00:00.000Z" },
  },
  {
    name: "null current weekly target falls back to the device's for the current week",
    metrics: { current_weekly_target: null, visible_week_targets: null },
    snapshot: {},
    expected: { weekTargets: [4, ...Array.from({ length: 20 }, () => 3)] },
  },
  {
    name: "null visible week targets falls back to the snapshot's, with the metrics target for the current week",
    metrics: { visible_week_targets: null },
    snapshot: {},
    expected: { weekTargets: [5, ...Array.from({ length: 20 }, () => 3)] },
  },
  {
    name: "visible week targets of the wrong length are ignored",
    metrics: { visible_week_targets: [5, 5, 5] },
    snapshot: {},
    expected: { weekTargets: [5, ...Array.from({ length: 20 }, () => 3)] },
  },
  {
    name: "snapshot without week targets and no visible targets: unknown",
    metrics: { visible_week_targets: null },
    snapshot: { week_targets: null },
    expected: { weekTargets: null },
  },
];

for (const testCase of metricsNullCases) {
  test(`metrics columns: ${testCase.name}`, () => {
    const device = makeDeviceRow(testCase.device);
    const { device: owned } = mapOwned({
      device,
      metrics: [makeMetricsRow(testCase.metrics)],
      snapshots: testCase.snapshot ? [makeSnapshotRow(testCase.snapshot)] : [],
    });
    for (const [key, value] of Object.entries(testCase.expected)) {
      assert.deepEqual(owned[key], value, key);
    }
  });
}

// ---------------------------------------------------------------------------
// Sync state
// ---------------------------------------------------------------------------

const FRESH = 10 * SECONDS; // within the 60 s heartbeat
const LATE = 72 * SECONDS; // past the heartbeat, inside the 15 s grace
const GONE = 80 * SECONDS; // past heartbeat + grace

const syncStateCases = [
  { name: "ready, heard from just now", age: FRESH, expected: { isLive: true, syncState: "online" } },
  { name: "ready, one heartbeat late", age: LATE, expected: { isLive: true, syncState: "syncing" } },
  { name: "ready, silent past the grace period", age: GONE, expected: { isLive: false, syncState: "offline" } },
  { name: "ready, never heard from", age: null, expected: { isLive: false, syncState: "offline" } },
  { name: "needs recovery, heard from just now", age: FRESH, device: { recovery_state: "needs_recovery" }, expected: { isLive: true, recoveryState: "needs_recovery", syncState: "syncing" } },
  { name: "needs recovery, one heartbeat late", age: LATE, device: { recovery_state: "needs_recovery" }, expected: { isLive: true, recoveryState: "needs_recovery", syncState: "syncing" } },
  { name: "needs recovery, silent", age: GONE, device: { recovery_state: "needs_recovery" }, expected: { isLive: false, recoveryState: "needs_recovery", syncState: "offline" } },
  { name: "recovering, heard from just now", age: FRESH, device: { recovery_state: "recovering" }, expected: { isLive: true, recoveryState: "recovering", syncState: "syncing" } },
  { name: "recovering, silent: still syncing", age: GONE, device: { recovery_state: "recovering" }, expected: { isLive: false, recoveryState: "recovering", syncState: "syncing" } },
  { name: "unknown recovery state is read as ready", age: FRESH, device: { recovery_state: "something_new" }, expected: { isLive: true, recoveryState: "ready", syncState: "online" } },
  { name: "null recovery state is read as ready", age: FRESH, device: { recovery_state: null }, expected: { isLive: true, recoveryState: "ready", syncState: "online" } },
  {
    name: "removal pending a device reset: offline even when just heard from",
    age: FRESH,
    device: { account_removal_state: "pending_device_reset" },
    expected: { accountRemovalState: "pending_device_reset", isLive: false, syncState: "offline" },
  },
  {
    name: "removal pending a device reset beats recovering",
    age: FRESH,
    device: { account_removal_state: "pending_device_reset", recovery_state: "recovering" },
    expected: { accountRemovalState: "pending_device_reset", isLive: false, syncState: "offline" },
  },
  {
    name: "removed: offline",
    age: FRESH,
    device: { account_removal_state: "removed" },
    expected: { accountRemovalState: "removed", isLive: false, syncState: "offline" },
  },
  {
    name: "removed and recovering: syncing, not live",
    age: FRESH,
    device: { account_removal_state: "removed", recovery_state: "recovering" },
    expected: { accountRemovalState: "removed", isLive: false, syncState: "syncing" },
  },
  { name: "null removal state is read as active", age: FRESH, device: { account_removal_state: null }, expected: { accountRemovalState: "active", isLive: true, syncState: "online" } },
  { name: "unknown removal state is read as active", age: FRESH, device: { account_removal_state: "archived" }, expected: { accountRemovalState: "active", isLive: true, syncState: "online" } },
];

for (const testCase of syncStateCases) {
  test(`sync state: ${testCase.name}`, () => {
    const at = testCase.age === null ? null : ago(testCase.age);
    const device = makeDeviceRow({ last_seen_at: at, last_snapshot_at: at, last_sync_at: at, ...testCase.device });

    const owned = mapOwned({ device }).device;
    for (const [key, value] of Object.entries(testCase.expected)) {
      assert.equal(owned[key], value, key);
    }

    // The same rows give a shared board the same sync state.
    assert.equal(mapShared({ device }).board.syncState, testCase.expected.syncState);
  });
}

const connectionEvidenceCases = [
  { name: "last_seen_at alone", device: { last_seen_at: ago(FRESH), last_snapshot_at: null, last_sync_at: null } },
  { name: "last_sync_at alone", device: { last_seen_at: null, last_snapshot_at: null, last_sync_at: ago(FRESH) } },
  { name: "last_snapshot_at alone", device: { last_seen_at: null, last_snapshot_at: ago(FRESH), last_sync_at: null } },
];

for (const testCase of connectionEvidenceCases) {
  test(`sync state: ${testCase.name} is enough to be online`, () => {
    const device = makeDeviceRow(testCase.device);
    assert.equal(mapOwned({ device }).device.syncState, "online");
    assert.equal(mapShared({ device }).board.syncState, "online");
  });
}

test("sync state: a fresh authoritative snapshot counts as contact even when the device row is stale", () => {
  const device = makeDeviceRow({ last_runtime_revision: 0, last_seen_at: ago(GONE), last_snapshot_at: ago(GONE), last_sync_at: ago(GONE) });
  const snapshot = makeSnapshotRow({ created_at: ago(4 * SECONDS), generated_at: ago(5 * SECONDS) });

  const owned = mapOwned({ device, snapshots: [snapshot] }).device;
  assert.equal(owned.syncState, "online");
  assert.equal(owned.isLive, true);
  assert.equal(owned.lastSnapshotAt, snapshot.created_at);
  // lastSeenAt / lastSyncAt stay what the device row says.
  assert.equal(owned.lastSeenAt, device.last_seen_at);

  const shared = mapShared({ device, snapshots: [snapshot] }).board;
  assert.equal(shared.syncState, "online");
  assert.equal(shared.lastSnapshotAt, snapshot.created_at);
});

test("sync state: lastSnapshotAt is the newer of the device row's and the snapshot's", () => {
  const device = makeDeviceRow({ last_runtime_revision: 0, last_snapshot_at: ago(5 * SECONDS) });
  const snapshot = makeSnapshotRow({ created_at: ago(40 * SECONDS), generated_at: ago(40 * SECONDS) });
  assert.equal(mapOwned({ device, snapshots: [snapshot] }).device.lastSnapshotAt, device.last_snapshot_at);
  assert.equal(mapOwned({ device: makeDeviceRow({ last_snapshot_at: null }), snapshots: [] }).device.lastSnapshotAt, null);
  // The device row can be read a moment after the snapshots: it doesn't say that the days shown are that new.
  assert.equal(mapOwned({ device, snapshots: [] }).device.lastReportAt, null);
  assert.equal(mapOwned({ device, snapshots: [snapshot] }).device.lastReportAt, snapshot.created_at);
});

// ---------------------------------------------------------------------------
// Unfinished onboarding
// ---------------------------------------------------------------------------

const onboardingCases = [
  { name: "no claimed session", sessions: [], expected: false },
  { name: "claimed onboarding session that is not finalized", sessions: [{}], expected: true },
  { name: "claimed onboarding session that is finalized", sessions: [{ finalized_at: ago(SECONDS) }], expected: false },
  { name: "claimed recovery session that is not finalized", sessions: [{ flow_kind: "recovery" }], expected: false },
  { name: "session without a flow kind (older backend) counts as onboarding", sessions: [{ flow_kind: undefined }], expected: true },
  { name: "unknown flow kind counts as onboarding", sessions: [{ flow_kind: "something_new" }], expected: true },
  { name: "session without finalized_at (older backend) counts as unfinished", sessions: [{ finalized_at: undefined }], expected: true },
  {
    name: "the newest claimed session decides: unfinished after finished",
    sessions: [{ id: "new" }, { finalized_at: ago(DAYS), id: "old" }],
    expected: true,
  },
  {
    name: "the newest claimed session decides: finished after unfinished",
    sessions: [{ finalized_at: ago(SECONDS), id: "new" }, { id: "old" }],
    expected: false,
  },
  {
    name: "the newest claimed session decides: recovery after unfinished onboarding",
    sessions: [{ flow_kind: "recovery", id: "new" }, { id: "old" }],
    expected: false,
  },
  { name: "a session for another device", sessions: [{ device_id: OTHER_DEVICE_ID }], expected: false },
  { name: "sessions with no device are skipped", sessions: [{ device_id: null }, { device_id: "" }, { finalized_at: ago(SECONDS) }], expected: false },
];

for (const testCase of onboardingCases) {
  test(`unfinished onboarding: ${testCase.name}`, () => {
    const { device } = mapOwned({ claimedSessions: testCase.sessions.map((overrides) => makeClaimedSession(overrides)) });
    assert.equal(device.pendingOnboardingFinalization, testCase.expected);
  });
}

test("unfinished onboarding: the device is still returned, flagged, with the rest of the mapping intact", () => {
  const plain = mapOwned({ metrics: [makeMetricsRow()], snapshots: [makeSnapshotRow()] }).device;
  const flagged = mapOwned({
    claimedSessions: [makeClaimedSession()],
    metrics: [makeMetricsRow()],
    snapshots: [makeSnapshotRow()],
  }).device;
  assert.equal(typeof flagged.pendingOnboardingSessionId, "string");
  assert.deepEqual({ ...flagged, pendingOnboardingFinalization: false, pendingOnboardingSessionId: null }, plain);
});

test("unfinished onboarding: each device is flagged from its own newest session", () => {
  const first = makeDeviceRow();
  const second = makeDeviceRow({ board_id: "b0a4d000-0000-4000-8000-000000000002", id: OTHER_DEVICE_ID });
  const { devices } = mapping.mapOwnedDevices({
    cache: mapping.createDeviceMappingCache(),
    claimedSessions: [
      makeClaimedSession({ device_id: OTHER_DEVICE_ID, id: "s2" }),
      makeClaimedSession({ device_id: DEVICE_ID, finalized_at: ago(SECONDS), id: "s1" }),
    ],
    currentUserName: "Alex",
    memberships: [makeOwnedMembership(first), makeOwnedMembership(second)],
    metrics: [],
    snapshots: [],
  });
  assert.deepEqual(
    devices.map((device) => [device.id, device.pendingOnboardingFinalization]),
    [
      [DEVICE_ID, false],
      [OTHER_DEVICE_ID, true],
    ],
  );
});

// ---------------------------------------------------------------------------
// Owned / shared parity
// ---------------------------------------------------------------------------

const PARITY_FIELDS = [
  ["customPalette", "customPalette"],
  ["dateGrid", "dateGrid"],
  ["days", "days"],
  ["habitStartedOnLocal", "habitStartedOnLocal"],
  ["id", "id"],
  ["lastSnapshotAt", "lastSnapshotAt"],
  ["logicalToday", "logicalToday"],
  ["name", "habitName"],
  ["paletteId", "paletteId"],
  ["recordedDaysTotal", "recordedDaysTotal"],
  ["successfulWeeksTotal", "successfulWeeksTotal"],
  ["syncState", "syncState"],
  ["today", "today"],
  ["weekTargets", "weekTargets"],
];

const parityCases = [
  { name: "metrics and snapshot", metrics: [{}], snapshots: [{ markDayIndex: 2 }] },
  { name: "snapshot only", metrics: [], snapshots: [{ markDayIndex: 2 }] },
  { name: "metrics only", metrics: [{}], snapshots: [] },
  { name: "neither", metrics: [], snapshots: [] },
  { name: "sunday week start, offset timezone, late reset", device: { day_reset_time: "04:30:00", timezone: "America/Los_Angeles", week_start: "sunday" }, metrics: [{}], snapshots: [{ current_week_start: "2026-04-05", today_row: 3 }] },
  { name: "locale week start is treated as monday", device: { week_start: "locale" }, metrics: [], snapshots: [{}] },
  { name: "snapshot from last week", metrics: [{}], snapshots: [{ current_week_start: "2026-03-30", today_row: 6 }] },
  { name: "custom palette", device: { palette_custom: { dayOn: "#112233" }, palette_preset: "amber" }, metrics: [], snapshots: [] },
  { name: "needs recovery, one heartbeat late", device: { last_seen_at: ago(LATE), last_snapshot_at: ago(LATE), last_sync_at: ago(LATE), recovery_state: "needs_recovery" }, metrics: [], snapshots: [] },
];

for (const testCase of parityCases) {
  test(`owned and shared mapping agree on the same rows: ${testCase.name}`, () => {
    const device = makeDeviceRow(testCase.device);
    const metrics = testCase.metrics.map((overrides) => makeMetricsRow(overrides));
    const snapshots = testCase.snapshots.map((overrides) => makeSnapshotRow(overrides));

    const owned = mapOwned({ device, metrics, snapshots }).device;
    const shared = mapShared({ device, metrics, snapshots }).board;

    for (const [ownedField, sharedField] of PARITY_FIELDS) {
      assert.deepEqual(shared[sharedField], owned[ownedField], `${ownedField} / ${sharedField}`);
    }
    // The one intended difference: owner sees the live setting, viewer the current week's target.
    assert.equal(owned.weeklyTarget, Number(device.weekly_target));
    assert.equal(shared.weeklyTarget, Number(metrics[0]?.current_weekly_target ?? device.weekly_target));
  });
}

for (const name of ["constructor", "toString", "__proto__", "no such palette"]) {
  test(`a board stored with the palette name "${name}" is shown in the classic colors`, () => {
    const device = makeDeviceRow({ palette_preset: name });
    assert.equal(mapOwned({ device, metrics: [], snapshots: [] }).device.paletteId, "classic");
    assert.equal(mapShared({ device, metrics: [], snapshots: [] }).board.paletteId, "classic");
  });
}

test("a snapshot from an earlier week is projected onto this week and flagged for refresh (owner only)", () => {
  const snapshot = makeSnapshotRow({ current_week_start: "2026-03-30", markDayIndex: 4, today_row: 6 });
  const owned = mapOwned({ device: makeDeviceRow({ last_runtime_revision: 0 }), snapshots: [snapshot] }).device;

  assert.equal(owned.isProjectedBeyondSnapshot, true);
  assert.equal(owned.needsSnapshotRefresh, true);
  assert.deepEqual(owned.days[0], [false, false, false, false, false, false, false]);
  assert.deepEqual(owned.days[1], [false, false, false, false, true, false, false]);

  const shared = mapShared({ device: makeDeviceRow({ last_runtime_revision: 0 }), snapshots: [snapshot] }).board;
  assert.deepEqual(shared.days, owned.days);
  assert.equal("needsSnapshotRefresh" in shared, false);
  assert.equal("isProjectedBeyondSnapshot" in shared, false);
});

// ---------------------------------------------------------------------------
// Null / missing / masked columns
// ---------------------------------------------------------------------------

test("shared boards: a healthy board maps the same from the owner's full row and the viewer-masked row", () => {
  const device = makeDeviceRow();
  const rows = { metrics: [makeMetricsRow()], snapshots: [makeSnapshotRow({ markDayIndex: 2 })] };

  assert.deepEqual(mapShared({ device: maskForViewer(device), ...rows }).board, mapShared({ device, ...rows }).board);
});

const MASKED_COLUMNS = [
  "account_removal_completed_at",
  "account_removal_completion",
  "account_removal_deadline_at",
  "account_removal_mode",
  "account_removal_requested_at",
  "account_removal_state",
  "device_auth_token_hash",
  "hardware_uid",
  "last_factory_reset_at",
  "recovery_state",
  "reset_epoch",
];

for (const shape of ["null", "absent"]) {
  test(`shared boards: masked columns arriving as ${shape} are tolerated`, () => {
    const device = makeDeviceRow();
    const masked = { ...device };
    for (const column of MASKED_COLUMNS) {
      if (shape === "null") {
        masked[column] = null;
      } else {
        delete masked[column];
      }
    }
    const rows = { metrics: [makeMetricsRow()], snapshots: [makeSnapshotRow({ markDayIndex: 2 })] };

    const board = mapShared({ device: masked, ...rows }).board;
    assert.deepEqual(board, mapShared({ device, ...rows }).board);
    assert.equal(board.syncState, "online");
  });
}

test("shared boards: masking hides recovery, removal and reset from the mapping (what a viewer sees)", () => {
  // The owner's row says: needs recovery, reset a minute ago.
  const device = makeDeviceRow({
    last_factory_reset_at: ago(60 * SECONDS),
    last_runtime_revision: 14,
    last_snapshot_at: ago(90 * SECONDS),
    recovery_state: "needs_recovery",
  });
  const preResetSnapshot = makeSnapshotRow({ created_at: ago(90 * SECONDS), generated_at: ago(90 * SECONDS), markDayIndex: 1, revision: 14 });

  // Unmasked (before migration 20261212101000): syncing, pre-reset snapshot rejected by the app.
  const unmasked = mapShared({ device, snapshots: [preResetSnapshot] }).board;
  assert.equal(unmasked.syncState, "syncing");
  assert.equal(markedDayIndex(unmasked), null);

  // Masked: the mapping cannot see recovery state or the reset time. Sync state
  // comes from contact alone, and only the history era bounds snapshots; the
  // server's snapshot policy is what keeps pre-reset snapshots from a viewer.
  const masked = mapShared({ device: maskForViewer(device), snapshots: [preResetSnapshot] }).board;
  assert.equal(masked.syncState, "online");
  assert.equal(markedDayIndex(masked), 1);

  // The history era still bounds a viewer's snapshots.
  const newEra = { ...maskForViewer(device), board: { history_era_started_at: ago(60 * SECONDS) } };
  assert.equal(markedDayIndex(mapShared({ device: newEra, snapshots: [preResetSnapshot] }).board), null);
});

test("owned devices: optional columns that are absent fall back to defaults", () => {
  const device = makeDeviceRow();
  for (const column of [
    "account_removal_deadline_at",
    "account_removal_mode",
    "account_removal_requested_at",
    "account_removal_state",
    "board",
    "board_id",
    "last_factory_reset_at",
    "last_runtime_revision",
    "last_snapshot_at",
    "last_snapshot_hash",
    "recovery_state",
    "reset_epoch",
  ]) {
    delete device[column];
  }

  const { cache, device: owned } = mapOwned({ device, snapshots: [makeSnapshotRow({ markDayIndex: 2, revision: 7 })] });
  assert.equal(owned.accountRemovalDeadlineAt, null);
  assert.equal(owned.accountRemovalMode, null);
  assert.equal(owned.accountRemovalRequestedAt, null);
  assert.equal(owned.accountRemovalState, "active");
  assert.equal(owned.boardId, null);
  assert.equal(owned.historyEraStartedAt, null);
  assert.equal(owned.recoveryState, "ready");
  assert.equal(owned.runtimeRevision, 7);
  assert.equal(owned.syncState, "online");
  assert.equal(markedDayIndex(owned), 2);
  assert.deepEqual(Object.keys(cache.runtimeSnapshotByBoundaryKey), [`${DEVICE_ID}:no-board:no-era:no-reset`]);
});

test("owned devices: account removal columns pass through", () => {
  const deadline = new Date(NOW + 7 * DAYS).toISOString();
  const { device } = mapOwned({
    device: makeDeviceRow({
      account_removal_deadline_at: deadline,
      account_removal_mode: "remote_reset",
      account_removal_requested_at: ago(SECONDS),
      account_removal_state: "pending_device_reset",
    }),
  });
  assert.equal(device.accountRemovalDeadlineAt, deadline);
  assert.equal(device.accountRemovalMode, "remote_reset");
  assert.equal(device.accountRemovalRequestedAt, ago(SECONDS));
  assert.equal(device.accountRemovalState, "pending_device_reset");
});

const deviceColumnCases = [
  { name: "unknown palette preset", device: { palette_preset: "does-not-exist" }, expected: { paletteId: "classic" } },
  { name: "known palette preset", device: { palette_preset: "amber" }, expected: { paletteId: "amber" } },
  { name: "only real colors of a custom palette", device: { palette_custom: { dayOn: null, dayOff: 7, weekFail: "red", weekSuccess: "#abcdef" } }, expected: { customPalette: { weekSuccess: "#abcdef" } } },
  { name: "custom palette object", device: { palette_custom: { dayOn: "#112233" } }, expected: { customPalette: { dayOn: "#112233" } } },
  { name: "custom palette null", device: { palette_custom: null }, expected: { customPalette: {} } },
  { name: "custom palette array", device: { palette_custom: ["#112233"] }, expected: { customPalette: {} } },
  { name: "custom palette string", device: { palette_custom: "#112233" }, expected: { customPalette: {} } },
  { name: "weekly target as a numeric string", device: { weekly_target: "6" }, expected: { weeklyTarget: 6 } },
  { name: "reset at midnight", device: { day_reset_time: "00:00:00" }, expected: { nextResetLabel: "Resets at midnight", resetTime: "00:00" } },
  { name: "reset just after midnight", device: { day_reset_time: "00:30:00" }, expected: { nextResetLabel: "Resets at 12:30 AM", resetTime: "00:30" } },
  { name: "reset in the morning", device: { day_reset_time: "04:05:00" }, expected: { nextResetLabel: "Resets at 4:05 AM", resetTime: "04:05" } },
  { name: "reset at noon", device: { day_reset_time: "12:00:00" }, expected: { nextResetLabel: "Resets at 12:00 PM", resetTime: "12:00" } },
  { name: "reset in the evening", device: { day_reset_time: "21:45:00" }, expected: { nextResetLabel: "Resets at 9:45 PM", resetTime: "21:45" } },
  { name: "week start sunday", device: { week_start: "sunday" }, expected: { weekStart: "sunday" } },
  { name: "week start locale", device: { week_start: "locale" }, expected: { weekStart: "monday" } },
  { name: "reward and brightness columns", device: { ambient_auto: false, brightness: 15, reward_enabled: true, reward_trigger: "weekly", reward_type: "paint" }, expected: { autoBrightness: false, brightness: 15, rewardEnabled: true, rewardTrigger: "weekly", rewardType: "paint" } },
  { name: "never-seen device", device: { last_seen_at: null, last_snapshot_at: null, last_sync_at: null }, expected: { isLive: false, lastSeenAt: null, lastSnapshotAt: null, lastSyncAt: null, syncState: "offline" } },
];

for (const testCase of deviceColumnCases) {
  test(`device columns: ${testCase.name}`, () => {
    const device = makeDeviceRow(testCase.device);
    const owned = mapOwned({ device }).device;
    for (const [key, value] of Object.entries(testCase.expected)) {
      assert.deepEqual(owned[key], value, key);
    }

    const shared = mapShared({ device }).board;
    for (const key of ["customPalette", "paletteId"]) {
      if (key in testCase.expected) {
        assert.deepEqual(shared[key], testCase.expected[key], `shared ${key}`);
      }
    }
  });
}

const reminderCases = [
  { membership: { reminder_enabled: true, reminder_time: "20:15:00" }, expected: { reminderEnabled: true, reminderTime: "20:15" } },
  { membership: { reminder_enabled: false, reminder_time: "07:00:00" }, expected: { reminderEnabled: false, reminderTime: "07:00" } },
  { membership: { reminder_enabled: false, reminder_time: null }, expected: { reminderEnabled: false, reminderTime: "19:30" } },
];

const ownedSinceCases = [
  { name: "the approval time when there is one", membership: { approved_at: "2026-05-02T10:00:00Z", created_at: "2026-05-01T09:00:00Z" }, expected: "2026-05-02T10:00:00Z" },
  { name: "the creation time when it was never approved", membership: { approved_at: null, created_at: "2026-05-01T09:00:00Z" }, expected: "2026-05-01T09:00:00Z" },
  { name: "null when neither was read", membership: {}, expected: null },
];

for (const testCase of ownedSinceCases) {
  test(`owner membership: ownedSince is ${testCase.name}`, () => {
    const device = makeDeviceRow();
    const owned = mapOwned({ device, membership: makeOwnedMembership(device, testCase.membership) }).device;
    assert.equal(owned.ownedSince, testCase.expected);
  });
}

for (const testCase of reminderCases) {
  test(`owner membership: reminder ${JSON.stringify(testCase.membership)}`, () => {
    const device = makeDeviceRow();
    const owned = mapOwned({ device, membership: makeOwnedMembership(device, testCase.membership) }).device;
    assert.equal(owned.reminderEnabled, testCase.expected.reminderEnabled);
    assert.equal(owned.reminderTime, testCase.expected.reminderTime);
  });
}

test("memberships without a device row are skipped; order follows the memberships", () => {
  const first = makeDeviceRow({ id: OTHER_DEVICE_ID, board_id: "b0a4d000-0000-4000-8000-000000000002" });
  const second = makeDeviceRow();

  const owned = mapping.mapOwnedDevices({
    cache: mapping.createDeviceMappingCache(),
    claimedSessions: [],
    currentUserName: "Alex",
    memberships: [makeOwnedMembership(first), makeOwnedMembership(null, { device_id: "gone" }), makeOwnedMembership(second)],
    metrics: [],
    snapshots: [],
  });
  assert.deepEqual(owned.devices.map((device) => device.id), [OTHER_DEVICE_ID, DEVICE_ID]);

  const shared = mapping.mapSharedBoards({
    cache: mapping.createDeviceMappingCache(),
    memberships: [
      makeViewerMembership(first, { id: "m-1" }),
      makeViewerMembership(null, { device_id: "gone", id: "m-2" }),
      makeViewerMembership(second, { id: "m-3" }),
    ],
    metrics: [],
    owners: [],
    snapshots: [],
  });
  assert.deepEqual(shared.boards.map((board) => [board.id, board.viewerMembershipId]), [
    [OTHER_DEVICE_ID, "m-1"],
    [DEVICE_ID, "m-3"],
  ]);
});

test("rows are matched to their own device when several are mapped at once", () => {
  const first = makeDeviceRow({ last_runtime_revision: 0 });
  const second = makeDeviceRow({ board_id: "b0a4d000-0000-4000-8000-000000000002", id: OTHER_DEVICE_ID, last_runtime_revision: 0, name: "Second" });
  const metrics = [makeMetricsRow({ current_habit_name: "Read" }), makeMetricsRow({ current_habit_name: "Run", device_id: OTHER_DEVICE_ID })];
  const snapshots = [
    makeSnapshotRow({ device_id: OTHER_DEVICE_ID, markDayIndex: 5, revision: 31 }),
    makeSnapshotRow({ markDayIndex: 1, revision: 21 }),
  ];

  const owned = mapping.mapOwnedDevices({
    cache: mapping.createDeviceMappingCache(),
    claimedSessions: [],
    currentUserName: "Alex",
    memberships: [makeOwnedMembership(first), makeOwnedMembership(second)],
    metrics,
    snapshots,
  });
  assert.deepEqual(
    owned.devices.map((device) => [device.name, device.runtimeRevision, markedDayIndex(device)]),
    [
      ["Read", 21, 1],
      ["Run", 31, 5],
    ],
  );
  assert.equal(Object.keys(owned.cache.runtimeSnapshotByBoundaryKey).length, 2);

  const shared = mapping.mapSharedBoards({
    cache: mapping.createDeviceMappingCache(),
    memberships: [makeViewerMembership(first, { id: "m-1" }), makeViewerMembership(second, { id: "m-2" })],
    metrics,
    owners: [{ device_id: OTHER_DEVICE_ID, owner_avatar_url: null, owner_display_name: "Olena", owner_user_id: "u-2" }],
    snapshots,
  });
  assert.deepEqual(
    shared.boards.map((board) => [board.habitName, board.ownerName, markedDayIndex(board)]),
    [
      ["Read", "AddOne User", 1],
      ["Run", "Olena", 5],
    ],
  );
});

// ---------------------------------------------------------------------------
// Viewer membership and owner rows
// ---------------------------------------------------------------------------

const viewerMembershipCases = [
  {
    name: "stored preferences pass through",
    membership: { celebration_dwell_seconds: 10, celebration_enabled: true, celebration_transition: "reverse_wipe", celebration_transition_speed: "slow" },
    expected: { celebrationDwellSeconds: 10, celebrationEnabled: true, celebrationTransition: "reverse_wipe", celebrationTransitionSpeed: "slow" },
  },
  {
    name: "null preferences use the defaults",
    membership: { celebration_dwell_seconds: null, celebration_enabled: false, celebration_transition: null, celebration_transition_speed: null },
    expected: "defaults",
  },
];

for (const testCase of viewerMembershipCases) {
  test(`viewer membership: ${testCase.name}`, async () => {
    const device = makeDeviceRow();
    const { board } = mapShared({ device, membership: makeViewerMembership(device, testCase.membership) });

    if (testCase.expected === "defaults") {
      // Read the defaults from the source so this does not go stale when they are retuned.
      const source = await readFile("lib/celebration-transitions.ts", "utf8");
      const constant = (name) => source.match(new RegExp(`export const ${name}[^=]*= ([^;]+);`))[1];
      assert.equal(board.celebrationDwellSeconds, Number(constant("DEFAULT_CELEBRATION_DWELL_SECONDS")));
      assert.equal(board.celebrationTransition, JSON.parse(constant("DEFAULT_CELEBRATION_TRANSITION")));
      assert.equal(board.celebrationTransitionSpeed, JSON.parse(constant("DEFAULT_CELEBRATION_TRANSITION_SPEED")));
      assert.equal(board.celebrationEnabled, false);
      return;
    }

    for (const [key, value] of Object.entries(testCase.expected)) {
      assert.equal(board[key], value, key);
    }
  });
}

test("viewer membership: when a device appears in two memberships the first one's preferences are used for both", () => {
  const device = makeDeviceRow();
  const { boards } = mapping.mapSharedBoards({
    cache: mapping.createDeviceMappingCache(),
    memberships: [
      makeViewerMembership(device, { celebration_enabled: true, id: "m-1" }),
      makeViewerMembership(device, { celebration_enabled: false, id: "m-2" }),
    ],
    metrics: [],
    owners: [],
    snapshots: [],
  });
  assert.deepEqual(boards.map((board) => [board.viewerMembershipId, board.celebrationEnabled]), [
    ["m-1", true],
    ["m-1", true],
  ]);
});

const ownerCases = [
  { name: "owner with name and photo", owners: [{ owner_avatar_url: "https://example.test/a.png", owner_display_name: "Olena" }], expected: ["Olena", "https://example.test/a.png"] },
  { name: "owner without a display name", owners: [{ owner_avatar_url: "https://example.test/a.png", owner_display_name: null }], expected: ["AddOne User", "https://example.test/a.png"] },
  { name: "owner without a photo", owners: [{ owner_avatar_url: null, owner_display_name: "Olena" }], expected: ["Olena", null] },
  { name: "no owner row", owners: [], expected: ["AddOne User", null] },
  { name: "owner row for another device only", owners: [{ device_id: OTHER_DEVICE_ID, owner_avatar_url: null, owner_display_name: "Someone" }], expected: ["AddOne User", null] },
  {
    name: "two owner rows for the device: the last one wins",
    owners: [
      { owner_avatar_url: null, owner_display_name: "First" },
      { owner_avatar_url: null, owner_display_name: "Second" },
    ],
    expected: ["Second", null],
  },
];

for (const testCase of ownerCases) {
  test(`shared board owner: ${testCase.name}`, () => {
    const { board } = mapShared({
      owners: testCase.owners.map((owner) => ({ device_id: DEVICE_ID, owner_user_id: "user-owner", ...owner })),
    });
    assert.deepEqual([board.ownerName, board.ownerAvatarUrl], testCase.expected);
  });
}

test("the owner name on an owned device is the name passed in", () => {
  const result = mapping.mapOwnedDevices({
    cache: mapping.createDeviceMappingCache(),
    claimedSessions: [],
    currentUserName: "AddOne User",
    memberships: [makeOwnedMembership(makeDeviceRow())],
    metrics: [],
    snapshots: [],
  });
  assert.equal(result.devices[0].ownerName, "AddOne User");
});

test("the mapping module imports nothing from React, React Native, Supabase, zustand or expo", async () => {
  const source = await readFile("lib/supabase/device-row-mapping.ts", "utf8");
  const valueImports = [...source.matchAll(/^import (?!type )[^;]*? from "([^"]+)";/gms)].map((match) => match[1]);
  assert.deepEqual(valueImports.sort(), [
    "@/constants/palettes",
    "@/lib/board-art/settings",
    "@/lib/board-recipe",
    "@/lib/celebration-transitions",
    "@/lib/device-connection",
    "@/lib/device-onboarding-session",
    "@/lib/device-truth-boundary",
    "@/lib/nudge-picture",
    "@/lib/runtime-board-projection",
  ]);
});

test("a Simple snapshot maps to a Simple board: recipe, anchor, caps, day log, and goal-0 weeks kept", () => {
  const simpleRecipe = { v: 1, id: "simple", step: "day", mark: "toggle", layout: { rows: 8, block: 8, align: "anchor" }, goal: null };
  // Bit 0 is today (2026-04-08), bit 2 is two days back.
  const dayLog = { end: TODAY, n: 168, bits: "05" + "00".repeat(20) };
  const snapshot = makeSnapshotRow({
    day_log: dayLog,
    settings: { anchor_date: "2026-03-10", recipe: simpleRecipe, recipe_caps: 1 },
    week_targets: Array.from({ length: 21 }, () => 0),
  });
  // The cloud writes weeks without a goal as null in visible_week_targets.
  const metrics = makeMetricsRow({ current_weekly_target: null, visible_week_targets: Array.from({ length: 21 }, () => null) });
  const { device } = mapOwned({ metrics: [metrics], snapshots: [snapshot] });
  assert.equal(device.boardMode, "simple");
  assert.equal(device.anchorDate, "2026-03-10");
  assert.equal(device.recipeCaps, 1);
  assert.equal(device.dayLog["2026-04-08"], true);
  assert.equal(device.dayLog["2026-04-07"], false);
  assert.equal(device.dayLog["2026-04-06"], true);
  assert.deepEqual(device.weekTargets, Array.from({ length: 21 }, () => 0));
  assert.equal(device.weeklyTarget, 4); // the remembered goal (devices.weekly_target)

  const { board } = mapShared({ metrics: [makeMetricsRow()], snapshots: [snapshot] });
  assert.equal(board.boardMode, "simple");
  assert.equal(board.dayLog["2026-04-06"], true);
});

test("a board row with recipe_engine >= 1 can switch modes even before its snapshot says so", () => {
  const device = { ...makeDeviceRow(), recipe_engine: 1 };
  const { device: mapped } = mapOwned({ device, metrics: [makeMetricsRow()], snapshots: [makeSnapshotRow()] });
  assert.equal(mapped.boardMode, "goal");
  assert.equal(mapped.recipeCaps, 1);
});

test("only a board that names its time zone table is offered every zone", () => {
  const knows = (settings) => mapOwned({ device: makeDeviceRow(), metrics: [makeMetricsRow()], snapshots: [{ ...makeSnapshotRow({ markDayIndex: 1 }), settings }] }).device.knowsTimeZones;
  assert.equal(knows({ tz_table: "2026f" }), true);
  assert.equal(knows({ timezone: "Europe/Berlin" }), false);
});

test("the case color is the device's own; on a shared board it comes with the colors", () => {
  const device = makeDeviceRow({ case_color: "#5AA9A3" });
  const rows = { metrics: [makeMetricsRow()], snapshots: [makeSnapshotRow({ markDayIndex: 1 })] };
  const { device: own } = mapOwned({ device, ...rows });
  assert.equal(own.caseColor, "#5AA9A3");
  // What is in customPalette goes back to the board with the next change.
  assert.deepEqual(own.customPalette, {});
  assert.deepEqual(mapShared({ device: maskForViewer(device), ...rows }).board.customPalette, { caseColor: "#5AA9A3" });
});
