import assert from "node:assert/strict";
import test from "node:test";

process.env.SUPABASE_URL = "https://jashcyyrkludhogfeqkn.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role";
process.env.MQTT_BROKER_URL = "mqtt://127.0.0.1:1883";
process.env.MQTT_TOPIC_PREFIX = "addone-dev";

const { buildConfig } = await import("../services/realtime-gateway/src/config.mjs");

const baseEnv = {
  MQTT_BROKER_URL: "mqtt://127.0.0.1:1883",
  SUPABASE_SERVICE_ROLE_KEY: "service-role",
};

test("dev Supabase requires addone-dev MQTT prefix", () => {
  assert.equal(
    buildConfig({
      ...baseEnv,
      MQTT_TOPIC_PREFIX: "addone-dev",
      SUPABASE_URL: "https://jashcyyrkludhogfeqkn.supabase.co",
    }).supabase.target,
    "dev",
  );

  assert.throws(
    () => buildConfig({
      ...baseEnv,
      MQTT_TOPIC_PREFIX: "addone",
      SUPABASE_URL: "https://jashcyyrkludhogfeqkn.supabase.co",
    }),
    /requires MQTT_TOPIC_PREFIX=addone-dev/,
  );
});

test("prod Supabase requires addone-prod MQTT prefix", () => {
  assert.equal(
    buildConfig({
      ...baseEnv,
      MQTT_TOPIC_PREFIX: "addone-prod",
      SUPABASE_URL: "https://ndaxtojifxnvigelapon.supabase.co",
    }).supabase.target,
    "prod",
  );

  assert.throws(
    () => buildConfig({
      ...baseEnv,
      MQTT_TOPIC_PREFIX: "addone-dev",
      SUPABASE_URL: "https://ndaxtojifxnvigelapon.supabase.co",
    }),
    /requires MQTT_TOPIC_PREFIX=addone-prod/,
  );
});

test("legacy beta requires explicit gateway opt-in", () => {
  assert.throws(
    () => buildConfig({
      ...baseEnv,
      MQTT_TOPIC_PREFIX: "addone",
      SUPABASE_URL: "https://sqhzaayqacmgxseiqihs.supabase.co",
    }),
    /REALTIME_GATEWAY_ALLOW_LEGACY_BETA=1/,
  );

  assert.equal(
    buildConfig({
      ...baseEnv,
      MQTT_TOPIC_PREFIX: "addone",
      REALTIME_GATEWAY_ALLOW_LEGACY_BETA: "1",
      SUPABASE_URL: "https://sqhzaayqacmgxseiqihs.supabase.co",
    }).supabase.target,
    "legacy-beta",
  );
});

test("queue polling defaults to a low-volume realtime fallback", () => {
  const config = buildConfig({
    ...baseEnv,
    MQTT_TOPIC_PREFIX: "addone-prod",
    SUPABASE_URL: "https://ndaxtojifxnvigelapon.supabase.co",
  });

  assert.equal(config.queue.pollIntervalMs, 30000);
});

test("queue polling cannot be configured below five seconds", () => {
  const config = buildConfig({
    ...baseEnv,
    COMMAND_QUEUE_POLL_INTERVAL_MS: "500",
    MQTT_TOPIC_PREFIX: "addone-prod",
    SUPABASE_URL: "https://ndaxtojifxnvigelapon.supabase.co",
  });

  assert.equal(config.queue.pollIntervalMs, 5000);
});
