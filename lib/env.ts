const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL?.trim() ?? "";
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY?.trim() ?? "";
const deviceApBaseUrl = process.env.EXPO_PUBLIC_DEVICE_AP_BASE_URL?.trim() ?? "http://192.168.4.1";
const deviceApTimeoutMs = Number.parseInt(process.env.EXPO_PUBLIC_DEVICE_AP_TIMEOUT_MS?.trim() ?? "8000", 10);
const posthogApiKey = process.env.EXPO_PUBLIC_POSTHOG_API_KEY?.trim() ?? "";
const posthogHost = process.env.EXPO_PUBLIC_POSTHOG_HOST?.trim() ?? "https://us.i.posthog.com";
const sentryDsn = process.env.EXPO_PUBLIC_SENTRY_DSN?.trim() ?? "";
const observabilityDebugFlag = process.env.EXPO_PUBLIC_ENABLE_OBSERVABILITY_DEBUG?.trim() ?? "";
const demoCommunityFlag = process.env.EXPO_PUBLIC_DEMO_COMMUNITY?.trim() || "1";

function isValidUrl(value: string) {
  return /^https?:\/\//i.test(value);
}

function isTruthyFlag(value: string) {
  const normalized = value.toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

export const runtimeConfig = {
  deviceApBaseUrl: isValidUrl(deviceApBaseUrl) ? deviceApBaseUrl.replace(/\/+$/, "") : "http://192.168.4.1",
  /** Demo mode has no server to ask, so its community switch is a build flag. On by default,
   *  as on the live server: App Review sees People only through the sample data. */
  demoCommunityEnabled: isTruthyFlag(demoCommunityFlag),
  deviceApTimeoutMs: Number.isFinite(deviceApTimeoutMs) && deviceApTimeoutMs > 0 ? deviceApTimeoutMs : 8000,
  observabilityDebugEnabled: isTruthyFlag(observabilityDebugFlag),
  posthogApiKey,
  posthogHost: isValidUrl(posthogHost) ? posthogHost.replace(/\/+$/, "") : "https://us.i.posthog.com",
  sentryDsn,
  isPosthogConfigured: posthogApiKey.length > 0,
  isSentryConfigured: sentryDsn.length > 0,
  supabaseUrl,
  supabaseAnonKey,
  isSupabaseConfigured: isValidUrl(supabaseUrl) && supabaseAnonKey.length > 0,
} as const;

export type AppRuntimeMode = "cloud" | "demo";

export const appRuntimeMode: AppRuntimeMode = runtimeConfig.isSupabaseConfigured ? "cloud" : "demo";
