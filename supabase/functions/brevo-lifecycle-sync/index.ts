import { createClient } from "npm:@supabase/supabase-js@2.121.0";

import type { PendingHide } from "../_shared/report-email.ts";
import { serverKey } from "../_shared/server-key.ts";
import { purgeVendorContacts, type VendorDeletion } from "../_shared/vendor-deletion.ts";
import {
  corsHeaders,
  jsonResponse,
  parseCsvEnv,
  parseIntegerEnv,
  sha256Hex,
} from "../_shared/email-utils.ts";
import { sendProblemReports, type ProblemReport } from "../_shared/problem-email.ts";
import { sendPendingReports, type PendingReport } from "../_shared/report-email.ts";
import { FIXED_DATES } from "../_shared/status-dates.ts";
import {
  alertMail,
  backupTime,
  checkAll,
  type Figures,
  type Memory,
  monthOf,
  newsMail,
  type ServerFigures,
  type StatusEmail,
  summaryMail,
} from "../_shared/status-email.ts";
import { checkIn, probeAll } from "../_shared/status-probes.ts";

type EmailOutboxRow = {
  attempts: number;
  brevo_template_id: number | null;
  dedupe_key: string;
  email_kind: string;
  id: string;
  payload: Record<string, unknown>;
  status: string;
  user_id: string;
};

type EmailPreferencesRow = {
  all_non_service_email_enabled: boolean;
  board_progress_enabled: boolean;
  habit_coaching_enabled: boolean;
  product_news_enabled: boolean;
};

type EmailLifecycleRow = {
  first_habit_created_at: string | null;
  founder_welcome_sent_at: string | null;
  suppressed_at: string | null;
  suppression_reason: string | null;
  user_id?: string;
};

type EmailSequenceDefinitionRow = {
  brevo_template_id: number | null;
  email_kind: string;
  owner_approved_at: string | null;
  send_enabled: boolean;
  stage_key: string;
  stream: "board_progress" | "habit_tips" | "product_news";
};

type FeedbackSurveyStage = "first_setup" | "week_11" | "week_17" | "week_21";

type RequestVerification =
  | { ok: true }
  | { error: string; ok: false; status: number };

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = serverKey((name) => Deno.env.get(name));
const brevoApiKey = Deno.env.get("BREVO_API_KEY") ?? "";
const lifecycleSyncToken = Deno.env.get("ADDONE_LIFECYCLE_SYNC_TOKEN")?.trim() ?? "";
const sendMode = (Deno.env.get("BREVO_SEND_MODE") ?? "test_only").trim().toLowerCase();
const testRecipients = new Set(parseCsvEnv(Deno.env.get("BREVO_TEST_RECIPIENTS")).map((email) => email.toLowerCase()));
const founderWelcomeTemplateId = parseIntegerEnv(Deno.env.get("BREVO_FOUNDER_WELCOME_TEMPLATE_ID"));
const fromEmail = Deno.env.get("ADDONE_EMAIL_FROM_EMAIL")?.trim() || "hello@justadd.one";
const fromName = Deno.env.get("ADDONE_EMAIL_FROM_NAME")?.trim() || "AddOne";
const postalAddress = Deno.env.get("ADDONE_EMAIL_POSTAL_ADDRESS")?.trim() ?? "";
const emailPreferencesPageUrl = Deno.env.get("ADDONE_EMAIL_PREFERENCES_URL")?.trim() ?? "";
const feedbackBaseUrl = Deno.env.get("ADDONE_FEEDBACK_BASE_URL")?.trim() ?? "";
const feedbackFirstSetupUrl = Deno.env.get("ADDONE_FEEDBACK_FIRST_SETUP_URL")?.trim() ?? "";
const feedbackWeek11Url = Deno.env.get("ADDONE_FEEDBACK_WEEK_11_URL")?.trim() ?? "";
const feedbackWeek17Url = Deno.env.get("ADDONE_FEEDBACK_WEEK_17_URL")?.trim() ?? "";
const feedbackWeek21Url = Deno.env.get("ADDONE_FEEDBACK_WEEK_21_URL")?.trim() ?? "";
const reportsEmail = Deno.env.get("ADDONE_REPORTS_EMAIL")?.trim() || "support@justadd.one";
const statusEmail = Deno.env.get("ADDONE_STATUS_EMAIL")?.trim() || "support@justadd.one";
const signInMailLimit = parseIntegerEnv(Deno.env.get("ADDONE_SIGN_IN_MAILS_PER_DAY"));
// name=https://address or name=tcp://host:port, separated by commas.
const statusProbes = parseCsvEnv(Deno.env.get("ADDONE_STATUS_PROBES"));
// Sentry's check-in address of the hourly job: https://<ingest host>/api/<project>/cron/<monitor>/<public key>/
const statusMonitorUrl = Deno.env.get("ADDONE_STATUS_MONITOR_URL")?.trim() ?? "";
const appUsersListId = parseIntegerEnv(Deno.env.get("BREVO_APP_USERS_LIST_ID"));
const boardProgressListId = parseIntegerEnv(Deno.env.get("BREVO_BOARD_PROGRESS_LIST_ID"));
const habitCoachingListId = parseIntegerEnv(Deno.env.get("BREVO_HABIT_COACHING_LIST_ID"));
const productNewsListId = parseIntegerEnv(Deno.env.get("BREVO_PRODUCT_NEWS_LIST_ID"));

