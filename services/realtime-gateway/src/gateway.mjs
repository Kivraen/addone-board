// The gateway's message logic: inbound device message routing, validation and
// limits; queued-command replay; command publishing. It has no side effects at
// import time and receives every dependency as an argument, so tests can drive
// it with in-memory fakes. index.mjs does the process wiring.

import { parseFriendCelebrationReadyEvent } from "./friend-celebration.mjs";
import { createThrottledLogger, createTokenBucketLimiter, createWorkLimiter } from "./limits.mjs";
import { parseRuntimeSnapshotEvent } from "./runtime-snapshot.mjs";
import {
  ackWildcard,
  commandTopic,
  dayStateEventWildcard,
  friendCelebrationReadyWildcard,
  parseTopic,
  presenceWildcard,
  runtimeSnapshotWildcard,
} from "./topics.mjs";

// Defaults, also used by config.mjs. See README "Limits" for the reasoning.
export const DEFAULT_GATEWAY_LIMITS = Object.freeze({
  // Largest real message is a runtime snapshot under 3 KB; firmware's MQTT
  // buffer (12288 bytes, firmware/src/realtime_client.cpp) caps any publish it
  // can send. 16 KiB sits above both.
  maxMessageBytes: 16 * 1024,
  // Budget for an outbound command's topic + payload. The board's PubSubClient
  // buffer (12288 bytes) must also hold the fixed header (up to 5 bytes), the
  // topic length (2) and the packet id (2); 64 bytes of headroom covers those.
  // The topic length is subtracted per publish, so for the longest prefix
  // ("addone-prod", 42-byte topic) the payload cap is 12182 bytes. Bigger
  // commands cannot be received by a board, so they are not published.
  maxCommandBytes: 12288 - 64,
  // Per-device token buckets, one for runtime snapshots and one for everything
  // else (acks, presence, events), so a snapshot burst cannot starve the same
  // board's acks. 240-message burst, 6 messages/second sustained each; the
  // firmware's snapshot loop tops out at 4/second.
  rateBurst: 240,
  rateRefillPerMinute: 360,
  rateMaxTrackedDevices: 10_000,
  // Shared work bound for inbound handlers (each makes one Supabase RPC).
  // A queue entry is a few hundred bytes, so 8192 waiting entries is a few MB
  // and absorbs a fleet-wide reconnect (each board sends a heartbeat and, with
  // snapshots coalesced per device, at most one waiting snapshot).
  maxInFlight: 32,
  maxQueued: 8192,
  // Non-snapshot messages one device may have running or waiting. Snapshots
  // are latest-wins per device and do not count against this.
  maxPendingPerDevice: 32,
  // At most this many of one device's RPCs run at once, so a device whose RPCs
  // hang can hold 4 of the 32 running slots, never all of them.
  maxRunningPerDevice: 4,
  // Generous: before R1 there was no timeout at all, and a timed-out snapshot
  // is retried (below), so this only frees slots from truly stuck requests.
  handlerTimeoutMs: 60_000,
  // A device's newest snapshot that times out or fails is retried after these
  // delays, unless a newer snapshot arrives first.
  snapshotRetryDelaysMs: [1_000, 3_000, 9_000],
  // Timed-out RPCs are aborted; ones that ignore the abort may keep running.
  // At most this many such orphans free their slot early.
  maxOrphaned: 32,
});

export const DEFAULT_REPLAY_LIMITS = Object.freeze({
  perDeviceLimit: 5,
  // Commands one account (requested_by_user_id) may take in one pass, across
  // all its boards. Commands with no account count per device only.
  perAccountLimit: 20,
  devicePageSize: 100,
  maxCommandsPerPass: 200,
  maxPagesPerPass: 10,
  // Rows the flat fallback reads. It is ordered oldest first fleet-wide, so it
  // must see far more than one pass's budget, or a stale backlog on one device
  // would fill every pass. Per-device cap and the pass budget apply in memory.
  flatFallbackLimit: 5_000,
});

// Ids of commands too large to send, remembered so they do not occupy a
// device's replay slots. Bounded; extra per-device fetch headroom is capped.
const MAX_UNSENDABLE_IDS = 10_000;
const MAX_UNSENDABLE_HEADROOM = 20;
// Service-role RPC (migration 20261212108000) that marks a still-queued command
// failed, so the app stops waiting for it and replay stops reading it.
export const FAIL_UNSENDABLE_RPC = "fail_unsendable_device_command";
export const UNSENDABLE_COMMAND_REASON = "The command is too large for the board to receive.";
// The board's real budget for topic + payload (12288-byte PubSubClient buffer
// less 64 bytes of header room). Only a command over this is failed in the
// cloud; one over a lower configured GATEWAY_MAX_COMMAND_BYTES is skipped in
// memory only, so a misconfigured cap cannot fail deliverable commands.
export const BOARD_COMMAND_BUDGET_BYTES = 12288 - 64;
// Report calls running at once. Over this, the id is forgotten so a later
// replay pass detects and reports it again.
export const MAX_UNSENDABLE_REPORTS_IN_FLIGHT = 8;
const REPLAY_ERROR_LOG_WINDOW_MS = 60_000;

