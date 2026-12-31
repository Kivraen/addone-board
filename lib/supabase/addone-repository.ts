import {
  DEFAULT_CELEBRATION_DWELL_SECONDS,
  DEFAULT_CELEBRATION_TRANSITION,
  DEFAULT_CELEBRATION_TRANSITION_SPEED,
} from "@/lib/celebration-transitions";
import {
  AddOneDevice,
  DeviceAccountRemovalMode,
  CelebrationTransitionSpeed,
  CelebrationTransitionStyle,
  DeviceFirmwareInstallPolicy,
  DeviceFirmwareOtaState,
  DeviceFirmwareUpdateSummary,
  DeviceSettingsPatch,
  DeviceOnboardingSession,
  DeviceSharingState,
  DeviceShareRequest,
  DeviceViewer,
  EmailPreferences,
  EmailPreferencesUpdate,
  HistoryDraftUpdate,
  RestoreCandidate,
  SharedBoard,
} from "@/types/addone";
import { appHabitMoveProblem } from "@/lib/app-habit";
import { normalizeDeviceOnboardingFlowKind } from "@/lib/device-onboarding-session";
import { Database, Json, Tables, TablesInsert, TablesUpdate } from "@/lib/supabase/database.types";
import {
  ClaimedOnboardingSessionRow,
  createDeviceMappingCache,
  DeviceHistoryMetricRow,
  DeviceMappingCache,
  DeviceRow,
  mapOwnedDevices,
  mapSharedBoards,
  OwnedMembershipWithDevice as MembershipWithDevice,
  recallHistoryMetrics,
  rememberHistoryMetrics,
  RuntimeSnapshotRow,
  SharedBoardOwnerRow,
  SharedMembershipWithDevice,
} from "@/lib/supabase/device-row-mapping";
import { getSupabaseClient } from "@/lib/supabase";

type MembershipRow = Tables<"device_memberships">;
type CommandRow = Tables<"device_commands">;
type DeviceOnboardingSessionRow = Tables<"device_onboarding_sessions">;
type ProfileRow = Tables<"profiles">;
type ProfileLegalAcceptanceRow = Tables<"profile_legal_acceptances">;
type ShareCodeRow = Tables<"device_share_codes">;
type ShareRequestRow = Tables<"device_share_requests">;
type CreateDeviceOnboardingSessionRow = Database["public"]["Functions"]["create_device_onboarding_session"]["Returns"][number];
type ShareRequestListRow = Database["public"]["Functions"]["list_device_share_requests"]["Returns"][number];
type ViewerListRow = Database["public"]["Functions"]["list_device_viewers"]["Returns"][number];
type RestoreCandidateRow = Database["public"]["Functions"]["list_restorable_board_backups_for_user"]["Returns"][number];

// Last-known metrics and snapshots used by device-row-mapping. The mapping
// functions take this value and return the next one; this module only holds it.
let deviceMappingCache: DeviceMappingCache = createDeviceMappingCache();
const DEVICE_APP_RPC_TIMEOUT_MS = 15_000;
type DeviceFirmwareUpdateSummaryRow = {
  availability_reason: string | null;
  available_firmware_version: string | null;
  available_install_policy: DeviceFirmwareInstallPolicy | null;
  available_release_id: string | null;
  can_request_update: boolean | null;
  confirmed_release_id: string | null;
  current_firmware_channel: string | null;
  current_firmware_version: string;
  current_state: DeviceFirmwareOtaState | null;
  device_id: string;
  last_failure_code: string | null;
  last_failure_detail: string | null;
  last_reported_at: string | null;
  last_requested_at: string | null;
  minimum_app_version: string | null;
  minimum_confirmed_firmware_version: string | null;
  ota_completed_at: string | null;
  ota_started_at: string | null;
  reported_firmware_version: string | null;
  target_release_id: string | null;
  update_available: boolean | null;
};
type BeginFirmwareUpdateRow = {
  command_id: string | null;
  command_status: string;
  release_id: string;
  request_id: string;
  request_status: string;
  requested_at: string;
};
export interface AccountDeletionRequestResult {
  alreadyOpen: boolean;
  lastRequestedAt: string;
  requestId: string;
  requestedAt: string;
  requestedEmail: string | null;
  status: string;
}

export interface ProfileLegalAcceptanceResult {
  acceptedAt: string;
  privacyAcceptedAt: string;
  privacyVersion: string;
  source: string;
  termsAcceptedAt: string;
  termsVersion: string;
  userId: string;
}

export interface FirstHabitEmailLifecycleResult {
  emailKind: string | null;
  outboxId: string | null;
  queued: boolean;
  reason: string | null;
}

type RpcName = keyof Database["public"]["Functions"];
type RpcArgs<Name extends RpcName> = Database["public"]["Functions"][Name]["Args"];
type NullableArgs<Args> = { [Key in keyof Args]: Args[Key] | null };

// The generated types cannot mark a function argument as nullable, but these
// calls pass SQL NULL on purpose (omitting the argument would use the function's
// default instead). This keeps the argument names and value types checked
// against database.types.ts while allowing null. It returns its input.
function nullableRpcArgs<Name extends RpcName>(_name: Name, args: NullableArgs<RpcArgs<Name>>): RpcArgs<Name> {
  return args as RpcArgs<Name>;
}

function ensureSupabase() {
  const supabase = getSupabaseClient();
  if (!supabase) {
    throw new Error("Supabase is not configured.");
  }

  return supabase;
}

function assertData<T>(error: { message: string } | null, data: T, message: string) {
  if (error) {
    throw new Error(error.message);
  }

  return data;
}

function normalizeOptionalText(value?: string | null) {
  const normalized = value?.trim();
  return normalized ? normalized : null;
}

function isMissingOnboardingFinalizationMessage(message: string) {
  return /finalized_at/i.test(message) && /schema cache|column/i.test(message);
}

export function resetAddOneRepositoryLocalState() {
  deviceMappingCache = createDeviceMappingCache();
  lastOwnedRead = null;
}

function normalizeUsername(value: string) {
  return value.trim().toLowerCase();
}

function buildDisplayName(firstName: string, lastName: string) {
  return `${firstName.trim()} ${lastName.trim()}`.trim();
}

function mapEmailPreferencesRow(row: Record<string, unknown>, fallbackUserId: string): EmailPreferences {
  return {
    allNonServiceEmailEnabled: Boolean(row.all_non_service_email_enabled ?? true),
    boardProgressEnabled: Boolean(row.board_progress_enabled ?? true),
    habitCoachingEnabled: Boolean(row.habit_coaching_enabled ?? true),
    productNewsEnabled: Boolean(row.product_news_enabled ?? true),
    source: typeof row.source === "string" ? row.source : "default_on_signup",
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
    userId: typeof row.user_id === "string" ? row.user_id : fallbackUserId,
  };
}

export class UsernameConflictError extends Error {
  constructor(message = "That username is already taken.") {
    super(message);
    this.name = "UsernameConflictError";
  }
}

export class ProfileMigrationRequiredError extends Error {
  constructor(message = "The profile backend needs the latest migration before this change can be saved.") {
    super(message);
    this.name = "ProfileMigrationRequiredError";
  }
}

export function isUsernameConflictError(error: unknown): error is UsernameConflictError {
  return error instanceof UsernameConflictError;
}

export function isProfileMigrationRequiredError(error: unknown): error is ProfileMigrationRequiredError {
  return error instanceof ProfileMigrationRequiredError;
}

function isProfileMigrationMessage(message: string) {
  return (
    /schema cache/i.test(message) ||
    /could not find the '?(first_name|last_name|username)'? column/i.test(message) ||
    (/bucket/i.test(message) && /profile-avatars/i.test(message))
  );
}

function isMissingRestoreBackendMessage(message: string) {
  return /list_restorable_board_backups_for_user/i.test(message) && /schema cache|could not find the function/i.test(message);
}

function isMissingHistoryMetricsBackendMessage(message: string) {
  return /list_device_history_metrics_for_user/i.test(message) && /schema cache|could not find the function/i.test(message);
}

function isMissingSharedHistoryMetricsBackendMessage(message: string) {
  return /list_shared_board_history_metrics_for_user/i.test(message) && /schema cache|could not find the function/i.test(message);
}

function isMissingRemovalFinalizerBackendMessage(message: string) {
  return /finalize_stale_device_account_removals_for_user/i.test(message) && /schema cache|could not find the function/i.test(message);
}

function isTransientNetworkFailureMessage(message: string) {
  return /network request failed|network request timed out|timed out|failed to fetch|load failed/i.test(message);
}