const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: {
    autoRefreshToken: false,
    persistSession: false,
  },
});

function canTouchBrevo(email: string) {
  return sendMode === "production" || testRecipients.has(email.toLowerCase());
}

function verifyLifecycleSyncRequest(request: Request): RequestVerification {
  if (!lifecycleSyncToken) {
    return {
      error: "Lifecycle sync token is not configured.",
      ok: false,
      status: 500,
    };
  }

  if (request.headers.get("x-addone-lifecycle-sync-token") !== lifecycleSyncToken) {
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

function productionPostalAddressError() {
  if (sendMode === "production" && !postalAddress) {
    return "ADDONE_EMAIL_POSTAL_ADDRESS is required when BREVO_SEND_MODE=production.";
  }
  return null;
}

function tomorrowIso() {
  return new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
}

function makeFunctionUrl(request: Request, token: string, action?: "unsubscribe_all") {
  const url = new URL(makeEmailPreferencesApiUrl(request));
  url.searchParams.set("token", token);
  if (action) {
    url.searchParams.set("action", action);
  }
  return url.toString();
}

function makeEmailPreferencesApiUrl(request: Request) {
  const origin = supabaseUrl || new URL(request.url).origin;
  const url = new URL("/functions/v1/email-preferences", origin);
  return url.toString();
}

function makeFeedbackSurveyApiUrl(request: Request) {
  const origin = supabaseUrl || new URL(request.url).origin;
  const url = new URL("/functions/v1/feedback-survey", origin);
  return url.toString();
}

function makeManagePreferencesUrl(request: Request, token: string) {
  if (!emailPreferencesPageUrl.startsWith("https://") && !emailPreferencesPageUrl.startsWith("http://")) {
    return makeFunctionUrl(request, token);
  }

  const url = new URL(emailPreferencesPageUrl);
  url.searchParams.set("token", token);
  url.searchParams.set("api", makeEmailPreferencesApiUrl(request));
  return url.toString();
}

function feedbackStagePath(stage: FeedbackSurveyStage) {
  return stage.replace("_", "-");
}

function configuredFeedbackUrlForStage(stage: FeedbackSurveyStage) {
  switch (stage) {
    case "first_setup":
      return feedbackFirstSetupUrl;
    case "week_11":
      return feedbackWeek11Url;
    case "week_17":
      return feedbackWeek17Url;
    case "week_21":
      return feedbackWeek21Url;
  }
}

function appendPathSegment(url: URL, segment: string) {
  const basePath = url.pathname.endsWith("/") ? url.pathname.slice(0, -1) : url.pathname;
  url.pathname = `${basePath}/${segment}`;
}

function makeFeedbackSurveyUrl(request: Request, stage: FeedbackSurveyStage, token: string) {
  const configuredStageUrl = configuredFeedbackUrlForStage(stage);
  const hasConfiguredStageUrl = configuredStageUrl.startsWith("https://") || configuredStageUrl.startsWith("http://");
  const hasConfiguredBaseUrl = feedbackBaseUrl.startsWith("https://") || feedbackBaseUrl.startsWith("http://");
  const stagePath = feedbackStagePath(stage);
  const rawBaseUrl = hasConfiguredStageUrl
    ? configuredStageUrl
    : hasConfiguredBaseUrl
      ? feedbackBaseUrl
      : makeFeedbackSurveyApiUrl(request);

  const url = new URL(rawBaseUrl);
  if (!hasConfiguredStageUrl && hasConfiguredBaseUrl) {
    url.searchParams.set("stage", stage);
  } else if (!hasConfiguredStageUrl && !url.pathname.endsWith(`/${stagePath}`)) {
    appendPathSegment(url, stagePath);
  }
  url.searchParams.set("t", token);
  return url.toString();
}

// One request that never ends would stop every mail after it, too.
const BREVO_LIMIT_MS = 20_000;

async function brevoFetch(path: string, init: RequestInit) {
  const response = await fetch(`https://api.brevo.com/v3${path}`, {
    ...init,
    signal: AbortSignal.timeout(BREVO_LIMIT_MS),
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "api-key": brevoApiKey,
      ...(init.headers ?? {}),
    },
  });

  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }

  if (!response.ok) {
    throw new Error(`Brevo ${response.status}: ${typeof payload === "string" ? payload : JSON.stringify(payload)}`);
  }

  return payload as Record<string, unknown>;
}

async function deleteBrevoContact(email: string) {
  const response = await fetch(`https://api.brevo.com/v3/contacts/${encodeURIComponent(email)}`, {
    headers: {
      Accept: "application/json",
      "api-key": brevoApiKey,
    },
    method: "DELETE",
    signal: AbortSignal.timeout(BREVO_LIMIT_MS),
  });

  if (response.ok || response.status === 404) {
    return;
  }

  const text = await response.text();
  throw new Error(`Brevo ${response.status}: ${text}`);
}