// Presence for many boards in one call (migration 20261222100200). A board
// reports once a minute, so one call per report would be the largest share of
// the data Supabase bills for.
export const PRESENCE_BATCH_RPC = "device_presence_batch";
export const PRESENCE_BATCH_SIZE = 200;
// While the schema has no such function, reports go one by one and the batch
// is tried again this often.
export const PRESENCE_BATCH_RECHECK_MS = 10 * 60_000;

export function parseJsonObject(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
}

const isNonEmptyString = (value) => typeof value === "string" && value.length > 0;
const isOptionalString = (value) => value === undefined || value === null || typeof value === "string";

// Each route: validate the parsed body, then build the exact RPC call the
// gateway made before the refactor. Returning null means "invalid, drop".
const ROUTES = {
  ack: {
    label: "ack",
    build(hardwareUid, body) {
      const { command_id, device_auth_token, last_error = null, status } = body;
      if (!isNonEmptyString(command_id) || !isNonEmptyString(device_auth_token) || !isNonEmptyString(status)) {
        return null;
      }
      if (!isOptionalString(last_error)) return null;
      return {
        name: "ack_device_command",
        params: {
          p_command_id: command_id,
          p_device_auth_token: device_auth_token,
          p_hardware_uid: hardwareUid,
          p_last_error: last_error,
          p_status: status,
        },
      };
    },
  },
  presence: {
    label: "presence",
    build(hardwareUid, body) {
      const { device_auth_token, firmware_version = null, hardware_profile = null, last_sync_at = null } = body;
      if (!isNonEmptyString(device_auth_token)) return null;
      if (!isOptionalString(firmware_version) || !isOptionalString(hardware_profile) || !isOptionalString(last_sync_at)) {
        return null;
      }
      return {
        name: "device_heartbeat",
        params: {
          p_device_auth_token: device_auth_token,
          p_firmware_version: firmware_version,
          p_hardware_profile: hardware_profile,
          p_hardware_uid: hardwareUid,
          p_last_sync_at: last_sync_at,
        },
      };
    },
  },
  "event/day-state": {
    label: "day-state event",
    build(hardwareUid, body) {
      const { device_auth_token, device_event_id, effective_at = null, is_done, local_date } = body;
      if (
        !isNonEmptyString(device_auth_token) ||
        !isNonEmptyString(device_event_id) ||
        !isNonEmptyString(local_date) ||
        typeof is_done !== "boolean"
      ) {
        return null;
      }
      if (!isOptionalString(effective_at)) return null;
      return {
        name: "record_day_state_from_device",
        params: {
          p_device_auth_token: device_auth_token,
          p_device_event_id: device_event_id,
          p_effective_at: effective_at,
          p_hardware_uid: hardwareUid,
          p_is_done: is_done,
          p_local_date: local_date,
        },
      };
    },
  },
  "event/friend-celebration-ready": {
    label: "friend celebration event",
    build(hardwareUid, body) {
      const event = parseFriendCelebrationReadyEvent(body);
      if (!event) return null;
      return {
        name: "queue_friend_celebration_from_device",
        params: {
          p_board_days: event.boardDays,
          p_current_week_start: event.currentWeekStart,
          p_device_auth_token: event.deviceAuthToken,
          p_emitted_at: event.emittedAt,
          p_hardware_uid: hardwareUid,
          p_palette_custom: event.paletteCustom,
          p_palette_preset: event.palettePreset,
          p_source_local_date: event.sourceLocalDate,
          p_today_row: event.todayRow,
          p_weekly_target: event.weeklyTarget,
          p_week_targets: event.weekTargets,
          ...(event.recipe ? { p_recipe: event.recipe } : {}),
          ...(event.dayLog ? { p_day_log: event.dayLog } : {}),
        },
      };
    },
  },
  "snapshot/runtime": {
    label: "runtime snapshot",
    build(hardwareUid, body) {
      const snapshot = parseRuntimeSnapshotEvent(body);
      if (!snapshot) return null;
      return {
        name: "upload_device_runtime_snapshot",
        params: {
          p_board_days: snapshot.boardDays,
          p_current_week_start: snapshot.currentWeekStart,
          p_device_auth_token: snapshot.deviceAuthToken,
          p_generated_at: snapshot.generatedAt,
          p_hardware_uid: hardwareUid,
          p_revision: snapshot.revision,
          p_settings: snapshot.settings,
          p_today_row: snapshot.todayRow,
          p_week_targets: snapshot.weekTargets,
          // Board modes: sent only when the board reported a day log.
          ...(snapshot.dayLog ? { p_day_log: snapshot.dayLog } : {}),
        },
      };
    },
  },
};

