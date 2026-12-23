// PostgREST queries for queued device commands. Each function takes a
// supabase-js client, so this file has no imports and can be tested with a
// fake query builder.
//
// Each query asks only for commands whose device has a broker login (a
// device_mqtt_credentials row). Boards without one poll over HTTPS, so
// publishing to them is pointless and would let fake boards fill the replay
// budget. Only `device_id` is selected from the credentials table, never the
// password.
//
// The embed is unverified against the hosted projects. If the filtered query
// fails with a schema or permission error (isBrokerLoginSchemaError), the
// query reruns unfiltered and the `brokerLoginFilter` state (one per process,
// made by the admin port) switches to "fallback": the failure is reported once
// and every later call goes straight to the unfiltered query. Any other error
// (network, timeout, abort, 5xx) is thrown as before and changes nothing. A
// filtered query that returns no rows is a real "nothing to send".

const BROKER_LOGIN_EMBED = "device_mqtt_credentials!device_mqtt_credentials_device_id_fkey!inner(device_id)";

// One-to-one embeds come back as an object on current PostgREST and as an
// array on older versions; accept either.
function hasBrokerLogin(embedded) {
  if (Array.isArray(embedded)) return embedded.length > 0;
  return Boolean(embedded);
}

const SCHEMA_OR_PERMISSION_PG_CODES = new Set(["42501", "42P01", "42703"]);

// PGRST1xx (request) and PGRST2xx (schema cache: relationship, column) errors,
// and Postgres insufficient_privilege / undefined_table / undefined_column.
export function isBrokerLoginSchemaError(error) {
  const code = String(error?.code ?? "");
  return /^PGRST[12]\d\d$/.test(code) || SCHEMA_OR_PERMISSION_PG_CODES.has(code);
}

export const BROKER_LOGIN_FILTER_ERROR_LOG =
  "command queries: broker-login filter failed, using unfiltered queries for the rest of this process (boards without a broker login are not excluded)";

/**
 * Process-wide state of the broker-login filter: "ok" until the first schema
 * or permission failure, then "fallback" for good. The first failure is logged
 * and passed to captureException; later ones are not.
 */
export function createBrokerLoginFilter({ log = () => {}, captureException = () => {} } = {}) {
  let state = "ok";
  return {
    get state() {
      return state;
    },
    enabled: () => state === "ok",
    markUnavailable(error) {
      if (state === "fallback") return;
      state = "fallback";
      const message = error?.message ?? String(error);
      log(BROKER_LOGIN_FILTER_ERROR_LOG, message);
      captureException(new Error(`broker-login filter unavailable: ${message}`), {
        code: error?.code ?? null,
        source: "command-queue:broker-login-filter",
      });
    },
  };
}

// Runs `build(true)` (filtered) unless the filter is known to be unavailable,
// and `build(false)` after a schema or permission error.
async function withBrokerLoginFilter(build, brokerLoginFilter = createBrokerLoginFilter()) {
  if (brokerLoginFilter.enabled()) {
    const result = await build(true);
    if (!result.error || !isBrokerLoginSchemaError(result.error)) return { ...result, filtered: true };
    brokerLoginFilter.markUnavailable(result.error);
  }
  return { ...(await build(false)), filtered: false };
}

// The account that queued a command, when the row carries one. Absent (older
// rows, a schema without the column) means "no account": fairness then falls
// back to per-device limits, which is today's behaviour.
function requestedBy(row) {
  return typeof row?.requested_by_user_id === "string" && row.requested_by_user_id ? { requestedByUserId: row.requested_by_user_id } : {};
}

function toCommandMessage(row) {
  return {
    id: row.id,
    kind: row.kind,
    payload: row.payload ?? {},
    request_key: row.request_key,
    requested_at: row.requested_at,
    schema_version: 1,
  };
}

export const ENVELOPE_SELECT_FILTERED = `id, kind, payload, request_key, requested_at, requested_by_user_id, device_id, device:devices!device_commands_device_id_fkey!inner(hardware_uid, ${BROKER_LOGIN_EMBED})`;
export const ENVELOPE_SELECT_UNFILTERED =
  "id, kind, payload, request_key, requested_at, requested_by_user_id, device_id, device:devices!device_commands_device_id_fkey(hardware_uid)";

export async function fetchQueuedCommandEnvelope(supabase, commandId, { signal, brokerLoginFilter } = {}) {
  const { data, error, filtered } = await withBrokerLoginFilter(
    (useFilter) => {
      let query = supabase
        .from("device_commands")
        .select(useFilter ? ENVELOPE_SELECT_FILTERED : ENVELOPE_SELECT_UNFILTERED)
        .eq("id", commandId)
        .in("status", ["queued", "delivered"]);
      if (signal) query = query.abortSignal(signal);
      return query.maybeSingle();
    },
    brokerLoginFilter,
  );

  if (error) {
    throw new Error(error.message);
  }

  if (!data?.device?.hardware_uid) {
    return null;
  }

  if (filtered && !hasBrokerLogin(data.device.device_mqtt_credentials)) {
    return null;
  }

  return {
    deviceId: data.device_id,
    requestedByUserId: data.requested_by_user_id,
    hardwareUid: data.device.hardware_uid,
    message: toCommandMessage(data),
  };
}