async function createPreferenceToken(userId: string) {
  const rawToken = `${crypto.randomUUID()}.${crypto.randomUUID()}`;
  const tokenHash = await sha256Hex(rawToken);
  const { error } = await supabase.from("email_preference_tokens").insert({
    // Intentionally long-lived: these links only manage optional email settings and keep old unsubscribe links usable.
    expires_at: null,
    scope: "manage",
    token_hash: tokenHash,
    user_id: userId,
  });

  if (error) {
    throw new Error(error.message);
  }

  return rawToken;
}

async function createFeedbackSurveyToken(params: {
  emailOutboxId: string;
  metadata?: Record<string, unknown>;
  source: string;
  stage: FeedbackSurveyStage;
  userId: string;
}) {
  const rawToken = `${crypto.randomUUID()}.${crypto.randomUUID()}`;
  const tokenHash = await sha256Hex(rawToken);
  const { error } = await supabase.from("feedback_survey_tokens").insert({
    email_outbox_id: params.emailOutboxId,
    metadata: params.metadata ?? {},
    source: params.source,
    survey_stage: params.stage,
    token_hash: tokenHash,
    user_id: params.userId,
  });

  if (error) {
    throw new Error(error.message);
  }

  return rawToken;
}

function buildListIds(preferences: EmailPreferencesRow) {
  const ids = [
    appUsersListId,
    preferences.all_non_service_email_enabled && preferences.board_progress_enabled ? boardProgressListId : null,
    preferences.all_non_service_email_enabled && preferences.habit_coaching_enabled ? habitCoachingListId : null,
    preferences.all_non_service_email_enabled && preferences.product_news_enabled ? productNewsListId : null,
  ];

  return ids.filter((id): id is number => typeof id === "number");
}

function isStreamPreferenceEnabled(stream: EmailSequenceDefinitionRow["stream"], preferences: EmailPreferencesRow) {
  switch (stream) {
    case "board_progress":
      return preferences.board_progress_enabled;
    case "habit_tips":
      return preferences.habit_coaching_enabled;
    case "product_news":
      return preferences.product_news_enabled;
  }
}

function feedbackStageForEmailKind(emailKind: string): FeedbackSurveyStage | null {
  if (emailKind === "founder_welcome_first_habit_v1") {
    return "first_setup";
  }
  if (emailKind.startsWith("board_week_11_")) {
    return "week_11";
  }
  if (emailKind.startsWith("board_week_17_")) {
    return "week_17";
  }
  if (emailKind.startsWith("board_week_21_")) {
    return "week_21";
  }
  return null;
}

async function syncBrevoContact(params: {
  email: string;
  lifecycle: EmailLifecycleRow | null;
  preferences: EmailPreferencesRow;
  userId: string;
}) {
  const userHash = await sha256Hex(params.userId);
  const listIds = buildListIds(params.preferences);
  await brevoFetch("/contacts", {
    body: JSON.stringify({
      attributes: {
        ADDONE_BOARD_STAGE: params.lifecycle?.first_habit_created_at ? "first_habit_created" : "account_created",
        ADDONE_FIRST_HABIT_AT: params.lifecycle?.first_habit_created_at?.slice(0, 10) ?? null,
        ADDONE_PREF_ALL: params.preferences.all_non_service_email_enabled,
        ADDONE_PREF_BOARD: params.preferences.board_progress_enabled,
        ADDONE_PREF_COACHING: params.preferences.habit_coaching_enabled,
        ADDONE_PREF_NEWS: params.preferences.product_news_enabled,
        ADDONE_SUPPRESSION_REASON: params.lifecycle?.suppression_reason ?? null,
        ADDONE_USER_HASH: userHash,
      },
      email: params.email,
      listIds,
      updateEnabled: true,
    }),
    method: "POST",
  });

  await supabase
    .from("email_lifecycle_state")
    .update({
      brevo_contact_synced_at: new Date().toISOString(),
    })
    .eq("user_id", params.userId);
}

