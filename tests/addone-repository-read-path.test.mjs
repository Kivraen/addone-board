import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before, beforeEach, mock } from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

// Loads the real cloud repository against a scripted stand-in for the Supabase
// client, to check the read path end to end: what fetchOwnedDevices and
// fetchSharedBoards return, and when they refuse to return anything.
// Mapping rules themselves are covered in device-row-mapping.test.mjs.

const SOURCES = [
  "types/addone.ts",
  "constants/palettes.ts",
  "lib/app-habit.ts",
  "lib/device-command-messages.ts",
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
  "lib/supabase/addone-repository.ts",
];

const NOW = Date.parse("2026-04-08T15:00:00.000Z");
const USER_ID = "user-1";
const DEVICE_ID = "7d1f1c1e-0000-4000-8000-000000000001";
const OTHER_DEVICE_ID = "7d1f1c1e-0000-4000-8000-000000000002";
const NETWORK_ERROR = { message: "TypeError: Network request failed" };

let repository;
let backend;
let cleanup = async () => undefined;
const realSetTimeout = globalThis.setTimeout;

before(async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "addone-repository-read-path-"));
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

  // Stand-in for "@/lib/supabase": hands the repository whatever client the test installed.
  await writeFile(
    path.join(tempDir, outputName("lib/supabase")),
    "export function getSupabaseClient() { return globalThis.__addoneTestSupabase ?? null; }\n",
    "utf8",
  );

  globalThis.__DEV__ = false;
  // The repository waits 600 ms and 1200 ms between network retries. Run them without the wait.
  globalThis.setTimeout = (callback, _delay, ...args) => realSetTimeout(callback, 0, ...args);
  mock.timers.enable({ apis: ["Date"], now: NOW });

  repository = await import(pathToFileURL(path.join(tempDir, outputName("lib/supabase/addone-repository"))).href);
});

after(async () => {
  mock.timers.reset();
  globalThis.setTimeout = realSetTimeout;
  delete globalThis.__addoneTestSupabase;
  delete globalThis.__DEV__;
  await cleanup();
});

beforeEach(() => {
  repository.resetAddOneRepositoryLocalState();
  backend = createBackend();
  globalThis.__addoneTestSupabase = backend.client;
});

// ---------------------------------------------------------------------------
// Scripted Supabase client. Each table and function answers with whatever the
// test put in `backend.tables` / `backend.functions`: a { data, error } value
// or a function returning one. Filters are recorded, not applied.
// ---------------------------------------------------------------------------

function createBackend() {
  const state = {
    calls: [],
    functions: {},
    session: { data: { session: { access_token: "test-access" } }, error: null },
    tables: {},
  };

  function answer(source, key, detail) {
    state.calls.push({ key, ...detail });
    const scripted = source[key];
    if (scripted === undefined) {
      throw new Error(`Unscripted backend call: ${key}`);
    }
    const response = typeof scripted === "function" ? scripted(detail) : scripted;
    return Promise.resolve(response).then((value) => ({ data: null, error: null, ...value }));
  }

  function tableQuery(table) {
    const filters = [];
    const query = {
      maybeSingle: () => answer(state.tables, table, { filters }),
      single: () => answer(state.tables, table, { filters }),
      then: (resolve, reject) => answer(state.tables, table, { filters }).then(resolve, reject),
    };
    for (const method of ["select", "eq", "in", "order", "gt", "limit", "like", "neq", "not"]) {
      query[method] = (...args) => {
        filters.push([method, ...args]);
        return query;
      };
    }
    return query;
  }

  state.client = {
    from: (table) => tableQuery(table),
    auth: { getSession: async () => state.session },
    rpc: (name, args) => answer(state.functions, name, { args }),
  };

  return state;
}

function ago(ms) {
  return new Date(NOW - ms).toISOString();
}

