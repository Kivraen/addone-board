import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import test from "node:test";

import {
  BROKER_LOGIN_FILTER_ERROR_LOG,
  isBrokerLoginSchemaError,
  createBrokerLoginFilter,
  ENVELOPE_SELECT_FILTERED,
  ENVELOPE_SELECT_UNFILTERED,
  fetchQueuedCommandEnvelope,
  FLAT_SELECT_FILTERED,
  FLAT_SELECT_UNFILTERED,
  listQueuedCommandPage,
  listQueuedCommandsFlat,
  PAGE_SELECT_FILTERED,
  PAGE_SELECT_UNFILTERED,
} from "../services/realtime-gateway/src/command-queue-queries.mjs";
import {
  createGateway,
  DEFAULT_GATEWAY_LIMITS,
  DEFAULT_REPLAY_LIMITS,
  BOARD_COMMAND_BUDGET_BYTES,
  FAIL_UNSENDABLE_RPC,
  isMissingRpcFunctionError,
  MAX_UNSENDABLE_REPORTS_IN_FLIGHT,
  PRESENCE_BATCH_RECHECK_MS,
  PRESENCE_BATCH_RPC,
  UNSENDABLE_COMMAND_REASON,
} from "../services/realtime-gateway/src/gateway.mjs";
import { createHealthRequestHandler, shouldRestart, statusSince } from "../services/realtime-gateway/src/health.mjs";
import { createTokenBucketLimiter, createWorkLimiter } from "../services/realtime-gateway/src/limits.mjs";
import { createGatewayAdminPort } from "../services/realtime-gateway/src/admin-port.mjs";

const PREFIX = "addone-dev";
const UID_A = "AO_AAAAAAAAAAAA";
const UID_B = "AO_BBBBBBBBBBBB";
const TOKEN = "a".repeat(64);

// ---- fakes -----------------------------------------------------------------

function createFakeClock(start = Date.parse("2026-12-12T10:00:00Z")) {
  let current = start;
  const timers = [];
  let nextId = 1;
  return {
    now: () => current,
    advance(ms) {
      current += ms;
      for (;;) {
        timers.sort((left, right) => left.at - right.at);
        const due = timers[0];
        if (!due || due.at > current) break;
        timers.shift();
        due.fn();
      }
    },
    timers: {
      setTimeout(fn, ms) {
        const id = nextId++;
        timers.push({ at: current + ms, fn, id });
        return id;
      },
      clearTimeout(id) {
        const index = timers.findIndex((timer) => timer.id === id);
        if (index >= 0) timers.splice(index, 1);
      },
    },
  };
}

function createFakeMqtt() {
  const published = [];
  return {
    published,
    publish(topic, payload, options, callback) {
      published.push({ options, payload, topic });
      callback?.(null);
    },
  };
}

// In-memory stand-in for device_commands + devices with the same semantics as
// listQueuedCommandPage: devices ordered by id, cursor after id, per-device
// oldest-first limit.
function createFakeAdmin({ commands = [], devices = [], rpcImpl, pageError = null } = {}) {
  const rpcCalls = [];
  const pageCalls = [];
  const flatCalls = [];
  return {
    commands,
    flatCalls,
    pageCalls,
    rpcCalls,
    async rpc(name, params, options = {}) {
      rpcCalls.push({ name, params, signal: options.signal });
      return rpcImpl ? rpcImpl(name, params, options) : { error: null };
    },
    async listQueuedCommandsFlat({ limit }) {
      flatCalls.push({ limit });
      const byId = new Map(devices.map((device) => [device.id, device]));
      return commands
        .filter((row) => row.status === "queued" && byId.get(row.device_id)?.hardware_uid)
        .sort((left, right) => Date.parse(left.requested_at) - Date.parse(right.requested_at))
        .slice(0, limit)
        .map((row) => ({
          hardwareUid: byId.get(row.device_id).hardware_uid,
          message: { id: row.id, kind: row.kind, payload: row.payload ?? {}, request_key: row.request_key, requested_at: row.requested_at, schema_version: 1 },
          ...(row.requested_by_user_id ? { requestedByUserId: row.requested_by_user_id } : {}),
        }));
    },
    async fetchQueuedCommandEnvelope(commandId) {
      const command = commands.find((row) => row.id === commandId && ["queued", "delivered"].includes(row.status));
      const device = devices.find((row) => row.id === command?.device_id);
      if (!command || !device?.hardware_uid) return null;
      return {
        deviceId: device.id,
        hardwareUid: device.hardware_uid,
        message: {
          id: command.id,
          kind: command.kind,
          payload: command.payload ?? {},
          request_key: command.request_key,
          requested_at: command.requested_at,
          schema_version: 1,
        },
        requestedByUserId: null,
      };
    },
    async listQueuedCommandPage({ afterDeviceId, deviceLimit, perDeviceLimit }) {
      pageCalls.push({ afterDeviceId, deviceLimit, perDeviceLimit });
      if (pageError) throw pageError;
      const rows = [...devices]
        .sort((left, right) => left.id.localeCompare(right.id))
        .filter((device) => !afterDeviceId || device.id > afterDeviceId)
        .map((device) => ({
          device,
          queued: commands
            .filter((row) => row.device_id === device.id && row.status === "queued")
            .sort((left, right) => Date.parse(left.requested_at) - Date.parse(right.requested_at))
            .slice(0, perDeviceLimit),
        }))
        .filter((row) => row.queued.length > 0)
        .slice(0, deviceLimit);
      return {
        devices: rows
          .filter((row) => row.device.hardware_uid)
          .map((row) => ({
            deviceId: row.device.id,
            envelopes: row.queued.map((command) => ({
              deviceId: row.device.id,
              hardwareUid: row.device.hardware_uid,
              message: {
                id: command.id,
                kind: command.kind,
                payload: command.payload ?? {},
                request_key: command.request_key,
                requested_at: command.requested_at,
                schema_version: 1,
              },
              ...(command.requested_by_user_id ? { requestedByUserId: command.requested_by_user_id } : {}),
            })),
            hardwareUid: row.device.hardware_uid,
          })),
        lastDeviceId: rows.at(-1)?.device.id ?? null,
        scannedDevices: rows.length,
      };
    },
  };
}

function makeGateway({ admin = createFakeAdmin(), clock = createFakeClock(), limits, presenceBatchMs, replay } = {}) {
  const mqtt = createFakeMqtt();
  const logs = [];
  const captured = [];
  const gateway = createGateway({
    admin,
    captureException: (error, extra) => captured.push({ error, extra }),
    clock,
    config: { limits, presenceBatchMs, qos: 1, replay, republishCooldownMs: 15_000, topicPrefix: PREFIX },
    log: (message) => logs.push(message),
    mqtt,
    timers: clock.timers,
  });
  return { admin, captured, clock, gateway, logs, mqtt };
}

const topic = (uid, route) => `${PREFIX}/device/${uid}/${route}`;
const message = (value) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value), "utf8");
const emptyBoard = () => Array.from({ length: 21 }, () => Array.from({ length: 7 }, () => false));

function snapshotPayload(overrides = {}) {
  return {
    board_days: emptyBoard(),
    current_week_start: "2026-12-07",
    device_auth_token: TOKEN,
    generated_at: "2026-12-12T10:00:00Z",
    revision: 42,
    settings: { name: "Bicycle", weekly_target: 5 },
    today_row: 4,
    week_targets: Array.from({ length: 21 }, () => 5),
    ...overrides,
  };
}

// ---- happy paths: same RPC call as the pre-refactor index.mjs --------------

test("ack produces the same ack_device_command call as before", async () => {
  const { admin, gateway } = makeGateway();
  const result = await gateway.handleMessage(
    topic(UID_A, "ack"),
    message({ command_id: "cmd-1", device_auth_token: TOKEN, status: "applied" }),
  );
  assert.deepEqual(result, { status: "handled" });
  assert.deepEqual(admin.rpcCalls.map(({ name, params }) => ({ name, params })), [
    {
      name: "ack_device_command",
      params: {
        p_command_id: "cmd-1",
        p_device_auth_token: TOKEN,
        p_hardware_uid: UID_A,
        p_last_error: null,
        p_status: "applied",
      },
    },
  ]);
});

test("presence produces the same device_heartbeat call as before", async () => {
  const { admin, gateway } = makeGateway();
  await gateway.handleMessage(
    topic(UID_A, "presence"),
    message({ device_auth_token: TOKEN, firmware_version: "1.4.0", hardware_profile: "addone-v1", last_sync_at: "2026-12-12T10:00:00Z" }),
  );
  assert.deepEqual(admin.rpcCalls.map(({ name, params }) => ({ name, params })), [
    {
      name: "device_heartbeat",
      params: {
        p_device_auth_token: TOKEN,
        p_firmware_version: "1.4.0",
        p_hardware_profile: "addone-v1",
        p_hardware_uid: UID_A,
        p_last_sync_at: "2026-12-12T10:00:00Z",
      },
    },
  ]);
});

// ---- presence batching -----------------------------------------------------

const settle = () => new Promise((resolve) => setImmediate(resolve));
const presenceOf = (gateway, uid, version = "2.0.0") =>
  gateway.handleMessage(topic(uid, "presence"), message({ device_auth_token: TOKEN, firmware_version: version }));
const reportedUids = (call) => call.params.p_reports.map((report) => report.p_hardware_uid);

test("presence batch: many boards go in one call, newest report per board", async () => {
  const { admin, clock, gateway } = makeGateway({ presenceBatchMs: 5000 });
  assert.deepEqual(await presenceOf(gateway, UID_A, "1.9.0"), { status: "queued" });
  await presenceOf(gateway, UID_B);
  await presenceOf(gateway, UID_A, "2.0.0");
  assert.equal(admin.rpcCalls.length, 0);
  clock.advance(5000);
  await settle();
  assert.deepEqual(admin.rpcCalls.map(({ name }) => name), [PRESENCE_BATCH_RPC]);
  assert.deepEqual(admin.rpcCalls[0].params.p_reports[0], {
    p_device_auth_token: TOKEN,
    p_firmware_version: "2.0.0",
    p_hardware_profile: null,
    p_hardware_uid: UID_A,
    p_last_sync_at: null,
  });
  assert.deepEqual(reportedUids(admin.rpcCalls[0]), [UID_A, UID_B]);
  // Nobody reported: no call.
  clock.advance(60_000);
  await settle();
  assert.equal(admin.rpcCalls.length, 1);
});

test("presence batch: other messages are not held back", async () => {
  const { admin, gateway } = makeGateway({ presenceBatchMs: 5000 });
  await presenceOf(gateway, UID_A);
  await gateway.handleMessage(topic(UID_A, "ack"), message({ command_id: "c", device_auth_token: TOKEN, status: "applied" }));
  assert.deepEqual(admin.rpcCalls.map(({ name }) => name), ["ack_device_command"]);
});

test("presence batch: 450 boards go in calls of at most 200", async () => {
  const { admin, clock, gateway } = makeGateway({ presenceBatchMs: 5000 });
  for (let index = 0; index < 450; index += 1) await presenceOf(gateway, `AO_${index}`);
  clock.advance(5000);
  await settle();
  assert.deepEqual(admin.rpcCalls.map((call) => reportedUids(call).length), [200, 200, 50]);
});