async function processFounderWelcome(request: Request, row: EmailOutboxRow) {
  if (!founderWelcomeTemplateId) {
    throw new Error("BREVO_FOUNDER_WELCOME_TEMPLATE_ID is not configured.");
  }

  const recipientResponse = await supabase.rpc("get_email_lifecycle_recipient_email", {
    p_user_id: row.user_id,
  });
  const email = typeof recipientResponse.data === "string" ? recipientResponse.data.trim().toLowerCase() : "";
  if (recipientResponse.error || !email) {
    throw new Error(recipientResponse.error?.message ?? "User email is unavailable.");
  }

  if (!canTouchBrevo(email)) {
    await supabase
      .from("email_outbox")
      .update({
        available_at: tomorrowIso(),
        last_error: "test_only_guard: recipient is not in BREVO_TEST_RECIPIENTS",
        status: "queued",
      })
      .eq("id", row.id);

    return { blocked: true, email, reason: "test_only_guard" };
  }

  const [preferencesResponse, lifecycleResponse, deletionResponse] = await Promise.all([
    supabase.from("email_preferences").select("*").eq("user_id", row.user_id).maybeSingle(),
    supabase.from("email_lifecycle_state").select("*").eq("user_id", row.user_id).maybeSingle(),
    supabase
      .from("account_deletion_requests")
      .select("id")
      .eq("user_id", row.user_id)
      .in("status", ["pending", "in_review"])
      .limit(1),
  ]);

  if (preferencesResponse.error) {
    throw new Error(preferencesResponse.error.message);
  }
  if (lifecycleResponse.error) {
    throw new Error(lifecycleResponse.error.message);
  }
  if (deletionResponse.error) {
    throw new Error(deletionResponse.error.message);
  }

  const preferences = (preferencesResponse.data ?? {
    all_non_service_email_enabled: false,
    board_progress_enabled: false,
    habit_coaching_enabled: false,
    product_news_enabled: false,
  }) as EmailPreferencesRow;
  const lifecycle = (lifecycleResponse.data ?? null) as EmailLifecycleRow | null;

  if (deletionResponse.data && deletionResponse.data.length > 0) {
    await supabase.rpc("suppress_email_lifecycle_for_user", {
      p_metadata: { source: "brevo_lifecycle_sync" },
      p_reason: "account_deletion_requested",
      p_user_id: row.user_id,
    });
    return { blocked: true, email, reason: "account_deletion_requested" };
  }

  if (lifecycle?.suppressed_at || !preferences.all_non_service_email_enabled || !preferences.board_progress_enabled) {
    await supabase
      .from("email_outbox")
      .update({
        last_error: lifecycle?.suppression_reason ?? "preference_disabled",
        processed_at: new Date().toISOString(),
        status: lifecycle?.suppressed_at ? "suppressed" : "skipped",
      })
      .eq("id", row.id);
    return { blocked: true, email, reason: lifecycle?.suppression_reason ?? "preference_disabled" };
  }

  await syncBrevoContact({
    email,
    lifecycle,
    preferences,
    userId: row.user_id,
  });

  const rawToken = await createPreferenceToken(row.user_id);
  const managePreferencesUrl = makeManagePreferencesUrl(request, rawToken);
  const unsubscribeUrl = makeFunctionUrl(request, rawToken, "unsubscribe_all");
  const feedbackToken = await createFeedbackSurveyToken({
    emailOutboxId: row.id,
    metadata: {
      email_kind: row.email_kind,
      payload: row.payload,
    },
    source: "founder_welcome_email",
    stage: "first_setup",
    userId: row.user_id,
  });
  const firstSetupFeedbackUrl = makeFeedbackSurveyUrl(request, "first_setup", feedbackToken);

  const brevoResponse = await brevoFetch("/smtp/email", {
    body: JSON.stringify({
      params: {
        feedback_url: firstSetupFeedbackUrl,
        first_setup_feedback_url: firstSetupFeedbackUrl,
        manage_preferences_url: managePreferencesUrl,
        postal_address: postalAddress,
        unsubscribe_url: unsubscribeUrl,
      },
      replyTo: {
        email: fromEmail,
        name: fromName,
      },
      sender: {
        email: fromEmail,
        name: fromName,
      },
      tags: ["addone_app_lifecycle", "first_habit_founder_welcome"],
      templateId: founderWelcomeTemplateId,
      to: [{ email }],
    }),
    method: "POST",
  });

  const messageId =
    typeof brevoResponse.messageId === "string"
      ? brevoResponse.messageId
      : typeof brevoResponse.message_id === "string"
        ? brevoResponse.message_id
        : null;

  await Promise.all([
    supabase
      .from("email_outbox")
      .update({
        brevo_message_id: messageId,
        brevo_template_id: founderWelcomeTemplateId,
        last_error: null,
        processed_at: new Date().toISOString(),
        recipient_email: email,
        status: "sent",
      })
      .eq("id", row.id),
    supabase
      .from("email_lifecycle_state")
      .update({
        founder_welcome_sent_at: new Date().toISOString(),
      })
      .eq("user_id", row.user_id),
  ]);

  return { blocked: false, email, messageId };
}