function makeDeviceRow(overrides = {}) {
  return {
    account_removal_completed_at: null,
    account_removal_completion: null,
    account_removal_deadline_at: null,
    account_removal_mode: null,
    account_removal_requested_at: null,
    account_removal_state: "active",
    ambient_auto: true,
    board: { history_era_started_at: ago(30 * 86_400_000) },
    board_id: "b0a4d000-0000-4000-8000-000000000001",
    brightness: 70,
    created_at: ago(90 * 86_400_000),
    day_reset_time: "00:00:00",
    device_auth_token_hash: "hash",
    firmware_channel: "stable",
    firmware_version: "2.3.1",
    hardware_profile: "addone-v1",
    hardware_uid: "AO_A1B2C3D4E5F6",
    id: DEVICE_ID,
    last_factory_reset_at: null,
    last_runtime_revision: 12,
    last_seen_at: ago(10_000),
    last_snapshot_at: ago(20_000),
    last_snapshot_hash: "hash-12",
    last_sync_at: ago(10_000),
    name: "AddOne",
    palette_custom: {},
    palette_preset: "classic",
    recovery_state: "ready",
    reset_epoch: 3,
    reward_artwork_id: null,
    reward_enabled: false,
    reward_trigger: "daily",
    reward_type: "clock",
    timezone: "UTC",
    updated_at: ago(10_000),
    week_start: "monday",
    weekly_target: 4,
    ...overrides,
  };
}

function makeSnapshotRow(overrides = {}) {
  const boardDays = Array.from({ length: 21 }, () => Array.from({ length: 7 }, () => false));
  boardDays[0][1] = true;
  return {
    board_days: boardDays,
    board_hash: "hash-12",
    created_at: ago(20_000),
    current_week_start: "2026-04-06",
    device_id: DEVICE_ID,
    generated_at: ago(20_000),
    history_era: 1,
    id: "snapshot-12",
    revision: 12,
    settings: {},
    today_row: 2,
    week_targets: Array.from({ length: 21 }, () => 3),
    ...overrides,
  };
}

function makeMetricsRow(overrides = {}) {
  return {
    current_daily_minimum: "Ten pages",
    current_habit_name: "Read",
    current_habit_started_on_local: "2026-03-10",
    current_weekly_target: 5,
    device_id: DEVICE_ID,
    history_era_started_at: ago(30 * 86_400_000),
    recorded_days_total: 17,
    successful_weeks_total: 2,
    visible_week_targets: Array.from({ length: 21 }, () => 5),
    ...overrides,
  };
}

function scriptOwnedBackend(overrides = {}) {
  const device = (typeof overrides.device === "function" ? overrides.device() : overrides.device) ?? makeDeviceRow();
  backend.tables = {
    device_memberships: { data: [{ device, device_id: device.id, reminder_enabled: true, reminder_time: "20:15:00" }] },
    device_onboarding_sessions: { data: [] },
    device_runtime_snapshots: { data: [makeSnapshotRow()] },
    profiles: { data: { display_name: "Alex", user_id: USER_ID } },
    ...overrides.tables,
  };
  backend.functions = {
    finalize_stale_device_account_removals_for_user: { data: null },
    list_device_history_metrics_for_user: { data: [makeMetricsRow()] },
    ...overrides.functions,
  };
}

function scriptSharedBackend(overrides = {}) {
  const devices = overrides.devices ?? [makeDeviceRow({ hardware_uid: null, reset_epoch: 0 })];
  backend.tables = {
    device_memberships: {
      data: devices.map((device, index) => ({
        celebration_dwell_seconds: null,
        celebration_enabled: true,
        celebration_transition: null,
        celebration_transition_speed: null,
        device,
        device_id: device.id,
        id: `membership-${index + 1}`,
      })),
    },
    device_runtime_snapshots: { data: devices.map((device) => makeSnapshotRow({ device_id: device.id })) },
    ...overrides.tables,
  };
  backend.functions = {
    list_shared_board_history_metrics_for_user: { data: devices.map((device) => makeMetricsRow({ device_id: device.id })) },
    list_shared_board_owners: {
      data: devices.map((device) => ({ device_id: device.id, owner_avatar_url: null, owner_display_name: "Olena", owner_user_id: "user-2" })),
    },
    ...overrides.functions,
  };
}

function callCount(key) {
  return backend.calls.filter((call) => call.key === key).length;
}

// ---------------------------------------------------------------------------
// Owned devices
// ---------------------------------------------------------------------------

