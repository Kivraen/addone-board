import { DEFAULT_GATEWAY_LIMITS, DEFAULT_REPLAY_LIMITS } from "./gateway.mjs";

const KNOWN_SUPABASE_TARGETS = {
  dev: {
    projectRef: "exampledevprojectref",
    requiredTopicPrefix: "addone-dev",
  },
  prod: {
    projectRef: "ndaxtojifxnvigelapon",
    requiredTopicPrefix: "addone-prod",
  },
  "legacy-beta": {
    projectRef: "exampleoldprojectref",
    requiredTopicPrefix: "addone",
  },
};

function requireEnv(env, name) {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  return value;
}

function optionalEnv(env, name, fallback = "") {
  return env[name]?.trim() || fallback;
}

function parseInteger(env, name, fallback) {
  const raw = optionalEnv(env, name, String(fallback));
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) ? value : fallback;
}

function boundedInteger(env, name, fallback, min, max) {
  return Math.min(Math.max(parseInteger(env, name, fallback), min), max);
}

function inferSupabaseTarget(supabaseUrl) {
  let hostname = "";
  try {
    hostname = new URL(supabaseUrl).hostname.toLowerCase();
  } catch {
    hostname = String(supabaseUrl || "").toLowerCase();
  }

  for (const [target, metadata] of Object.entries(KNOWN_SUPABASE_TARGETS)) {
    if (hostname.includes(metadata.projectRef)) {
      return target;
    }
  }

  return "unknown";
}

function flagEnabled(value) {
  return ["1", "true", "yes"].includes(String(value || "").trim().toLowerCase());
}

export function validateGatewayTarget({ env = process.env, mqttTopicPrefix, supabaseUrl }) {
  const target = inferSupabaseTarget(supabaseUrl);
  if (target === "unknown") {
    return { target };
  }

  const expectedPrefix = KNOWN_SUPABASE_TARGETS[target].requiredTopicPrefix;
  if (mqttTopicPrefix !== expectedPrefix) {
    throw new Error(
      `Realtime gateway target mismatch: Supabase project ${target} requires MQTT_TOPIC_PREFIX=${expectedPrefix}, got ${mqttTopicPrefix || "(empty)"}.`,
    );
  }

  if (target === "legacy-beta" && !flagEnabled(env.REALTIME_GATEWAY_ALLOW_LEGACY_BETA)) {
    throw new Error(
      "Realtime gateway target mismatch: legacy beta Supabase requires REALTIME_GATEWAY_ALLOW_LEGACY_BETA=1.",
    );
  }

  return { target };
}