// requested_by_user_id is read for per-account replay fairness only; it is
// never part of the published command.
export const PAGE_SELECT_FILTERED = `id, hardware_uid, device_commands!device_commands_device_id_fkey!inner(id, kind, payload, request_key, requested_at, requested_by_user_id), ${BROKER_LOGIN_EMBED}`;
export const PAGE_SELECT_UNFILTERED =
  "id, hardware_uid, device_commands!device_commands_device_id_fkey!inner(id, kind, payload, request_key, requested_at, requested_by_user_id)";

/**
 * One page of the queued-command replay, grouped by device.
 *
 * Pages over devices that have at least one queued command (ordered by device
 * id, starting after `afterDeviceId`), and returns at most `perDeviceLimit` of
 * each device's oldest queued commands. PostgREST applies a limit on an
 * embedded resource per parent row, so one device's backlog cannot push other
 * devices out of the page.
 *
 * Returns `{ devices: [{ deviceId, hardwareUid, envelopes }], lastDeviceId, scannedDevices }`.
 * `scannedDevices` counts rows returned, including devices with no hardware UID
 * (which are skipped), so the caller can tell whether it reached the end, and
 * `lastDeviceId` is the cursor for the next page.
 *
 * The filtered and unfiltered queries page the same way (devices ordered by
 * id, cursor is a device id), so a pass that falls back part way, or one pass
 * filtered and the next not, skips no device that has a broker login. The
 * filtered query just leaves out devices without one.
 */
export async function listQueuedCommandPage(
  supabase,
  { afterDeviceId = null, deviceLimit, perDeviceLimit, brokerLoginFilter } = {},
) {
  const { data, error, filtered } = await withBrokerLoginFilter(
    (useFilter) => {
      let query = supabase
        .from("devices")
        .select(useFilter ? PAGE_SELECT_FILTERED : PAGE_SELECT_UNFILTERED)
        .eq("device_commands.status", "queued");

      if (afterDeviceId) {
        query = query.gt("id", afterDeviceId);
      }

      return query
        .order("id", { ascending: true })
        .order("requested_at", { ascending: true, referencedTable: "device_commands" })
        .limit(perDeviceLimit, { referencedTable: "device_commands" })
        .limit(deviceLimit);
    },
    brokerLoginFilter,
  );

  if (error) {
    throw new Error(error.message);
  }

  const rows = data ?? [];
  const devices = [];
  for (const row of rows) {
    if (!row?.id || !row?.hardware_uid || !Array.isArray(row.device_commands) || row.device_commands.length === 0) {
      continue;
    }
    if (filtered && !hasBrokerLogin(row.device_mqtt_credentials)) {
      continue;
    }
    devices.push({
      deviceId: row.id,
      hardwareUid: row.hardware_uid,
      envelopes: row.device_commands.slice(0, perDeviceLimit).map((command) => ({
        deviceId: row.id,
        hardwareUid: row.hardware_uid,
        message: toCommandMessage(command),
        ...requestedBy(command),
      })),
    });
  }

  return {
    devices,
    lastDeviceId: rows.length > 0 ? rows[rows.length - 1]?.id ?? null : null,
    scannedDevices: rows.length,
  };
}

export const FLAT_SELECT_FILTERED = `id, kind, payload, request_key, requested_at, requested_by_user_id, device:devices!device_commands_device_id_fkey!inner(hardware_uid, ${BROKER_LOGIN_EMBED})`;
export const FLAT_SELECT_UNFILTERED =
  "id, kind, payload, request_key, requested_at, requested_by_user_id, device:devices!device_commands_device_id_fkey(hardware_uid)";

/**
 * Fallback for the replay when listQueuedCommandPage fails: the pre-R1 flat
 * query (every queued row, oldest first), now capped with a limit. Kept
 * because it is known to work against the hosted projects. The filtered form
 * applies the limit after leaving out devices without a broker login.
 */
export async function listQueuedCommandsFlat(supabase, { limit, brokerLoginFilter } = {}) {
  const { data, error, filtered } = await withBrokerLoginFilter(
    (useFilter) =>
      supabase
        .from("device_commands")
        .select(useFilter ? FLAT_SELECT_FILTERED : FLAT_SELECT_UNFILTERED)
        .eq("status", "queued")
        .order("requested_at", { ascending: true })
        .limit(limit),
    brokerLoginFilter,
  );

  if (error) {
    throw new Error(error.message);
  }

  return (data ?? [])
    .filter((row) => row?.device?.hardware_uid && (!filtered || hasBrokerLogin(row.device.device_mqtt_credentials)))
    .map((row) => ({
      hardwareUid: row.device.hardware_uid,
      message: toCommandMessage(row),
      ...requestedBy(row),
    }));
}