test("fetchOwnedDevices returns the mapped device from the rows the backend sent", async () => {
  scriptOwnedBackend();

  const devices = await repository.fetchOwnedDevices({ userId: USER_ID });

  assert.equal(devices.length, 1);
  assert.equal(devices[0].id, DEVICE_ID);
  assert.equal(devices[0].name, "Read");
  assert.equal(devices[0].ownerName, "Alex");
  assert.equal(devices[0].runtimeRevision, 12);
  assert.equal(devices[0].syncState, "online");
  assert.equal(devices[0].pendingOnboardingFinalization, false);
  assert.deepEqual(devices[0].days[0], [false, true, false, false, false, false, false]);

  // Owner memberships only, and snapshots only for the devices found.
  const membershipCall = backend.calls.find((call) => call.key === "device_memberships");
  assert.deepEqual(
    membershipCall.filters.filter(([method]) => method === "eq"),
    [
      ["eq", "user_id", USER_ID],
      ["eq", "role", "owner"],
      ["eq", "status", "approved"],
    ],
  );
  const snapshotCall = backend.calls.find((call) => call.key === "device_runtime_snapshots");
  assert.deepEqual(snapshotCall.filters.find(([method]) => method === "eq"), ["eq", "device_id", DEVICE_ID]);
  // The newest few, not all 50 the server keeps.
  assert.deepEqual(snapshotCall.filters.find(([method]) => method === "limit"), ["limit", 3]);
  assert.equal(callCount("device_runtime_snapshots"), 1);
});

test("fetchOwnedDevices reads all of a board's snapshots when its last one is not among the newest", async () => {
  // The board's clock went back: what it said last is dated before what it said earlier.
  const last = makeSnapshotRow({ created_at: ago(5 * 3_600_000), generated_at: ago(5 * 3_600_000) });
  const dated = [9, 10, 11].map((revision) => makeSnapshotRow({ created_at: ago(3_600_000), generated_at: ago(3_600_000), id: `snapshot-${revision}`, revision }));
  scriptOwnedBackend({
    tables: {
      device_runtime_snapshots: ({ filters }) => ({ data: filters.some(([method]) => method === "limit") ? dated : [...dated, last] }),
    },
  });

  const [device] = await repository.fetchOwnedDevices({ userId: USER_ID });
  assert.equal(device.runtimeRevision, 12);
  assert.equal(callCount("device_runtime_snapshots"), 2);
});

test("fetchOwnedDevices with no owned device returns an empty list without loading snapshots or metrics", async () => {
  scriptOwnedBackend({ tables: { device_memberships: { data: [] } } });

  assert.deepEqual(await repository.fetchOwnedDevices({ userId: USER_ID }), []);
  assert.equal(callCount("device_runtime_snapshots"), 0);
  assert.equal(callCount("list_device_history_metrics_for_user"), 0);
});

test("fetchOwnedDevices asks nothing while the sign-in can't be renewed: as nobody it would find no boards", async () => {
  scriptOwnedBackend({});
  backend.session = { data: { session: null }, error: { message: "Network request failed" } };

  await assert.rejects(repository.fetchOwnedDevices({ userId: USER_ID }), /Network request failed/);
  assert.deepEqual(backend.calls, []);
});

// This replaces the source-text check that used to live in
// t081-invariant-guardrails.test.mjs: a board must never be drawn empty just
// because the snapshot request failed.
test("fetchOwnedDevices fails closed when runtime snapshots cannot be loaded", async () => {
  scriptOwnedBackend({ tables: { device_runtime_snapshots: { error: NETWORK_ERROR } } });

  await assert.rejects(repository.fetchOwnedDevices({ userId: USER_ID }), /Network request failed/);
  // Three attempts, then the failure is passed on rather than swallowed.
  assert.equal(callCount("device_runtime_snapshots"), 3);
});

test("fetchOwnedDevices fails closed on a snapshot failure even when a snapshot is remembered from an earlier load", async () => {
  scriptOwnedBackend();
  await repository.fetchOwnedDevices({ userId: USER_ID });

  backend.tables.device_runtime_snapshots = { error: NETWORK_ERROR };
  await assert.rejects(repository.fetchOwnedDevices({ userId: USER_ID }), /Network request failed/);
});

test("fetchOwnedDevices recovers when the snapshot request succeeds on a retry", async () => {
  let attempts = 0;
  scriptOwnedBackend({
    tables: {
      device_runtime_snapshots: () => {
        attempts += 1;
        return attempts < 3 ? { error: NETWORK_ERROR } : { data: [makeSnapshotRow()] };
      },
    },
  });

  const devices = await repository.fetchOwnedDevices({ userId: USER_ID });
  assert.equal(devices[0].runtimeRevision, 12);
  assert.equal(attempts, 3);
});

