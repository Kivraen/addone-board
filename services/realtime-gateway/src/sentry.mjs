import * as Sentry from "@sentry/node";

let initialized = false;

export function initSentry() {
  const dsn = process.env.SENTRY_DSN?.trim();
  if (!dsn) {
    console.log("[gateway] sentry disabled (SENTRY_DSN not set)");
    return false;
  }

  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT?.trim() || process.env.NODE_ENV?.trim() || "production",
    release: process.env.SENTRY_RELEASE?.trim() || undefined,
    serverName: process.env.HOSTNAME?.trim() || undefined,
    tracesSampleRate: 0,
    sendDefaultPii: false,
  });

  Sentry.setTag("service", "realtime-gateway");
  if (process.env.MQTT_TOPIC_PREFIX) {
    Sentry.setTag("mqtt_topic_prefix", process.env.MQTT_TOPIC_PREFIX);
  }
  if (process.env.SUPABASE_URL || process.env.SUPABASE_PROD_URL) {
    Sentry.setTag("supabase_url", (process.env.SUPABASE_URL || process.env.SUPABASE_PROD_URL || "").replace(/^https?:\/\//, ""));
  }

  // Capture, flush, then exit. Default Node.js behavior on uncaughtException
  // is to print + exit 1; merely registering a listener suppresses that.
  // We MUST exit so docker compose's `restart: unless-stopped` self-heals
  // the process — otherwise the gateway lingers in a half-torn-down state
  // (MQTT/Supabase channels invalidated, timers leaked) with no alert signal.
  // Per @sentry/node v9 defaults, the built-in onUncaughtExceptionIntegration
  // also skips its own logAndExitProcess when it sees our untagged listener,
  // so we cannot rely on it to do the exit for us.
  async function captureAndExit(error) {
    try {
      Sentry.captureException(error);
      await Sentry.flush(2000);
    } catch {
      // Swallow Sentry transport errors — the priority is the exit.
    }
    process.exit(1);
  }

  process.on("uncaughtException", (error) => {
    void captureAndExit(error);
  });
  process.on("unhandledRejection", (reason) => {
    const error = reason instanceof Error ? reason : new Error(String(reason));
    void captureAndExit(error);
  });

  initialized = true;
  console.log("[gateway] sentry initialized");
  return true;
}

export function captureGatewayException(error, extra) {
  if (!initialized) return;
  if (extra) {
    Sentry.withScope((scope) => {
      for (const [key, value] of Object.entries(extra)) {
        scope.setExtra(key, value);
      }
      Sentry.captureException(error);
    });
    return;
  }
  Sentry.captureException(error);
}

export function captureGatewayMessage(message, level = "info", extra) {
  if (!initialized) return;
  if (extra) {
    Sentry.withScope((scope) => {
      for (const [key, value] of Object.entries(extra)) {
        scope.setExtra(key, value);
      }
      Sentry.captureMessage(message, level);
    });
    return;
  }
  Sentry.captureMessage(message, level);
}