export function buildConfig(env = process.env) {
  const supabaseUrl = requireEnv(env, "SUPABASE_URL");
  const mqttTopicPrefix = optionalEnv(env, "MQTT_TOPIC_PREFIX", "addone");
  const target = validateGatewayTarget({
    env,
    mqttTopicPrefix,
    supabaseUrl,
  }).target;

  return {
    queue: {
      pollIntervalMs: Math.max(parseInteger(env, "COMMAND_QUEUE_POLL_INTERVAL_MS", 30000), 5000),
      republishCooldownMs: Math.max(parseInteger(env, "COMMAND_QUEUE_REPUBLISH_COOLDOWN_MS", 15000), 1000),
      // Replay fairness: each pass takes at most this many queued commands per
      // device, pages devices in this page size, and stops at the pass budget.
      replay: {
        perDeviceLimit: boundedInteger(env, "COMMAND_REPLAY_PER_DEVICE", DEFAULT_REPLAY_LIMITS.perDeviceLimit, 1, 100),
        perAccountLimit: boundedInteger(env, "COMMAND_REPLAY_PER_ACCOUNT", DEFAULT_REPLAY_LIMITS.perAccountLimit, 1, 10000),
        devicePageSize: boundedInteger(env, "COMMAND_REPLAY_DEVICE_PAGE_SIZE", DEFAULT_REPLAY_LIMITS.devicePageSize, 1, 1000),
        maxCommandsPerPass: boundedInteger(env, "COMMAND_REPLAY_MAX_PER_PASS", DEFAULT_REPLAY_LIMITS.maxCommandsPerPass, 1, 10000),
        flatFallbackLimit: boundedInteger(env, "COMMAND_REPLAY_FLAT_FALLBACK_LIMIT", DEFAULT_REPLAY_LIMITS.flatFallbackLimit, 1, 100000),
        maxPagesPerPass: boundedInteger(env, "COMMAND_REPLAY_MAX_PAGES_PER_PASS", DEFAULT_REPLAY_LIMITS.maxPagesPerPass, 1, 1000),
      },
    },
    // Inbound device message limits. Defaults and reasoning: gateway.mjs and README.
    limits: {
      maxMessageBytes: boundedInteger(env, "GATEWAY_MAX_MESSAGE_BYTES", DEFAULT_GATEWAY_LIMITS.maxMessageBytes, 1024, 1024 * 1024),
      maxCommandBytes: boundedInteger(env, "GATEWAY_MAX_COMMAND_BYTES", DEFAULT_GATEWAY_LIMITS.maxCommandBytes, 1024, 1024 * 1024),
      rateBurst: boundedInteger(env, "GATEWAY_RATE_BURST", DEFAULT_GATEWAY_LIMITS.rateBurst, 1, 100000),
      rateRefillPerMinute: boundedInteger(env, "GATEWAY_RATE_REFILL_PER_MINUTE", DEFAULT_GATEWAY_LIMITS.rateRefillPerMinute, 1, 1000000),
      rateMaxTrackedDevices: boundedInteger(env, "GATEWAY_RATE_MAX_TRACKED_DEVICES", DEFAULT_GATEWAY_LIMITS.rateMaxTrackedDevices, 100, 1000000),
      maxInFlight: boundedInteger(env, "GATEWAY_MAX_IN_FLIGHT", DEFAULT_GATEWAY_LIMITS.maxInFlight, 1, 1000),
      maxQueued: boundedInteger(env, "GATEWAY_MAX_QUEUED", DEFAULT_GATEWAY_LIMITS.maxQueued, 0, 100000),
      maxPendingPerDevice: boundedInteger(env, "GATEWAY_MAX_PENDING_PER_DEVICE", DEFAULT_GATEWAY_LIMITS.maxPendingPerDevice, 1, 1000),
      maxRunningPerDevice: boundedInteger(env, "GATEWAY_MAX_RUNNING_PER_DEVICE", DEFAULT_GATEWAY_LIMITS.maxRunningPerDevice, 1, 1000),
      maxOrphaned: boundedInteger(env, "GATEWAY_MAX_ORPHANED", DEFAULT_GATEWAY_LIMITS.maxOrphaned, 0, 1000),
      handlerTimeoutMs: boundedInteger(env, "GATEWAY_HANDLER_TIMEOUT_MS", DEFAULT_GATEWAY_LIMITS.handlerTimeoutMs, 1000, 600000),
    },
    // Presence of all boards goes to Supabase in one call every this many ms.
    // The app shows a board offline 75 s after it was last seen and boards
    // report every 60 s, so keep this well under 15 s. 0 = one call per report.
    presenceBatchMs: boundedInteger(env, "GATEWAY_PRESENCE_BATCH_MS", 5000, 0, 10000),
    health: {
      // /health returns 503 when realtime or mqtt has been unhealthy this long.
      degradedAfterMs: Math.max(parseInteger(env, "HEALTH_DEGRADED_AFTER_MS", 10000), 1000),
      // Down this long: the process ends and Docker starts it again
      // ("restart: unless-stopped"). 0 = never.
      exitAfterMs: boundedInteger(env, "HEALTH_EXIT_AFTER_MS", 600000, 0, 86400000),
      // Realtime resub backoff: 1s, 2s, 4s, 8s, 16s, capped at 30s, full jitter.
      resubBaseMs: Math.max(parseInteger(env, "REALTIME_RESUB_BASE_MS", 1000), 100),
      resubMaxMs: Math.max(parseInteger(env, "REALTIME_RESUB_MAX_MS", 30000), 1000),
    },
    relay: {
      port: Math.max(parseInteger(env, "COMMAND_RELAY_PORT", 8787), 1),
    },
    mqtt: {
      brokerUrl: requireEnv(env, "MQTT_BROKER_URL"),
      password: optionalEnv(env, "MQTT_PASSWORD"),
      qos: Math.min(Math.max(parseInteger(env, "MQTT_QOS", 1), 0), 2),
      topicPrefix: mqttTopicPrefix,
      username: optionalEnv(env, "MQTT_USERNAME"),
    },
    supabase: {
      // Either kind of key: the old service_role one or sb_secret_... (Docs/ops/api-keys.md).
      serviceRoleKey: requireEnv(env, "SUPABASE_SERVICE_ROLE_KEY"),
      target,
      url: supabaseUrl,
    },
  };
}

export const config = buildConfig();