test("fetchOwnedDevices passes a non-network snapshot error on without retrying", async () => {
  scriptOwnedBackend({ tables: { device_runtime_snapshots: { error: { message: "permission denied for table device_runtime_snapshots" } } } });

  await assert.rejects(repository.fetchOwnedDevices({ userId: USER_ID }), /permission denied/);
  assert.equal(callCount("device_runtime_snapshots"), 1);
});

test("fetchOwnedDevices uses the last-known metrics when the metrics call hits a network failure", async () => {
  scriptOwnedBackend();
  const first = await repository.fetchOwnedDevices({ userId: USER_ID });
  assert.equal(first[0].name, "Read");

  backend.functions.list_device_history_metrics_for_user = { error: NETWORK_ERROR };
  const second = await repository.fetchOwnedDevices({ userId: USER_ID });
  assert.equal(second[0].name, "Read");
  assert.equal(second[0].recordedDaysTotal, 17);
  assert.deepEqual(second, first);
});

test("fetchOwnedDevices without last-known metrics falls back to the device row when the metrics call hits a network failure", async () => {
  scriptOwnedBackend({ functions: { list_device_history_metrics_for_user: { error: NETWORK_ERROR } } });

  const devices = await repository.fetchOwnedDevices({ userId: USER_ID });
  assert.equal(devices[0].name, "AddOne");
  assert.equal(devices[0].recordedDaysTotal, 0);
});

test("resetAddOneRepositoryLocalState forgets last-known metrics and snapshots", async () => {
  scriptOwnedBackend();
  await repository.fetchOwnedDevices({ userId: USER_ID });

  repository.resetAddOneRepositoryLocalState();
  backend.functions.list_device_history_metrics_for_user = { error: NETWORK_ERROR };
  backend.tables.device_runtime_snapshots = { data: [] };

  const devices = await repository.fetchOwnedDevices({ userId: USER_ID });
  assert.equal(devices[0].name, "AddOne");
  assert.deepEqual(devices[0].days[0], [false, false, false, false, false, false, false]);
});

test("fetchOwnedDevices reuses the last-known snapshot when a later load returns none", async () => {
  scriptOwnedBackend();
  await repository.fetchOwnedDevices({ userId: USER_ID });

  backend.tables.device_runtime_snapshots = { data: [] };
  const devices = await repository.fetchOwnedDevices({ userId: USER_ID });
  assert.deepEqual(devices[0].days[0], [false, true, false, false, false, false, false]);
});

test("fetchOwnedDevices passes a metrics error that is not a network failure on", async () => {
  scriptOwnedBackend({ functions: { list_device_history_metrics_for_user: { error: { message: "permission denied for function" } } } });

  await assert.rejects(repository.fetchOwnedDevices({ userId: USER_ID }), /permission denied for function/);
});

test("fetchOwnedDevices flags a device whose newest claimed onboarding session is not finalized", async () => {
  scriptOwnedBackend({
    tables: {
      device_onboarding_sessions: {
        data: [{ claimed_at: ago(60_000), created_at: ago(120_000), device_id: DEVICE_ID, finalized_at: null, flow_kind: "onboarding", id: "session-1" }],
      },
    },
  });

  const devices = await repository.fetchOwnedDevices({ userId: USER_ID });
  assert.equal(devices[0].pendingOnboardingFinalization, true);
});

const olderBackendCases = [
  {
    name: "history metrics function missing",
    override: { functions: { list_device_history_metrics_for_user: { error: { message: "Could not find the function public.list_device_history_metrics_for_user in the schema cache" } } } },
    check: (device) => assert.equal(device.name, "AddOne"),
  },
  {
    name: "removal finalizer function missing",
    override: { device: () => makeDeviceRow({ account_removal_state: "pending_device_reset" }), functions: { finalize_stale_device_account_removals_for_user: { error: { message: "Could not find the function public.finalize_stale_device_account_removals_for_user in the schema cache" } } } },
    check: (device) => assert.equal(device.name, "Read"),
  },
  {
    name: "onboarding sessions without finalized_at",
    override: { tables: { device_onboarding_sessions: { error: { message: "column device_onboarding_sessions.finalized_at does not exist" } } } },
    check: (device) => assert.equal(device.pendingOnboardingFinalization, false),
  },
];

