import { createClient } from "npm:@supabase/supabase-js@2.121.0";

import {
  corsHeaders,
  jsonResponse,
  sha256Hex,
  textResponse,
} from "../_shared/email-utils.ts";
import { serverKey } from "../_shared/server-key.ts";

type EmailPreferencesRow = {
  all_non_service_email_enabled: boolean;
  board_progress_enabled: boolean;
  habit_coaching_enabled: boolean;
  product_news_enabled: boolean;
  updated_at: string | null;
  user_id: string;
};

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = serverKey((name) => Deno.env.get(name));
const appPreferencesUrl = Deno.env.get("ADDONE_EMAIL_PREFERENCES_URL")?.trim() ?? "";
const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: {
    autoRefreshToken: false,
    persistSession: false,
  },
});

async function loadToken(rawToken: string) {
  const tokenHash = await sha256Hex(rawToken);
  const { data, error } = await supabase
    .from("email_preference_tokens")
    .select("*")
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  if (!data) {
    return null;
  }

  const expiresAt = typeof data.expires_at === "string" ? new Date(data.expires_at).getTime() : null;
  if (expiresAt && expiresAt <= Date.now()) {
    return null;
  }

  await supabase
    .from("email_preference_tokens")
    .update({ last_used_at: new Date().toISOString() })
    .eq("id", data.id);

  return data as { id: string; user_id: string };
}

async function getPreferences(userId: string): Promise<EmailPreferencesRow> {
  const { data, error } = await supabase
    .from("email_preferences")
    .select("*")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  if (data) {
    return data as EmailPreferencesRow;
  }

  const inserted = await supabase
    .from("email_preferences")
    .insert({ source: "email_preferences_token", user_id: userId })
    .select("*")
    .single();

  if (inserted.error) {
    throw new Error(inserted.error.message);
  }

  return inserted.data as EmailPreferencesRow;
}

async function unsubscribeAll(userId: string) {
  const { error } = await supabase.rpc("suppress_email_lifecycle_for_user", {
    p_metadata: { source: "email_preferences_link" },
    p_reason: "user_unsubscribed",
    p_user_id: userId,
  });
  if (error) {
    throw new Error(error.message);
  }
}

function makeEmailPreferencesApiUrl(request: Request) {
  const origin = supabaseUrl || new URL(request.url).origin;
  const url = new URL("/functions/v1/email-preferences", origin);
  return url.toString();
}

function makePublicPreferencesUrl(request: Request, token: string) {
  if (!appPreferencesUrl.startsWith("https://") && !appPreferencesUrl.startsWith("http://")) {
    return null;
  }

  const url = new URL(appPreferencesUrl);
  url.searchParams.set("token", token);
  url.searchParams.set("api", makeEmailPreferencesApiUrl(request));
  return url.toString();
}

function preferenceManagementGuidance() {
  const appUrlLine = appPreferencesUrl.startsWith("https://") || appPreferencesUrl.startsWith("http://")
    ? `\n\n${appPreferencesUrl}`
    : "";

  return `Open AddOne and go to Settings > Emails to manage optional AddOne emails. In app version 2.3.0 and older it is Profile > Email preferences.${appUrlLine}\n`;
}

function serializePreferences(row: EmailPreferencesRow) {
  return {
    allNonServiceEmailEnabled: row.all_non_service_email_enabled,
    all_non_service_email_enabled: row.all_non_service_email_enabled,
    boardProgressEnabled: row.board_progress_enabled,
    board_progress_enabled: row.board_progress_enabled,
    habitCoachingEnabled: row.habit_coaching_enabled,
    habit_coaching_enabled: row.habit_coaching_enabled,
    productNewsEnabled: row.product_news_enabled,
    product_news_enabled: row.product_news_enabled,
    updatedAt: row.updated_at,
    updated_at: row.updated_at,
  };
}

function wantsJson(request: Request, url: URL) {
  return url.searchParams.get("format") === "json" || (request.headers.get("accept") ?? "").includes("application/json");
}

function readBoolean(value: unknown, fallback = false) {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["1", "true", "yes", "on"].includes(normalized)) {
      return true;
    }
    if (["0", "false", "no", "off"].includes(normalized)) {
      return false;
    }
  }
  return fallback;
}

function readBodyBoolean(body: Record<string, unknown>, snakeKey: string, camelKey: string, fallback = false) {
  if (snakeKey in body) {
    return readBoolean(body[snakeKey], fallback);
  }
  if (camelKey in body) {
    return readBoolean(body[camelKey], fallback);
  }
  return fallback;
}

