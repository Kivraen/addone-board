import { createClient } from "npm:@supabase/supabase-js@2.121.0";

import {
  corsHeaders,
  jsonResponse,
  sha256Hex,
  textResponse,
} from "../_shared/email-utils.ts";
import { serverKey } from "../_shared/server-key.ts";

type FeedbackSurveyStage = "first_setup" | "week_11" | "week_17" | "week_21";

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = serverKey((name) => Deno.env.get(name));
const tallyWebhookSigningSecret = Deno.env.get("TALLY_WEBHOOK_SIGNING_SECRET")?.trim() ?? "";
const firstSetupFormUrl = Deno.env.get("TALLY_FIRST_SETUP_FORM_URL")?.trim() ?? "";
const week11FormUrl = Deno.env.get("TALLY_WEEK_11_FORM_URL")?.trim() ?? "";
const week17FormUrl = Deno.env.get("TALLY_WEEK_17_FORM_URL")?.trim() ?? "";
const week21FormUrl = Deno.env.get("TALLY_WEEK_21_FORM_URL")?.trim() ?? "";

const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: {
    autoRefreshToken: false,
    persistSession: false,
  },
});

function normalizeStage(value: string | null): FeedbackSurveyStage | null {
  const normalized = value?.trim().toLowerCase().replace(/-/g, "_") ?? "";
  if (normalized === "first_setup" || normalized === "week_11" || normalized === "week_17" || normalized === "week_21") {
    return normalized;
  }
  return null;
}

function stageFromUrl(url: URL) {
  const queryStage = normalizeStage(url.searchParams.get("stage") ?? url.searchParams.get("survey_stage"));
  if (queryStage) {
    return queryStage;
  }

  const pathStage = url.pathname
    .split("/")
    .filter(Boolean)
    .at(-1);
  return normalizeStage(pathStage ?? null);
}

function tallyFormUrlForStage(stage: FeedbackSurveyStage) {
  switch (stage) {
    case "first_setup":
      return firstSetupFormUrl;
    case "week_11":
      return week11FormUrl;
    case "week_17":
      return week17FormUrl;
    case "week_21":
      return week21FormUrl;
  }
}

function encodeBase64(bytes: ArrayBuffer) {
  const byteArray = new Uint8Array(bytes);
  let binary = "";
  for (const byte of byteArray) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

async function hmacSha256Base64(secret: string, payload: string) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { hash: "SHA-256", name: "HMAC" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return encodeBase64(signature);
}

function normalizeSignature(value: string | null) {
  return (value ?? "").trim().replace(/^sha256=/i, "");
}

function constantTimeEqual(left: string, right: string) {
  const leftBytes = new TextEncoder().encode(left);
  const rightBytes = new TextEncoder().encode(right);
  if (leftBytes.length !== rightBytes.length) {
    return false;
  }

  let mismatch = 0;
  for (let index = 0; index < leftBytes.length; index += 1) {
    mismatch |= leftBytes[index] ^ rightBytes[index];
  }
  return mismatch === 0;
}

async function verifyTallySignature(request: Request, rawBody: string) {
  if (!tallyWebhookSigningSecret) {
    return { error: "Tally webhook signing secret is not configured.", ok: false, status: 500 };
  }

  const receivedSignature = normalizeSignature(request.headers.get("tally-signature"));
  if (!receivedSignature) {
    return { error: "Missing Tally signature.", ok: false, status: 401 };
  }

  const candidatePayloads = [rawBody];
  try {
    candidatePayloads.push(JSON.stringify(JSON.parse(rawBody)));
  } catch {
    // The JSON parse error is handled by the webhook payload parser.
  }

  for (const payload of new Set(candidatePayloads)) {
    const expectedSignature = await hmacSha256Base64(tallyWebhookSigningSecret, payload);
    if (constantTimeEqual(receivedSignature, expectedSignature)) {
      return { ok: true };
    }
  }

  return { error: "Invalid Tally signature.", ok: false, status: 401 };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function stringifyFieldValue(value: unknown): string | null {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => stringifyFieldValue(item))
      .filter((item): item is string => Boolean(item))
      .join(", ");
  }
  if (isRecord(value)) {
    const text = value.text ?? value.label ?? value.name ?? value.value;
    return stringifyFieldValue(text);
  }
  return null;
}