test("presence batch: a schema without the function gets one call per board, and is asked again later", async () => {
  let deployed = false;
  const admin = createFakeAdmin({
    rpcImpl: (name) =>
      name === PRESENCE_BATCH_RPC && !deployed ? { error: { code: "PGRST202", message: "missing" } } : { data: [], error: null },
  });
  const { clock, gateway } = makeGateway({ admin, presenceBatchMs: 5000 });
  await presenceOf(gateway, UID_A);
  clock.advance(5000);
  await settle();
  assert.deepEqual(admin.rpcCalls.map(({ name }) => name), [PRESENCE_BATCH_RPC, "device_heartbeat"], "the first report is not lost");
  assert.deepEqual(await presenceOf(gateway, UID_A), { status: "handled" });
  assert.equal(admin.rpcCalls.at(-1).name, "device_heartbeat");

  deployed = true;
  clock.advance(PRESENCE_BATCH_RECHECK_MS);
  assert.deepEqual(await presenceOf(gateway, UID_A), { status: "queued" });
  clock.advance(5000);
  await settle();
  assert.equal(admin.rpcCalls.at(-1).name, PRESENCE_BATCH_RPC);
});

test("presence batch: a failed batch is sent once more, never forever", async () => {
  const admin = createFakeAdmin({ rpcImpl: () => ({ error: { message: "503" } }) });
  const { clock, gateway, logs } = makeGateway({ admin, presenceBatchMs: 5000 });
  await presenceOf(gateway, UID_A);
  for (let round = 0; round < 5; round += 1) {
    clock.advance(5000);
    await settle();
  }
  assert.equal(admin.rpcCalls.length, 2);
  assert.ok(logs.some((line) => line.includes("presence batch of 1 failed: 503")));
  assert.equal(gateway.stats().presenceWaiting, 0);
});

test("presence batch: a refused board is logged by name", async () => {
  const admin = createFakeAdmin({ rpcImpl: () => ({ data: [UID_B], error: null }) });
  const { clock, gateway, logs } = makeGateway({ admin, presenceBatchMs: 5000 });
  await presenceOf(gateway, UID_A);
  await presenceOf(gateway, UID_B);
  clock.advance(5000);
  await settle();
  assert.deepEqual(logs, [`presence from ${UID_B} was refused`]);
});

test("day-state event produces the same record_day_state_from_device call as before", async () => {
  const { admin, gateway } = makeGateway();
  await gateway.handleMessage(
    topic(UID_A, "event/day-state"),
    message({ device_auth_token: TOKEN, device_event_id: "evt-1", is_done: true, local_date: "2026-12-12" }),
  );
  assert.deepEqual(admin.rpcCalls.map(({ name, params }) => ({ name, params })), [
    {
      name: "record_day_state_from_device",
      params: {
        p_device_auth_token: TOKEN,
        p_device_event_id: "evt-1",
        p_effective_at: null,
        p_hardware_uid: UID_A,
        p_is_done: true,
        p_local_date: "2026-12-12",
      },
    },
  ]);
});

test("runtime snapshot produces the same upload_device_runtime_snapshot call as before", async () => {
  const { admin, gateway } = makeGateway();
  await gateway.handleMessage(topic(UID_A, "snapshot/runtime"), message(snapshotPayload()));
  assert.deepEqual(admin.rpcCalls.map(({ name, params }) => ({ name, params })), [
    {
      name: "upload_device_runtime_snapshot",
      params: {
        p_board_days: emptyBoard(),
        p_current_week_start: "2026-12-07",
        p_device_auth_token: TOKEN,
        p_generated_at: "2026-12-12T10:00:00Z",
        p_hardware_uid: UID_A,
        p_revision: 42,
        p_settings: { name: "Bicycle", weekly_target: 5 },
        p_today_row: 4,
        p_week_targets: Array.from({ length: 21 }, () => 5),
      },
    },
  ]);
});

test("runtime snapshot with a day log passes p_day_log and weeks with no goal", async () => {
  const { admin, gateway } = makeGateway();
  const dayLog = { bits: "ff".repeat(21), end: "2026-12-11", n: 168 };
  const settings = {
    name: "Day one",
    recipe: { goal: null, id: "simple", layout: { align: "anchor", block: 8, rows: 8 }, mark: "toggle", step: "day", v: 1 },
    recipe_caps: 1,
    weekly_target: 3,
  };
  const weekTargets = Array.from({ length: 21 }, () => 0);
  await gateway.handleMessage(
    topic(UID_A, "snapshot/runtime"),
    message(snapshotPayload({ day_log: dayLog, settings, week_targets: weekTargets })),
  );
  assert.deepEqual(admin.rpcCalls.map(({ name, params }) => ({ name, params })), [
    {
      name: "upload_device_runtime_snapshot",
      params: {
        p_board_days: emptyBoard(),
        p_current_week_start: "2026-12-07",
        p_day_log: dayLog,
        p_device_auth_token: TOKEN,
        p_generated_at: "2026-12-12T10:00:00Z",
        p_hardware_uid: UID_A,
        p_revision: 42,
        p_settings: settings,
        p_today_row: 4,
        p_week_targets: weekTargets,
      },
    },
  ]);
});

test("runtime snapshot with a malformed day log is dropped, not uploaded", async () => {
  const { admin, gateway } = makeGateway();
  await gateway.handleMessage(
    topic(UID_A, "snapshot/runtime"),
    message(snapshotPayload({ day_log: { bits: "FF".repeat(21), end: "2026-12-11", n: 168 } })),
  );
  assert.deepEqual(admin.rpcCalls, []);
});

test("friend celebration produces the same queue_friend_celebration_from_device call as before", async () => {
  const { admin, gateway } = makeGateway();
  await gateway.handleMessage(
    topic(UID_A, "event/friend-celebration-ready"),
    message({
      board_days: emptyBoard(),
      current_week_start: "2026-12-07",
      device_auth_token: TOKEN,
      emitted_at: "2026-12-12T10:00:00Z",
      palette_custom: { dayOn: "#ffffff" },
      palette_preset: "amber",
      source_local_date: "2026-12-12",
      today_row: 4,
      weekly_target: 4,
    }),
  );
  assert.deepEqual(admin.rpcCalls.map(({ name, params }) => ({ name, params })), [
    {
      name: "queue_friend_celebration_from_device",
      params: {
        p_board_days: emptyBoard(),
        p_current_week_start: "2026-12-07",
        p_device_auth_token: TOKEN,
        p_emitted_at: "2026-12-12T10:00:00Z",
        p_hardware_uid: UID_A,
        p_palette_custom: { dayOn: "#ffffff" },
        p_palette_preset: "amber",
        p_source_local_date: "2026-12-12",
        p_today_row: 4,
        p_weekly_target: 4,
        p_week_targets: null,
      },
    },
  ]);
});

test("friend celebration from a Simple board passes p_recipe and p_day_log and accepts 0 targets", async () => {
  const { admin, gateway } = makeGateway();
  const recipe = { v: 1, id: "simple", step: "day", mark: "toggle", layout: { rows: 8, block: 8, align: "anchor" }, goal: null };
  const dayLog = { end: "2026-12-11", n: 168, bits: "0".repeat(40) + "01" };
  await gateway.handleMessage(
    topic(UID_A, "event/friend-celebration-ready"),
    message({
      board_days: emptyBoard(),
      current_week_start: "2026-12-07",
      device_auth_token: TOKEN,
      source_local_date: "2026-12-11",
      today_row: 4,
      weekly_target: 3,
      week_targets: Array.from({ length: 21 }, () => 0),
      recipe,
      anchor_date: "2026-11-01",
      day_log: dayLog,
    }),
  );
  assert.equal(admin.rpcCalls.length, 1);
  const { name, params } = admin.rpcCalls[0];
  assert.equal(name, "queue_friend_celebration_from_device");
  assert.deepEqual(params.p_recipe, recipe);
  assert.deepEqual(params.p_day_log, dayLog);
  assert.deepEqual(params.p_week_targets, Array.from({ length: 21 }, () => 0));
  assert.equal("p_anchor_date" in params, false);
});

test("subscriptions are the same five device wildcards as before", () => {
  const { gateway } = makeGateway();
  assert.deepEqual(gateway.subscriptionTopics(), [
    "addone-dev/device/+/ack",
    "addone-dev/device/+/event/day-state",
    "addone-dev/device/+/event/friend-celebration-ready",
    "addone-dev/device/+/presence",
    "addone-dev/device/+/snapshot/runtime",
  ]);
});

// ---- guarded parsing ---------------------------------------------------------

test("malformed or non-object payloads on every route are dropped without throwing", async () => {
  const { admin, gateway } = makeGateway();
  const routes = ["ack", "presence", "event/day-state", "event/friend-celebration-ready", "snapshot/runtime"];
  const bad = ["{", "not json", "", "null", "42", '"text"', "[1,2,3]", "true", "\u0000\u0001"];
  for (const route of routes) {
    for (const payload of bad) {
      const result = await gateway.handleMessage(topic(UID_A, route), Buffer.from(payload, "utf8"));
      assert.equal(result.status, "dropped", `${route} ${JSON.stringify(payload)}`);
    }
  }
  assert.equal(admin.rpcCalls.length, 0);
});

test("wrong-typed fields are dropped, not forwarded to Supabase", async () => {
  const { admin, gateway } = makeGateway();
  await gateway.handleMessage(topic(UID_A, "ack"), message({ command_id: { $ne: 1 }, device_auth_token: TOKEN, status: "applied" }));
  await gateway.handleMessage(topic(UID_A, "presence"), message({ device_auth_token: ["x"] }));
  await gateway.handleMessage(topic(UID_A, "event/day-state"), message({ device_auth_token: TOKEN, device_event_id: "e", is_done: "yes", local_date: "2026-12-12" }));
  assert.equal(admin.rpcCalls.length, 0);
});

test("unknown topics and routes are ignored", async () => {
  const { admin, gateway } = makeGateway();
  assert.equal((await gateway.handleMessage("other/device/x/ack", message({}))).status, "ignored");
  assert.equal((await gateway.handleMessage(topic(UID_A, "command"), message({}))).status, "ignored");
  assert.equal((await gateway.handleMessage(`${PREFIX}/device/`, message({}))).status, "ignored");
  assert.equal(admin.rpcCalls.length, 0);
});

test("a failing RPC is reported as failed and never rejects", async () => {
  const admin = createFakeAdmin({ rpcImpl: () => ({ error: { message: "invalid token" } }) });
  const { gateway } = makeGateway({ admin });
  const result = await gateway.handleMessage(topic(UID_A, "presence"), message({ device_auth_token: TOKEN }));
  assert.deepEqual(result, { status: "failed", reason: "rpc" });
});

// ---- size limit --------------------------------------------------------------

test("the largest legitimate runtime snapshot is far below the size limit", async () => {
  // Worst case the firmware can build: every day done ("true,"), 21 week
  // targets, a 63-character name made of characters ArduinoJson escapes as
  // \u00XX, a full 255-byte palette_custom, a 63-character timezone.
  const snapshot = snapshotPayload({
    board_days: Array.from({ length: 21 }, () => Array.from({ length: 7 }, () => false)),
    revision: 4_294_967_295,
    settings: {
      ambient_auto: false,
      brightness: 100,
      day_reset_time: "23:59:59",
      name: "\u0001".repeat(63),
      palette_custom: { x: "#".repeat(240) },
      palette_preset: "x".repeat(15),
      reward_enabled: false,
      reward_trigger: "weekly",
      reward_type: "paint",
      timezone: "z".repeat(63),
      weekly_target: 7,
    },
    week_targets: Array.from({ length: 21 }, () => 7),
  });
  const bytes = Buffer.byteLength(JSON.stringify(snapshot), "utf8");
  assert.ok(bytes < 3_000, `worst-case snapshot is ${bytes} bytes`);
  assert.ok(bytes * 4 < DEFAULT_GATEWAY_LIMITS.maxMessageBytes);
  // The firmware MQTT buffer bounds every publish; the limit sits above it.
  assert.ok(DEFAULT_GATEWAY_LIMITS.maxMessageBytes > 12_288);

  const { admin, gateway } = makeGateway();
  assert.equal((await gateway.handleMessage(topic(UID_A, "snapshot/runtime"), message(snapshot))).status, "handled");
  assert.equal(admin.rpcCalls.length, 1);
});