async function processConfiguredLifecycleEmail(request: Request, row: EmailOutboxRow) {
  const definitionResponse = await supabase
    .from("email_sequence_definitions")
    .select("email_kind, stream, stage_key, brevo_template_id, send_enabled, owner_approved_at")
    .eq("email_kind", row.email_kind)
    .maybeSingle();

  if (definitionResponse.error) {
    throw new Error(definitionResponse.error.message);
  }

  const definition = definitionResponse.data as EmailSequenceDefinitionRow | null;
  const templateId = row.brevo_template_id ?? definition?.brevo_template_id ?? null;
  if (!definition || !definition.send_enabled || !definition.owner_approved_at || !templateId) {
    await supabase
      .from("email_outbox")
      .update({
        last_error: definition ? "template_not_enabled" : "missing_email_sequence_definition",
        processed_at: new Date().toISOString(),
        status: "skipped",
      })
      .eq("id", row.id);

    return {
      blocked: true,
      reason: definition ? "template_not_enabled" : "missing_email_sequence_definition",
    };
  }

  const recipientResponse = await supabase.rpc("get_email_lifecycle_recipient_email", {
    p_user_id: row.user_id,
  });
  const email = typeof recipientResponse.data === "string" ? recipientResponse.data.trim().toLowerCase() : "";
  if (recipientResponse.error || !email) {
    throw new Error(recipientResponse.error?.message ?? "User email is unavailable.");
  }

  if (!canTouchBrevo(email)) {
    await supabase
      .from("email_outbox")
      .update({
        available_at: tomorrowIso(),
        last_error: "test_only_guard: recipient is not in BREVO_TEST_RECIPIENTS",
        status: "queued",
      })
      .eq("id", row.id);

    return { blocked: true, email, reason: "test_only_guard" };
  }

  const [preferencesResponse, lifecycleResponse, deletionResponse] = await Promise.all([
    supabase.from("email_preferences").select("*").eq("user_id", row.user_id).maybeSingle(),
    supabase.from("email_lifecycle_state").select("*").eq("user_id", row.user_id).maybeSingle(),
    supabase
      .from("account_deletion_requests")
      .select("id")
      .eq("user_id", row.user_id)
      .in("status", ["pending", "in_review"])
      .limit(1),
  ]);

  if (preferencesResponse.error) {
    throw new Error(preferencesResponse.error.message);
  }
  if (lifecycleResponse.error) {
    throw new Error(lifecycleResponse.error.message);
  }
  if (deletionResponse.error) {
    throw new Error(deletionResponse.error.message);
  }

  const preferences = (preferencesResponse.data ?? {
    all_non_service_email_enabled: false,
    board_progress_enabled: false,
    habit_coaching_enabled: false,
    product_news_enabled: false,
  }) as EmailPreferencesRow;
  const lifecycle = (lifecycleResponse.data ?? null) as EmailLifecycleRow | null;

  if (deletionResponse.data && deletionResponse.data.length > 0) {
    await supabase.rpc("suppress_email_lifecycle_for_user", {
      p_metadata: { source: "brevo_lifecycle_sync", email_kind: row.email_kind },
      p_reason: "account_deletion_requested",
      p_user_id: row.user_id,
    });
    return { blocked: true, email, reason: "account_deletion_requested" };
  }

  if (
    lifecycle?.suppressed_at ||
    !preferences.all_non_service_email_enabled ||
    !isStreamPreferenceEnabled(definition.stream, preferences)
  ) {
    await supabase
      .from("email_outbox")
      .update({
        last_error: lifecycle?.suppression_reason ?? "preference_disabled",
        processed_at: new Date().toISOString(),
        status: lifecycle?.suppressed_at ? "suppressed" : "skipped",
      })
      .eq("id", row.id);
    return { blocked: true, email, reason: lifecycle?.suppression_reason ?? "preference_disabled" };
  }

  await syncBrevoContact({
    email,
    lifecycle,
    preferences,
    userId: row.user_id,
  });

  const rawToken = await createPreferenceToken(row.user_id);
  const managePreferencesUrl = makeManagePreferencesUrl(request, rawToken);
  const unsubscribeUrl = makeFunctionUrl(request, rawToken, "unsubscribe_all");
  const activitySnapshot =
    row.payload && typeof row.payload.activity_snapshot === "object" && row.payload.activity_snapshot !== null
      ? row.payload.activity_snapshot
      : {};
  const feedbackStage = feedbackStageForEmailKind(row.email_kind);
  let feedbackUrl = "";

  if (feedbackStage) {
    const feedbackToken = await createFeedbackSurveyToken({
      emailOutboxId: row.id,
      metadata: {
        activity_snapshot: activitySnapshot,
        email_kind: row.email_kind,
        stage_key: definition.stage_key,
        stream: definition.stream,
      },
      source: `${feedbackStage}_board_progress_email`,
      stage: feedbackStage,
      userId: row.user_id,
    });
    feedbackUrl = makeFeedbackSurveyUrl(request, feedbackStage, feedbackToken);
  }

  const brevoResponse = await brevoFetch("/smtp/email", {
    body: JSON.stringify({
      params: {
        activity_snapshot: activitySnapshot,
        email_kind: row.email_kind,
        feedback_url: feedbackUrl,
        manage_preferences_url: managePreferencesUrl,
        postal_address: postalAddress,
        stage_key: definition.stage_key,
        stream: definition.stream,
        survey_stage: feedbackStage ?? "",
        unsubscribe_url: unsubscribeUrl,
      },
      replyTo: {
        email: fromEmail,
        name: fromName,
      },
      sender: {
        email: fromEmail,
        name: fromName,
      },
      tags: ["addone_app_lifecycle", definition.stream, row.email_kind],
      templateId,
      to: [{ email }],
    }),
    method: "POST",
  });

  const messageId =
    typeof brevoResponse.messageId === "string"
      ? brevoResponse.messageId
      : typeof brevoResponse.message_id === "string"
        ? brevoResponse.message_id
        : null;

  await supabase
    .from("email_outbox")
    .update({
      brevo_message_id: messageId,
      brevo_template_id: templateId,
      last_error: null,
      processed_at: new Date().toISOString(),
      recipient_email: email,
      status: "sent",
    })
    .eq("id", row.id);

  return { blocked: false, email, messageId };
}