function readFieldValue(field: Record<string, unknown>) {
  for (const key of ["value", "answer", "text", "rawValue"]) {
    const value = stringifyFieldValue(field[key]);
    if (value) {
      return value;
    }
  }
  return null;
}

function readFieldName(field: Record<string, unknown>) {
  for (const key of ["key", "name", "label", "title", "question"]) {
    const value = stringifyFieldValue(field[key]);
    if (value) {
      return value.trim().toLowerCase().replace(/[\s-]+/g, "_");
    }
  }
  return "";
}

function readHiddenFieldName(field: Record<string, unknown>) {
  for (const key of ["label", "name", "title", "question", "key"]) {
    const value = stringifyFieldValue(field[key]);
    if (value) {
      return value.trim().toLowerCase().replace(/[\s-]+/g, "_");
    }
  }
  return "";
}

function readHiddenFields(data: Record<string, unknown>) {
  const hiddenFields: Record<string, string> = {};
  const directHidden = data.hiddenFields ?? data.hidden_fields;
  if (isRecord(directHidden)) {
    for (const [key, value] of Object.entries(directHidden)) {
      const stringValue = stringifyFieldValue(value);
      if (stringValue) {
        hiddenFields[key.trim().toLowerCase().replace(/[\s-]+/g, "_")] = stringValue;
      }
    }
  }

  const fields = Array.isArray(data.fields) ? data.fields : [];
  for (const field of fields) {
    if (!isRecord(field)) {
      continue;
    }
    const name = readHiddenFieldName(field);
    const value = readFieldValue(field);
    if (name && value && ["feedback_token", "survey_stage", "source"].includes(name)) {
      hiddenFields[name] = value;
    }
  }

  return hiddenFields;
}

function normalizeAnswers(data: Record<string, unknown>) {
  const fields = Array.isArray(data.fields) ? data.fields : [];
  return fields
    .filter(isRecord)
    .map((field) => ({
      key: stringifyFieldValue(field.key),
      label: stringifyFieldValue(field.label ?? field.title ?? field.question),
      type: stringifyFieldValue(field.type),
      value: field.value ?? field.answer ?? field.text ?? null,
    }));
}

function inferFollowUpOptIn(answers: Array<Record<string, unknown>>) {
  for (const answer of answers) {
    const label = stringifyFieldValue(answer.label)?.toLowerCase() ?? "";
    if (!label.includes("follow")) {
      continue;
    }

    const value = stringifyFieldValue(answer.value)?.toLowerCase() ?? "";
    if (["yes", "true", "y", "1", "ok", "sure"].some((token) => value.includes(token))) {
      return true;
    }
    if (["no", "false", "n", "0"].some((token) => value.includes(token))) {
      return false;
    }
  }
  return null;
}

