// Process wiring only: create the clients, hand them to the gateway module,
// keep the Supabase realtime channel alive, and serve /health. Message
// handling, limits, replay and publishing live in gateway.mjs.

import "dotenv/config";

import http from "node:http";
import mqtt from "mqtt";
import WebSocket from "ws";

import { config } from "./config.mjs";
import { createGateway } from "./gateway.mjs";
import { createHealthRequestHandler, shouldRestart, statusSince } from "./health.mjs";
import { captureGatewayException, initSentry } from "./sentry.mjs";
import { createGatewayAdminPort, createSupabaseAdmin } from "./supabase-admin.mjs";

initSentry();

if (typeof globalThis.WebSocket === "undefined") {
  globalThis.WebSocket = WebSocket;
}

function log(message, details) {
  if (details === undefined) {
    console.log(`[gateway] ${message}`);
    return;
  }

  console.log(`[gateway] ${message}`, details);
}

const supabase = createSupabaseAdmin(config.supabase);

const mqttClient = mqtt.connect(config.mqtt.brokerUrl, {
  clientId: `addone-gateway-${Math.random().toString(16).slice(2, 10)}`,
  password: config.mqtt.password || undefined,
  username: config.mqtt.username || undefined,
});

const adminPort = createGatewayAdminPort(supabase, { captureException: captureGatewayException, log });

const gateway = createGateway({
  admin: adminPort,
  captureException: captureGatewayException,
  config: {
    limits: config.limits,
    presenceBatchMs: config.presenceBatchMs,
    qos: config.mqtt.qos,
    replay: config.queue.replay,
    republishCooldownMs: config.queue.republishCooldownMs,
    topicPrefix: config.mqtt.topicPrefix,
  },
  log,
  mqtt: mqttClient,
});

// MQTT connection state for /health.
let mqttDisconnectedSince = Date.now();

// Realtime channel state — observed by /health and the resub watchdog.
let realtimeStatus = "INITIALIZING";
let realtimeStatusSince = Date.now();
let realtimeChannel = null;
let realtimeResubAttempt = 0;
let realtimeResubTimer = null;
// Set true while we are intentionally tearing down the channel during a
// recreate so the synthetic CLOSED that supabase fires from removeChannel()
// doesn't re-arm the resub timer (otherwise we get a self-sustaining loop:
// CLOSED -> recreate -> removeChannel -> CLOSED -> recreate -> ...).
let intentionalChannelRemoval = false;

function replayQueuedCommands(source) {
  void gateway.replayQueuedCommands().catch((error) => {
    log("failed to replay queued commands", error.message);
    if (source) captureGatewayException(error, { source });
  });
}

function clearRealtimeResubTimer() {
  if (realtimeResubTimer) {
    clearTimeout(realtimeResubTimer);
    realtimeResubTimer = null;
  }
}

function setRealtimeStatus(status) {
  if (status === realtimeStatus) return;
  realtimeStatusSince = statusSince({ at: Date.now(), from: realtimeStatus, since: realtimeStatusSince, to: status });
  realtimeStatus = status;
  log(`supabase realtime status: ${status}`);
}

function scheduleRealtimeResub() {
  if (realtimeResubTimer) return;
  const base = config.health.resubBaseMs * 2 ** Math.min(realtimeResubAttempt, 5);
  const capped = Math.min(base, config.health.resubMaxMs);
  const jittered = Math.floor(Math.random() * capped); // full jitter
  realtimeResubAttempt += 1;
  log(`realtime resub scheduled in ${jittered}ms (attempt ${realtimeResubAttempt})`);
  realtimeResubTimer = setTimeout(() => {
    realtimeResubTimer = null;
    void recreateRealtimeChannel().catch((error) => {
      log("realtime resub failed", error.message);
      captureGatewayException(error, { source: "realtimeResub", attempt: realtimeResubAttempt });
      scheduleRealtimeResub();
    });
  }, jittered);
}

async function recreateRealtimeChannel() {
  if (realtimeChannel) {
    intentionalChannelRemoval = true;
    try {
      await supabase.removeChannel(realtimeChannel);
    } catch (error) {
      log("removeChannel failed (continuing)", error.message);
    } finally {
      intentionalChannelRemoval = false;
    }
    realtimeChannel = null;
  }
  realtimeChannel = startSupabaseSubscription();
}