async function processOutboxRow(request: Request, row: EmailOutboxRow) {
  const processing = await supabase
    .from("email_outbox")
    .update({
      attempts: row.attempts + 1,
      last_error: null,
      status: "processing",
    })
    .eq("id", row.id)
    .eq("status", "queued")
    .select("*")
    .maybeSingle();

  if (processing.error) {
    throw new Error(processing.error.message);
  }
  if (!processing.data) {
    return { skipped: true, reason: "already_claimed" };
  }

  try {
    if (row.email_kind !== "founder_welcome_first_habit_v1") {
      return await processConfiguredLifecycleEmail(request, processing.data as EmailOutboxRow);
    }

    return await processFounderWelcome(request, processing.data as EmailOutboxRow);
  } catch (error) {
    await supabase
      .from("email_outbox")
      .update({
        last_error: error instanceof Error ? error.message : String(error),
        status: "failed",
      })
      .eq("id", row.id);
    throw error;
  }
}

// A run that stopped halfway leaves its row at "processing". After this long it is taken again.
const DELETION_RETRY_MS = 60 * 60 * 1000;

function purgeDeletedContacts() {
  const queue = () => supabase.from("email_vendor_deletion_queue");
  const check = ({ error }: { error: { message: string } | null }) => {
    if (error) {
      throw new Error(error.message);
    }
  };
  const due = `status.in.(pending,failed),and(status.eq.processing,updated_at.lt.${new Date(Date.now() - DELETION_RETRY_MS).toISOString()})`;

  return purgeVendorContacts(
    {
      claim: async (row) => {
        // Whoever changes the row first has it: the change moves updated_at.
        const claimed = await queue()
          .update({ last_error: null, status: "processing" })
          .eq("id", row.id)
          .eq("updated_at", row.updated_at)
          .select("id");
        check(claimed);
        return (claimed.data ?? []).length > 0;
      },
      listDue: async () => {
        const listed = await queue()
          .select("id, email, updated_at")
          .eq("provider", "brevo")
          .or(due)
          .not("email", "is", null)
          .order("updated_at", { ascending: true })
          .limit(25);
        check(listed);
        return (listed.data ?? []) as VendorDeletion[];
      },
      markDeleted: async (id) => {
        check(await queue().update({ email: null, last_error: null, processed_at: new Date().toISOString(), status: "deleted" }).eq("id", id));
      },
      markFailed: async (id, error) => {
        check(await queue().update({ last_error: error, status: "failed" }).eq("id", id));
      },
    },
    canTouchBrevo,
    deleteBrevoContact,
  );
}

async function emailPendingReports() {
  if (!canTouchBrevo(reportsEmail)) {
    return { blocked: true, reason: "test_only_guard" };
  }

  return sendPendingReports(
    {
      begin: async () => {
        const { data, error } = await supabase.rpc("report_mails_begin");
        // Not in this database yet (20261231130000): as before, without it.
        if (error?.code === "PGRST202") {
          return true;
        }
        if (error) {
          throw new Error(error.message);
        }
        return data === true;
      },
      end: async () => {
        await supabase.rpc("report_mails_end");
      },
      listPending: async () => {
        const { data, error } = await supabase
          .from("user_reports")
          .select("id, reported_user_id, reason, created_at")
          .eq("notify_state", "pending")
          .order("created_at", { ascending: true })
          .limit(50);
        if (error) {
          throw new Error(error.message);
        }
        return (data ?? []) as PendingReport[];
      },
      listPendingHides: async () => {
        const { data, error } = await supabase
          .from("community_support_alerts")
          .select("id, user_id, details, created_at")
          .eq("kind", "auto_hide")
          .eq("notify_state", "pending")
          .order("created_at", { ascending: true })
          .limit(50);
        if (error) {
          throw new Error(error.message);
        }
        return (data ?? []) as PendingHide[];
      },
      markHidesSent: async (ids) => {
        const { error } = await supabase.from("community_support_alerts").update({ notify_state: "sent" }).in("id", ids);
        if (error) {
          throw new Error(error.message);
        }
      },
      markSent: async (ids) => {
        const { error } = await supabase.from("user_reports").update({ notify_state: "sent" }).in("id", ids);
        if (error) {
          throw new Error(error.message);
        }
      },
    },
    (email) =>
      brevoFetch("/smtp/email", {
        body: JSON.stringify({
          ...email,
          sender: { email: fromEmail, name: "AddOne" },
          tags: ["addone_report"],
          to: [{ email: reportsEmail }],
        }),
        method: "POST",
      }),
  );
}

// A mail that is still refused after this long is given up. The report itself stays saved.
const PROBLEM_REPORT_MAIL_DAYS = 7;