async function redirectToTally(request: Request) {
  const url = new URL(request.url);
  const token = url.searchParams.get("t")?.trim() ?? "";
  const stage = stageFromUrl(url);

  if (!token || !stage) {
    return textResponse("This feedback link is invalid or expired.", 400);
  }

  const tokenHash = await sha256Hex(token);
  const { data, error } = await supabase
    .from("feedback_survey_tokens")
    .select("expires_at, id, source, survey_stage")
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (error) {
    return jsonResponse({ error: error.message }, 500);
  }
  if (!data || data.survey_stage !== stage) {
    return textResponse("This feedback link is invalid or expired.", 404);
  }
  const expiresAt = typeof data.expires_at === "string" ? new Date(data.expires_at).getTime() : null;
  if (expiresAt && expiresAt <= Date.now()) {
    return textResponse("This feedback link is invalid or expired.", 404);
  }

  const formUrl = tallyFormUrlForStage(stage);
  if (!formUrl.startsWith("https://")) {
    return textResponse("This feedback form is not configured yet.", 503);
  }

  await supabase
    .from("feedback_survey_tokens")
    .update({ last_used_at: new Date().toISOString() })
    .eq("id", data.id);

  const redirectUrl = new URL(formUrl);
  redirectUrl.searchParams.set("feedback_token", token);
  redirectUrl.searchParams.set("survey_stage", stage);
  redirectUrl.searchParams.set("source", typeof data.source === "string" ? data.source : "email_lifecycle");

  return new Response(null, {
    headers: {
      Location: redirectUrl.toString(),
    },
    status: 302,
  });
}

async function storeTallyResponse(request: Request) {
  const rawBody = await request.text();
  const verification = await verifyTallySignature(request, rawBody);
  if (!verification.ok) {
    return jsonResponse({ error: verification.error }, verification.status);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ error: "Invalid JSON." }, 400);
  }

  if (!isRecord(payload)) {
    return jsonResponse({ error: "Invalid payload." }, 400);
  }

  const data = isRecord(payload.data) ? payload.data : payload;
  const hiddenFields = readHiddenFields(data);
  const token = hiddenFields.feedback_token?.trim() ?? "";
  if (!token) {
    return jsonResponse({ stored: false, reason: "missing_feedback_token" });
  }

  const tokenHash = await sha256Hex(token);
  const tokenLookup = await supabase
    .from("feedback_survey_tokens")
    .select("expires_at, id, email_outbox_id, source, survey_stage, user_id")
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (tokenLookup.error) {
    return jsonResponse({ error: tokenLookup.error.message }, 500);
  }
  if (!tokenLookup.data) {
    return jsonResponse({ stored: false, reason: "unknown_feedback_token" });
  }
  const expiresAt = typeof tokenLookup.data.expires_at === "string" ? new Date(tokenLookup.data.expires_at).getTime() : null;
  if (expiresAt && expiresAt <= Date.now()) {
    return jsonResponse({ stored: false, reason: "expired_feedback_token" });
  }

  const answers = normalizeAnswers(data);
  const submissionId = stringifyFieldValue(data.submissionId ?? data.responseId) ?? null;
  const responseId = stringifyFieldValue(data.responseId) ?? submissionId;
  const formId = stringifyFieldValue(data.formId) ?? null;
  const submittedAt =
    stringifyFieldValue(data.createdAt ?? payload.createdAt) ?? new Date().toISOString();

  const insert = await supabase.from("feedback_survey_responses").insert({
    answers,
    email_outbox_id: tokenLookup.data.email_outbox_id,
    follow_up_opt_in: inferFollowUpOptIn(answers),
    response_payload: payload,
    source: hiddenFields.source ?? tokenLookup.data.source,
    submitted_at: submittedAt,
    survey_stage: tokenLookup.data.survey_stage,
    survey_token_id: tokenLookup.data.id,
    tally_form_id: formId,
    tally_response_id: responseId,
    tally_submission_id: submissionId,
    user_id: tokenLookup.data.user_id,
  });

  if (insert.error && insert.error.code !== "23505") {
    return jsonResponse({ error: insert.error.message }, 500);
  }

  await supabase
    .from("feedback_survey_tokens")
    .update({ last_used_at: new Date().toISOString() })
    .eq("id", tokenLookup.data.id);

  return jsonResponse({
    deduped: insert.error?.code === "23505",
    stored: true,
    survey_stage: tokenLookup.data.survey_stage,
  });
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: "Supabase service configuration is missing." }, 500);
  }

  if (request.method === "GET") {
    return redirectToTally(request);
  }

  if (request.method === "POST") {
    return storeTallyResponse(request);
  }

  return jsonResponse({ error: "Method not allowed." }, 405);
});