for (const testCase of olderBackendCases) {
  test(`fetchOwnedDevices still answers against an older backend: ${testCase.name}`, async () => {
    scriptOwnedBackend(testCase.override);
    const devices = await repository.fetchOwnedDevices({ userId: USER_ID });
    assert.equal(devices.length, 1);
    testCase.check(devices[0]);
  });
}

test("fetchOwnedDevices passes other removal-finalizer and onboarding-session errors on", async () => {
  scriptOwnedBackend({
    device: makeDeviceRow({ account_removal_state: "pending_device_reset" }),
    functions: { finalize_stale_device_account_removals_for_user: { error: { message: "boom" } } },
  });
  await assert.rejects(repository.fetchOwnedDevices({ userId: USER_ID }), /boom/);

  scriptOwnedBackend({ tables: { device_onboarding_sessions: { error: { message: "permission denied" } } } });
  await assert.rejects(repository.fetchOwnedDevices({ userId: USER_ID }), /permission denied/);
});

test("fetchOwnedDevices names the owner AddOne User when the profile cannot be loaded", async () => {
  scriptOwnedBackend({ tables: { profiles: { error: { message: "profile lookup failed" } } } });

  const devices = await repository.fetchOwnedDevices({ userId: USER_ID });
  assert.equal(devices[0].ownerName, "AddOne User");
});

test("fetchOwnedDevices asks to finish removals only when a board is being removed, then reads the list again", async () => {
  scriptOwnedBackend();
  await repository.fetchOwnedDevices({ userId: USER_ID });
  assert.equal(callCount("finalize_stale_device_account_removals_for_user"), 0);

  let isFinished = false;
  const leaving = makeDeviceRow({ account_removal_state: "pending_device_reset" });
  scriptOwnedBackend({
    functions: { finalize_stale_device_account_removals_for_user: () => { isFinished = true; return { data: 1 }; } },
    tables: { device_memberships: () => ({ data: isFinished ? [] : [{ device: leaving, device_id: leaving.id, reminder_enabled: true, reminder_time: "20:15:00" }] }) },
  });
  assert.deepEqual(await repository.fetchOwnedDevices({ userId: USER_ID }), []);
});

test("fetchOwnedDevices asks about known boards together with the list, and again for a board it didn't expect", async () => {
  scriptOwnedBackend();
  await repository.fetchOwnedDevices({ userId: USER_ID });

  // The list never answers: everything about the known board has been asked for all the same.
  let answerList;
  backend.tables.device_memberships = () => new Promise((resolve) => { answerList = resolve; });
  backend.calls.length = 0;
  void repository.fetchOwnedDevices({ userId: USER_ID });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(callCount("device_runtime_snapshots"), 1);
  assert.equal(callCount("list_device_history_metrics_for_user"), 1);
  assert.equal(typeof answerList, "function");

  const added = makeDeviceRow({ id: OTHER_DEVICE_ID });
  scriptOwnedBackend({ device: added, tables: { device_runtime_snapshots: { data: [makeSnapshotRow({ device_id: OTHER_DEVICE_ID, revision: 77 })] } } });
  backend.calls.length = 0;
  const devices = await repository.fetchOwnedDevices({ userId: USER_ID });
  assert.equal(devices[0].runtimeRevision, 77);
  assert.equal(callCount("device_runtime_snapshots"), 2);
});

test("boards from kept rows are the same boards, and a newer answer isn't replaced by them", async () => {
  scriptOwnedBackend();
  const fresh = await repository.fetchOwnedDevices({ userId: USER_ID });
  const rows = JSON.parse(JSON.stringify(repository.lastOwnedBoardRows(USER_ID)));
  assert.deepEqual(repository.boardsFromKeptRows(USER_ID, rows), fresh);
  assert.notEqual(repository.lastOwnedBoardRows(USER_ID), rows);
  assert.equal(repository.lastOwnedBoardRows("someone-else"), null);

  repository.resetAddOneRepositoryLocalState();
  assert.equal(repository.lastOwnedBoardRows(USER_ID), null);
  repository.boardsFromKeptRows(USER_ID, rows);
  assert.equal(repository.lastOwnedBoardRows(USER_ID), rows);
});

// ---------------------------------------------------------------------------
// Shared boards
// ---------------------------------------------------------------------------