async function emailProblemReports() {
  if (!canTouchBrevo(reportsEmail)) {
    return { blocked: true, reason: "test_only_guard" };
  }

  return sendProblemReports(
    {
      countTry: async (id, tries) => {
        const { data, error } = await supabase
          .from("problem_reports")
          .update({ tries })
          .eq("id", id)
          .eq("tries", tries - 1)
          .eq("notify_state", "pending")
          .select("id");
        if (error) {
          throw new Error(error.message);
        }
        return (data ?? []).length > 0;
      },
      emailOf: async (userId) => {
        const { data } = await supabase.auth.admin.getUserById(userId);
        return data.user?.email ?? null;
      },
      listPending: async () => {
        const { data, error } = await supabase
          .from("problem_reports")
          .select("id, user_id, message, details, tries, created_at")
          .eq("notify_state", "pending")
          .gte("created_at", new Date(Date.now() - PROBLEM_REPORT_MAIL_DAYS * 86_400_000).toISOString())
          .order("tries", { ascending: true })
          .order("created_at", { ascending: true })
          .limit(20);
        if (error) {
          throw new Error(error.message);
        }
        return (data ?? []) as ProblemReport[];
      },
      markSent: async (id) => {
        const { error } = await supabase.from("problem_reports").update({ notify_state: "sent" }).eq("id", id);
        if (error) {
          throw new Error(error.message);
        }
      },
    },
    (email) =>
      brevoFetch("/smtp/email", {
        body: JSON.stringify({
          ...email,
          sender: { email: fromEmail, name: "AddOne" },
          tags: ["addone_problem"],
          to: [{ email: reportsEmail }],
        }),
        method: "POST",
      }),
  );
}

const NO_MEMORY: Memory = { alerts: {}, news_at: null, news_mailed_at: null, summary_month: null };

async function readStatusState() {
  const { data, error } = await supabase.from("ops_state").select("key, value").in("key", ["memory", "server", "backup"]);
  if (error) {
    throw new Error(error.message);
  }
  return new Map((data ?? []).map((row) => [row.key as string, row.value as unknown]));
}

async function writeStatusState(key: string, value: unknown) {
  const { error } = await supabase.from("ops_state").upsert({ key, updated_at: new Date().toISOString(), value });
  if (error) {
    throw new Error(error.message);
  }
}

/** Looks at everything and mails what is due. Each mail is remembered on its own, so a later failure never sends it twice. */
async function runStatus({ backupAt, figures: serverFigures }: ServerReport) {
  if (!canTouchBrevo(statusEmail)) {
    return { blocked: true, reason: "test_only_guard" };
  }
  const now = Date.now();
  // Shows that the key still works also in the months when there is nothing to mail.
  await brevoFetch("/account", { method: "GET" });
  if (serverFigures) {
    await writeStatusState("server", { ...serverFigures, at: new Date(now).toISOString() });
  }
  // Kept when a later call leaves it out: a backup that disappears must grow old, not unknown.
  if (backupAt) {
    await writeStatusState("backup", { at: backupAt });
  }

  const [state, probes] = await Promise.all([readStatusState(), probeAll(statusProbes)]);
  let memory: Memory = { ...NO_MEMORY, ...((state.get("memory") as Partial<Memory> | undefined) ?? {}) };
  const { data, error } = await supabase.rpc("ops_status", { p_since: memory.news_at });
  if (error) {
    throw new Error(error.message);
  }
  const figures = data as Figures;
  const checks = checkAll({
    backupAt: (state.get("backup") as { at?: string } | undefined)?.at ?? null,
    dates: FIXED_DATES,
    figures,
    now,
    probes,
    server: (state.get("server") as ServerFigures | undefined) ?? null,
    signInMailLimit,
  });

  const mailed: string[] = [];
  const send = async (kind: string, mail: StatusEmail | null, next: Partial<Memory>) => {
    if (mail) {
      await brevoFetch("/smtp/email", {
        body: JSON.stringify({
          ...mail,
          sender: { email: fromEmail, name: "AddOne" },
          tags: ["addone_status"],
          to: [{ email: statusEmail }],
        }),
        method: "POST",
      });
      mailed.push(kind);
    }
    memory = { ...memory, ...next };
    await writeStatusState("memory", memory);
  };

  const alert = alertMail(checks, memory, now);
  await send("alert", alert.mail, { alerts: alert.alerts });
  const news = newsMail(figures, memory, now);
  // The database's own clock: a person who joins while this runs is counted next time.
  if (news || !memory.news_at) {
    await send("news", news, { news_at: figures.at, ...(news ? { news_mailed_at: new Date(now).toISOString() } : {}) });
  }
  const summary = summaryMail(checks, figures, memory, now);
  if (summary) {
    await send("summary", summary, { summary_month: monthOf(now) });
  }
  return { mailed, open: checks.filter((check) => check.state !== "ok").map((check) => `${check.state}: ${check.id}`) };
}

type ServerReport = { backupAt: string | null; figures: Omit<ServerFigures, "at"> | null };

async function readServerReport(request: Request): Promise<ServerReport> {
  const nothing = { backupAt: null, figures: null };
  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return nothing;
    }
    const figure = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
    const certificates = Object.entries(body.certificates && typeof body.certificates === "object" ? body.certificates : {})
      .slice(0, 10)
      .map(([name, until]) => [name.slice(0, 60), String(until).slice(0, 40)]);
    return {
      backupAt: backupTime(body.backup_at, Date.now()),
      figures: {
        certificates: Object.fromEntries(certificates),
        disk_used_percent: figure(body.disk_used_percent),
        gateway_ok: typeof body.gateway_ok === "boolean" ? body.gateway_ok : undefined,
        memory_free_mb: figure(body.memory_free_mb),
      },
    };
  } catch {
    return nothing;
  }
}