test("an oversize message is rejected before parsing; a message at the limit is accepted", async () => {
  const { admin, gateway } = makeGateway();
  const base = JSON.stringify({ device_auth_token: TOKEN });
  const atLimit = base + " ".repeat(DEFAULT_GATEWAY_LIMITS.maxMessageBytes - base.length);
  const overLimit = atLimit + " ";

  assert.deepEqual(await gateway.handleMessage(topic(UID_A, "presence"), Buffer.from(overLimit)), {
    reason: "oversize",
    status: "dropped",
  });
  assert.equal(admin.rpcCalls.length, 0);

  assert.equal((await gateway.handleMessage(topic(UID_A, "presence"), Buffer.from(atLimit))).status, "handled");
  assert.equal(admin.rpcCalls.length, 1);

  // A 5 MB payload is dropped just the same and never converted to a string.
  const huge = Buffer.alloc(5 * 1024 * 1024, 0x20);
  huge.toString = () => {
    throw new Error("oversize payload must not be decoded");
  };
  assert.equal((await gateway.handleMessage(topic(UID_B, "snapshot/runtime"), huge)).reason, "oversize");
});

// ---- rate limit --------------------------------------------------------------

test("rate limit trips for one device, not another, and refills with the clock", async () => {
  const { admin, clock, gateway } = makeGateway();
  const presence = message({ device_auth_token: TOKEN });
  const burst = DEFAULT_GATEWAY_LIMITS.rateBurst;

  for (let index = 0; index < burst; index += 1) {
    assert.equal((await gateway.handleMessage(topic(UID_A, "presence"), presence)).status, "handled");
  }
  assert.deepEqual(await gateway.handleMessage(topic(UID_A, "presence"), presence), { reason: "rate_limited", status: "dropped" });

  // Another device is unaffected.
  assert.equal((await gateway.handleMessage(topic(UID_B, "presence"), presence)).status, "handled");

  // 6 tokens per second: after 1 s device A has exactly six more.
  clock.advance(1_000);
  for (let index = 0; index < 6; index += 1) {
    assert.equal((await gateway.handleMessage(topic(UID_A, "presence"), presence)).status, "handled");
  }
  assert.equal((await gateway.handleMessage(topic(UID_A, "presence"), presence)).status, "dropped");

  // After a quiet minute the full burst is back.
  clock.advance(60_000);
  for (let index = 0; index < burst; index += 1) {
    assert.equal((await gateway.handleMessage(topic(UID_A, "presence"), presence)).status, "handled");
  }
  assert.equal(admin.rpcCalls.filter((call) => call.params.p_hardware_uid === UID_A).length, burst * 2 + 6);
});

test("a board changing continuously never trips the default rate limit", async () => {
  const { clock, gateway } = makeGateway();
  // Ten minutes at the firmware's fastest snapshot rate (every 250 ms,
  // firmware_app.cpp kRuntimeSnapshotSyncIntervalMs), plus a button press every
  // 2 s, an ack every 6 s and the minute heartbeat. That is 4 snapshots/s
  // against a 6/s refill, so the snapshot bucket never drains, and the
  // control messages have their own bucket.
  let dropped = 0;
  const send = async (route, body) => {
    const result = await gateway.handleMessage(topic(UID_A, route), message(body));
    if (result.status === "dropped") dropped += 1;
  };
  for (let tick = 0; tick < 10 * 60 * 4; tick += 1) {
    await send("snapshot/runtime", snapshotPayload({ revision: tick }));
    if (tick % 8 === 0) await send("event/day-state", { device_auth_token: TOKEN, device_event_id: `e${tick}`, is_done: tick % 16 === 0, local_date: "2026-12-12" });
    if (tick % 24 === 0) await send("ack", { command_id: `c${tick}`, device_auth_token: TOKEN, status: "applied" });
    if (tick % 240 === 0) await send("presence", { device_auth_token: TOKEN });
    clock.advance(250);
  }
  assert.equal(dropped, 0);
});

test("a snapshot flood cannot starve the same board's acks", async () => {
  const { admin, gateway } = makeGateway();
  for (let index = 0; index < 1000; index += 1) {
    await gateway.handleMessage(topic(UID_A, "snapshot/runtime"), message(snapshotPayload({ revision: index })));
  }
  const ack = await gateway.handleMessage(topic(UID_A, "ack"), message({ command_id: "cmd-1", device_auth_token: TOKEN, status: "applied" }));
  assert.equal(ack.status, "handled");
  assert.ok(admin.rpcCalls.some((call) => call.name === "ack_device_command"));
});

test("rate-limit memory stays bounded however many devices appear", () => {
  const clock = createFakeClock();
  const limiter = createTokenBucketLimiter({ capacity: 5, maxKeys: 100, now: clock.now, refillPerSecond: 1 });
  for (let index = 0; index < 20_000; index += 1) {
    limiter.tryRemove(`AO_${index}`);
  }
  assert.ok(limiter.size() <= 100);
});

// ---- bounded concurrency -----------------------------------------------------