async function readNextPreferences(request: Request) {
  const contentType = request.headers.get("content-type") ?? "";

  if (contentType.includes("application/json")) {
    const body = await request.json() as Record<string, unknown>;
    const allEnabled = readBodyBoolean(body, "all_non_service_email_enabled", "allNonServiceEmailEnabled");
    return {
      all_non_service_email_enabled: allEnabled,
      board_progress_enabled: allEnabled && readBodyBoolean(body, "board_progress_enabled", "boardProgressEnabled"),
      habit_coaching_enabled: allEnabled && readBodyBoolean(body, "habit_coaching_enabled", "habitCoachingEnabled"),
      product_news_enabled: allEnabled && readBodyBoolean(body, "product_news_enabled", "productNewsEnabled"),
      source: "email_preferences_link",
      updated_at: new Date().toISOString(),
    };
  }

  const formData = await request.formData();
  const allEnabled = formData.has("all_non_service_email_enabled") || readBoolean(formData.get("allNonServiceEmailEnabled"));
  return {
    all_non_service_email_enabled: allEnabled,
    board_progress_enabled: allEnabled && (formData.has("board_progress_enabled") || readBoolean(formData.get("boardProgressEnabled"))),
    habit_coaching_enabled: allEnabled && (formData.has("habit_coaching_enabled") || readBoolean(formData.get("habitCoachingEnabled"))),
    product_news_enabled: allEnabled && (formData.has("product_news_enabled") || readBoolean(formData.get("productNewsEnabled"))),
    source: "email_preferences_link",
    updated_at: new Date().toISOString(),
  };
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: "Supabase service configuration is missing." }, 500);
  }

  const url = new URL(request.url);
  const token = url.searchParams.get("token")?.trim() ?? "";
  if (!token) {
    if (wantsJson(request, url)) {
      return jsonResponse({ error: "Preference token is missing.", ok: false }, 400);
    }
    return textResponse(preferenceManagementGuidance(), 400);
  }

  try {
    const tokenRow = await loadToken(token);
    if (!tokenRow) {
      if (wantsJson(request, url)) {
        return jsonResponse({ error: "This preference link is invalid or expired.", ok: false }, 404);
      }
      return textResponse(
        `This preference link is invalid or expired.\n\n${preferenceManagementGuidance()}`,
        404,
      );
    }

    if (request.method === "GET" && url.searchParams.get("action") === "unsubscribe_all") {
      await unsubscribeAll(tokenRow.user_id);
      return textResponse(
        `You are unsubscribed from optional AddOne emails.\n\nSign-in codes and account security messages are separate service emails.\nTo manage preferences later, open AddOne > Settings > Emails (app version 2.3.0 and older: Profile > Email preferences).\n`,
      );
    }

    if (request.method === "GET") {
      const preferences = await getPreferences(tokenRow.user_id);
      if (wantsJson(request, url)) {
        return jsonResponse({
          ok: true,
          preferences: serializePreferences(preferences),
        });
      }

      const publicPreferencesUrl = makePublicPreferencesUrl(request, token);
      if (publicPreferencesUrl) {
        return Response.redirect(publicPreferencesUrl, 302);
      }

      return textResponse(preferenceManagementGuidance());
    }

    if (request.method === "POST") {
      const nextPreferences = await readNextPreferences(request);

      const { error } = await supabase
        .from("email_preferences")
        .upsert(
          {
            ...nextPreferences,
            user_id: tokenRow.user_id,
          },
          { onConflict: "user_id" },
        );

      if (error) {
        throw new Error(error.message);
      }

      if (!nextPreferences.all_non_service_email_enabled) {
        await unsubscribeAll(tokenRow.user_id);
      } else {
        await supabase
          .from("email_lifecycle_state")
          .update({
            suppressed_at: null,
            suppression_reason: null,
          })
          .eq("user_id", tokenRow.user_id)
          .eq("suppression_reason", "user_unsubscribed");
      }

      const preferences = await getPreferences(tokenRow.user_id);
      return jsonResponse({
        ok: true,
        preferences: serializePreferences(preferences),
      });
    }

    return wantsJson(request, url)
      ? jsonResponse({ error: "Method not allowed.", ok: false }, 405)
      : textResponse("Method not allowed.\n", 405);
  } catch (error) {
    if (wantsJson(request, new URL(request.url))) {
      return jsonResponse({ error: error instanceof Error ? error.message : String(error), ok: false }, 500);
    }
    return textResponse(`Could not update email preferences: ${error instanceof Error ? error.message : String(error)}\n`, 500);
  }
});