async function enqueueDueLifecycleEmails(limit: number) {
  const { data, error } = await supabase.rpc("enqueue_due_lifecycle_emails", {
    p_limit: limit,
    p_now: new Date().toISOString(),
  });

  if (error) {
    throw new Error(error.message);
  }

  return data;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: "Supabase service configuration is missing." }, 500);
  }

  if (!brevoApiKey) {
    return jsonResponse({ error: "BREVO_API_KEY is not configured." }, 500);
  }

  const lifecycleSyncVerification = verifyLifecycleSyncRequest(request);
  if (!lifecycleSyncVerification.ok) {
    return jsonResponse({ error: lifecycleSyncVerification.error }, lifecycleSyncVerification.status);
  }

  const url = new URL(request.url);
  const action = url.searchParams.get("action");
  if (url.searchParams.get("action") === "purge_deleted_contacts") {
    try {
      return jsonResponse({
        mode: sendMode,
        results: await purgeDeletedContacts(),
      });
    } catch (error) {
      return jsonResponse({ error: error instanceof Error ? error.message : String(error) }, 500);
    }
  }

  // No email to any user: reports go to support, and people who deleted their
  // account are removed from Brevo. One failing does not stop the other.
  if (action === "email_reports") {
    const [reports, problems, deletions] = await Promise.allSettled([
      emailPendingReports(),
      emailProblemReports(),
      purgeDeletedContacts(),
    ]);
    const outcome = (result: PromiseSettledResult<unknown>) =>
      result.status === "fulfilled"
        ? result.value
        : { error: result.reason instanceof Error ? result.reason.message : String(result.reason) };
    const failed = [reports, problems, deletions].some((result) => result.status === "rejected");
    return jsonResponse(
      { deletion_purge: outcome(deletions), mode: sendMode, problems: outcome(problems), reports: outcome(reports) },
      failed ? 500 : 200,
    );
  }

  // The status mails. Sentry is told that the job ran, or that it failed. If it hears nothing, because the
  // server, the database or this function is down, it mails by itself.
  if (action === "status") {
    try {
      const report = await readServerReport(request);
      const { data: mayRun, error: runError } = await supabase.rpc("ops_begin_run");
      if (runError) {
        throw new Error(runError.message);
      }
      if (!mayRun) {
        return jsonResponse({ mode: sendMode, status: { skipped: "another run is not finished" } });
      }
      let result;
      try {
        result = await runStatus(report);
      } finally {
        await supabase.rpc("ops_end_run");
      }
      const monitor = await checkIn(statusMonitorUrl, "ok");
      return jsonResponse({ mode: sendMode, monitor, status: result });
    } catch (error) {
      const monitor = await checkIn(statusMonitorUrl, "error");
      return jsonResponse({ error: error instanceof Error ? error.message : String(error), monitor }, 500);
    }
  }

  const limit = Math.max(1, Math.min(Number.parseInt(url.searchParams.get("limit") ?? "10", 10), 25));
  let deletionPurgeResult: unknown = null;
  let enqueueResult: unknown = null;
  let reportsResult: unknown = null;

  if (action === "enqueue_and_send") {
    // First and on its own: no other email problem may hold back a report.
    try {
      reportsResult = await emailPendingReports();
    } catch (error) {
      reportsResult = { error: error instanceof Error ? error.message : String(error) };
    }
  }

  if (action === "enqueue_due" || action === "enqueue_and_send") {
    try {
      if (action === "enqueue_and_send") {
        // One refused address may not hold back the mails to everyone else.
        try {
          deletionPurgeResult = await purgeDeletedContacts();
        } catch (error) {
          deletionPurgeResult = { error: error instanceof Error ? error.message : String(error) };
        }
        const postalAddressError = productionPostalAddressError();
        if (postalAddressError) {
          return jsonResponse({ error: postalAddressError, mode: sendMode }, 500);
        }
      }
      enqueueResult = await enqueueDueLifecycleEmails(limit);
      if (action === "enqueue_due") {
        return jsonResponse({
          enqueue: enqueueResult,
          mode: sendMode,
        });
      }
    } catch (error) {
      return jsonResponse({ error: error instanceof Error ? error.message : String(error) }, 500);
    }
  }

  if (action !== "enqueue_and_send") {
    const postalAddressError = productionPostalAddressError();
    if (postalAddressError) {
      return jsonResponse({ error: postalAddressError, mode: sendMode }, 500);
    }
  }

  const { data, error } = await supabase
    .from("email_outbox")
    .select("*")
    .eq("status", "queued")
    .lte("available_at", new Date().toISOString())
    .order("created_at", { ascending: true })
    .limit(limit);

  if (error) {
    return jsonResponse({ error: error.message }, 500);
  }

  const results = [];
  for (const row of (data ?? []) as EmailOutboxRow[]) {
    try {
      results.push({
        id: row.id,
        result: await processOutboxRow(request, row),
      });
    } catch (rowError) {
      results.push({
        error: rowError instanceof Error ? rowError.message : String(rowError),
        id: row.id,
      });
    }
  }

  return jsonResponse({
    count: results.length,
    deletion_purge: deletionPurgeResult,
    enqueue: enqueueResult,
    mode: sendMode,
    reports: reportsResult,
    results,
  });
});