class DeviceAppRpcTimeoutError extends Error {
  constructor(message = "Timed out contacting AddOne cloud. Check internet, leave the AddOne Wi-Fi if you are still on it, then try again.") {
    super(message);
    this.name = "DeviceAppRpcTimeoutError";
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function withTransientNetworkRetry<T>(operation: () => Promise<T>, options?: { attempts?: number; delayMs?: number }) {
  const attempts = options?.attempts ?? 3;
  const delayMs = options?.delayMs ?? 600;
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (!(error instanceof Error) || !isTransientNetworkFailureMessage(error.message) || attempt >= attempts) {
        throw error;
      }

      await sleep(delayMs * attempt);
    }
  }

  throw lastError instanceof Error ? lastError : new Error("The request failed.");
}

async function withDeviceAppRpcTimeout<T>(operation: PromiseLike<T>, timeoutMs = DEVICE_APP_RPC_TIMEOUT_MS) {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  try {
    return await Promise.race([
      operation,
      new Promise<T>((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(new DeviceAppRpcTimeoutError());
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
}

async function callTimedDeviceAppRpc(operation: PromiseLike<unknown>) {
  return (await withDeviceAppRpcTimeout(operation)) as {
    data: unknown;
    error: { message: string } | null;
  };
}

/** The server keeps 50 snapshots for each board, and one speaks for it (device-row-mapping): the newest few hold it. */
const NEWEST_SNAPSHOTS = 3;

async function fetchLatestRuntimeSnapshots(deviceIds: string[]) {
  // One request for each board: a limit on one request for all of them would leave out the quiet ones.
  return (await Promise.all(deviceIds.map((deviceId) => fetchBoardSnapshots(deviceId, NEWEST_SNAPSHOTS)))).flat();
}

/**
 * A board whose clock went back has its last snapshot behind older ones. The device row names the
 * last one by its revision: when that isn't among the newest few, all of the board's are read.
 */
async function withNamedSnapshots(devices: DeviceRow[], newest: RuntimeSnapshotRow[]) {
  const rows = await Promise.all(
    devices.map((device) => {
      const own = newest.filter((row) => row.device_id === device.id);
      const isNamed = own.some((row) => Number(row.revision) === Number(device.last_runtime_revision));
      return isNamed || own.length < NEWEST_SNAPSHOTS ? own : fetchBoardSnapshots(device.id);
    }),
  );
  return rows.flat();
}

async function fetchBoardSnapshots(deviceId: string, limit?: number) {
  const supabase = ensureSupabase();
  return withTransientNetworkRetry(async () => {
    const newestFirst = supabase
      .from("device_runtime_snapshots")
      .select("*")
      .eq("device_id", deviceId)
      .order("generated_at", { ascending: false })
      .order("created_at", { ascending: false });
    const { data, error } = await (limit ? newestFirst.limit(limit) : newestFirst);

    return assertData(error, (data ?? []) as RuntimeSnapshotRow[], "Failed to load device runtime snapshots.");
  });
}

function readOwnedHistoryMetrics(devices: DeviceRow[], { data, error }: { data: unknown; error: { message: string } | null }) {
  if (error && isMissingHistoryMetricsBackendMessage(error.message)) {
    return [] as DeviceHistoryMetricRow[];
  }

  if (error && isTransientNetworkFailureMessage(error.message)) {
    return recallHistoryMetrics(deviceMappingCache, "owned", devices).rows;
  }

  const rows = assertData(
    error,
    (data ?? []) as DeviceHistoryMetricRow[],
    "Failed to load device history metrics.",
  );

  deviceMappingCache = rememberHistoryMetrics(deviceMappingCache, "owned", devices, rows);

  return rows;
}

async function fetchSharedBoardHistoryMetrics(devices: DeviceRow[]) {
  const deviceIds = devices.map((device) => device.id);
  if (deviceIds.length === 0) {
    return [] as DeviceHistoryMetricRow[];
  }

  const supabase = ensureSupabase();
  const { data, error } = await supabase.rpc("list_shared_board_history_metrics_for_user", {
    p_device_ids: deviceIds,
  });

  if (error && isMissingSharedHistoryMetricsBackendMessage(error.message)) {
    return [] as DeviceHistoryMetricRow[];
  }

  if (error && isTransientNetworkFailureMessage(error.message)) {
    const cached = recallHistoryMetrics(deviceMappingCache, "shared", devices);

    // Shared boards should not render from partial truth. If we do not already have
    // a full cached metrics set for every requested board, fail closed and let the
    // query keep its prior data/loading state instead of rebuilding cards from
    // snapshot-only fallbacks.
    if (!cached.isComplete) {
      throw new Error(error.message);
    }

    return cached.rows;
  }

  const rows = assertData(
    error,
    (data ?? []) as DeviceHistoryMetricRow[],
    "Failed to load shared board history metrics.",
  );

  deviceMappingCache = rememberHistoryMetrics(deviceMappingCache, "shared", devices, rows);

  return rows;
}

function mapShareRequestRow(row: ShareRequestListRow): DeviceShareRequest {
  return {
    createdAt: row.created_at,
    id: row.id,
    requesterAvatarUrl: row.requester_avatar_url,
    requesterDisplayName: row.requester_display_name,
    requesterUserId: row.requester_user_id,
    status: row.status,
  };
}

function mapViewerRow(row: ViewerListRow): DeviceViewer {
  return {
    approvedAt: row.approved_at,
    avatarUrl: row.avatar_url,
    displayName: row.display_name,
    membershipId: row.membership_id,
    userId: row.user_id,
  };
}

function mapDeviceOnboardingSessionRow(
  row: Pick<
    DeviceOnboardingSessionRow,
    "claim_token_prefix" | "claimed_at" | "created_at" | "device_id" | "expires_at" | "hardware_profile_hint" | "id" | "last_error" | "status" | "waiting_for_device_at"
  > & {
    claim_token?: string | null;
    finalized_at?: string | null;
    flow_kind?: string | null;
  },
): DeviceOnboardingSession {
  const isExpired = row.status !== "claimed" && row.status !== "cancelled" && new Date(row.expires_at).getTime() <= Date.now();

  return {
    id: row.id,
    claimToken: row.claim_token ?? null,
    claimTokenPrefix: row.claim_token_prefix,
    claimedAt: row.claimed_at,
    createdAt: row.created_at,
    deviceId: row.device_id,
    expiresAt: row.expires_at,
    finalizedAt: row.finalized_at ?? null,
    flowKind: normalizeDeviceOnboardingFlowKind(row.flow_kind),
    hardwareProfileHint: row.hardware_profile_hint,
    isExpired,
    lastError: row.last_error,
    status: isExpired && row.status !== "expired" ? "expired" : row.status,
    waitingForDeviceAt: row.waiting_for_device_at,
  };
}

export async function fetchProfile(userId: string): Promise<ProfileRow | null> {
  const supabase = ensureSupabase();
  return withTransientNetworkRetry(async () => {
    const { data, error } = await supabase.from("profiles").select("*").eq("user_id", userId).maybeSingle();
    if (error) {
      throw new Error(error.message);
    }

    return (data as ProfileRow | null) ?? null;
  });
}

/** First and last name alone. What others see (display_name) is changed by the community's own calls. */
export async function saveProfileNames(params: { firstName: string; lastName: string; userId: string }): Promise<void> {
  const supabase = ensureSupabase();
  await withTransientNetworkRetry(async () => {
    const { error } = await supabase.from("profiles").update({ first_name: params.firstName, last_name: params.lastName }).eq("user_id", params.userId);
    if (error) throw new Error(error.message);
  });
}

/** The photo alone: a name that is saved at the same time stays. */
export async function saveProfilePhoto(params: { avatarUrl: string | null; userId: string }): Promise<void> {
  const supabase = ensureSupabase();
  await withTransientNetworkRetry(async () => {
    const { data, error } = await supabase.from("profiles").update({ avatar_url: params.avatarUrl }).eq("user_id", params.userId).select("user_id");
    if (error) throw new Error(error.message);
    if (data.length === 0) throw new Error("Your photo could not be saved. Try again.");
  });
}

/**
 * The first @username, before others see it: the server makes one up for whoever has none.
 * Never replaces one. The answer is the username the person has now.
 */
export async function saveFirstUsername(params: { userId: string; username: string }): Promise<string> {
  const supabase = ensureSupabase();
  return withTransientNetworkRetry(async () => {
    const { data, error } = await supabase
      .from("profiles")
      .update({ username: normalizeUsername(params.username) })
      .eq("user_id", params.userId)
      .is("username", null)
      .select("username");
    if (error?.code === "23505") throw new UsernameConflictError();
    if (error) throw new Error(error.message);
    // Nothing changed: there is one already, from another device or from a save whose answer got lost.
    const saved = data[0]?.username ?? (await fetchProfile(params.userId))?.username;
    if (!saved) throw new Error("Your username could not be saved. Try again.");
    return saved;
  });
}

export async function saveProfile(params: {
  /** displayName: the shown name to keep; without it, first and last name. The photo is saved on its own. */
  profile: { displayName?: string; firstName: string; lastName: string; username: string };
  userId: string;
}): Promise<ProfileRow> {
  const { profile, userId } = params;
  const supabase = ensureSupabase();
  const firstName = profile.firstName.trim();
  const lastName = profile.lastName.trim();

  const payload: TablesInsert<"profiles"> = {
    display_name: profile.displayName ?? buildDisplayName(firstName, lastName),
    first_name: firstName,
    last_name: lastName,
    updated_at: new Date().toISOString(),
    user_id: userId,
    username: normalizeUsername(profile.username),
  };

  return withTransientNetworkRetry(async () => {
    const { data, error } = await supabase.from("profiles").upsert(payload, { onConflict: "user_id" }).select("*").single();

    if (error) {
      const combinedMessage = `${error.message} ${error.details ?? ""}`;

      if (isProfileMigrationMessage(combinedMessage)) {
        throw new ProfileMigrationRequiredError();
      }

      if (error.code === "23505" && /username/i.test(combinedMessage)) {
        throw new UsernameConflictError();
      }

      throw new Error(error.message);
    }

    return data as ProfileRow;
  }).catch((error) => {
    if (error instanceof Error && isTransientNetworkFailureMessage(error.message)) {
      throw new Error("Network request failed while saving your profile. Keep the app open for a few seconds, check your internet connection, then try again.");
    }

    throw error;
  });
}

export async function recordProfileLegalAcceptance(params: {
  privacyVersion: string;
  source?: string;
  termsVersion: string;
  userId: string;
}): Promise<ProfileLegalAcceptanceResult> {
  const supabase = ensureSupabase();
  const acceptedAt = new Date().toISOString();
  const payload: TablesInsert<"profile_legal_acceptances"> = {
    privacy_accepted_at: acceptedAt,
    privacy_version: params.privacyVersion.trim(),
    source: params.source?.trim() || "sign_in",
    terms_accepted_at: acceptedAt,
    terms_version: params.termsVersion.trim(),
    updated_at: acceptedAt,
    user_id: params.userId,
  };

  return withTransientNetworkRetry(async () => {
    const { data, error } = await supabase
      .from("profile_legal_acceptances")
      .upsert(payload, { onConflict: "user_id" })
      .select("*")
      .single();

    if (error) {
      throw new Error(error.message);
    }

    const row = data as ProfileLegalAcceptanceRow;
    return {
      acceptedAt: row.updated_at,
      privacyAcceptedAt: row.privacy_accepted_at,
      privacyVersion: row.privacy_version,
      source: row.source,
      termsAcceptedAt: row.terms_accepted_at,
      termsVersion: row.terms_version,
      userId: row.user_id,
    };
  }).catch((error) => {
    if (error instanceof Error && isTransientNetworkFailureMessage(error.message)) {
      throw new Error("Network request failed while recording your legal acceptance. Confirm internet access and try again.");
    }

    throw error;
  });
}

export async function fetchProfileLegalAcceptance(params: { userId: string }): Promise<ProfileLegalAcceptanceResult | null> {
  const supabase = ensureSupabase();

  return withTransientNetworkRetry(async () => {
    const { data, error } = await supabase
      .from("profile_legal_acceptances")
      .select("*")
      .eq("user_id", params.userId)
      .maybeSingle();

    if (error) {
      throw new Error(error.message);
    }

    if (!data) {
      return null;
    }

    const row = data as ProfileLegalAcceptanceRow;
    return {
      acceptedAt: row.updated_at,
      privacyAcceptedAt: row.privacy_accepted_at,
      privacyVersion: row.privacy_version,
      source: row.source,
      termsAcceptedAt: row.terms_accepted_at,
      termsVersion: row.terms_version,
      userId: row.user_id,
    };
  }).catch((error) => {
    if (error instanceof Error && isTransientNetworkFailureMessage(error.message)) {
      throw new Error("Network request failed while checking your legal acceptance. Confirm internet access and try again.");
    }

    throw error;
  });
}

export async function fetchEmailPreferences(userId: string): Promise<EmailPreferences> {
  const supabase = ensureSupabase();

  return withTransientNetworkRetry(async () => {
    const existing = await (supabase.from as any)("email_preferences")
      .select("*")
      .eq("user_id", userId)
      .maybeSingle();

    if (existing.error) {
      throw new Error(existing.error.message);
    }

    if (existing.data) {
      return mapEmailPreferencesRow(existing.data as Record<string, unknown>, userId);
    }

    const inserted = await (supabase.from as any)("email_preferences")
      .insert({
        source: "default_on_signup",
        user_id: userId,
      })
      .select("*")
      .single();

    if (inserted.error) {
      throw new Error(inserted.error.message);
    }

    return mapEmailPreferencesRow((inserted.data ?? {}) as Record<string, unknown>, userId);
  });
}

export async function saveEmailPreferences(params: {
  preferences: EmailPreferencesUpdate;
  userId: string;
}): Promise<EmailPreferences> {
  const supabase = ensureSupabase();
  const { preferences, userId } = params;

  return withTransientNetworkRetry(async () => {
    const { data, error } = await (supabase.rpc as any)("save_email_preferences_from_app", {
      p_all_non_service_email_enabled: preferences.allNonServiceEmailEnabled,
      p_board_progress_enabled: preferences.boardProgressEnabled,
      p_habit_coaching_enabled: preferences.habitCoachingEnabled,
      p_product_news_enabled: preferences.productNewsEnabled,
    });

    if (error) {
      throw new Error(error.message);
    }

    return mapEmailPreferencesRow((data ?? {}) as Record<string, unknown>, userId);
  });
}

export async function uploadProfileAvatar(params: { mimeType?: string | null; uri: string; userId: string }) {
  const supabase = ensureSupabase();
  const response = await fetch(params.uri);

  if (!response.ok) {
    throw new Error("We couldn't read the selected photo.");
  }

  const path = `${params.userId}/avatar`;
  const contentType = params.mimeType ?? response.headers.get("Content-Type") ?? "image/jpeg";
  const file = await response.arrayBuffer();
  const { error } = await supabase.storage.from("profile-avatars").upload(path, file, {
    contentType,
    upsert: true,
  });

  if (error) {
    if (isProfileMigrationMessage(`${error.message}`)) {
      throw new ProfileMigrationRequiredError();
    }

    throw new Error(error.message);
  }

  const publicUrl = supabase.storage.from("profile-avatars").getPublicUrl(path).data.publicUrl;

  return `${publicUrl}?v=${Date.now()}`;
}

export async function removeProfileAvatar(userId: string) {
  const supabase = ensureSupabase();
  const { error } = await supabase.storage.from("profile-avatars").remove([`${userId}/avatar`]);

  if (error) {
    if (isProfileMigrationMessage(`${error.message}`)) {
      throw new ProfileMigrationRequiredError();
    }

    throw new Error(error.message);
  }
}

/** What the server sent for the signed-in person's boards, before it is worked out. */
export type OwnedBoardRows = {
  claimedSessions: ClaimedOnboardingSessionRow[];
  currentUserName: string;
  memberships: MembershipWithDevice[];
  metrics: DeviceHistoryMetricRow[];
  snapshots: RuntimeSnapshotRow[];
};

// The newest read, for keeping on this device and for asking about the same boards at once next time.
let lastOwnedRead: { rows: OwnedBoardRows; userId: string } | null = null;

export function lastOwnedBoardRows(userId: string) {
  return lastOwnedRead?.userId === userId ? lastOwnedRead.rows : null;
}

/** The boards from rows kept on this device, with today's date. Leaves the newest answers alone. */
export function boardsFromKeptRows(userId: string, rows: OwnedBoardRows) {
  const { devices } = mapOwnedDevices({ ...rows, cache: createDeviceMappingCache() });
  lastOwnedRead ??= { rows, userId };
  return devices;
}

async function fetchOwnedMemberships(userId: string) {
  const response = await ensureSupabase()
    .from("device_memberships")
    .select("device_id, reminder_enabled, reminder_time, approved_at, created_at, device:devices(*, board:boards(history_era_started_at))")
    .eq("user_id", userId)
    .eq("role", "owner")
    .eq("status", "approved");

  return assertData(
    response.error,
    (response.data ?? []) as MembershipWithDevice[],
    "Failed to load owned devices.",
  ).filter((row) => row.device);
}

async function fetchClaimedSessions(userId: string) {
  const response = await ensureSupabase()
    .from("device_onboarding_sessions")
    .select("id, device_id, claimed_at, created_at, finalized_at, flow_kind")
    .eq("user_id", userId)
    .eq("status", "claimed")
    .order("claimed_at", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false });
  if (response.error) {
    if (isMissingOnboardingFinalizationMessage(response.error.message)) {
      return [];
    }
    throw new Error(response.error.message);
  }
  return (response.data ?? []) as unknown as ClaimedOnboardingSessionRow[];
}

export async function fetchOwnedDevices(params: { userId: string }) {
  const { userId } = params;
  const supabase = ensureSupabase();
  // Without a renewed sign-in every request below would first wait for one, then ask as nobody.
  const { data: auth, error: authError } = await supabase.auth.getSession();
  if (!auth.session) {
    throw new Error(authError?.message || "Network request failed");
  }

  // Each step that waits for the one before costs a whole trip to the server. The boards are
  // nearly always the same as last time, so everything about those is asked for together.
  const expectedIds = (lastOwnedBoardRows(userId)?.memberships ?? []).map((row) => row.device_id);
  const askAbout = (deviceIds: string[]) =>
    Promise.all([
      fetchClaimedSessions(userId),
      fetchLatestRuntimeSnapshots(deviceIds),
      supabase.rpc("list_device_history_metrics_for_user"),
    ]);
  const early = expectedIds.length > 0 ? askAbout(expectedIds) : null;
  // Its failure counts only if its answer is used, below.
  early?.catch(() => undefined);

  const [currentUserProfile, firstMemberships] = await Promise.all([
    fetchProfile(userId).catch(() => null),
    fetchOwnedMemberships(userId),
  ]);
  let memberships = firstMemberships;

  // Only a board that is being removed can have a removal to finish.
  if (memberships.some((row) => row.device?.account_removal_state === "pending_device_reset")) {
    const { data: finished, error } = await supabase.rpc("finalize_stale_device_account_removals_for_user");
    if (error && !isMissingRemovalFinalizerBackendMessage(error.message)) {
      throw new Error(error.message);
    }
    if (Number(finished) > 0) {
      memberships = await fetchOwnedMemberships(userId);
    }
  }

  const devices = memberships.map((row) => row.device as DeviceRow);
  const deviceIds = devices.map((device) => device.id);

  if (deviceIds.length === 0) {
    lastOwnedRead = null;
    return [] as AddOneDevice[];
  }

  const isAsExpected = early !== null && deviceIds.every((id) => expectedIds.includes(id));
  const [claimedSessions, snapshots, metricsResponse] = await (isAsExpected ? early : askAbout(deviceIds));

  const rows: OwnedBoardRows = {
    claimedSessions,
    currentUserName: currentUserProfile?.display_name ?? "AddOne User",
    memberships,
    metrics: readOwnedHistoryMetrics(devices, metricsResponse),
    snapshots: await withNamedSnapshots(devices, snapshots),
  };

  // Snapshot choice, truth boundary, metric fallbacks, sync state and the
  // pending-onboarding flag all live in device-row-mapping.
  const mapped = mapOwnedDevices({ ...rows, cache: deviceMappingCache });
  deviceMappingCache = mapped.cache;
  lastOwnedRead = { rows, userId };
  return mapped.devices;
}

export async function fetchSharedBoards(userId: string) {
  const supabase = ensureSupabase();
  return withTransientNetworkRetry(async () => {
    const membershipsResponse = await supabase
      .from("device_memberships")
      .select("id, device_id, celebration_enabled, celebration_transition, celebration_transition_speed, celebration_dwell_seconds, device:devices(*, board:boards(history_era_started_at))")
      .eq("user_id", userId)
      .eq("role", "viewer")
      .eq("status", "approved");

    const memberships = assertData(
      membershipsResponse.error,
      (membershipsResponse.data ?? []) as SharedMembershipWithDevice[],
      "Failed to load shared boards.",
    ).filter((row) => row.device);

    const devices = memberships.map((row) => row.device as DeviceRow);
    const deviceIds = devices.map((device) => device.id);

    if (deviceIds.length === 0) {
      return [] as SharedBoard[];
    }

    const [snapshots, metrics, ownerRowsResponse] = await Promise.all([
      fetchLatestRuntimeSnapshots(deviceIds),
      fetchSharedBoardHistoryMetrics(devices),
      supabase.rpc("list_shared_board_owners", {
        p_device_ids: deviceIds,
      }),
    ]);

    const ownerRows = assertData(
      ownerRowsResponse.error,
      (ownerRowsResponse.data ?? []) as SharedBoardOwnerRow[],
      "Failed to load shared board owners.",
    );

    if (__DEV__) {
      console.info("[friends] fetchSharedBoards", {
        ownerMembershipCount: ownerRows.length,
        userId,
        viewerDeviceCount: deviceIds.length,
      });
    }

    const mapped = mapSharedBoards({
      cache: deviceMappingCache,
      memberships,
      metrics,
      owners: ownerRows,
      snapshots: await withNamedSnapshots(devices, snapshots),
    });
    deviceMappingCache = mapped.cache;
    return mapped.boards;
  });
}

export async function fetchDeviceSharing(deviceId: string): Promise<DeviceSharingState> {
  const supabase = ensureSupabase();

  if (__DEV__) {
    console.info("[friends] fetchDeviceSharing:start", { deviceId });
  }

  const { pendingRequests, shareCode, viewers } = await withTransientNetworkRetry(async () => {
    const [shareCodeResponse, requestsResponse, viewersResponse] = await Promise.all([
      supabase.from("device_share_codes").select("*").eq("device_id", deviceId).maybeSingle(),
      supabase.rpc("list_device_share_requests", { p_device_id: deviceId }),
      supabase.rpc("list_device_viewers", { p_device_id: deviceId }),
    ]);

    return {
      shareCode: assertData(
        shareCodeResponse.error,
        (shareCodeResponse.data as ShareCodeRow | null) ?? null,
        "Failed to load share code.",
      ),
      pendingRequests: assertData(
        requestsResponse.error,
        (requestsResponse.data ?? []) as ShareRequestListRow[],
        "Failed to load share requests.",
      ).map(mapShareRequestRow),
      viewers: assertData(
        viewersResponse.error,
        (viewersResponse.data ?? []) as ViewerListRow[],
        "Failed to load viewers.",
      ).map(mapViewerRow),
    };
  });

  if (__DEV__) {
    console.info("[friends] fetchDeviceSharing:done", {
      deviceId,
      hasCode: Boolean(shareCode?.code),
      pendingRequestIds: pendingRequests.map((request) => request.id),
      viewerMembershipIds: viewers.map((viewer) => viewer.membershipId),
    });
  }

  return {
    code: shareCode?.code ?? null,
    pendingRequests,
    viewers,
  };
}

export async function createDeviceOnboardingSession(params?: {
  bootstrapDayResetTime?: string | null;
  bootstrapTimezone?: string | null;
  expectedDeviceId?: string | null;
  flowKind?: "onboarding" | "recovery";
  hardwareProfileHint?: string | null;
}) {
  const supabase = ensureSupabase();
  const { data, error } = await supabase.rpc("create_device_onboarding_session", nullableRpcArgs("create_device_onboarding_session", {
    p_bootstrap_day_reset_time: params?.bootstrapDayResetTime ?? "00:00:00",
    p_bootstrap_timezone: params?.bootstrapTimezone ?? null,
    p_expected_device_id: params?.expectedDeviceId ?? null,
    p_flow_kind: params?.flowKind ?? "onboarding",
    p_hardware_profile_hint: params?.hardwareProfileHint ?? null,
  }));

  const session = assertData(
    error,
    ((data ?? []) as CreateDeviceOnboardingSessionRow[])[0] ?? null,
    "Failed to create the onboarding session.",
  );

  if (!session) {
    throw new Error("Failed to create the onboarding session.");
  }

  return mapDeviceOnboardingSessionRow({
    ...(session as CreateDeviceOnboardingSessionRow & { flow_kind?: string | null }),
    claim_token_prefix: session.claim_token.slice(0, 6).toUpperCase(),
    claimed_at: null,
    device_id: null,
    finalized_at: null,
    last_error: null,
    waiting_for_device_at: null,
  });
}

export async function fetchLatestActiveDeviceOnboardingSession(userId: string, flowKind: "onboarding" | "recovery" = "onboarding") {
  const supabase = ensureSupabase();

  // Filter to only non-expired sessions. Without this, a user who starts
  // onboarding and abandons the flow (app crash, killed Expo, Terms gate
  // interrupt, etc.) comes back to a session that still has status
  // "awaiting_ap" in the DB but expires_at in the past. The Home screen
  // then sees hasActiveOnboardingSession === true forever and renders
  // "Checking your AddOne…" with no escape path.
  const { data, error } = await supabase
    .from("device_onboarding_sessions")
    .select("*")
    .eq("flow_kind", flowKind)
    .eq("user_id", userId)
    .in("status", ["awaiting_ap", "awaiting_cloud"])
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  return data ? mapDeviceOnboardingSessionRow(data as DeviceOnboardingSessionRow) : null;
}

export async function fetchDeviceOnboardingSession(sessionId: string) {
  const supabase = ensureSupabase();
  const { data, error } = await supabase.from("device_onboarding_sessions").select("*").eq("id", sessionId).maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  return data ? mapDeviceOnboardingSessionRow(data as DeviceOnboardingSessionRow) : null;
}

export async function markDeviceOnboardingWaiting(sessionId: string) {
  const supabase = ensureSupabase();
  const { data, error } = await supabase.rpc("mark_device_onboarding_waiting", {
    p_session_id: sessionId,
  });

  return mapDeviceOnboardingSessionRow(
    assertData(error, data as DeviceOnboardingSessionRow, "Failed to mark the onboarding session as waiting for device."),
  );
}

// Carries the PostgREST code and HTTP status so lib/device-session-binding can
// tell a missing RPC (old backend) and an offline phone from a real refusal.
export class DeviceOnboardingBindError extends Error {
  code: string | null;
  status: number | null;

  constructor(message: string, code: string | null, status: number | null) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = "DeviceOnboardingBindError";
  }
}

export async function bindDeviceOnboardingSession(sessionId: string, hardwareUid: string) {
  const supabase = ensureSupabase();
  const { data, error, status } = await supabase.rpc("bind_device_onboarding_session", {
    p_hardware_uid: hardwareUid,
    p_session_id: sessionId,
  });

  if (error) {
    throw new DeviceOnboardingBindError(error.message, error.code || null, typeof status === "number" ? status : null);
  }

  return mapDeviceOnboardingSessionRow(data as DeviceOnboardingSessionRow);
}

// Used after a bind came back with an auth error: the access token can lapse
// while the phone sits on the board's hotspot with no internet.
export async function refreshSupabaseAuthSession() {
  const supabase = ensureSupabase();
  const { error } = await supabase.auth.refreshSession();
  if (error) {
    throw new Error(error.message);
  }
}

export async function cancelDeviceOnboardingSession(sessionId: string, reason?: string | null) {
  const supabase = ensureSupabase();
  const { data, error } = await supabase.rpc("cancel_device_onboarding_session", nullableRpcArgs("cancel_device_onboarding_session", {
    p_reason: reason ?? null,
    p_session_id: sessionId,
  }));

  return mapDeviceOnboardingSessionRow(
    assertData(error, data as DeviceOnboardingSessionRow, "Failed to cancel the onboarding session."),
  );
}

export async function completeDeviceOnboardingSession(sessionId: string) {
  const supabase = ensureSupabase();
  const { data, error } = await supabase.rpc("complete_device_onboarding_session", {
    p_session_id: sessionId,
  });

  return mapDeviceOnboardingSessionRow(
    assertData(error, data as DeviceOnboardingSessionRow, "Failed to finalize the onboarding session."),
  );
}

export async function redeemDeviceOnboardingClaimForTesting(params: {
  claimToken: string;
  firmwareVersion?: string;
  hardwareProfile?: string;
  hardwareUid: string;
  name?: string;
  resetEpoch?: number;
}) {
  const supabase = ensureSupabase();
  let { data, error } = await supabase.rpc("redeem_device_onboarding_claim", {
    p_claim_token: params.claimToken,
    p_device_auth_token: undefined,
    p_firmware_version: params.firmwareVersion,
    p_hardware_profile: params.hardwareProfile,
    p_hardware_uid: params.hardwareUid,
    p_name: params.name,
    p_reset_epoch: params.resetEpoch ?? 0,
  });

  if (error?.message?.includes("p_reset_epoch") && error.message.includes("schema cache")) {
    ({ data, error } = await supabase.rpc("redeem_device_onboarding_claim", {
      p_claim_token: params.claimToken,
      p_device_auth_token: undefined,
      p_firmware_version: params.firmwareVersion,
      p_hardware_profile: params.hardwareProfile,
      p_hardware_uid: params.hardwareUid,
      p_name: params.name,
    }));
  }

  return mapDeviceOnboardingSessionRow(
    assertData(error, data as DeviceOnboardingSessionRow, "Failed to redeem the onboarding claim."),
  );
}

export async function setDayStateFromApp(params: {
  baseRevision: number;
  clientEventId: string;
  deviceId: string;
  isDone: boolean;
  localDate: string;
}) {
  const supabase = ensureSupabase();
  const { data, error } = await supabase.rpc("request_day_state_from_app", {
    p_base_revision: params.baseRevision,
    p_client_event_id: params.clientEventId,
    p_device_id: params.deviceId,
    p_is_done: params.isDone,
    p_local_date: params.localDate,
  });

  return assertData(
    error,
    data as { command_id: string; effective_at: string; status: string },
    "Failed to request day state update.",
  );
}

export async function requestRuntimeSnapshotFromApp(params: {
  deviceId: string;
  requestId: string;
}) {
  const supabase = ensureSupabase();
  const { data, error } = await callTimedDeviceAppRpc(
    supabase.rpc("request_runtime_snapshot_from_app", {
      p_device_id: params.deviceId,
      p_request_id: params.requestId,
    }),
  );

  return assertData(
    error,
    data as { command_id: string; status: string },
    "Failed to request a fresh device snapshot.",
  );
}

export async function applyHistoryDraftFromApp(params: {
  baseRevision: number;
  currentWeekStart?: string | null;
  deviceId: string;
  draftId: string;
  updates: HistoryDraftUpdate[];
  weekTargets?: number[] | null;
}) {
  const supabase = ensureSupabase();
  const updates = params.updates.map((update) => ({
    is_done: update.isDone,
    local_date: update.localDate,
  }));

  const { data, error } = await callTimedDeviceAppRpc(
    supabase.rpc("apply_history_draft_from_app", nullableRpcArgs("apply_history_draft_from_app", {
      p_base_revision: params.baseRevision,
      p_current_week_start: params.currentWeekStart ?? null,
      p_device_id: params.deviceId,
      p_updates: updates,
      p_draft_id: params.draftId,
      p_week_targets: params.weekTargets ?? null,
    })),
  );

  return assertData(
    error,
    data as { command_id: string; status: string },
    "Failed to save history draft.",
  );
}

export async function applyDeviceSettingsFromApp(deviceId: string, patch: DeviceSettingsPatch) {
  const supabase = ensureSupabase();
  const { data, error } = await callTimedDeviceAppRpc(
    supabase.rpc("apply_device_settings_from_app", {
      p_device_id: deviceId,
      p_patch: patch as Json,
    }),
  );

  return assertData(
    error,
    data as { command_id: string; status: string },
    "Failed to request device settings update.",
  );
}

/** What the board does after a check-in (send_board_art_from_app), a try-out of it, or its end. */
export async function sendBoardArtFromApp(deviceId: string, choice: Record<string, Json>) {
  const supabase = ensureSupabase();
  const { data, error } = await callTimedDeviceAppRpc(
    supabase.rpc("send_board_art_from_app", { p_choice: choice, p_device_id: deviceId }),
  );

  return assertData(error, data as { command_id: string; status: string }, "Failed to send this to the board.");
}

/** This drawing as this person sent it to the board, or without a name their last one. Null: the server keeps commands for about a week. */
export async function fetchSentDrawing(deviceId: string, userId: string, piece: string | null): Promise<{ data: string; piece: string } | null> {
  const sent = ensureSupabase()
    .from("device_commands")
    .select("data:payload->>data, piece:payload->>piece")
    .eq("device_id", deviceId)
    .eq("kind", "apply_board_art")
    .eq("requested_by_user_id", userId)
    .not("payload->>data", "is", null);
  // "my-try" is a drawing that was only tried while it was drawn.
  const { data, error } = await (piece ? sent.eq("payload->>piece", piece) : sent.like("payload->>piece", "my-%").neq("payload->>piece", "my-try"))
    .order("requested_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message || "Failed to load this board's drawing.");
  return data?.data && data.piece ? { data: data.data, piece: data.piece } : null;
}

export async function enterWifiRecoveryFromApp(params: {
  deviceId: string;
  requestId: string;
}) {
  const supabase = ensureSupabase();
  const { data, error } = await callTimedDeviceAppRpc(
    supabase.rpc("enter_wifi_recovery_from_app", {
      p_device_id: params.deviceId,
      p_request_id: params.requestId,
    }),
  );

  return assertData(
    error,
    data as { command_id: string; status: string },
    "Failed to request Wi‑Fi recovery mode.",
  );
}

export async function requestDeviceFactoryResetFromApp(params: {
  deviceId: string;
  requestId: string;
}) {
  const supabase = ensureSupabase();
  const { data, error } = await callTimedDeviceAppRpc(
    supabase.rpc("request_device_factory_reset_from_app", {
      p_device_id: params.deviceId,
      p_request_id: params.requestId,
    }),
  );

  return assertData(
    error,
    data as { command_id: string; status: string },
    "Failed to request factory reset.",
  );
}

export async function resetDeviceHistoryFromApp(params: {
  dailyMinimum: string;
  deviceId: string;
  habitName: string;
  requestId: string;
  /** 1..7 starts the new habit in Goal; null starts it in Simple. */
  weeklyTarget: number | null;
}) {
  const supabase = ensureSupabase();
  const { data, error } = await callTimedDeviceAppRpc(
    supabase.rpc("reset_device_history_from_app", {
      p_daily_minimum: params.dailyMinimum,
      p_device_id: params.deviceId,
      p_habit_name: params.habitName,
      p_request_id: params.requestId,
      p_weekly_target: params.weeklyTarget as number,
    }),
  );

  return assertData(
    error,
    data as { command_id: string; history_era: number; status: string },
    "Failed to reset device history.",
  );
}

export async function saveActiveHabitMetadataFromApp(params: {
  dailyMinimum: string;
  deviceId: string;
  habitName: string;
  settingsPatch?: DeviceSettingsPatch | null;
  /** 1..7 for Goal; null for Simple (allowed only on boards whose firmware can do modes). */
  weeklyTarget: number | null;
}) {
  const supabase = ensureSupabase();
  const normalizedSettingsPatch = params.settingsPatch
    ? (Object.fromEntries(
        Object.entries(params.settingsPatch).filter(([, value]) => value !== undefined),
      ) as DeviceSettingsPatch)
    : null;
  const { data, error } = await callTimedDeviceAppRpc(
    supabase.rpc("update_active_habit_metadata_from_app", {
      p_daily_minimum: params.dailyMinimum,
      p_device_id: params.deviceId,
      p_habit_name: params.habitName,
      p_settings_patch: (normalizedSettingsPatch ?? {}) as Json,
      // The generated types predate the nullable goal (Docs/plans/board-recipes-design.md, Contract v1).
      p_weekly_target: params.weeklyTarget as number,
    }),
  );

  return assertData(
    error,
    data as {
      command_id: string | null;
      current_week_start: string;
      daily_minimum: string | null;
      device_id: string;
      habit_started_on_local: string | null;
      habit_name: string;
      history_era: number;
      status: string | null;
      weekly_target: number | null;
    },
    "Failed to save the current habit details.",
  );
}

export async function recordFirstHabitCreatedForEmailLifecycle(params: {
  deviceId: string;
  habitStartedOnLocal?: string | null;
  historyEra?: number | null;
}): Promise<FirstHabitEmailLifecycleResult> {
  const supabase = ensureSupabase();
  const { data, error } = await (supabase.rpc as any)("mark_first_habit_created_for_email_lifecycle", {
    p_device_id: params.deviceId,
    p_habit_started_on_local: params.habitStartedOnLocal ?? null,
    p_history_era: params.historyEra ?? null,
  });

  const result = assertData(
    error,
    data as
      | {
          email_kind?: string | null;
          outbox_id?: string | null;
          queued?: boolean;
          reason?: string | null;
        }
      | null,
    "Failed to record first habit email lifecycle.",
  );

  return {
    emailKind: result?.email_kind ?? null,
    outboxId: result?.outbox_id ?? null,
    queued: Boolean(result?.queued),
    reason: result?.reason ?? null,
  };
}

export async function setActiveHabitStartDateFromApp(params: {
  deviceId: string;
  habitStartedOnLocal: string;
}) {
  const supabase = ensureSupabase();
  const { data, error } = await callTimedDeviceAppRpc(
    supabase.rpc("set_active_habit_start_date_from_app", {
      p_device_id: params.deviceId,
      p_habit_started_on_local: params.habitStartedOnLocal,
    }),
  );

  return assertData(
    error,
    data as {
      device_id: string;
      habit_started_on_local: string;
      history_era: number;
      recipe_command_id?: string | null;
    },
    "Failed to update the habit start date.",
  );
}

export async function removeDeviceFromAccountFromApp(params: {
  deviceId: string;
  remoteReset: boolean;
  requestId: string;
}) {
  const supabase = ensureSupabase();
  const { data, error } = await supabase.rpc("remove_device_from_account_from_app", {
    p_device_id: params.deviceId,
    p_remote_reset: params.remoteReset,
    p_request_id: params.requestId,
  });

  return assertData(
    error,
    data as {
      command_id: string | null;
      mode: DeviceAccountRemovalMode;
      removal_deadline_at: string | null;
      status: string;
    },
    "Failed to remove the device from the app.",
  );
}

function mapRestoreCandidateRow(row: RestoreCandidateRow): RestoreCandidate {
  return {
    backupId: row.backup_id,
    backedUpAt: row.backed_up_at,
    boardId: row.board_id,
    boardName: row.board_name,
    sourceDeviceId: row.source_device_id,
    sourceDeviceName: row.source_device_name,
  };
}

function mapDeviceFirmwareUpdateSummaryRow(row: DeviceFirmwareUpdateSummaryRow): DeviceFirmwareUpdateSummary {
  return {
    availabilityReason: row.availability_reason ?? "no_active_release",
    availableRelease:
      row.available_release_id && row.available_firmware_version && row.available_install_policy
        ? {
            firmwareVersion: row.available_firmware_version,
            installPolicy: row.available_install_policy,
            minimumAppVersion: row.minimum_app_version ?? null,
            minimumConfirmedFirmwareVersion: row.minimum_confirmed_firmware_version ?? null,
            releaseId: row.available_release_id,
          }
        : null,
    canRequestUpdate: row.can_request_update ?? false,
    confirmedReleaseId: row.confirmed_release_id ?? null,
    currentFirmwareChannel: row.current_firmware_channel ?? null,
    currentFirmwareVersion: row.current_firmware_version,
    currentState: row.current_state ?? null,
    deviceId: row.device_id,
    lastFailureCode: row.last_failure_code ?? null,
    lastFailureDetail: row.last_failure_detail ?? null,
    lastReportedAt: row.last_reported_at ?? null,
    lastRequestedAt: row.last_requested_at ?? null,
    otaCompletedAt: row.ota_completed_at ?? null,
    otaStartedAt: row.ota_started_at ?? null,
    reportedFirmwareVersion: row.reported_firmware_version ?? null,
    targetReleaseId: row.target_release_id ?? null,
    updateAvailable: row.update_available ?? false,
  };
}

export async function fetchRestorableBoardBackupsForUser(deviceId: string) {
  const supabase = ensureSupabase();
  const { data, error } = await supabase.rpc("list_restorable_board_backups_for_user", {
    p_device_id: deviceId,
  });

  if (error && isMissingRestoreBackendMessage(error.message)) {
    return [];
  }

  return assertData(
    error,
    (data ?? []) as RestoreCandidateRow[],
    "Failed to load restorable board backups.",
  ).map(mapRestoreCandidateRow);
}

export async function restoreBoardBackupToDevice(params: {
  backupId: string;
  deviceId: string;
  requestId: string;
}) {
  const supabase = ensureSupabase();
  const { data, error } = await supabase.rpc("restore_board_backup_to_device", {
    p_backup_id: params.backupId,
    p_device_id: params.deviceId,
    p_request_id: params.requestId,
  });

  return assertData(
    error,
    data as { board_id: string; command_id: string; status: string },
    "Failed to restore the saved board to this device.",
  );
}

export async function restoreBoardSnapshotToDeviceFromApp(params: {
  boardDays: boolean[][];
  boardId: string;
  currentWeekStart: string;
  /** The snapshot's day log ({end, n, bits}), or null for a board that sent none. */
  dayLog?: { bits: string; end: string; n: number } | null;
  deviceId: string;
  habitStartedOnLocal?: string | null;
  requestId: string;
  settings: Record<string, unknown>;
  sourceRuntimeRevision: number;
  todayRow: number;
  weekTargets?: number[] | null;
}) {
  const supabase = ensureSupabase();
  const { data, error } = await supabase.rpc("restore_board_snapshot_to_device_from_app", nullableRpcArgs("restore_board_snapshot_to_device_from_app", {
    p_board_days: params.boardDays,
    p_board_id: params.boardId,
    p_current_week_start: params.currentWeekStart,
    p_device_id: params.deviceId,
    p_habit_started_on_local: params.habitStartedOnLocal ?? null,
    p_request_id: params.requestId,
    p_settings: params.settings as Json,
    p_source_snapshot_revision: params.sourceRuntimeRevision,
    p_today_row: params.todayRow,
    p_week_targets: params.weekTargets ?? null,
    p_day_log: (params.dayLog ?? null) as Json,
  }));

  return assertData(
    error,
    data as { board_id: string; command_id: string; status: string },
    "Failed to restore the saved board to this device.",
  );
}

const RESTORE_IN_FLIGHT_MS = 10 * 60_000;
/** The board already has its days: nothing was sent, and there is nothing to wait for. */
export const RESTORE_ALREADY_DONE = "ready";

export async function restoreRecoveringBoardToDeviceFromApp(params: {
  deviceId: string;
  requestId: string;
}) {
  const supabase = ensureSupabase();

  // A habit being moved onto this board also shows it as recovering. Until the board takes that
  // restore, its saved days are still the old habit's, so asking again would overwrite the move
  // with them. Wait for the restore already on its way instead.
  const pending = await supabase
    .from("device_commands")
    .select("id, status, board_id:payload->>board_id")
    .eq("device_id", params.deviceId)
    .eq("kind", "restore_board_backup")
    .in("status", ["queued", "delivered"])
    .gte("requested_at", new Date(Date.now() - RESTORE_IN_FLIGHT_MS).toISOString())
    .order("requested_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (pending.error) {
    throw new Error(pending.error.message || "Failed to check the board's restore.");
  }
  if (pending.data?.board_id) {
    return { board_id: pending.data.board_id, command_id: pending.data.id, status: pending.data.status };
  }

  // The board may have taken its days a moment ago. Sending them again would overwrite a press of its
  // button since. Read after the commands: the server marks a restore as applied and the board as ready together.
  const board = await supabase.from("devices").select("board_id, recovery_state").eq("id", params.deviceId).maybeSingle();
  if (board.error) {
    throw new Error(board.error.message || "Failed to check the board's restore.");
  }
  if (board.data?.recovery_state === "ready") {
    return { board_id: board.data.board_id ?? "", command_id: null, status: RESTORE_ALREADY_DONE };
  }

  const { data, error } = await supabase.rpc("restore_current_board_to_device_from_app", {
    p_device_id: params.deviceId,
    p_request_id: params.requestId,
  });

  return assertData(
    error,
    data as { board_id: string; command_id: string | null; status: string },
    "Failed to restore the board to this recovering device.",
  );
}

export async function restoreOwnedBoardToDeviceFromApp(params: {
  requestId: string;
  sourceBoardId?: string | null;
  targetDeviceId: string;
}) {
  const supabase = ensureSupabase();
  const { data, error } = await supabase.rpc("restore_owned_board_to_device_from_app", nullableRpcArgs("restore_owned_board_to_device_from_app", {
    p_request_id: params.requestId,
    p_source_board_id: params.sourceBoardId ?? null,
    p_target_device_id: params.targetDeviceId,
  }));

  return assertData(
    error,
    data as { board_id: string; command_id: string; status: string },
    "Failed to restore the selected board to this device.",
  );
}

/** Moves the habit from the app onto a board. Unless it may replace days, a board that has some refuses. */
export async function moveAppHabitToBoardFromApp(params: {
  replacesDays: boolean;
  requestId: string;
  sourceBoardId: string;
  targetDeviceId: string;
}) {
  const supabase = ensureSupabase();
  const { data, error } = await supabase.rpc("move_app_habit_to_board", {
    p_replaces_days: params.replacesDays,
    p_request_id: params.requestId,
    p_source_board_id: params.sourceBoardId,
    p_target_device_id: params.targetDeviceId,
  });
  if (error) {
    throw appHabitMoveProblem(error.message) ?? new Error(error.message);
  }

  return data as { board_id: string; command_id: string; status: string };
}

export type AppHabitStatus = "ok" | "has_board" | "too_many" | "full" | "closed";

function readAppHabitAnswer(data: unknown): { deviceId: string | null; status: AppHabitStatus } {
  const answer = data as { device_id?: string; status: AppHabitStatus };
  return { deviceId: answer.device_id ?? null, status: answer.status };
}

/** Starts a habit without a board. Answers with the one there is, if there is one already. */
export async function startAppHabit(params: {
  dailyMinimum: string;
  habitName: string;
  timezone: string;
  /** 1..7 for Goal; null for Simple. */
  weeklyTarget: number | null;
}) {
  const supabase = ensureSupabase();
  const { data, error } = await callTimedDeviceAppRpc(
    supabase.rpc("start_app_habit", nullableRpcArgs("start_app_habit", {
      p_daily_minimum: params.dailyMinimum,
      p_name: params.habitName,
      p_timezone: params.timezone,
      p_weekly_target: params.weeklyTarget,
    })),
  );

  return readAppHabitAnswer(assertData(error, data, "Failed to start the habit."));
}

/** The only board leaves the account, and its habit goes on in the app with all its days. */
export async function keepHabitInApp(deviceId: string) {
  const supabase = ensureSupabase();
  const { data, error } = await callTimedDeviceAppRpc(supabase.rpc("keep_habit_in_app", { p_device_id: deviceId }));

  return readAppHabitAnswer(assertData(error, data, "Failed to keep the habit in the app."));
}

export async function fetchDeviceCommandStatus(commandId: string) {
  const supabase = ensureSupabase();
  const { data, error } = await supabase
    .from("device_commands")
    .select("id, status, last_error, applied_at, failed_at")
    .eq("id", commandId)
    .single();

  return assertData(
    error,
    data as Pick<CommandRow, "applied_at" | "failed_at" | "id" | "last_error" | "status">,
    "Failed to load command status.",
  );
}

export async function fetchDeviceFirmwareUpdateSummary(params: {
  appVersion?: string | null;
  deviceId: string;
}) {
  const supabase = ensureSupabase();
  return withTransientNetworkRetry(async () => {
    const { data, error } = await supabase.rpc("get_device_firmware_update_summary", nullableRpcArgs("get_device_firmware_update_summary", {
      p_app_version: params.appVersion ?? null,
      p_device_id: params.deviceId,
    }));

    const row = assertData(
      error,
      ((data ?? []) as DeviceFirmwareUpdateSummaryRow[])[0] ?? null,
      "Failed to load firmware update status.",
    );

    if (!row) {
      throw new Error("Firmware update status is unavailable for this device.");
    }

    return mapDeviceFirmwareUpdateSummaryRow(row);
  });
}

export async function beginFirmwareUpdate(params: {
  deviceId: string;
  releaseId: string;
}) {
  const supabase = ensureSupabase();
  const { data, error } = await supabase.rpc("begin_firmware_update", {
    p_device_id: params.deviceId,
    p_release_id: params.releaseId,
  });

  const row = assertData(
    error,
    ((data ?? []) as BeginFirmwareUpdateRow[])[0] ?? null,
    "Failed to request the firmware update.",
  );

  if (!row) {
    throw new Error("The firmware update request did not return a status row.");
  }

  return row;
}

/** Whether this board installs new firmware by itself, for its owner. Null on a server that doesn’t offer it yet. */
export async function fetchAutomaticUpdates(deviceId: string) {
  const supabase = ensureSupabase();
  const { data, error } = await supabase.rpc("get_automatic_updates", { p_device_id: deviceId });
  if (error?.code === "PGRST202") return null;
  return assertData(error, data, "Failed to load how this board updates.");
}

export async function saveAutomaticUpdates(deviceId: string, enabled: boolean) {
  const supabase = ensureSupabase();
  const { data, error } = await supabase.rpc("set_automatic_updates", { p_device_id: deviceId, p_enabled: enabled });
  return assertData(error, data, "Failed to change how this board updates.");
}

export async function saveCaseColor(deviceId: string, color: string | null) {
  const supabase = ensureSupabase();
  // The generated types don't know that an argument may be null.
  const { error } = await supabase.rpc("set_case_color", { p_color: color as string, p_device_id: deviceId });
  if (error) throw error;
}

export async function requestAccountDeletion(params?: {
  note?: string | null;
  source?: string | null;
}) {
  const supabase = ensureSupabase();

  // Remove the profile photo through Storage before the request. The server
  // also drops the photo's row during deletion, which stops it being served,
  // but only a Storage call erases the stored file itself. Best effort: a
  // failure here must not block the deletion.
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    const userId = sessionData.session?.user?.id;
    if (userId) {
      await supabase.storage.from("profile-avatars").remove([`${userId}/avatar`]);
    }
  } catch {
    // The server-side cleanup still runs.
  }

  // Sent once only: deleting can't be undone, and a repeat could go out after somebody else signed in.
  const { data, error } = await supabase.rpc("request_account_deletion", nullableRpcArgs("request_account_deletion", {
    p_note: normalizeOptionalText(params?.note),
    p_source: normalizeOptionalText(params?.source) ?? "in_app",
  }));

  const result = assertData(
    error,
    data as
      | {
          already_open?: boolean;
          last_requested_at?: string;
          request_id?: string;
          requested_at?: string;
          requested_email?: string | null;
          status?: string;
        }
      | null,
    "Failed to start the account deletion request.",
  );

  if (!result?.request_id || !result.requested_at || !result.last_requested_at || !result.status) {
    throw new Error("The account deletion request did not return a usable confirmation.");
  }

  return {
    alreadyOpen: Boolean(result.already_open),
    lastRequestedAt: result.last_requested_at,
    requestId: result.request_id,
    requestedAt: result.requested_at,
    requestedEmail: result.requested_email ?? null,
    status: result.status,
  } satisfies AccountDeletionRequestResult;
}

export interface EmailPendingDeletionStatus {
  pending: boolean;
  completesAt: string | null;
  lastRequestedAt: string | null;
}

export async function isEmailPendingDeletion(email: string): Promise<EmailPendingDeletionStatus> {
  const supabase = ensureSupabase();
  const normalized = email.trim().toLowerCase();
  if (!normalized) {
    return { pending: false, completesAt: null, lastRequestedAt: null };
  }

  const { data, error } = await (supabase.rpc as any)("is_email_pending_deletion", {
    p_email: normalized,
  });

  if (error) {
    // Fail open — if the check itself errors (network, backend pre-migration),
    // let sign-in proceed. Supabase's banned_until will still block the OTP.
    return { pending: false, completesAt: null, lastRequestedAt: null };
  }

  const payload = data as
    | {
        pending?: boolean;
        completes_at?: string | null;
        last_requested_at?: string | null;
      }
    | null;

  return {
    pending: Boolean(payload?.pending),
    completesAt: payload?.completes_at ?? null,
    lastRequestedAt: payload?.last_requested_at ?? null,
  };
}

export async function queueFriendCelebrationPreviewFromApp(params: {
  boardDays: boolean[][];
  currentWeekStart?: string | null;
  dwellSeconds?: number;
  deviceId: string;
  habitStartedOnLocal?: string | null;
  paletteCustom?: Record<string, string>;
  palettePreset: string;
  requestId: string;
  sourceDeviceId?: string;
  transitionSpeed?: CelebrationTransitionSpeed;
  transitionStyle?: CelebrationTransitionStyle;
  weeklyTarget: number;
  weekTargets?: number[] | null;
}) {
  const supabase = ensureSupabase();
  const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
  const { data, error } = await supabase.rpc("queue_device_command", {
    p_device_id: params.deviceId,
    p_kind: "play_friend_celebration",
    p_payload: {
      board_days: params.boardDays,
      current_week_start: normalizeOptionalText(params.currentWeekStart),
      dwell_seconds: params.dwellSeconds ?? DEFAULT_CELEBRATION_DWELL_SECONDS,
      expires_at: expiresAt,
      habit_started_on_local: normalizeOptionalText(params.habitStartedOnLocal),
      palette_custom: params.paletteCustom ?? {},
      palette_preset: params.palettePreset,
      source_device_id: params.sourceDeviceId ?? "preview",
      transition_speed: params.transitionSpeed ?? DEFAULT_CELEBRATION_TRANSITION_SPEED,
      transition_style: params.transitionStyle ?? DEFAULT_CELEBRATION_TRANSITION,
      weekly_target: params.weeklyTarget,
      week_targets: params.weekTargets ?? null,
    },
    p_request_key: params.requestId,
  });

  return assertData(
    error,
    data as { id: string; status: string },
    "Failed to queue the celebration preview.",
  );
}

export async function updateMembershipReminder(params: {
  patch: TablesUpdate<"device_memberships">;
  userId: string;
  deviceId: string;
}) {
  const supabase = ensureSupabase();
  const { data, error } = await ((supabase.from("device_memberships") as any)
    .update(params.patch as any)
    .eq("device_id", params.deviceId)
    .eq("user_id", params.userId)
    .eq("role", "owner")
    .eq("status", "approved")
    .select("device_id")
    .single() as any);

  return assertData(error, data as { device_id: string }, "Failed to update reminder settings.");
}

export async function approveDeviceViewRequest(requestId: string) {
  const supabase = ensureSupabase();
  const { data, error } = await supabase.rpc("approve_device_view_request", {
    p_request_id: requestId,
  });

  return assertData(error, data as ShareRequestRow, "Failed to approve the share request.");
}

export async function rejectDeviceViewRequest(requestId: string) {
  const supabase = ensureSupabase();
  const { data, error } = await supabase.rpc("reject_device_view_request", {
    p_request_id: requestId,
  });

  return assertData(error, data as ShareRequestRow, "Failed to reject the share request.");
}

export async function revokeDeviceViewerMembership(params: { deviceId: string; membershipId: string }) {
  const supabase = ensureSupabase();

  if (__DEV__) {
    console.info("[friends] revokeViewer:start", params);
  }

  const rpcResponse = await supabase.rpc("revoke_device_viewer_membership", {
    p_device_id: params.deviceId,
    p_membership_id: params.membershipId,
  });

  if (!rpcResponse.error) {
    if (__DEV__) {
      console.info("[friends] revokeViewer:rpc-success", {
        deviceId: params.deviceId,
        membershipId: params.membershipId,
        status: (rpcResponse.data as MembershipRow | null)?.status ?? null,
      });
    }

    return rpcResponse.data as MembershipRow;
  }

  if (__DEV__) {
    console.info("[friends] revokeViewer:rpc-error", {
      deviceId: params.deviceId,
      error: rpcResponse.error.message,
      membershipId: params.membershipId,
    });
  }

  throw new Error(rpcResponse.error.message);
}

export async function leaveSharedBoard(params: { deviceId: string; membershipId: string }) {
  const supabase = ensureSupabase();

  if (__DEV__) {
    console.info("[friends] leaveSharedBoard:start", params);
  }

  const rpcResponse = await supabase.rpc("leave_shared_board", {
    p_device_id: params.deviceId,
    p_membership_id: params.membershipId,
  });

  if (!rpcResponse.error) {
    if (__DEV__) {
      console.info("[friends] leaveSharedBoard:rpc-success", {
        deviceId: params.deviceId,
        membershipId: params.membershipId,
        status: (rpcResponse.data as MembershipRow | null)?.status ?? null,
      });
    }

    return rpcResponse.data as MembershipRow;
  }

  if (__DEV__) {
    console.info("[friends] leaveSharedBoard:rpc-error", {
      deviceId: params.deviceId,
      error: rpcResponse.error.message,
      membershipId: params.membershipId,
    });
  }

  throw new Error(rpcResponse.error.message);
}

export async function setSharedBoardCelebrationPreferences(params: {
  dwellSeconds?: number;
  deviceId: string;
  enabled?: boolean;
  membershipId: string;
  transitionSpeed?: CelebrationTransitionSpeed;
  transition?: CelebrationTransitionStyle;
}) {
  const supabase = ensureSupabase();
  const { data, error } = await supabase.rpc("set_shared_board_celebration_preferences", nullableRpcArgs("set_shared_board_celebration_preferences", {
    p_dwell_seconds: params.dwellSeconds ?? null,
    p_device_id: params.deviceId,
    p_enabled: params.enabled ?? null,
    p_membership_id: params.membershipId,
    p_transition_speed: params.transitionSpeed ?? null,
    p_transition: params.transition ?? null,
  }));

  return assertData(error, data as MembershipRow, "Failed to update celebration preference.");
}
