import { createClient } from "npm:@supabase/supabase-js@2.121.0";

import {
  corsHeaders,
  jsonResponse,
  sha256Hex,
} from "../_shared/email-utils.ts";
import { serverKey } from "../_shared/server-key.ts";

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = serverKey((name) => Deno.env.get(name));
const webhookToken = Deno.env.get("BREVO_WEBHOOK_TOKEN")?.trim() ?? "";
const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: {
    autoRefreshToken: false,
    persistSession: false,
  },
});

type RequestVerification =
  | { ok: true }
  | { error: string; ok: false; status: number };

const suppressingEvents = new Set([
  "blocked",
  "hardBounce",
  "invalid",
  "spam",
  "unsubscribed",
]);

const storedEvents = new Set([
  ...suppressingEvents,
  "delivered",
  "deferred",
  "request",
  "softBounce",
]);

// Brevo names these one way where a webhook is set up and another way in what it sends.
const sentNames: Record<string, string> = {
  hard_bounce: "hardBounce",
  invalid_email: "invalid",
  soft_bounce: "softBounce",
};

function normalizeEvents(payload: unknown) {
  if (Array.isArray(payload)) {
    return payload;
  }

  if (payload && typeof payload === "object" && Array.isArray((payload as { events?: unknown[] }).events)) {
    return (payload as { events: unknown[] }).events;
  }

  return [payload];
}

function getEventType(event: Record<string, unknown>) {
  const raw = event.event ?? event.type ?? event.eventType;
  return typeof raw === "string" ? sentNames[raw] ?? raw : null;
}

function getEmail(event: Record<string, unknown>) {
  const raw = event.email ?? event.recipient ?? event.to;
  return typeof raw === "string" ? raw.trim().toLowerCase() : null;
}

function pickString(event: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    const value = event[key];
    if (typeof value === "string" && value.trim()) {
      return value;
    }
    if (typeof value === "number" || typeof value === "boolean") {
      return String(value);
    }
  }
  return null;
}

function sanitizeWebhookEvent(event: Record<string, unknown>) {
  const sanitized: Record<string, unknown> = {};
  for (const [targetKey, sourceKeys] of Object.entries({
    bounce_type: ["bounce_type", "bounceType"],
    date: ["date"],
    description: ["description", "reason", "message"],
    email: ["email", "recipient", "to"],
    event: ["event", "type", "eventType"],
    message_id: ["message-id", "messageId", "message_id"],
    subject: ["subject"],
    tag: ["tag", "tags"],
    template_id: ["template_id", "templateId"],
    ts_event: ["ts_event", "timestamp"],
  })) {
    const value = pickString(event, sourceKeys);
    if (value) {
      sanitized[targetKey] = value;
    }
  }
  return sanitized;
}

function verifyWebhook(request: Request): RequestVerification {
  if (!webhookToken) {
    return {
      error: "Webhook token is not configured.",
      ok: false,
      status: 500,
    };
  }

  const authorization = request.headers.get("authorization") ?? "";
  if (authorization !== `Bearer ${webhookToken}`) {
    return {
      error: "Unauthorized.",
      ok: false,
      status: 401,
    };
  }

  return {
    ok: true,
  };
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405);
  }

  const webhookVerification = verifyWebhook(request);
  if (!webhookVerification.ok) {
    return jsonResponse({ error: webhookVerification.error }, webhookVerification.status);
  }

  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: "Supabase service configuration is missing." }, 500);
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON." }, 400);
  }

  const results = [];
  for (const item of normalizeEvents(payload)) {
    if (!item || typeof item !== "object") {
      continue;
    }

    const event = item as Record<string, unknown>;
    const eventType = getEventType(event);
    const email = getEmail(event);

    if (!eventType || !storedEvents.has(eventType)) {
      results.push({
        email,
        eventType,
        skipped: true,
        reason: "unsupported_event",
      });
      continue;
    }

    const payloadHash = await sha256Hex(JSON.stringify(event));
    const sanitizedEvent = sanitizeWebhookEvent(event);
    let userId: string | null = null;

    if (eventType && email && suppressingEvents.has(eventType)) {
      const suppression = await supabase.rpc("suppress_email_lifecycle_by_email", {
        p_email: email,
        p_metadata: { brevo_event: sanitizedEvent },
        p_reason: `brevo_${eventType}`,
      });

      if (suppression.error) {
        results.push({
          email,
          error: suppression.error.message,
          eventType,
        });
        continue;
      }

      userId = typeof suppression.data === "string" ? suppression.data : null;
    }

    const insert = await supabase.from("brevo_webhook_events").insert({
      email,
      event_type: eventType,
      payload: sanitizedEvent,
      payload_hash: payloadHash,
      user_id: userId,
    });

    if (insert.error && insert.error.code !== "23505") {
      results.push({
        email,
        error: insert.error.message,
        eventType,
      });
      continue;
    }

    results.push({
      email,
      eventType,
      suppressed: Boolean(userId),
    });
  }

  // Only an error makes the mail provider send the message again. A second one of the same changes nothing.
  return jsonResponse({
    count: results.length,
    results,
  }, results.some((result) => "error" in result) ? 500 : 200);
});