function startSupabaseSubscription() {
  // Only what can be sent. Each command changes two or three more times (delivered,
  // applied, tidied away), and those changes are not asked for.
  const queued = { filter: "status=eq.queued", schema: "public", table: "device_commands" };
  const onQueued = (payload) => {
    void gateway.handleDeviceCommandChange(payload);
  };
  return supabase
    .channel("addone-realtime-gateway")
    .on("postgres_changes", { ...queued, event: "INSERT" }, onQueued)
    .on("postgres_changes", { ...queued, event: "UPDATE" }, onQueued)
    .subscribe((status) => {
      setRealtimeStatus(status);
      if (status === "SUBSCRIBED") {
        realtimeResubAttempt = 0;
        // Cancel any in-flight backoff timer — a healthy SUBSCRIBED makes
        // the pending recreate redundant and would otherwise cause the
        // self-sustaining churn loop documented in bug_017.
        clearRealtimeResubTimer();
        return;
      }
      // Suppress the synthetic CLOSED that supabase fires from our own
      // removeChannel() call — we are about to spin up the next channel
      // immediately so a backoff timer here would just stack on top.
      if (intentionalChannelRemoval && status === "CLOSED") {
        return;
      }
      // CHANNEL_ERROR / TIMED_OUT / unexpected CLOSED → trigger backoff resub
      scheduleRealtimeResub();
    });
}

function connectionState() {
  const mqttConnected = mqttClient.connected === true;
  // mqtt.js can be down a moment before it says so with an event.
  if (!mqttConnected && !mqttDisconnectedSince) mqttDisconnectedSince = Date.now();
  return {
    brokerLoginFilter: adminPort.brokerLoginFilterState(),
    mqttConnected,
    mqttDisconnectedSince,
    realtimeStatus,
    realtimeStatusSince,
  };
}

const relayServer = http.createServer(
  createHealthRequestHandler({
    degradedAfterMs: config.health.degradedAfterMs,
    getState: connectionState,
    log,
  }),
);
relayServer.on("clientError", (_error, socket) => {
  // Malformed HTTP at the parser level: answer 400 and keep serving.
  if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
});

mqttClient.on("connect", () => {
  log("mqtt connected");
  mqttDisconnectedSince = 0;
  mqttClient.subscribe(gateway.subscriptionTopics(), { qos: config.mqtt.qos }, (error) => {
    if (error) {
      log("mqtt subscribe failed", error.message);
      return;
    }

    replayQueuedCommands();
  });
});

mqttClient.on("reconnect", () => {
  log("mqtt reconnecting");
  if (!mqttDisconnectedSince) mqttDisconnectedSince = Date.now();
});

mqttClient.on("close", () => {
  if (!mqttDisconnectedSince) mqttDisconnectedSince = Date.now();
});

mqttClient.on("offline", () => {
  if (!mqttDisconnectedSince) mqttDisconnectedSince = Date.now();
});

mqttClient.on("error", (error) => {
  log("mqtt error", error.message);
  if (!mqttDisconnectedSince) mqttDisconnectedSince = Date.now();
  captureGatewayException(error, { source: "mqttClient" });
});

mqttClient.on("message", (topic, payload) => {
  void gateway.handleMessage(topic, payload);
});

realtimeChannel = startSupabaseSubscription();
relayServer.listen(config.relay.port, () => {
  log(`gateway health listening on :${config.relay.port}`);
});

const queueReplayTimer = setInterval(() => {
  replayQueuedCommands("queueReplayTimer");
}, config.queue.pollIntervalMs);

// Reconnecting is tried all the time; a new process also clears what got stuck in this one.
const restartTimer = setInterval(() => {
  if (!shouldRestart(connectionState(), Date.now(), config.health.exitAfterMs)) return;
  const { mqttConnected, realtimeStatus: status } = connectionState();
  log(`ALERT: a connection is down for too long (mqtt ${mqttConnected}, realtime ${status}); starting again`);
  process.exit(1);
}, 15000);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    log(`received ${signal}, shutting down`);
    try {
      clearInterval(queueReplayTimer);
      clearInterval(restartTimer);
      clearRealtimeResubTimer();
      mqttClient.end(true);
      relayServer.close();
      if (realtimeChannel) await supabase.removeChannel(realtimeChannel);
    } finally {
      process.exit(0);
    }
  });
}