test("fetchSharedBoards returns the mapped board from the rows the backend sent", async () => {
  scriptSharedBackend();

  const boards = await repository.fetchSharedBoards(USER_ID);

  assert.equal(boards.length, 1);
  assert.equal(boards[0].id, DEVICE_ID);
  assert.equal(boards[0].habitName, "Read");
  assert.equal(boards[0].ownerName, "Olena");
  assert.equal(boards[0].viewerMembershipId, "membership-1");
  assert.equal(boards[0].weeklyTarget, 5);
  assert.deepEqual(boards[0].days[0], [false, true, false, false, false, false, false]);

  const membershipCall = backend.calls.find((call) => call.key === "device_memberships");
  assert.deepEqual(
    membershipCall.filters.filter(([method]) => method === "eq"),
    [
      ["eq", "user_id", USER_ID],
      ["eq", "role", "viewer"],
      ["eq", "status", "approved"],
    ],
  );
  assert.deepEqual(backend.calls.find((call) => call.key === "list_shared_board_owners").args, { p_device_ids: [DEVICE_ID] });
  assert.deepEqual(backend.calls.find((call) => call.key === "list_shared_board_history_metrics_for_user").args, { p_device_ids: [DEVICE_ID] });
});

test("fetchSharedBoards with no shared board returns an empty list without further calls", async () => {
  scriptSharedBackend({ devices: [] });

  assert.deepEqual(await repository.fetchSharedBoards(USER_ID), []);
  assert.deepEqual(backend.calls.map((call) => call.key), ["device_memberships"]);
});

test("fetchSharedBoards fails closed when runtime snapshots cannot be loaded", async () => {
  scriptSharedBackend({ tables: { device_runtime_snapshots: { error: NETWORK_ERROR } } });

  await assert.rejects(repository.fetchSharedBoards(USER_ID), /Network request failed/);
});

test("fetchSharedBoards fails closed when metrics cannot be loaded and there is no last-known row", async () => {
  scriptSharedBackend({ functions: { list_shared_board_history_metrics_for_user: { error: NETWORK_ERROR } } });

  await assert.rejects(repository.fetchSharedBoards(USER_ID), /Network request failed/);
});

test("fetchSharedBoards fails closed when metrics cannot be loaded and only some boards have a last-known row", async () => {
  const first = makeDeviceRow();
  scriptSharedBackend({ devices: [first] });
  await repository.fetchSharedBoards(USER_ID);

  const second = makeDeviceRow({ board_id: "b0a4d000-0000-4000-8000-000000000002", id: OTHER_DEVICE_ID });
  scriptSharedBackend({ devices: [first, second], functions: { list_shared_board_history_metrics_for_user: { error: NETWORK_ERROR } } });

  await assert.rejects(repository.fetchSharedBoards(USER_ID), /Network request failed/);
});

test("fetchSharedBoards uses last-known metrics when every board has one", async () => {
  scriptSharedBackend();
  const first = await repository.fetchSharedBoards(USER_ID);

  backend.functions.list_shared_board_history_metrics_for_user = { error: NETWORK_ERROR };
  const second = await repository.fetchSharedBoards(USER_ID);
  assert.deepEqual(second, first);
  assert.equal(second[0].habitName, "Read");
});

test("last-known metrics are not shared between owned devices and shared boards", async () => {
  scriptOwnedBackend();
  await repository.fetchOwnedDevices({ userId: USER_ID });

  scriptSharedBackend({ devices: [makeDeviceRow()], functions: { list_shared_board_history_metrics_for_user: { error: NETWORK_ERROR } } });
  await assert.rejects(repository.fetchSharedBoards(USER_ID), /Network request failed/);
});

test("fetchSharedBoards still answers against a backend without the shared metrics function", async () => {
  scriptSharedBackend({
    functions: {
      list_shared_board_history_metrics_for_user: {
        error: { message: "Could not find the function public.list_shared_board_history_metrics_for_user in the schema cache" },
      },
    },
  });

  const boards = await repository.fetchSharedBoards(USER_ID);
  assert.equal(boards[0].habitName, "AddOne");
  assert.equal(boards[0].weeklyTarget, 4);
});

test("fetchSharedBoards passes an owner lookup error on", async () => {
  scriptSharedBackend({ functions: { list_shared_board_owners: { error: { message: "owner lookup failed" } } } });

  await assert.rejects(repository.fetchSharedBoards(USER_ID), /owner lookup failed/);
});