test("a device whose RPCs hang is capped, aborted on timeout, and cannot block other devices", async () => {
  const hanging = [];
  const admin = createFakeAdmin({
    rpcImpl: (name, params, { signal }) =>
      params.p_hardware_uid === UID_A ? new Promise(() => hanging.push(signal)) : { error: null },
  });
  const { clock, gateway } = makeGateway({ admin });
  const presence = message({ device_auth_token: TOKEN });
  const { handlerTimeoutMs, maxPendingPerDevice, maxRunningPerDevice } = DEFAULT_GATEWAY_LIMITS;

  const pendingA = [];
  const refused = [];
  for (let index = 0; index < 50; index += 1) {
    const promise = gateway.handleMessage(topic(UID_A, "presence"), presence);
    pendingA.push(promise);
    promise.then((result) => {
      if (result.status === "dropped") refused.push(result.reason);
    });
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(hanging.length, maxRunningPerDevice, "only a few of one device's RPCs run at once");
  assert.equal(refused.length, 50 - maxPendingPerDevice);
  assert.ok(refused.every((reason) => reason === "device_backlog"));

  // Device B goes straight through: device A cannot take every running slot.
  assert.equal((await gateway.handleMessage(topic(UID_B, "presence"), presence)).status, "handled");

  // Each timeout aborts the request's signal and lets A's next one start.
  for (let round = 0; round < maxPendingPerDevice / maxRunningPerDevice; round += 1) {
    clock.advance(handlerTimeoutMs);
    await new Promise((resolve) => setImmediate(resolve));
  }
  const results = await Promise.all(pendingA);
  assert.equal(results.filter((result) => result.reason === "timeout").length, maxPendingPerDevice);
  assert.equal(hanging.length, maxPendingPerDevice);
  assert.ok(hanging.every((signal) => signal?.aborted === true), "every timed-out RPC got an aborted signal");
  assert.equal(gateway.stats().inbound.inFlight, 0);
});

test("RPCs that ignore the abort are bounded: in flight plus orphans never exceeds the caps", async () => {
  let started = 0;
  const admin = createFakeAdmin({
    rpcImpl: () => {
      started += 1;
      return new Promise(() => {}); // never settles, ignores the signal
    },
  });
  const limits = { maxInFlight: 2, maxOrphaned: 3, maxQueued: 100, maxRunningPerDevice: 1 };
  const { clock, gateway } = makeGateway({ admin, limits });
  for (let index = 0; index < 20; index += 1) {
    void gateway.handleMessage(topic(`AO_${index}`, "presence"), message({ device_auth_token: TOKEN }));
  }
  for (let round = 0; round < 20; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    const { inFlight, orphaned } = gateway.stats().inbound;
    assert.ok(inFlight <= 2 && orphaned <= 3);
    clock.advance(DEFAULT_GATEWAY_LIMITS.handlerTimeoutMs);
  }
  assert.equal(started, 5, "2 running + 3 orphaned, then the slots stay held");
});

test("total in-flight work is bounded across many devices", async () => {
  let running = 0;
  let peak = 0;
  const release = [];
  const admin = createFakeAdmin({
    rpcImpl: () => {
      running += 1;
      peak = Math.max(peak, running);
      return new Promise((resolve) =>
        release.push(() => {
          running -= 1;
          resolve({ error: null });
        }),
      );
    },
  });
  const limits = { maxInFlight: 4, maxQueued: 10, maxPendingPerDevice: 2 };
  const { gateway } = makeGateway({ admin, limits });
  const results = [];
  for (let index = 0; index < 40; index += 1) {
    results.push(gateway.handleMessage(topic(`AO_${index}`, "presence"), message({ device_auth_token: TOKEN })));
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(peak, 4);
  assert.deepEqual(gateway.stats().inbound, { inFlight: 4, orphaned: 0, queued: 10, trackedKeys: 14 });
  while (release.length > 0) {
    release.shift()();
    await new Promise((resolve) => setImmediate(resolve));
  }
  const settled = await Promise.all(results);
  assert.equal(settled.filter((result) => result.status === "handled").length, 14);
  assert.equal(settled.filter((result) => result.reason === "queue_full").length, 26);
  assert.equal(peak, 4);
});

test("work limiter never rejects when a task throws synchronously", async () => {
  const limiter = createWorkLimiter({ maxInFlight: 1, maxPendingPerKey: 1, maxQueued: 1, taskTimeoutMs: 0 });
  const result = await limiter.run("k", () => {
    throw new Error("boom");
  });
  assert.equal(result.outcome, "error");
  assert.deepEqual(limiter.stats(), { inFlight: 0, orphaned: 0, queued: 0, trackedKeys: 0 });
});

// ---- snapshots: latest wins per device -------------------------------------

test("with slow RPCs the newest runtime snapshot always lands", async () => {
  // The review's repro: 5 acks, then 4 snapshots 250 ms apart, 2 s RPC latency.
  const clock = createFakeClock();
  const admin = createFakeAdmin({
    rpcImpl: () => new Promise((resolve) => clock.timers.setTimeout(() => resolve({ error: null }), 2_000)),
  });
  const { gateway } = makeGateway({ admin, clock });
  const results = [];
  for (let index = 0; index < 5; index += 1) {
    results.push(gateway.handleMessage(topic(UID_A, "ack"), message({ command_id: `c${index}`, device_auth_token: TOKEN, status: "applied" })));
  }
  for (let revision = 1; revision <= 4; revision += 1) {
    results.push(gateway.handleMessage(topic(UID_A, "snapshot/runtime"), message(snapshotPayload({ revision }))));
    clock.advance(250);
  }
  for (let step = 0; step < 20; step += 1) {
    clock.advance(500);
    await new Promise((resolve) => setImmediate(resolve));
  }
  const settled = await Promise.all(results);
  const revisions = admin.rpcCalls.filter((call) => call.name === "upload_device_runtime_snapshot").map((call) => call.params.p_revision);
  assert.equal(revisions.at(-1), 4, `uploaded revisions ${revisions}`);
  assert.deepEqual(revisions, [1, 4], "the in-flight one, then only the newest waiting one");
  assert.equal(settled.filter((result) => result.status === "dropped").length, 0, "nothing refused");
  assert.equal(settled.filter((result) => result.status === "superseded").length, 2);
  assert.equal(admin.rpcCalls.filter((call) => call.name === "ack_device_command").length, 5);
  assert.equal(gateway.stats().snapshots.devicesWithSnapshotInFlight, 0);
});

test("a snapshot burst while RPCs are slow is never refused for backlog", async () => {
  const clock = createFakeClock();
  const admin = createFakeAdmin({
    rpcImpl: () => new Promise((resolve) => clock.timers.setTimeout(() => resolve({ error: null }), 5_000)),
  });
  const { gateway } = makeGateway({ admin, clock });
  const results = [];
  for (let revision = 1; revision <= 100; revision += 1) {
    results.push(gateway.handleMessage(topic(UID_A, "snapshot/runtime"), message(snapshotPayload({ revision }))));
  }
  for (let step = 0; step < 10; step += 1) {
    clock.advance(5_000);
    await new Promise((resolve) => setImmediate(resolve));
  }
  const settled = await Promise.all(results);
  assert.ok(settled.every((result) => result.status === "handled" || result.status === "superseded"));
  const revisions = admin.rpcCalls.map((call) => call.params.p_revision);
  assert.deepEqual(revisions, [1, 100]);
});

test("the newest snapshot that times out once is retried and lands", async () => {
  const clock = createFakeClock();
  let calls = 0;
  const admin = createFakeAdmin({
    rpcImpl: () => {
      calls += 1;
      return calls === 1 ? new Promise(() => {}) : { error: null };
    },
  });
  const { gateway } = makeGateway({ admin, clock });
  const result = gateway.handleMessage(topic(UID_A, "snapshot/runtime"), message(snapshotPayload({ revision: 7 })));
  clock.advance(DEFAULT_GATEWAY_LIMITS.handlerTimeoutMs); // first attempt times out
  await new Promise((resolve) => setImmediate(resolve));
  clock.advance(1_000); // first backoff
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await result, { status: "handled" });
  assert.deepEqual(admin.rpcCalls.map((call) => call.params.p_revision), [7, 7]);
  assert.equal(gateway.stats().snapshots.devicesWithSnapshotInFlight, 0);
});

test("a newer snapshot arriving during the retry backoff supersedes the retry", async () => {
  const clock = createFakeClock();
  let calls = 0;
  const admin = createFakeAdmin({
    rpcImpl: () => {
      calls += 1;
      return calls === 1 ? { error: { message: "temporary" } } : { error: null };
    },
  });
  const { gateway } = makeGateway({ admin, clock });
  const older = gateway.handleMessage(topic(UID_A, "snapshot/runtime"), message(snapshotPayload({ revision: 1 })));
  await new Promise((resolve) => setImmediate(resolve)); // fails, retry scheduled in 1 s
  const newer = await gateway.handleMessage(topic(UID_A, "snapshot/runtime"), message(snapshotPayload({ revision: 2 })));
  assert.deepEqual(newer, { status: "handled" });
  assert.deepEqual(await older, { status: "superseded" });
  clock.advance(30_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(admin.rpcCalls.map((call) => call.params.p_revision), [1, 2], "the stale retry never runs");
});

test("snapshot retries stop after the bound (1 s, 3 s, 9 s)", async () => {
  const clock = createFakeClock();
  const admin = createFakeAdmin({ rpcImpl: () => ({ error: { message: "down" } }) });
  const { gateway } = makeGateway({ admin, clock });
  const result = gateway.handleMessage(topic(UID_A, "snapshot/runtime"), message(snapshotPayload({ revision: 3 })));
  for (let step = 0; step < 30; step += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    clock.advance(1_000);
  }
  assert.deepEqual(await result, { status: "failed", reason: "rpc" });
  assert.equal(admin.rpcCalls.length, 4, "first attempt plus three retries");
  assert.equal(gateway.stats().snapshots.devicesWithSnapshotInFlight, 0);
});

// ---- command publishing ------------------------------------------------------

test("a queued command change publishes the same topic and payload as before", async () => {
  const admin = createFakeAdmin({
    commands: [{ device_id: "dev-a", id: "cmd-1", kind: "set_day_state", payload: { is_done: true }, request_key: "rk", requested_at: "2026-12-12T10:00:00Z", status: "queued" }],
    devices: [{ hardware_uid: UID_A, id: "dev-a" }],
  });
  const { gateway, mqtt } = makeGateway({ admin });
  assert.deepEqual(await gateway.handleDeviceCommandChange({ new: { device_id: "dev-a", id: "cmd-1", status: "queued" } }), { status: "handled" });
  assert.deepEqual(await gateway.handleDeviceCommandChange({ new: { id: "cmd-1", status: "applied" } }), { status: "ignored" });
  assert.equal(mqtt.published.length, 1);
  assert.equal(mqtt.published[0].topic, `${PREFIX}/device/${UID_A}/command`);
  assert.deepEqual(mqtt.published[0].options, { qos: 1 });
  assert.deepEqual(JSON.parse(mqtt.published[0].payload), {
    id: "cmd-1",
    kind: "set_day_state",
    payload: { is_done: true },
    request_key: "rk",
    requested_at: "2026-12-12T10:00:00Z",
    schema_version: 1,
  });

  // Republish cooldown is unchanged: a second change within 15 s does not republish.
  await gateway.handleDeviceCommandChange({ new: { device_id: "dev-a", id: "cmd-1", status: "queued" } });
  assert.equal(mqtt.published.length, 1);
});

test("a command too large for the board buffer is not published", () => {
  const { gateway, mqtt } = makeGateway();
  const published = gateway.publishCommandEnvelope({
    hardwareUid: UID_A,
    message: { id: "big", kind: "sync_settings", payload: { blob: "x".repeat(20_000) }, schema_version: 1 },
  });
  assert.equal(published, false);
  assert.equal(mqtt.published.length, 0);
});

// ---- replay fairness ---------------------------------------------------------

test("replay: one device's 1000 backdated commands cannot starve another device's one", async () => {
  const commands = [];
  for (let index = 0; index < 1000; index += 1) {
    commands.push({
      device_id: "dev-a",
      id: `a-${String(index).padStart(4, "0")}`,
      kind: "sync_settings",
      payload: {},
      request_key: null,
      requested_at: new Date(Date.parse("2000-01-01T00:00:00Z") + index * 1000).toISOString(),
      status: "queued",
    });
  }
  commands.push({ device_id: "dev-b", id: "b-1", kind: "request_runtime_snapshot", payload: {}, request_key: null, requested_at: "2026-12-12T09:59:00Z", status: "queued" });
  const admin = createFakeAdmin({
    commands,
    devices: [
      { hardware_uid: UID_A, id: "dev-a" },
      { hardware_uid: UID_B, id: "dev-b" },
    ],
  });
  const { gateway, mqtt } = makeGateway({ admin });

  const result = await gateway.replayQueuedCommands();
  const topics = mqtt.published.map((entry) => entry.topic);
  assert.ok(topics.includes(`${PREFIX}/device/${UID_B}/command`), "victim command published in the first pass");
  assert.equal(topics.filter((value) => value.includes(UID_A)).length, 5);
  assert.equal(result.published, 6);
  // Oldest first across devices: A's oldest, then B's only, then A's next.
  assert.deepEqual(
    mqtt.published.slice(0, 3).map((entry) => JSON.parse(entry.payload).id),
    ["a-0000", "b-1", "a-0001"],
  );
});

test("replay: a fleet larger than one page is covered across passes", async () => {
  const devices = [{ hardware_uid: "AO_ATTACKER", id: "dev-000" }];
  const commands = [];
  for (let index = 0; index < 1000; index += 1) {
    commands.push({ device_id: "dev-000", id: `x-${index}`, kind: "sync_settings", requested_at: "2000-01-01T00:00:00Z", status: "queued" });
  }
  for (let index = 1; index <= 250; index += 1) {
    const id = `dev-${String(index).padStart(3, "0")}`;
    devices.push({ hardware_uid: `AO_${index}`, id });
    commands.push({ device_id: id, id: `c-${index}`, kind: "request_runtime_snapshot", requested_at: "2026-12-12T09:00:00Z", status: "queued" });
  }
  const admin = createFakeAdmin({ commands, devices });
  const replay = { devicePageSize: 20, maxCommandsPerPass: 50, maxPagesPerPass: 3, perDeviceLimit: 5 };
  const { gateway, mqtt } = makeGateway({ admin, replay });

  for (let pass = 0; pass < 10; pass += 1) {
    const result = await gateway.replayQueuedCommands();
    assert.ok(result.considered <= 50);
  }
  const reached = new Set(mqtt.published.map((entry) => entry.topic.split("/")[2]));
  for (let index = 1; index <= 250; index += 1) {
    assert.ok(reached.has(`AO_${index}`), `AO_${index} reached`);
  }
  assert.ok(admin.pageCalls.every((call) => call.perDeviceLimit === 5 && call.deviceLimit === 20));
});

test("replay: a failing paged query falls back to the flat query and keeps replaying", async () => {
  const commands = [
    { device_id: "dev-a", id: "a-1", kind: "sync_settings", requested_at: "2026-12-12T09:00:00Z", status: "queued" },
    { device_id: "dev-a", id: "a-2", kind: "sync_settings", requested_at: "2026-12-12T09:00:01Z", status: "queued" },
    { device_id: "dev-b", id: "b-1", kind: "request_runtime_snapshot", requested_at: "2026-12-12T09:00:02Z", status: "queued" },
  ];
  for (let index = 0; index < 20; index += 1) {
    commands.push({ device_id: "dev-a", id: `a-x${index}`, kind: "sync_settings", requested_at: "2026-12-12T09:00:00.500Z", status: "queued" });
  }
  const admin = createFakeAdmin({
    commands,
    devices: [
      { hardware_uid: UID_A, id: "dev-a" },
      { hardware_uid: UID_B, id: "dev-b" },
    ],
    pageError: new Error("could not find a relationship"),
  });
  const { captured, clock, gateway, logs, mqtt } = makeGateway({ admin });

  const first = await gateway.replayQueuedCommands();
  assert.equal(first.source, "flat");
  assert.deepEqual(admin.flatCalls, [{ limit: 5000 }], "flat query reads well past one pass's budget");
  const ids = mqtt.published.map((entry) => JSON.parse(entry.payload).id);
  assert.ok(ids.includes("b-1"));
  assert.equal(ids.filter((id) => id.startsWith("a-")).length, 5, "per-device cap still applied");

  // Every pass falls back, but the error is logged and captured once a minute.
  for (let pass = 0; pass < 100; pass += 1) {
    clock.advance(500);
    const result = await gateway.replayQueuedCommands();
    assert.equal(result.source, "flat");
  }
  assert.equal(captured.length, 1);
  assert.equal(logs.filter((line) => line.includes("paged query failed")).length, 1);
  clock.advance(60_000);
  await gateway.replayQueuedCommands();
  assert.equal(captured.length, 2);
});

test("replay: in fallback a stale backlog on one device cannot starve another", async () => {
  const commands = [];
  for (let index = 0; index < 300; index += 1) {
    commands.push({ device_id: "dev-a", id: `stale-${index}`, kind: "sync_settings", requested_at: new Date(Date.parse("2000-01-01T00:00:00Z") + index * 1000).toISOString(), status: "queued" });
  }
  commands.push({ device_id: "dev-b", id: "b-1", kind: "request_runtime_snapshot", requested_at: "2026-12-12T09:00:00Z", status: "queued" });
  const admin = createFakeAdmin({
    commands,
    devices: [
      { hardware_uid: UID_A, id: "dev-a" },
      { hardware_uid: UID_B, id: "dev-b" },
    ],
    pageError: new Error("embed not supported"),
  });
  const { gateway, mqtt } = makeGateway({ admin });
  const result = await gateway.replayQueuedCommands();
  const ids = mqtt.published.map((entry) => JSON.parse(entry.payload).id);
  assert.equal(result.source, "flat");
  assert.ok(ids.includes("b-1"), "the other device's command is replayed in the first pass");
  assert.equal(ids.filter((id) => id.startsWith("stale-")).length, 5);
  assert.ok(result.considered <= DEFAULT_REPLAY_LIMITS.maxCommandsPerPass);
});

test("replay: when both queries fail it reports and does not throw", async () => {
  const admin = createFakeAdmin({ pageError: new Error("page down") });
  admin.listQueuedCommandsFlat = async () => {
    throw new Error("flat down");
  };
  const { captured, gateway } = makeGateway({ admin });
  assert.deepEqual(await gateway.replayQueuedCommands(), { considered: 0, published: 0, skipped: false, source: "none" });
  assert.deepEqual(await gateway.replayQueuedCommands(), { considered: 0, published: 0, skipped: false, source: "none" });
  assert.equal(captured.length, 2, "one capture per query kind per minute");
});

test("replay: an unsendable oversize command does not hold a device's replay slots", async () => {
  const commands = [];
  for (let index = 0; index < 5; index += 1) {
    commands.push({ device_id: "dev-a", id: `big-${index}`, kind: "sync_settings", payload: { blob: "x".repeat(20_000) }, requested_at: `2026-12-12T09:00:0${index}Z`, status: "queued" });
  }
  commands.push({ device_id: "dev-a", id: "small", kind: "set_day_state", payload: {}, requested_at: "2026-12-12T09:10:00Z", status: "queued" });
  const admin = createFakeAdmin({ commands, devices: [{ hardware_uid: UID_A, id: "dev-a" }] });
  const { gateway, mqtt } = makeGateway({ admin });

  await gateway.replayQueuedCommands(); // learns the five are unsendable
  assert.equal(mqtt.published.length, 0);
  await gateway.replayQueuedCommands();
  assert.deepEqual(mqtt.published.map((entry) => JSON.parse(entry.payload).id), ["small"]);
  assert.equal(gateway.stats().unsendableCommandIds, 5);
});

const flush = () => new Promise((resolve) => setImmediate(resolve));
const oversizeEnvelope = (id) => ({ hardwareUid: UID_A, message: { id, kind: "sync_settings", payload: { blob: "x".repeat(20_000) }, schema_version: 1 } });

test("unsendable: an oversize command is marked failed in the cloud once, with a reason", async () => {
  const admin = createFakeAdmin({ rpcImpl: () => ({ data: true, error: null }) });
  const { gateway, mqtt } = makeGateway({ admin });

  assert.equal(gateway.publishCommandEnvelope(oversizeEnvelope("big-1")), false);
  assert.equal(gateway.publishCommandEnvelope(oversizeEnvelope("big-1")), false);
  await flush();

  assert.equal(mqtt.published.length, 0);
  const calls = admin.rpcCalls.filter((call) => call.name === FAIL_UNSENDABLE_RPC);
  assert.equal(calls.length, 1, "one call per command, not per sighting");
  assert.deepEqual(calls[0].params, { p_command_id: "big-1", p_reason: UNSENDABLE_COMMAND_REASON });
  assert.ok(calls[0].signal instanceof AbortSignal);
  assert.equal(gateway.stats().unsendableFailedInCloud, 1);
  assert.equal(gateway.stats().unsendableCommandIds, 1);
});

test("unsendable: a missing fail_unsendable_device_command is logged once and the in-memory skip still works", async () => {
  const admin = createFakeAdmin({
    rpcImpl: (name) =>
      name === FAIL_UNSENDABLE_RPC
        ? { data: null, error: { code: "PGRST202", message: `Could not find the function public.${FAIL_UNSENDABLE_RPC}(p_command_id, p_reason) in the schema cache` } }
        : { error: null },
  });
  const { captured, gateway, logs } = makeGateway({ admin });

  gateway.publishCommandEnvelope(oversizeEnvelope("big-1"));
  await flush();
  gateway.publishCommandEnvelope(oversizeEnvelope("big-2"));
  await flush();

  assert.equal(admin.rpcCalls.filter((call) => call.name === FAIL_UNSENDABLE_RPC).length, 1, "stops calling once it knows");
  assert.equal(logs.filter((line) => line.includes(`${FAIL_UNSENDABLE_RPC} is not in this schema`)).length, 1);
  assert.equal(gateway.stats().failUnsendableSupported, false);
  assert.equal(gateway.stats().unsendableCommandIds, 2);
  assert.equal(captured.length, 0);
});

test("unsendable: an RPC error or a throwing admin never escapes the publish path", async () => {
  const outcomes = [
    () => ({ data: null, error: { code: "57014", message: "statement timeout" } }),
    () => Promise.reject(new Error("socket hang up")),
    () => {
      throw new Error("sync throw");
    },
  ];
  let index = 0;
  const admin = createFakeAdmin({ rpcImpl: () => outcomes[index++]() });
  // The fake's async rpc turns a sync throw into a rejection; also cover a port that throws synchronously.
  const { gateway, logs } = makeGateway({ admin });

  for (const id of ["big-1", "big-2", "big-3"]) {
    assert.equal(gateway.publishCommandEnvelope(oversizeEnvelope(id)), false);
  }
  await flush();

  const syncThrowingAdmin = createFakeAdmin();
  syncThrowingAdmin.rpc = () => {
    throw new Error("port exploded");
  };
  const second = makeGateway({ admin: syncThrowingAdmin });
  assert.equal(second.gateway.publishCommandEnvelope(oversizeEnvelope("big-4")), false);
  await flush();

  assert.equal(gateway.stats().failUnsendableSupported, true, "a transient error does not disable the call");
  assert.equal(gateway.stats().unsendableCommandIds, 0, "a failed report forgets the id so a later pass reports it again");
  assert.equal(gateway.stats().unsendableReportsInFlight, 0);
  assert.equal(gateway.stats().unsendableFailedInCloud, 0);
  assert.ok(logs.some((line) => line.includes("could not mark unsendable command big-1 failed: statement timeout")));
  assert.ok(second.logs.some((line) => line.includes("could not mark unsendable command big-4 failed: port exploded")));
});

test("unsendable: a hung RPC is aborted after the handler timeout", async () => {
  let signal;
  const admin = createFakeAdmin({
    rpcImpl: (_name, _params, options) => {
      signal = options.signal;
      return new Promise(() => {});
    },
  });
  const { clock, gateway } = makeGateway({ admin });

  gateway.publishCommandEnvelope(oversizeEnvelope("big-1"));
  assert.equal(signal.aborted, false);
  clock.advance(DEFAULT_GATEWAY_LIMITS.handlerTimeoutMs);
  assert.equal(signal.aborted, true);
});

test("unsendable: replay reports each oversize command once across passes", async () => {
  const commands = [
    { device_id: "dev-a", id: "big-0", kind: "sync_settings", payload: { blob: "x".repeat(20_000) }, requested_at: "2026-12-12T09:00:00Z", status: "queued" },
    { device_id: "dev-a", id: "small", kind: "set_day_state", payload: {}, requested_at: "2026-12-12T09:10:00Z", status: "queued" },
  ];
  const admin = createFakeAdmin({ commands, devices: [{ hardware_uid: UID_A, id: "dev-a" }], rpcImpl: () => ({ data: true, error: null }) });
  const { gateway } = makeGateway({ admin });

  await gateway.replayQueuedCommands();
  await gateway.replayQueuedCommands();
  await flush();

  assert.deepEqual(
    admin.rpcCalls.filter((call) => call.name === FAIL_UNSENDABLE_RPC).map((call) => call.params.p_command_id),
    ["big-0"],
  );
});

test("unsendable: a command over only a low configured cap is skipped in memory, not failed in the cloud", async () => {
  const admin = createFakeAdmin({ rpcImpl: () => ({ data: true, error: null }) });
  const { gateway, mqtt } = makeGateway({ admin, limits: { maxCommandBytes: 1024 } });
  const deliverable = { hardwareUid: UID_A, message: { id: "mid-1", kind: "sync_settings", payload: { blob: "x".repeat(4_000) }, schema_version: 1 } };

  assert.equal(gateway.publishCommandEnvelope(deliverable), false);
  assert.equal(gateway.publishCommandEnvelope(oversizeEnvelope("big-1")), false);
  await flush();

  assert.equal(mqtt.published.length, 0);
  assert.deepEqual(
    admin.rpcCalls.filter((call) => call.name === FAIL_UNSENDABLE_RPC).map((call) => call.params.p_command_id),
    ["big-1"],
    "only the command over the board's real limit is reported",
  );
  assert.equal(gateway.stats().unsendableCommandIds, 2);
});

test("unsendable: the real board limit is topic-aware", async () => {
  const admin = createFakeAdmin({ rpcImpl: () => ({ data: true, error: null }) });
  const { gateway } = makeGateway({ admin, limits: { maxCommandBytes: 1024 } });
  const topicBytes = Buffer.byteLength(`${PREFIX}/device/${UID_A}/command`);
  const budget = BOARD_COMMAND_BUDGET_BYTES - topicBytes;
  const shell = JSON.stringify({ id: "x", kind: "k", payload: { b: "" }, schema_version: 1 });
  const atLimit = { id: "at", kind: "k", payload: { b: "y".repeat(budget - shell.length - 1) }, schema_version: 1 };
  assert.equal(Buffer.byteLength(JSON.stringify(atLimit)), budget);
  const overLimit = { ...atLimit, id: "ov", payload: { b: `${atLimit.payload.b}y` } };

  gateway.publishCommandEnvelope({ hardwareUid: UID_A, message: atLimit });
  gateway.publishCommandEnvelope({ hardwareUid: UID_A, message: overLimit });
  await flush();

  assert.deepEqual(
    admin.rpcCalls.filter((call) => call.name === FAIL_UNSENDABLE_RPC).map((call) => call.params.p_command_id),
    ["ov"],
  );
});

test("unsendable: report calls are capped; ids over the cap are forgotten and reported on a later pass", async () => {
  const pending = [];
  const admin = createFakeAdmin({
    rpcImpl: () =>
      new Promise((resolve) => {
        pending.push(() => resolve({ data: true, error: null }));
      }),
  });
  const { gateway } = makeGateway({ admin });
  const ids = Array.from({ length: MAX_UNSENDABLE_REPORTS_IN_FLIGHT + 3 }, (_, index) => `big-${index}`);

  for (const id of ids) gateway.publishCommandEnvelope(oversizeEnvelope(id));
  const reported = () => admin.rpcCalls.filter((call) => call.name === FAIL_UNSENDABLE_RPC).map((call) => call.params.p_command_id);
  assert.deepEqual(reported(), ids.slice(0, MAX_UNSENDABLE_REPORTS_IN_FLIGHT));
  assert.equal(gateway.stats().unsendableReportsInFlight, MAX_UNSENDABLE_REPORTS_IN_FLIGHT);
  assert.equal(gateway.stats().unsendableCommandIds, MAX_UNSENDABLE_REPORTS_IN_FLIGHT, "ids over the cap are not remembered");

  for (const settle of pending.splice(0)) settle();
  await flush();
  assert.equal(gateway.stats().unsendableReportsInFlight, 0);

  for (const id of ids) gateway.publishCommandEnvelope(oversizeEnvelope(id));
  assert.deepEqual(reported(), ids, "the rest are reported once seen again; the remembered ones are not re-reported");
});

test("unsendable: after a transient report error a later replay pass reports the command again; the skip log is throttled", async () => {
  let attempt = 0;
  const commands = [
    { device_id: "dev-a", id: "big-0", kind: "sync_settings", payload: { blob: "x".repeat(20_000) }, requested_at: "2026-12-12T09:00:00Z", status: "queued" },
  ];
  const admin = createFakeAdmin({
    commands,
    devices: [{ hardware_uid: UID_A, id: "dev-a" }],
    rpcImpl: () => (attempt++ === 0 ? { data: null, error: { code: "57014", message: "statement timeout" } } : { data: true, error: null }),
  });
  const { gateway, logs } = makeGateway({ admin });

  await gateway.replayQueuedCommands();
  await flush();
  await gateway.replayQueuedCommands();
  await flush();

  assert.equal(admin.rpcCalls.filter((call) => call.name === FAIL_UNSENDABLE_RPC).length, 2);
  assert.equal(gateway.stats().unsendableFailedInCloud, 1);
  assert.equal(gateway.stats().unsendableCommandIds, 1);
  assert.equal(logs.filter((line) => line.startsWith("skipped oversize command big-0")).length, 1, "second sighting within a minute is suppressed");
});

test("isMissingRpcFunctionError recognises PostgREST and Postgres missing-function errors only", () => {
  assert.equal(isMissingRpcFunctionError({ code: "PGRST202", message: "x" }, FAIL_UNSENDABLE_RPC), true);
  // 42883 raised inside the function body is a real error, not a missing function.
  assert.equal(isMissingRpcFunctionError({ code: "42883", message: "function lower(integer) does not exist" }, FAIL_UNSENDABLE_RPC), false);
  assert.equal(isMissingRpcFunctionError({ code: "42883", message: `function public.${FAIL_UNSENDABLE_RPC} does not exist` }, FAIL_UNSENDABLE_RPC), false);
  assert.equal(
    isMissingRpcFunctionError({ message: `Could not find the function public.${FAIL_UNSENDABLE_RPC} in the schema cache` }, FAIL_UNSENDABLE_RPC),
    true,
  );
  assert.equal(isMissingRpcFunctionError({ code: "57014", message: "statement timeout" }, FAIL_UNSENDABLE_RPC), false);
  assert.equal(isMissingRpcFunctionError({ message: "Could not find the function public.other in the schema cache" }, FAIL_UNSENDABLE_RPC), false);
  assert.equal(isMissingRpcFunctionError(null, FAIL_UNSENDABLE_RPC), false);
});

test("command size cap leaves room for the MQTT header and topic in the board buffer", () => {
  const { gateway, mqtt } = makeGateway();
  const commandTopicBytes = Buffer.byteLength(`${PREFIX}/device/${UID_A}/command`);
  const budget = 12_288 - 64 - commandTopicBytes;
  const shell = JSON.stringify({ id: "x", kind: "k", payload: { b: "" }, schema_version: 1 });
  const fits = { id: "x", kind: "k", payload: { b: "y".repeat(budget - shell.length) }, schema_version: 1 };
  assert.equal(Buffer.byteLength(JSON.stringify(fits)), budget);
  assert.equal(gateway.publishCommandEnvelope({ hardwareUid: UID_A, message: fits }), true);
  const tooBig = { ...fits, id: "z", payload: { b: `${fits.payload.b}y` } };
  assert.equal(gateway.publishCommandEnvelope({ hardwareUid: UID_A, message: tooBig }), false);
  assert.equal(mqtt.published.length, 1);
  // Topic + payload + 64 bytes of header room fit in the firmware buffer.
  assert.ok(commandTopicBytes + Buffer.byteLength(mqtt.published[0].payload) + 64 <= 12_288);
});

// ---- PostgREST query shape ---------------------------------------------------

// Fake supabase-js client. Each from() starts a query whose builder records its
// calls and resolves to the next queued response.
function fakeSupabase(responses) {
  const queries = [];
  return {
    queries,
    from(table) {
      const calls = [["from", table]];
      queries.push(calls);
      const response = responses[queries.length - 1] ?? { data: null, error: { message: "unexpected query" } };
      const builder = new Proxy(
        {},
        {
          get(_target, property) {
            if (property === "then") return (resolve) => resolve(response);
            return (...args) => {
              calls.push([property, ...args]);
              return builder;
            };
          },
        },
      );
      return builder;
    },
  };
}

const LOGIN = { device_id: "d" };
const EMBED_ERROR = { data: null, error: { code: "PGRST200", message: "Could not find a relationship between 'devices' and 'device_mqtt_credentials' in the schema cache" } };
const TIMEOUT_ERROR = { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
const NETWORK_ERROR = { data: null, error: { code: "", details: "", hint: "", message: "TypeError: fetch failed" } };

// A process-wide filter state whose log details land in `sink`.
function recordingFilter(sink, captured = []) {
  return createBrokerLoginFilter({ captureException: (error, extra) => captured.push([error.message, extra]), log: (_message, detail) => sink.push(detail) });
}

test("broker-login filter selects only device_id from device_mqtt_credentials, never the password", () => {
  for (const select of [ENVELOPE_SELECT_FILTERED, PAGE_SELECT_FILTERED, FLAT_SELECT_FILTERED]) {
    assert.match(select, /device_mqtt_credentials!device_mqtt_credentials_device_id_fkey!inner\(device_id\)/);
    assert.doesNotMatch(select, /mqtt_password|mqtt_username|\*/);
  }
  assert.equal(
    ENVELOPE_SELECT_FILTERED,
    "id, kind, payload, request_key, requested_at, requested_by_user_id, device_id, device:devices!device_commands_device_id_fkey!inner(hardware_uid, device_mqtt_credentials!device_mqtt_credentials_device_id_fkey!inner(device_id))",
  );
  assert.equal(
    PAGE_SELECT_FILTERED,
    "id, hardware_uid, device_commands!device_commands_device_id_fkey!inner(id, kind, payload, request_key, requested_at, requested_by_user_id), device_mqtt_credentials!device_mqtt_credentials_device_id_fkey!inner(device_id)",
  );
  assert.equal(
    FLAT_SELECT_FILTERED,
    "id, kind, payload, request_key, requested_at, requested_by_user_id, device:devices!device_commands_device_id_fkey!inner(hardware_uid, device_mqtt_credentials!device_mqtt_credentials_device_id_fkey!inner(device_id))",
  );
});

test("listQueuedCommandsFlat asks for boards with a broker login and excludes boards without one", async () => {
  const supabase = fakeSupabase([
    {
      data: [
        { device: { device_mqtt_credentials: LOGIN, hardware_uid: UID_A }, id: "c1", kind: "k", requested_at: "t" },
        { device: { device_mqtt_credentials: null, hardware_uid: UID_B }, id: "c2", kind: "k", requested_at: "t" },
        { device: null, id: "c3" },
      ],
      error: null,
    },
  ]);
  const errors = [];
  const envelopes = await listQueuedCommandsFlat(supabase, { limit: 200, brokerLoginFilter: recordingFilter(errors) });
  assert.deepEqual(supabase.queries, [
    [
      ["from", "device_commands"],
      ["select", FLAT_SELECT_FILTERED],
      ["eq", "status", "queued"],
      ["order", "requested_at", { ascending: true }],
      ["limit", 200],
    ],
  ]);
  assert.deepEqual(envelopes, [
    { hardwareUid: UID_A, message: { id: "c1", kind: "k", payload: {}, request_key: undefined, requested_at: "t", schema_version: 1 } },
  ]);
  assert.deepEqual(errors, []);
});

test("listQueuedCommandsFlat falls back to the pre-R1 query with a limit when the filter errors", async () => {
  const unfilteredData = [{ device: { hardware_uid: UID_A }, id: "c1", kind: "k", requested_at: "t" }, { device: null, id: "c2" }];
  const supabase = fakeSupabase([EMBED_ERROR, { data: unfilteredData, error: null }]);
  const errors = [];
  const envelopes = await listQueuedCommandsFlat(supabase, { limit: 200, brokerLoginFilter: recordingFilter(errors) });
  assert.equal(supabase.queries.length, 2);
  assert.deepEqual(supabase.queries[1], [
    ["from", "device_commands"],
    ["select", FLAT_SELECT_UNFILTERED],
    ["eq", "status", "queued"],
    ["order", "requested_at", { ascending: true }],
    ["limit", 200],
  ]);
  assert.deepEqual(envelopes, [
    { hardwareUid: UID_A, message: { id: "c1", kind: "k", payload: {}, request_key: undefined, requested_at: "t", schema_version: 1 } },
  ]);
  assert.deepEqual(errors, [EMBED_ERROR.error.message]);
});

test("listQueuedCommandPage asks PostgREST for a per-device limited page of boards with a broker login", async () => {
  const supabase = fakeSupabase([
    {
      data: [
        {
          device_commands: [{ id: "c1", kind: "k", payload: null, request_key: "r", requested_at: "t" }],
          device_mqtt_credentials: LOGIN,
          hardware_uid: UID_A,
          id: "d1",
        },
        { device_commands: [{ id: "c2", kind: "k", requested_at: "t" }], device_mqtt_credentials: LOGIN, hardware_uid: null, id: "d2" },
        { device_commands: [{ id: "c3", kind: "k", requested_at: "t" }], device_mqtt_credentials: [], hardware_uid: UID_B, id: "d3" },
      ],
      error: null,
    },
  ]);

  const page = await listQueuedCommandPage(supabase, { afterDeviceId: "d0", deviceLimit: 100, perDeviceLimit: 5 });
  assert.deepEqual(supabase.queries, [
    [
      ["from", "devices"],
      ["select", PAGE_SELECT_FILTERED],
      ["eq", "device_commands.status", "queued"],
      ["gt", "id", "d0"],
      ["order", "id", { ascending: true }],
      ["order", "requested_at", { ascending: true, referencedTable: "device_commands" }],
      ["limit", 5, { referencedTable: "device_commands" }],
      ["limit", 100],
    ],
  ]);
  assert.deepEqual(page, {
    devices: [
      {
        deviceId: "d1",
        envelopes: [
          {
            deviceId: "d1",
            hardwareUid: UID_A,
            message: { id: "c1", kind: "k", payload: {}, request_key: "r", requested_at: "t", schema_version: 1 },
          },
        ],
        hardwareUid: UID_A,
      },
    ],
    lastDeviceId: "d3",
    scannedDevices: 3,
  });
});

test("listQueuedCommandPage falls back to the unfiltered page with the same cursor when the filter errors", async () => {
  const unfilteredData = [
    { device_commands: [{ id: "c1", kind: "k", payload: null, request_key: "r", requested_at: "t" }], hardware_uid: UID_A, id: "d1" },
    { device_commands: [{ id: "c2", kind: "k", requested_at: "t" }], hardware_uid: null, id: "d2" },
  ];
  const supabase = fakeSupabase([EMBED_ERROR, { data: unfilteredData, error: null }]);
  const errors = [];
  const page = await listQueuedCommandPage(supabase, {
    afterDeviceId: "d0",
    deviceLimit: 100,
    brokerLoginFilter: recordingFilter(errors),
    perDeviceLimit: 5,
  });
  assert.deepEqual(supabase.queries[1], [
    ["from", "devices"],
    ["select", PAGE_SELECT_UNFILTERED],
    ["eq", "device_commands.status", "queued"],
    ["gt", "id", "d0"],
    ["order", "id", { ascending: true }],
    ["order", "requested_at", { ascending: true, referencedTable: "device_commands" }],
    ["limit", 5, { referencedTable: "device_commands" }],
    ["limit", 100],
  ]);
  assert.deepEqual(page, {
    devices: [
      {
        deviceId: "d1",
        envelopes: [
          {
            deviceId: "d1",
            hardwareUid: UID_A,
            message: { id: "c1", kind: "k", payload: {}, request_key: "r", requested_at: "t", schema_version: 1 },
          },
        ],
        hardwareUid: UID_A,
      },
    ],
    lastDeviceId: "d2",
    scannedDevices: 2,
  });
  assert.deepEqual(errors, [EMBED_ERROR.error.message]);
});

test("listQueuedCommandPage: an empty filtered page is the end of the scan, not a fallback", async () => {
  const supabase = fakeSupabase([{ data: [], error: null }]);
  const errors = [];
  const page = await listQueuedCommandPage(supabase, { deviceLimit: 100, brokerLoginFilter: recordingFilter(errors), perDeviceLimit: 5 });
  assert.equal(supabase.queries.length, 1);
  assert.deepEqual(page, { devices: [], lastDeviceId: null, scannedDevices: 0 });
  assert.deepEqual(errors, []);
});

test("fetchQueuedCommandEnvelope asks for a board with a broker login", async () => {
  const signal = new AbortController().signal;
  const row = {
    device: { device_mqtt_credentials: LOGIN, hardware_uid: UID_A },
    device_id: "d1",
    id: "c1",
    kind: "k",
    request_key: "r",
    requested_at: "t",
    requested_by_user_id: "u1",
  };
  const supabase = fakeSupabase([{ data: row, error: null }]);
  const envelope = await fetchQueuedCommandEnvelope(supabase, "c1", { signal });
  assert.deepEqual(supabase.queries, [
    [
      ["from", "device_commands"],
      ["select", ENVELOPE_SELECT_FILTERED],
      ["eq", "id", "c1"],
      ["in", "status", ["queued", "delivered"]],
      ["abortSignal", signal],
      ["maybeSingle"],
    ],
  ]);
  assert.deepEqual(envelope, {
    deviceId: "d1",
    hardwareUid: UID_A,
    message: { id: "c1", kind: "k", payload: {}, request_key: "r", requested_at: "t", schema_version: 1 },
    requestedByUserId: "u1",
  });
});

test("fetchQueuedCommandEnvelope returns null for a board without a broker login, and no row does not fall back", async () => {
  const errors = [];
  const brokerLoginFilter = recordingFilter(errors);
  const noLogin = fakeSupabase([{ data: { device: { device_mqtt_credentials: null, hardware_uid: UID_A }, device_id: "d1", id: "c1" }, error: null }]);
  assert.equal(await fetchQueuedCommandEnvelope(noLogin, "c1", { brokerLoginFilter }), null);
  assert.equal(noLogin.queries.length, 1);

  const noRow = fakeSupabase([{ data: null, error: null }]);
  assert.equal(await fetchQueuedCommandEnvelope(noRow, "c1", { brokerLoginFilter }), null);
  assert.equal(noRow.queries.length, 1);
  assert.deepEqual(errors, []);
});

test("fetchQueuedCommandEnvelope falls back to today's unfiltered query when the filter errors", async () => {
  const row = { device: { hardware_uid: UID_A }, device_id: "d1", id: "c1", kind: "k", request_key: "r", requested_at: "t", requested_by_user_id: "u1" };
  const supabase = fakeSupabase([{ data: null, error: { code: "42501", message: "permission denied for table device_mqtt_credentials" } }, { data: row, error: null }]);
  const errors = [];
  const envelope = await fetchQueuedCommandEnvelope(supabase, "c1", { brokerLoginFilter: recordingFilter(errors) });
  assert.deepEqual(supabase.queries[1], [
    ["from", "device_commands"],
    ["select", ENVELOPE_SELECT_UNFILTERED],
    ["eq", "id", "c1"],
    ["in", "status", ["queued", "delivered"]],
    ["maybeSingle"],
  ]);
  assert.deepEqual(envelope, {
    deviceId: "d1",
    hardwareUid: UID_A,
    message: { id: "c1", kind: "k", payload: {}, request_key: "r", requested_at: "t", schema_version: 1 },
    requestedByUserId: "u1",
  });
  assert.equal(errors.length, 1);

  // Both queries failing still throws, as before.
  const broken = fakeSupabase([EMBED_ERROR, { data: null, error: { message: "boom" } }]);
  await assert.rejects(fetchQueuedCommandEnvelope(broken, "c1"), /boom/);
});

test("fetchQueuedCommandEnvelope does not retry an aborted request", async () => {
  const controller = new AbortController();
  controller.abort();
  const supabase = fakeSupabase([{ data: null, error: { code: "", message: "AbortError: This operation was aborted" } }]);
  const errors = [];
  await assert.rejects(
    fetchQueuedCommandEnvelope(supabase, "c1", { brokerLoginFilter: recordingFilter(errors), signal: controller.signal }),
    /AbortError/,
  );
  assert.equal(supabase.queries.length, 1);
  assert.deepEqual(errors, []);
});

test("isBrokerLoginSchemaError accepts only schema and permission errors", () => {
  for (const code of ["PGRST100", "PGRST200", "PGRST201", "PGRST204", "42501", "42P01", "42703"]) {
    assert.equal(isBrokerLoginSchemaError({ code }), true, code);
  }
  for (const error of [TIMEOUT_ERROR.error, NETWORK_ERROR.error, { code: "PGRST301" }, { code: "PGRST000" }, { code: "08006" }, { message: "AbortError" }, null]) {
    assert.equal(isBrokerLoginSchemaError(error), false, JSON.stringify(error));
  }
});

test("a transient error on the filtered query throws as before and leaves the filter on", async () => {
  for (const transient of [TIMEOUT_ERROR, NETWORK_ERROR]) {
    const logs = [];
    const brokerLoginFilter = recordingFilter(logs);
    const envelopeSupabase = fakeSupabase([transient]);
    await assert.rejects(fetchQueuedCommandEnvelope(envelopeSupabase, "c1", { brokerLoginFilter }), new RegExp(transient.error.message.slice(0, 10)));
    assert.equal(envelopeSupabase.queries.length, 1);
    await assert.rejects(listQueuedCommandPage(fakeSupabase([transient]), { brokerLoginFilter, deviceLimit: 10, perDeviceLimit: 5 }));
    await assert.rejects(listQueuedCommandsFlat(fakeSupabase([transient]), { brokerLoginFilter, limit: 10 }));
    assert.equal(brokerLoginFilter.state, "ok");
    assert.deepEqual(logs, []);
  }
});

test("a schema error flips the filter to fallback once; later calls go straight to the unfiltered query", async () => {
  const logs = [];
  const captured = [];
  const brokerLoginFilter = recordingFilter(logs, captured);
  const row = { device: { hardware_uid: UID_A }, device_id: "d1", id: "c1" };

  const first = fakeSupabase([EMBED_ERROR, { data: row, error: null }]);
  assert.ok(await fetchQueuedCommandEnvelope(first, "c1", { brokerLoginFilter }));
  assert.equal(first.queries.length, 2);
  assert.equal(brokerLoginFilter.state, "fallback");

  for (let i = 0; i < 3; i += 1) {
    const later = fakeSupabase([{ data: row, error: null }]);
    assert.ok(await fetchQueuedCommandEnvelope(later, "c1", { brokerLoginFilter }));
    assert.deepEqual(later.queries.map((calls) => calls[1]), [["select", ENVELOPE_SELECT_UNFILTERED]]);
    const page = fakeSupabase([{ data: [], error: null }]);
    await listQueuedCommandPage(page, { brokerLoginFilter, deviceLimit: 10, perDeviceLimit: 5 });
    assert.deepEqual(page.queries.map((calls) => calls[1]), [["select", PAGE_SELECT_UNFILTERED]]);
    const flat = fakeSupabase([{ data: [], error: null }]);
    await listQueuedCommandsFlat(flat, { brokerLoginFilter, limit: 10 });
    assert.deepEqual(flat.queries.map((calls) => calls[1]), [["select", FLAT_SELECT_UNFILTERED]]);
  }
  assert.deepEqual(logs, [EMBED_ERROR.error.message]);
  assert.deepEqual(captured, [
    [`broker-login filter unavailable: ${EMBED_ERROR.error.message}`, { code: "PGRST200", source: "command-queue:broker-login-filter" }],
  ]);
});

test("createGatewayAdminPort shares one filter state across the three queries and reports it", async () => {
  const logs = [];
  const captured = [];
  const row = { device: { device_mqtt_credentials: LOGIN, hardware_uid: UID_A }, device_id: "d1", id: "c1" };
  const supabase = fakeSupabase([
    { data: row, error: null }, // envelope, filtered
    { data: null, error: { code: "42501", message: "permission denied for table device_mqtt_credentials" } }, // page, filtered
    { data: [], error: null }, // page, unfiltered
    { data: [], error: null }, // flat, unfiltered straight away
  ]);
  const port = createGatewayAdminPort(supabase, { captureException: (...args) => captured.push(args), log: (...args) => logs.push(args) });
  assert.equal(port.brokerLoginFilterState(), "ok");
  assert.ok(await port.fetchQueuedCommandEnvelope("c1", {}));
  await port.listQueuedCommandPage({ deviceLimit: 10, perDeviceLimit: 5 });
  assert.equal(port.brokerLoginFilterState(), "fallback");
  await port.listQueuedCommandsFlat({ limit: 10 });
  assert.deepEqual(
    supabase.queries.map((calls) => calls[1][1]),
    [ENVELOPE_SELECT_FILTERED, PAGE_SELECT_FILTERED, PAGE_SELECT_UNFILTERED, FLAT_SELECT_UNFILTERED],
  );
  assert.deepEqual(logs, [[BROKER_LOGIN_FILTER_ERROR_LOG, "permission denied for table device_mqtt_credentials"]]);
  assert.equal(captured.length, 1);
});

// ---- health handler ----------------------------------------------------------

function fakeResponse() {
  return {
    body: "",
    headersSent: false,
    statusCode: null,
    end(body = "") {
      this.body += body;
    },
    writeHead(statusCode) {
      this.statusCode = statusCode;
      this.headersSent = true;
    },
  };
}

function healthHandler(state = {}) {
  return createHealthRequestHandler({
    degradedAfterMs: 10_000,
    getState: () => ({
      mqttConnected: true,
      mqttDisconnectedSince: 0,
      realtimeStatus: "SUBSCRIBED",
      realtimeStatusSince: 0,
      ...state,
    }),
    now: () => 100_000,
  });
}

test("health handler returns 400 for malformed request targets and never throws", () => {
  const handler = healthHandler();
  for (const url of ["//", "///", "//:99999", "/\\", "//[", "http://[::1"]) {
    const response = fakeResponse();
    assert.doesNotThrow(() => handler({ method: "GET", url }, response));
    assert.equal(response.statusCode, 400, url);
  }
});

test("health handler keeps its status codes for valid targets", () => {
  const ok = fakeResponse();
  healthHandler()({ method: "GET", url: "/health" }, ok);
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(JSON.parse(ok.body), { mqtt: { connected: true, staleMs: 0 }, ok: true, realtime: { staleMs: 0, status: "SUBSCRIBED" } });

  const degraded = fakeResponse();
  healthHandler({ mqttConnected: false, mqttDisconnectedSince: 50_000 })({ method: "GET", url: "/health?x=1" }, degraded);
  assert.equal(degraded.statusCode, 503);

  const missing = fakeResponse();
  healthHandler()({ method: "GET", url: "/nope" }, missing);
  assert.equal(missing.statusCode, 404);

  const options = fakeResponse();
  healthHandler()({ method: "OPTIONS", url: "/health" }, options);
  assert.equal(options.statusCode, 204);
});

test("the gateway starts again only after a long break, and never with 0", () => {
  const up = { mqttConnected: true, mqttDisconnectedSince: 0, realtimeStatus: "SUBSCRIBED", realtimeStatusSince: 0 };
  assert.equal(shouldRestart(up, 9e9, 600_000), false);
  for (const broken of [{ ...up, mqttConnected: false }, { ...up, realtimeStatus: "CHANNEL_ERROR" }]) {
    assert.equal(shouldRestart(broken, 599_999, 600_000), false);
    assert.equal(shouldRestart(broken, 600_000, 600_000), true);
    assert.equal(shouldRestart(broken, 9e9, 0), false);
  }
});

test("one break counts from its start, however often a new try fails", () => {
  let since = statusSince({ at: 100, from: "SUBSCRIBED", since: 0, to: "CLOSED" });
  since = statusSince({ at: 200, from: "CLOSED", since, to: "CHANNEL_ERROR" });
  since = statusSince({ at: 300, from: "CHANNEL_ERROR", since, to: "CLOSED" });
  assert.equal(since, 100);
  assert.equal(statusSince({ at: 400, from: "CLOSED", since, to: "SUBSCRIBED" }), 400);
});

test("while the broker is away nothing is handed to it, and replay sends once when it is back", async () => {
  const fleet = accountFleet({ attackerBoards: 1, attackerCommandsPerBoard: 1 });
  const { clock, gateway, mqtt } = makeGateway({ admin: createFakeAdmin(fleet) });
  mqtt.connected = false;
  for (let pass = 0; pass < 5; pass += 1) {
    await gateway.replayQueuedCommands();
    clock.advance(30_000);
  }
  assert.equal(publishedIds(mqtt).length, 0);
  mqtt.connected = true;
  await gateway.replayQueuedCommands();
  assert.equal(publishedIds(mqtt).filter((id) => id === "y-1").length, 1);
});

test("health handler reports the broker-login filter state without changing ok", () => {
  for (const brokerLoginFilter of ["ok", "fallback"]) {
    const response = fakeResponse();
    healthHandler({ brokerLoginFilter })({ method: "GET", url: "/health" }, response);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(JSON.parse(response.body), {
      brokerLoginFilter,
      mqtt: { connected: true, staleMs: 0 },
      ok: true,
      realtime: { staleMs: 0, status: "SUBSCRIBED" },
    });
  }
});

test("health server answers a raw `GET //` with 400 and keeps serving", async () => {
  const server = http.createServer(healthHandler());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    const raw = await new Promise((resolve, reject) => {
      const socket = net.connect(port, "127.0.0.1", () => {
        socket.write("GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
      });
      let data = "";
      socket.on("data", (chunk) => (data += chunk));
      socket.on("end", () => resolve(data));
      socket.on("error", reject);
    });
    assert.match(raw, /^HTTP\/1\.1 400 /);

    const status = await new Promise((resolve, reject) => {
      http.get({ host: "127.0.0.1", path: "/health", port }, (response) => {
        response.resume();
        resolve(response.statusCode);
      }).on("error", reject);
    });
    assert.equal(status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// ---- per-account fairness (Phase B) -------------------------------------------

function accountFleet({ attackerBoards, attackerCommandsPerBoard, accountless = 0 }) {
  const devices = [];
  const commands = [];
  for (let board = 0; board < attackerBoards; board += 1) {
    const id = `dev-x${String(board).padStart(3, "0")}`;
    devices.push({ hardware_uid: `AO_X${board}`, id });
    for (let index = 0; index < attackerCommandsPerBoard; index += 1) {
      commands.push({ device_id: id, id: `x-${board}-${index}`, kind: "sync_settings", requested_at: new Date(Date.parse("2000-01-01T00:00:00Z") + index).toISOString(), requested_by_user_id: "user-attacker", status: "queued" });
    }
  }
  devices.push({ hardware_uid: "AO_VICTIM", id: "dev-y" });
  commands.push({ device_id: "dev-y", id: "y-1", kind: "set_day_state", requested_at: "2026-12-12T09:00:00Z", requested_by_user_id: "user-victim", status: "queued" });
  for (let board = 0; board < accountless; board += 1) {
    const id = `dev-z${board}`;
    devices.push({ hardware_uid: `AO_Z${board}`, id });
    for (let index = 0; index < 5; index += 1) {
      commands.push({ device_id: id, id: `z-${board}-${index}`, kind: "sync_settings", requested_at: "2026-12-12T09:30:00Z", status: "queued" });
    }
  }
  return { commands, devices };
}

const publishedIds = (mqtt) => mqtt.published.map((entry) => JSON.parse(entry.payload).id);

test("fairness: one account's boards take at most perAccountLimit replay slots per pass", async () => {
  const admin = createFakeAdmin(accountFleet({ attackerBoards: 60, attackerCommandsPerBoard: 5 }));
  const { gateway, mqtt } = makeGateway({ admin });
  const result = await gateway.replayQueuedCommands();
  const ids = publishedIds(mqtt);
  assert.equal(ids.filter((id) => id.startsWith("x-")).length, DEFAULT_REPLAY_LIMITS.perAccountLimit);
  assert.ok(ids.includes("y-1"), "the other account's command is replayed in the same pass");
  assert.equal(result.source, "paged");
});

test("fairness: the account cap also holds on the flat fallback", async () => {
  const admin = createFakeAdmin({ ...accountFleet({ attackerBoards: 60, attackerCommandsPerBoard: 5 }), pageError: new Error("embed not supported") });
  const { gateway, mqtt } = makeGateway({ admin });
  const result = await gateway.replayQueuedCommands();
  const ids = publishedIds(mqtt);
  assert.equal(result.source, "flat");
  assert.equal(ids.filter((id) => id.startsWith("x-")).length, DEFAULT_REPLAY_LIMITS.perAccountLimit);
  assert.ok(ids.includes("y-1"));
});

test("fairness: commands without an account replay exactly as before (per-device cap only)", async () => {
  const fleet = accountFleet({ accountless: 30, attackerBoards: 0, attackerCommandsPerBoard: 0 });
  const admin = createFakeAdmin(fleet);
  const { gateway, mqtt } = makeGateway({ admin });
  await gateway.replayQueuedCommands();
  // 30 boards x 5 commands with no account, plus the victim's one: none capped.
  assert.equal(publishedIds(mqtt).filter((id) => id.startsWith("z-")).length, 150);
  assert.ok(publishedIds(mqtt).includes("y-1"));
});

test("fairness: an over-cap account's later boards are reached on later passes", async () => {
  const admin = createFakeAdmin(accountFleet({ attackerBoards: 30, attackerCommandsPerBoard: 1 }));
  const replay = { devicePageSize: 10, maxPagesPerPass: 1, perAccountLimit: 4 };
  const { gateway, mqtt } = makeGateway({ admin, replay });
  // The boards stay offline (nothing is acked), so every command stays queued.
  for (let pass = 0; pass < 12; pass += 1) {
    const before = publishedIds(mqtt).filter((id) => id.startsWith("x-")).length;
    await gateway.replayQueuedCommands();
    const sent = publishedIds(mqtt).filter((id) => id.startsWith("x-")).length - before;
    assert.ok(sent <= 4, `pass ${pass} sent ${sent} of the account's commands`);
  }
  const reached = new Set(publishedIds(mqtt));
  assert.ok(reached.has("y-1"));
  // Commands in their republish cooldown do not use the account's budget, so
  // the account's later boards come round although its earlier ones never ack.
  for (let board = 0; board < 30; board += 1) assert.ok(reached.has(`x-${board}-0`), `x-${board}-0 reached`);
});

test("fairness: command-change work is keyed by account, so one account cannot fill the queue", async () => {
  const fleet = accountFleet({ attackerBoards: 50, attackerCommandsPerBoard: 1 });
  const admin = createFakeAdmin(fleet);
  const hung = [];
  const fetch = admin.fetchQueuedCommandEnvelope.bind(admin);
  admin.fetchQueuedCommandEnvelope = (id, options) => (id.startsWith("x-") ? new Promise((resolve) => hung.push(resolve)) : fetch(id, options));
  const { gateway, mqtt } = makeGateway({ admin });

  const attacker = fleet.commands.filter((row) => row.id.startsWith("x-"));
  const outcomes = attacker.map((row) => gateway.handleDeviceCommandChange({ new: { device_id: row.device_id, id: row.id, requested_by_user_id: "user-attacker", status: "queued" } }));
  const victim = await gateway.handleDeviceCommandChange({ new: { device_id: "dev-y", id: "y-1", requested_by_user_id: "user-victim", status: "queued" } });
  assert.deepEqual(victim, { status: "handled" });
  assert.deepEqual(publishedIds(mqtt), ["y-1"]);
  assert.equal(hung.length, DEFAULT_GATEWAY_LIMITS.maxRunningPerDevice, "the account holds one key's running slots, not one per board");

  const settled = await Promise.race([Promise.all(outcomes.slice(DEFAULT_GATEWAY_LIMITS.maxPendingPerDevice)), flush().then(() => null)]);
  assert.ok(settled, "changes past the account's pending cap are refused at once");
  assert.ok(settled.every((outcome) => outcome.status === "dropped"), "and deferred to replay");
  hung.forEach((resolve) => resolve(null));
});

test("fairness: command changes without an account keep per-device keys (today's behaviour)", async () => {
  const fleet = accountFleet({ attackerBoards: 50, attackerCommandsPerBoard: 1 });
  const admin = createFakeAdmin(fleet);
  const hung = [];
  admin.fetchQueuedCommandEnvelope = () => new Promise((resolve) => hung.push(resolve));
  const { gateway } = makeGateway({ admin });
  const outcomes = fleet.commands
    .filter((row) => row.id.startsWith("x-"))
    .map((row) => gateway.handleDeviceCommandChange({ new: { device_id: row.device_id, id: row.id, status: "queued" } }));
  await flush();
  // One key per device: the shared in-flight cap is the only limit.
  assert.equal(hung.length, DEFAULT_GATEWAY_LIMITS.maxInFlight);
  hung.forEach((resolve) => resolve(null));
  await flush();
  hung.forEach((resolve) => resolve(null));
  const results = await Promise.all(outcomes);
  assert.ok(results.every((outcome) => outcome.status === "handled"));
});

test("fairness: a board's later command never overtakes one held back by the account cap (N5)", async () => {
  for (const pageError of [null, new Error("embed not supported")]) {
    const fleet = accountFleet({ attackerBoards: 2, attackerCommandsPerBoard: 1 });
    // Board 1 also has a later command with no account (for example a system command).
    fleet.commands.push({ device_id: "dev-x001", id: "x1-late", kind: "request_runtime_snapshot", requested_at: "2026-12-12T09:59:00Z", status: "queued" });
    const admin = createFakeAdmin({ ...fleet, pageError });
    const { gateway, mqtt } = makeGateway({ admin, replay: { perAccountLimit: 1 } });
    await gateway.replayQueuedCommands();
    const ids = publishedIds(mqtt);
    assert.deepEqual(ids.filter((id) => id.startsWith("x")).sort(), ["x-0-0"], `${pageError ? "flat" : "paged"}: ${ids.join(", ")}`);
    assert.ok(ids.includes("y-1"));
  }
});