function requestedAtMs(envelope) {
  const value = Date.parse(envelope?.message?.requested_at ?? "");
  return Number.isFinite(value) ? value : 0;
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

// PostgREST answers a call to a function the schema does not have with
// PGRST202 ("Could not find the function ... in the schema cache"). A 42883
// raised inside an existing function's body is not a missing function.
export function isMissingRpcFunctionError(error, name) {
  if (!error) return false;
  if (error.code === "PGRST202") return true;
  const message = String(error.message ?? "");
  return message.includes(name) && /could not find the function/i.test(message) && /schema cache/i.test(message);
}

/**
 * deps:
 *   mqtt:   { publish(topic, payload, { qos }, callback) }
 *   admin:  {
 *             rpc(name, params, { signal }) -> { error },   // also fail_unsendable_device_command
 *             // The three queries return only commands for boards with a
 *             // broker login (device_mqtt_credentials row); the admin port
 *             // falls back to unfiltered queries if that filter is unavailable.
 *             fetchQueuedCommandEnvelope(id, { signal }),
 *             listQueuedCommandPage({ afterDeviceId, deviceLimit, perDeviceLimit }),
 *             listQueuedCommandsFlat({ limit }),          // fallback
 *           }
 *   clock:  { now() }                       (default Date.now)
 *   timers: { setTimeout, clearTimeout }    (default globals)
 *   log(message, details?)                  (default no-op)
 *   captureException(error, extra?)         (default no-op)
 *   config: { topicPrefix, qos, republishCooldownMs, presenceBatchMs?, limits?, replay? }
 *           presenceBatchMs: how long presence waits for company; 0 (default) sends each at once.
 */
export function createGateway({
  mqtt,
  admin,
  clock = { now: Date.now },
  timers = { setTimeout, clearTimeout },
  log = () => {},
  captureException = () => {},
  config,
}) {
  const now = () => clock.now();
  const limits = { ...DEFAULT_GATEWAY_LIMITS, ...(config.limits ?? {}) };
  const replayLimits = { ...DEFAULT_REPLAY_LIMITS, ...(config.replay ?? {}) };
  const { topicPrefix, qos, republishCooldownMs, presenceBatchMs = 0 } = config;

  const logThrottled = createThrottledLogger({ log, now });
  const rateLimiter = createTokenBucketLimiter({
    capacity: limits.rateBurst,
    refillPerSecond: limits.rateRefillPerMinute / 60,
    maxKeys: limits.rateMaxTrackedDevices * 2,
    now,
  });
  const workOptions = {
    maxInFlight: limits.maxInFlight,
    maxOrphaned: limits.maxOrphaned,
    maxQueued: limits.maxQueued,
    taskTimeoutMs: limits.handlerTimeoutMs,
    setTimer: timers.setTimeout,
    clearTimer: timers.clearTimeout,
  };
  const inboundWork = createWorkLimiter({
    ...workOptions,
    maxPendingPerKey: limits.maxPendingPerDevice,
    maxRunningPerKey: limits.maxRunningPerDevice,
  });
  // Snapshots: one running or queued per device; newer ones wait in
  // snapshotSlots (latest wins) instead of being refused.
  const snapshotWork = createWorkLimiter({ ...workOptions, maxPendingPerKey: 1 });
  const snapshotSlots = new Map();
  // Command-change events get their own bound so inbound device traffic can
  // never delay command delivery, and vice versa. A dropped change event is
  // picked up by the next replay pass. Keyed by the account that queued the
  // command (requested_by_user_id), so one account with many boards shares
  // one key's caps instead of getting a key per board; changes with no
  // account fall back to a per-device key, as before.
  const commandChangeWork = createWorkLimiter({
    ...workOptions,
    maxPendingPerKey: limits.maxPendingPerDevice,
    maxRunningPerKey: limits.maxRunningPerDevice,
  });

  const recentlyPublishedCommandIds = new Map();
  const unsendableCommandIds = new Map();
  // Cleared for good when the schema has no fail_unsendable_device_command;
  // the in-memory set above still keeps those commands out of replay.
  let failUnsendableSupported = true;
  let unsendableFailedInCloud = 0;
  let unsendableReportsInFlight = 0;
  let replayInFlight = false;
  let replayCursor = null;
  const lastReplayErrorAt = new Map();

  function reportReplayError(kind, error) {
    const at = now();
    const last = lastReplayErrorAt.get(kind);
    if (last !== undefined && at - last < REPLAY_ERROR_LOG_WINDOW_MS) return;
    lastReplayErrorAt.set(kind, at);
    log(`replay: ${kind} failed`, errorMessage(error));
    captureException(error instanceof Error ? error : new Error(String(error)), { source: `replay:${kind}` });
  }

  // ---- command publishing -------------------------------------------------

  function prunePublishCache() {
    const cutoff = now() - Math.max(republishCooldownMs * 2, 10_000);
    for (const [commandId, publishedAt] of recentlyPublishedCommandIds.entries()) {
      if (publishedAt < cutoff) {
        recentlyPublishedCommandIds.delete(commandId);
      }
    }
  }

  function shouldRepublish(commandId) {
    prunePublishCache();
    const publishedAt = recentlyPublishedCommandIds.get(commandId);
    if (publishedAt && now() - publishedAt < republishCooldownMs) {
      return false;
    }

    recentlyPublishedCommandIds.set(commandId, now());
    return true;
  }

  function markUnsendable(commandId, { overBoardLimit }) {
    if (unsendableCommandIds.has(commandId)) return;
    if (unsendableCommandIds.size >= MAX_UNSENDABLE_IDS) {
      unsendableCommandIds.delete(unsendableCommandIds.keys().next().value);
    }
    unsendableCommandIds.set(commandId, true);
    if (overBoardLimit) reportUnsendableToCloud(commandId);
  }

  // A report that could not be made: forget the id so a later replay pass
  // detects the command again and retries the report.
  function forgetUnsendable(commandId) {
    unsendableCommandIds.delete(commandId);
  }

  // Fire and forget: called from the synchronous publish path, so it never
  // throws or rejects into its caller. A timed-out request is aborted.
  function reportUnsendableToCloud(commandId) {
    if (!failUnsendableSupported) return;
    if (unsendableReportsInFlight >= MAX_UNSENDABLE_REPORTS_IN_FLIGHT) {
      forgetUnsendable(commandId);
      return;
    }

    unsendableReportsInFlight += 1;
    const controller = new AbortController();
    const timer = timers.setTimeout(() => controller.abort(), limits.handlerTimeoutMs);
    let request;
    try {
      request = Promise.resolve(
        admin.rpc(FAIL_UNSENDABLE_RPC, { p_command_id: commandId, p_reason: UNSENDABLE_COMMAND_REASON }, { signal: controller.signal }),
      );
    } catch (error) {
      request = Promise.reject(error);
    }

    request
      .then(
        (result) => {
          const error = result?.error;
          if (!error) {
            if (result?.data === true) unsendableFailedInCloud += 1;
            return;
          }
          if (isMissingRpcFunctionError(error, FAIL_UNSENDABLE_RPC)) {
            if (failUnsendableSupported) {
              failUnsendableSupported = false;
              log(`${FAIL_UNSENDABLE_RPC} is not in this schema; unsendable commands stay queued and are skipped in memory only`);
            }
            return;
          }
          forgetUnsendable(commandId);
          logThrottled("fail-unsendable:error", `could not mark unsendable command ${commandId} failed: ${error.message ?? String(error)}`);
        },
        (error) => {
          forgetUnsendable(commandId);
          logThrottled("fail-unsendable:error", `could not mark unsendable command ${commandId} failed: ${errorMessage(error)}`);
        },
      )
      .catch(() => {})
      .finally(() => {
        unsendableReportsInFlight -= 1;
        timers.clearTimeout(timer);
      });
  }

  function publishCommandEnvelope(envelope) {
    if (!envelope?.hardwareUid || !envelope?.message?.id) {
      return false;
    }
    const commandId = envelope.message.id;
    if (unsendableCommandIds.has(commandId)) {
      return false;
    }

    const topic = commandTopic(topicPrefix, envelope.hardwareUid);
    const payload = JSON.stringify(envelope.message);
    const payloadBytes = Buffer.byteLength(payload, "utf8");
    const topicBytes = Buffer.byteLength(topic, "utf8");
    const maxPayloadBytes = limits.maxCommandBytes - topicBytes;
    if (payloadBytes > maxPayloadBytes) {
      markUnsendable(commandId, { overBoardLimit: payloadBytes > BOARD_COMMAND_BUDGET_BYTES - topicBytes });
      // Throttled per command: an id forgotten after a failed report is seen again on the next pass.
      logThrottled(
        `oversize:${commandId}`,
        `skipped oversize command ${commandId} -> ${envelope.hardwareUid} (${payloadBytes} > ${maxPayloadBytes} bytes)`,
      );
      return false;
    }

    // While the broker is away mqtt.js would keep every repeat and send them all later. Replay sends it once.
    if (mqtt.connected === false) {
      return false;
    }

    if (!shouldRepublish(commandId)) {
      return false;
    }

    mqtt.publish(topic, payload, { qos }, (error) => {
      if (error) {
        recentlyPublishedCommandIds.delete(commandId);
        log(`failed to publish command ${commandId}`, error.message);
        return;
      }

      log(`published ${envelope.message.kind} ${commandId} -> ${envelope.hardwareUid}`);
    });
    return true;
  }

  // ---- queued-command replay ---------------------------------------------

  const perDeviceCap = () => Math.min(replayLimits.perDeviceLimit, replayLimits.maxCommandsPerPass);
  const perAccountCap = () => Math.max(1, Math.min(replayLimits.perAccountLimit ?? Infinity, replayLimits.maxCommandsPerPass));

  const coolingDown = (commandId) => {
    const publishedAt = recentlyPublishedCommandIds.get(commandId);
    return Boolean(publishedAt && now() - publishedAt < republishCooldownMs);
  };

  // Per-account cap for one pass. Envelopes without an account are not
  // limited here (per-device cap only), so a schema or query without
  // requested_by_user_id replays exactly as before. A command still in its
  // republish cooldown will not be sent this pass, so it does not use the
  // account's budget: an account's later boards are reached on the next
  // passes even while its earlier boards stay offline.
  //
  // Per-board order is kept: once one of a board's commands is held back,
  // every later command of that board is held back too in this pass, even
  // one from another account or with no account, so it never overtakes.
  function createAccountBudget() {
    const used = new Map();
    const blockedBoards = new Set();
    const cap = perAccountCap();
    return (envelopes) => {
      const kept = [];
      for (const envelope of envelopes) {
        const board = envelope.deviceId ?? envelope.hardwareUid;
        if (board && blockedBoards.has(board)) continue;
        const account = envelope.requestedByUserId;
        if (!account || coolingDown(envelope.message.id)) {
          kept.push(envelope);
          continue;
        }
        const count = used.get(account) ?? 0;
        if (count >= cap) {
          if (board) blockedBoards.add(board);
          continue;
        }
        used.set(account, count + 1);
        kept.push(envelope);
      }
      return kept;
    };
  }
  const sendable = (envelope) => envelope?.message?.id && !unsendableCommandIds.has(envelope.message.id);

  // Every device's oldest command first (oldest device first), then every
  // device's second, and so on, up to the pass budget.
  function roundRobin(groups) {
    for (const group of groups) {
      group.sort((left, right) => requestedAtMs(left) - requestedAtMs(right));
    }
    groups.sort((left, right) => requestedAtMs(left[0]) - requestedAtMs(right[0]));

    const ordered = [];
    for (let rank = 0; ordered.length < replayLimits.maxCommandsPerPass; rank += 1) {
      let added = false;
      for (const group of groups) {
        if (rank < group.length) {
          ordered.push(group[rank]);
          added = true;
          if (ordered.length >= replayLimits.maxCommandsPerPass) break;
        }
      }
      if (!added) break;
    }
    return ordered;
  }

  // Primary path: pages devices with a cursor that carries over between passes
  // and takes at most perDeviceLimit commands per device. One device's backlog,
  // however large or backdated, takes at most perDeviceLimit slots per pass.
  async function collectReplayPages() {
    const groups = [];
    const budget = replayLimits.maxCommandsPerPass;
    const perDevice = perDeviceCap();
    // Over-fetch a little so commands already known to be unsendable do not
    // hide a device's younger commands.
    const fetchPerDevice = perDevice + Math.min(unsendableCommandIds.size, MAX_UNSENDABLE_HEADROOM);
    let collected = 0;
    let cursor = replayCursor;
    let pages = 0;
    const withinAccount = createAccountBudget();

    scan: while (pages < replayLimits.maxPagesPerPass) {
      const page = await admin.listQueuedCommandPage({
        afterDeviceId: cursor,
        deviceLimit: replayLimits.devicePageSize,
        perDeviceLimit: fetchPerDevice,
      });
      pages += 1;

      for (const device of page.devices) {
        const candidates = device.envelopes.filter(sendable).slice(0, perDevice);
        if (candidates.length > 0 && collected + candidates.length > budget) {
          // Out of budget: the next pass resumes at this device.
          break scan;
        }
        // An account over its per-pass cap is skipped for this pass; its
        // devices come round again when the cursor wraps.
        const envelopes = withinAccount(candidates);
        if (envelopes.length > 0) {
          if (collected + envelopes.length > budget) {
            // Out of budget: the next pass resumes at this device, so nobody
            // past the budget line is skipped.
            break scan;
          }
          groups.push(envelopes);
          collected += envelopes.length;
        }
        cursor = device.deviceId;
      }

      if (page.scannedDevices < replayLimits.devicePageSize || !page.lastDeviceId) {
        cursor = null; // reached the end; next pass starts from the beginning
        break;
      }
      // Devices without a hardware UID are not in page.devices; skip past them.
      cursor = page.lastDeviceId;
      if (collected >= budget) break;
    }

    replayCursor = cursor;
    return groups;
  }

  // Fallback when the paged query fails: the pre-R1 flat query (oldest queued
  // rows first), capped at flatFallbackLimit rows, with the per-device cap and
  // round-robin applied in memory. Less fair than the paged query against a
  // backdated flood, but replay keeps working.
  async function collectReplayFlat() {
    const envelopes = await admin.listQueuedCommandsFlat({ limit: replayLimits.flatFallbackLimit });
    const perDevice = perDeviceCap();
    const withinAccount = createAccountBudget();
    const byDevice = new Map();
    for (const envelope of envelopes) {
      if (!envelope?.hardwareUid || !sendable(envelope)) continue;
      const group = byDevice.get(envelope.hardwareUid) ?? [];
      if (group.length < perDevice && withinAccount([envelope]).length === 1) group.push(envelope);
      byDevice.set(envelope.hardwareUid, group);
    }
    return [...byDevice.values()].filter((group) => group.length > 0);
  }

  async function replayQueuedCommands() {
    if (replayInFlight) {
      return { skipped: true, published: 0 };
    }

    replayInFlight = true;
    try {
      let groups;
      let source = "paged";
      try {
        groups = await collectReplayPages();
      } catch (pageError) {
        reportReplayError("paged query", pageError);
        source = "flat";
        try {
          groups = await collectReplayFlat();
        } catch (flatError) {
          reportReplayError("flat query", flatError);
          return { skipped: false, published: 0, considered: 0, source: "none" };
        }
      }

      const envelopes = roundRobin(groups);
      let published = 0;
      for (const envelope of envelopes) {
        if (publishCommandEnvelope(envelope)) published += 1;
      }
      return { skipped: false, published, considered: envelopes.length, source };
    } finally {
      replayInFlight = false;
    }
  }

  function commandChangeKey(record) {
    if (typeof record.requested_by_user_id === "string" && record.requested_by_user_id) {
      return `account:${record.requested_by_user_id}`;
    }
    return record.device_id ? `device:${record.device_id}` : "device:unknown";
  }

  function handleDeviceCommandChange(payload) {
    const record = payload?.new;
    if (!record?.id || record.status !== "queued") {
      return Promise.resolve({ status: "ignored" });
    }

    const key = commandChangeKey(record);
    return commandChangeWork
      .run(key, async (signal) => {
        const envelope = await admin.fetchQueuedCommandEnvelope(record.id, { signal });
        if (envelope) publishCommandEnvelope(envelope);
      })
      .then((result) => {
        if (!result.accepted) {
          logThrottled(`command-change:${key}:${result.reason}`, `deferred command change ${record.id} to replay (${result.reason})`);
          return { status: "dropped", reason: result.reason };
        }
        if (result.outcome !== "ok") {
          const error = result.error ?? new Error("timed out");
          log("failed to process device command change", errorMessage(error));
          captureException(error, { commandId: record.id });
          return { status: "failed", reason: result.outcome };
        }
        return { status: "handled" };
      });
  }

  // ---- presence batching --------------------------------------------------

  // The newest waiting report per board.
  const waitingPresence = new Map();
  let presenceTimer = null;
  let presenceBatchMissingAt = null;

  const batchesPresence = () =>
    presenceBatchMs > 0 && (presenceBatchMissingAt === null || now() - presenceBatchMissingAt >= PRESENCE_BATCH_RECHECK_MS);

  function schedulePresenceFlush() {
    if (presenceTimer !== null || waitingPresence.size === 0) return;
    presenceTimer = timers.setTimeout(() => {
      presenceTimer = null;
      void flushPresence();
    }, presenceBatchMs);
  }

  function queuePresence(hardwareUid, call) {
    if (!waitingPresence.has(hardwareUid) && waitingPresence.size >= limits.maxQueued) {
      return drop(hardwareUid, "overloaded", `dropped presence from ${hardwareUid} (overloaded)`);
    }
    waitingPresence.set(hardwareUid, { call, retried: false });
    schedulePresenceFlush();
    return Promise.resolve({ status: "queued" });
  }

  function flushPresence() {
    const reports = [...waitingPresence.entries()];
    waitingPresence.clear();
    const chunks = [];
    for (let start = 0; start < reports.length; start += PRESENCE_BATCH_SIZE) {
      chunks.push(reports.slice(start, start + PRESENCE_BATCH_SIZE));
    }
    return Promise.all(chunks.map(sendPresence)).then(() => {});
  }

  async function sendPresence(reports) {
    // One key for all batches: at most maxRunningPerDevice run at once.
    const result = await inboundWork.run("presence-batch", async (signal) => {
      const params = { p_reports: reports.map(([, { call }]) => call.params) };
      const { data, error } = (await admin.rpc(PRESENCE_BATCH_RPC, params, { signal })) ?? {};
      if (isMissingRpcFunctionError(error, PRESENCE_BATCH_RPC)) return { missing: true };
      if (error) throw new Error(error.message);
      return { refused: Array.isArray(data) ? data : [] };
    });

    if (result.value?.missing) {
      if (presenceBatchMissingAt === null) log(`${PRESENCE_BATCH_RPC} is not in this schema; sending presence one board at a time`);
      presenceBatchMissingAt = now();
      await Promise.all(reports.map(([hardwareUid, { call }]) => runInbound(hardwareUid, call, ROUTES.presence, `presence of ${hardwareUid}`)));
      return;
    }
    if (result.accepted && result.outcome === "ok") {
      presenceBatchMissingAt = null;
      for (const hardwareUid of result.value.refused) {
        logThrottled(`${hardwareUid}:presence-refused`, `presence from ${hardwareUid} was refused`);
      }
      return;
    }

    const reason = result.error ? errorMessage(result.error) : (result.outcome ?? result.reason);
    logThrottled("presence-batch:error", `presence batch of ${reports.length} failed: ${reason}`);
    // Once more, unless the board reported again meanwhile. No further: an old
    // report must not make a board that has gone away look online.
    for (const [hardwareUid, entry] of reports) {
      if (!entry.retried && !waitingPresence.has(hardwareUid)) waitingPresence.set(hardwareUid, { ...entry, retried: true });
    }
    schedulePresenceFlush();
  }

  // ---- inbound device messages -------------------------------------------

  function drop(hardwareUid, reason, message) {
    logThrottled(`${hardwareUid}:${reason}`, message);
    return Promise.resolve({ status: "dropped", reason });
  }

  async function runRpc(call, signal) {
    const { error } = (await admin.rpc(call.name, call.params, { signal })) ?? {};
    if (error) {
      throw new Error(error.message);
    }
  }

  function interpret(result, hardwareUid, handler, topic) {
    if (!result.accepted) {
      return drop(hardwareUid, result.reason, `dropped ${handler.label} from ${hardwareUid} (${result.reason})`);
    }
    if (result.outcome === "timeout") {
      log(`timed out handling mqtt message on ${topic}`);
      return { status: "failed", reason: "timeout" };
    }
    if (result.outcome === "error") {
      log(`failed to handle mqtt message on ${topic}`, errorMessage(result.error));
      return { status: "failed", reason: "rpc" };
    }
    return { status: "handled" };
  }

  function runInbound(hardwareUid, call, handler, topic) {
    return inboundWork
      .run(hardwareUid, (signal) => runRpc(call, signal))
      .then((result) => interpret(result, hardwareUid, handler, topic));
  }

  // Latest-wins per device: firmware publishes snapshots at QoS 0 and clears
  // its dirty flag once published, so the newest snapshot must always reach
  // Supabase. While one snapshot RPC for a device is running or queued, a
  // newer one waits in a single slot and replaces any older waiting one (which
  // resolves as "superseded"). A snapshot is never refused for backlog.
  function submitSnapshot(hardwareUid, call, handler, topic) {
    const slot = snapshotSlots.get(hardwareUid);
    if (slot?.retry) {
      // An older snapshot is waiting to be retried; the newer one replaces it.
      timers.clearTimeout(slot.retry.timer);
      slot.retry.resolve({ status: "superseded" });
      slot.retry = null;
      return runSnapshot(hardwareUid, call, handler, topic, 0);
    }
    if (slot) {
      slot.waiting?.resolve({ status: "superseded" });
      return new Promise((resolve) => {
        slot.waiting = { call, resolve };
      });
    }
    snapshotSlots.set(hardwareUid, { retry: null, waiting: null });
    return runSnapshot(hardwareUid, call, handler, topic, 0);
  }

  function runSnapshot(hardwareUid, call, handler, topic, attempt) {
    return snapshotWork
      .run(hardwareUid, (signal) => runRpc(call, signal))
      .then((result) => {
        const slot = snapshotSlots.get(hardwareUid);
        const next = slot?.waiting;
        if (next) {
          slot.waiting = null;
          void runSnapshot(hardwareUid, next.call, handler, topic, 0).then(next.resolve);
          return interpret(result, hardwareUid, handler, topic);
        }

        // This is still the device's newest snapshot. If it did not land,
        // keep it and retry with backoff, a bounded number of times.
        const failed = !result.accepted || result.outcome !== "ok";
        const delays = limits.snapshotRetryDelaysMs ?? [];
        if (slot && failed && attempt < delays.length) {
          const reason = result.accepted ? result.outcome : result.reason;
          logThrottled(`${hardwareUid}:snapshot-retry`, `retrying runtime snapshot from ${hardwareUid} in ${delays[attempt]}ms (${reason})`);
          return new Promise((resolve) => {
            const timer = timers.setTimeout(() => {
              if (slot.retry?.timer !== timer) return;
              slot.retry = null;
              void runSnapshot(hardwareUid, call, handler, topic, attempt + 1).then(resolve);
            }, delays[attempt]);
            slot.retry = { resolve, timer };
          });
        }

        snapshotSlots.delete(hardwareUid);
        return interpret(result, hardwareUid, handler, topic);
      });
  }

  /**
   * Handles one inbound MQTT message. Resolves once the message was handled,
   * dropped, superseded or (presence) queued for the next batch; never rejects. Resolves to { status, reason? }.
   */
  function handleMessage(topic, message) {
    try {
      const parsedTopic = typeof topic === "string" ? parseTopic(topicPrefix, topic) : null;
      if (!parsedTopic || !parsedTopic.hardwareUid) {
        return Promise.resolve({ status: "ignored", reason: "topic" });
      }

      const { hardwareUid, route } = parsedTopic;
      const handler = ROUTES[route];
      if (!handler) {
        return Promise.resolve({ status: "ignored", reason: "route" });
      }

      const byteLength = Buffer.isBuffer(message) ? message.length : Buffer.byteLength(String(message ?? ""), "utf8");
      if (byteLength > limits.maxMessageBytes) {
        return drop(hardwareUid, "oversize", `dropped oversize ${handler.label} from ${hardwareUid} (${byteLength} bytes)`);
      }

      const isSnapshot = route === "snapshot/runtime";
      if (!rateLimiter.tryRemove(`${hardwareUid}|${isSnapshot ? "snapshot" : "control"}`)) {
        return drop(hardwareUid, "rate_limited", `rate limited ${hardwareUid}; dropped ${handler.label}`);
      }

      const text = Buffer.isBuffer(message) ? message.toString("utf8") : String(message ?? "");
      const body = parseJsonObject(text);
      if (!body) {
        return drop(hardwareUid, "malformed", `ignored malformed ${handler.label} from ${hardwareUid}`);
      }

      let call;
      try {
        call = handler.build(hardwareUid, body);
      } catch {
        call = null;
      }
      if (!call) {
        return drop(hardwareUid, "invalid", `ignored invalid ${handler.label} from ${hardwareUid}`);
      }

      if (isSnapshot) {
        return submitSnapshot(hardwareUid, call, handler, topic);
      }

      if (route === "presence" && batchesPresence()) {
        return queuePresence(hardwareUid, call);
      }

      return runInbound(hardwareUid, call, handler, topic);
    } catch (error) {
      // Defensive: nothing above should throw, but a handler must never take
      // the process down.
      log(`failed to handle mqtt message on ${topic}`, errorMessage(error));
      return Promise.resolve({ status: "failed", reason: "exception" });
    }
  }

  function subscriptionTopics() {
    return [
      ackWildcard(topicPrefix),
      dayStateEventWildcard(topicPrefix),
      friendCelebrationReadyWildcard(topicPrefix),
      presenceWildcard(topicPrefix),
      runtimeSnapshotWildcard(topicPrefix),
    ];
  }

  return {
    handleDeviceCommandChange,
    handleMessage,
    publishCommandEnvelope,
    replayQueuedCommands,
    subscriptionTopics,
    stats: () => ({
      commandChanges: commandChangeWork.stats(),
      inbound: inboundWork.stats(),
      presenceWaiting: waitingPresence.size,
      rateTrackedKeys: rateLimiter.size(),
      snapshots: { ...snapshotWork.stats(), devicesWithSnapshotInFlight: snapshotSlots.size },
      unsendableCommandIds: unsendableCommandIds.size,
      unsendableFailedInCloud,
      unsendableReportsInFlight,
      failUnsendableSupported,
    }),
  };
}