test("fetchSharedBoards maps a viewer-masked device row", async () => {
  const masked = makeDeviceRow({
    account_removal_state: "active",
    device_auth_token_hash: null,
    hardware_uid: null,
    last_factory_reset_at: null,
    recovery_state: "ready",
    reset_epoch: 0,
  });
  scriptSharedBackend({ devices: [masked] });

  const boards = await repository.fetchSharedBoards(USER_ID);
  assert.equal(boards[0].syncState, "online");
  assert.equal(boards[0].habitName, "Read");
});

// ---------------------------------------------------------------------------
// Membership changes go through their RPCs only. A direct status update on
// device_memberships is refused by guard_device_membership_protected_update,
// so a failing RPC must surface its own error and touch no table.
// ---------------------------------------------------------------------------

const MEMBERSHIP_ID = "e1a0c000-0000-4000-8000-000000000001";

for (const [label, call, rpcName] of [
  ["revokeDeviceViewerMembership", (params) => repository.revokeDeviceViewerMembership(params), "revoke_device_viewer_membership"],
  ["leaveSharedBoard", (params) => repository.leaveSharedBoard(params), "leave_shared_board"],
]) {
  test(`${label} returns the membership the RPC answers with`, async () => {
    backend.functions[rpcName] = { data: { id: MEMBERSHIP_ID, status: "revoked" } };

    const membership = await call({ deviceId: DEVICE_ID, membershipId: MEMBERSHIP_ID });
    assert.equal(membership.status, "revoked");
    assert.deepEqual(backend.calls.map((entry) => entry.key), [rpcName]);
    assert.deepEqual(backend.calls[0].args, { p_device_id: DEVICE_ID, p_membership_id: MEMBERSHIP_ID });
  });

  test(`${label} surfaces a missing-function error without a direct table update`, async () => {
    const message = `Could not find the function public.${rpcName}(p_device_id, p_membership_id) in the schema cache`;
    backend.functions[rpcName] = { error: { message } };

    await assert.rejects(call({ deviceId: DEVICE_ID, membershipId: MEMBERSHIP_ID }), (error) => error.message === message);
    assert.deepEqual(backend.calls.map((entry) => entry.key), [rpcName]);
  });

  test(`${label} surfaces any other RPC error unchanged`, async () => {
    backend.functions[rpcName] = { error: { message: "Only the board owner can do that." } };

    await assert.rejects(call({ deviceId: DEVICE_ID, membershipId: MEMBERSHIP_ID }), /Only the board owner can do that\./);
    assert.deepEqual(backend.calls.map((entry) => entry.key), [rpcName]);
  });
}

test("a drawing read back from a board is one this person sent", async () => {
  // Commands stay with the board: whoever takes it over must not get the last owner's drawing.
  const rows = [
    { data: "theirs", piece: "my-theirs", user: "user-2" },
    { data: "mine", piece: "my-mine", user: USER_ID },
  ];
  backend.tables.device_commands = ({ filters }) => {
    const wanted = (column) => filters.find(([method, name]) => method === "eq" && name === column)?.[2];
    assert.equal(wanted("device_id"), DEVICE_ID);
    const user = wanted("requested_by_user_id");
    const piece = wanted("payload->>piece");
    const row = rows.find((one) => (!user || one.user === user) && (!piece || one.piece === piece));
    return { data: row ? { data: row.data, piece: row.piece } : null };
  };

  assert.deepEqual(await repository.fetchSentDrawing(DEVICE_ID, USER_ID, null), { data: "mine", piece: "my-mine" });
  assert.deepEqual(await repository.fetchSentDrawing(DEVICE_ID, USER_ID, "my-mine"), { data: "mine", piece: "my-mine" });
  assert.equal(await repository.fetchSentDrawing(DEVICE_ID, USER_ID, "my-theirs"), null);
});

test("the repository no longer offers the closed direct claim path", async () => {
  // claim_device is revoked from authenticated (migration 20261212100000).
  assert.equal(repository.claimDevice, undefined);
  for (const sourcePath of ["lib/supabase/addone-repository.ts", "hooks/use-devices.ts"]) {
    const source = await readFile(path.resolve(sourcePath), "utf8");
    assert.doesNotMatch(source, /rpc\("claim_device"/, sourcePath);
    assert.doesNotMatch(source, /claimDevice|claimMutation/, sourcePath);
  }
});
