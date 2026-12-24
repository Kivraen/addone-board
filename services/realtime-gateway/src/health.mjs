// HTTP request handler for GET /health. No side effects at import time.

const CORS_HEADERS = {
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-origin": "*",
};

function sendJson(response, statusCode, body) {
  response.writeHead(statusCode, {
    ...CORS_HEADERS,
    "content-type": "application/json",
  });
  response.end(JSON.stringify(body));
}

// The raw request target comes straight from the client. Targets such as "//"
// or "/\\" make the WHATWG URL constructor throw, so parsing is guarded.
export function parseRequestPath(rawUrl) {
  try {
    return new URL(rawUrl || "/", "http://127.0.0.1").pathname;
  } catch {
    return null;
  }
}

/** How long each connection has been down, in ms; 0 while it works. */
export function staleness(state, at) {
  return {
    mqttStaleMs: state.mqttConnected === true ? 0 : at - state.mqttDisconnectedSince,
    realtimeStaleMs: state.realtimeStatus === "SUBSCRIBED" ? 0 : at - state.realtimeStatusSince,
  };
}

/** Failed tries go back and forth between CLOSED and CHANNEL_ERROR: one break, counted from its start. */
export function statusSince({ at, from, since, to }) {
  return (from === "SUBSCRIBED") === (to === "SUBSCRIBED") ? since : at;
}

/** True when a connection has been down so long that a fresh start is worth a try. exitAfterMs 0 = never. */
export function shouldRestart(state, at, exitAfterMs) {
  const { mqttStaleMs, realtimeStaleMs } = staleness(state, at);
  return exitAfterMs > 0 && Math.max(mqttStaleMs, realtimeStaleMs) >= exitAfterMs;
}

/**
 * getState() returns { realtimeStatus, realtimeStatusSince, mqttConnected, mqttDisconnectedSince,
 * brokerLoginFilter? }. brokerLoginFilter ("ok" | "fallback") is reported as is and
 * does not affect `ok`: in fallback the gateway still delivers, just unfiltered.
 */
export function createHealthRequestHandler({ getState, now = Date.now, degradedAfterMs, log = () => {} }) {
  function handle(request, response) {
    const pathname = parseRequestPath(request.url);
    if (pathname === null) {
      sendJson(response, 400, { error: "Bad request." });
      return;
    }

    if (request.method === "OPTIONS") {
      response.writeHead(204, CORS_HEADERS);
      response.end();
      return;
    }

    if (request.method === "GET" && pathname === "/health") {
      const state = getState();
      const realtimeOk = state.realtimeStatus === "SUBSCRIBED";
      const mqttOk = state.mqttConnected === true;
      const { mqttStaleMs, realtimeStaleMs } = staleness(state, now());
      const degraded =
        (!realtimeOk && realtimeStaleMs >= degradedAfterMs) ||
        (!mqttOk && mqttStaleMs >= degradedAfterMs);
      sendJson(response, degraded ? 503 : 200, {
        ok: !degraded,
        realtime: { status: state.realtimeStatus, staleMs: realtimeStaleMs },
        mqtt: { connected: mqttOk, staleMs: mqttStaleMs },
        ...(state.brokerLoginFilter ? { brokerLoginFilter: state.brokerLoginFilter } : {}),
      });
      return;
    }

    sendJson(response, 404, { error: "Not found." });
  }

  return function healthRequestHandler(request, response) {
    try {
      handle(request, response);
    } catch (error) {
      log("health handler failed", error instanceof Error ? error.message : String(error));
      try {
        if (!response.headersSent) {
          sendJson(response, 500, { error: "Internal error." });
        } else {
          response.end();
        }
      } catch {
        // The socket is already gone; nothing else to do.
      }
    }
  };
}
