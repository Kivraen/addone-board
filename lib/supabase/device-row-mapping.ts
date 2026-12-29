// Row-to-domain mapping for owned devices and shared boards.
//
// Database rows in, AddOneDevice / SharedBoard out. This module owns the rules
// that decide what a user sees from those rows:
//   - which runtime snapshot is authoritative for a device
//   - the truth boundary (factory reset / history era) that older snapshots and
//     cached metrics must not cross
//   - the history-metric fallback when the metrics call returned nothing
//   - sync state
//   - the "onboarding not finished" flag
//
// It is pure: no Supabase, React or React Native imports, no module state. The
// last-known caches are an explicit value that goes in and comes back out; the
// repository holds the current value between calls.
//
// Display overlays (pending toggles, recovery hold, history drafts) are applied
// after this mapping, in lib/owned-device-read-model.ts.

import { paletteById } from "@/constants/palettes";
import {
  DEFAULT_CELEBRATION_DWELL_SECONDS,
  DEFAULT_CELEBRATION_TRANSITION,
  DEFAULT_CELEBRATION_TRANSITION_SPEED,
} from "@/lib/celebration-transitions";
import { connectionGraceState, newestActivityTimestamp } from "@/lib/device-connection";
import { claimedSessionShouldHideDevice, normalizeDeviceOnboardingFlowKind } from "@/lib/device-onboarding-session";
import {
  resolveDeviceTruthBoundary,
  runtimeSnapshotActivityAt,
  runtimeSnapshotIsWithinTruthBoundary,
} from "@/lib/device-truth-boundary";
import { readBoardArt } from "@/lib/board-art/settings";
import { readNudgeBlinks } from "@/lib/nudge-picture";
import { modeForRecipeId, readCaps, readSnapshotBoardMode } from "@/lib/board-recipe";
import { buildRuntimeBoardProjection, normalizeWeekStart } from "@/lib/runtime-board-projection";
import type { Json, Tables } from "@/lib/supabase/database.types";
import type {
  AddOneDevice,
  BoardPalette,
  CelebrationTransitionSpeed,
  CelebrationTransitionStyle,
  DeviceAccountRemovalMode,
  DeviceAccountRemovalState,
  DeviceRecoveryState,
  SharedBoard,
  SyncState,
} from "@/types/addone";

export type DeviceRow = Tables<"devices"> & {
  account_removal_deadline_at?: string | null;
  account_removal_mode?: DeviceAccountRemovalMode | null;
  account_removal_requested_at?: string | null;
  account_removal_state?: DeviceAccountRemovalState | null;
  last_runtime_revision?: number | null;
  last_snapshot_at?: string | null;
  last_snapshot_hash?: string | null;
  board_id?: string | null;
  /** Missing on a server from before habits in the app. */
  in_app?: boolean;
  reset_epoch?: number | null;
  recovery_state?: DeviceRecoveryState | null;
  last_factory_reset_at?: string | null;
  board?: {
    history_era_started_at?: string | null;
  } | null;
};

// Columns a viewer does not get to read. The server blanks them for shared
// boards (migration 20261212101000), so the mapping must not need them.
type ViewerMaskedDeviceColumn =
  | "account_removal_completed_at"
  | "account_removal_completion"
  | "account_removal_deadline_at"
  | "account_removal_mode"
  | "account_removal_requested_at"
  | "account_removal_state"
  | "device_auth_token_hash"
  | "hardware_uid"
  | "last_factory_reset_at"
  | "recovery_state"
  | "reset_epoch";

/** A devices row as the mapping accepts it: the viewer-masked columns may be null or absent. */
export type MappableDeviceRow = Omit<DeviceRow, ViewerMaskedDeviceColumn> & {
  [Column in ViewerMaskedDeviceColumn]?: DeviceRow[Column] | null;
};

export type RuntimeSnapshotRow = Tables<"device_runtime_snapshots">;

export type DeviceHistoryMetricRow = {
  current_daily_minimum: string | null;
  current_habit_name: string | null;
  current_habit_started_on_local: string | null;
  current_weekly_target: number | null;
  device_id: string;
  history_era_started_at: string | null;
  recorded_days_total: number | null;
  successful_weeks_total: number | null;
  visible_week_targets: Json | null;
};

export type OwnedMembershipWithDevice = Pick<
  Tables<"device_memberships">,
  "device_id" | "reminder_enabled" | "reminder_time"
> &
  Partial<Pick<Tables<"device_memberships">, "approved_at" | "created_at">> & {
    device: MappableDeviceRow | null;
  };

export type SharedMembershipWithDevice = {
  celebration_dwell_seconds: number | null;
  celebration_enabled: boolean;
  celebration_transition: CelebrationTransitionStyle | null;
  celebration_transition_speed: CelebrationTransitionSpeed | null;
  device: MappableDeviceRow | null;
  device_id: string;
  id: string;
};

export type ClaimedOnboardingSessionRow = {
  claimed_at: string | null;
  created_at: string;
  device_id: string | null;
  finalized_at: string | null;
  flow_kind?: string | null;
  id: string;
};

export type SharedBoardOwnerRow = {
  device_id: string;
  owner_avatar_url: string | null;
  owner_display_name: string | null;
  owner_user_id: string;
};

/**
 * Last-known rows, keyed by truth-boundary key (device, board, history era,
 * factory reset). A key stops matching as soon as the board is reset or starts
 * a new history, so a cached row can never leak across that boundary.
 */
export interface DeviceMappingCache {
  ownedHistoryMetricsByBoundaryKey: Record<string, DeviceHistoryMetricRow | undefined>;
  runtimeSnapshotByBoundaryKey: Record<string, RuntimeSnapshotRow | undefined>;
  sharedHistoryMetricsByBoundaryKey: Record<string, DeviceHistoryMetricRow | undefined>;
}

export type HistoryMetricsScope = "owned" | "shared";

export function createDeviceMappingCache(): DeviceMappingCache {
  return {
    ownedHistoryMetricsByBoundaryKey: {},
    runtimeSnapshotByBoundaryKey: {},
    sharedHistoryMetricsByBoundaryKey: {},
  };
}

function historyMetricsCacheField(scope: HistoryMetricsScope) {
  return scope === "owned" ? "ownedHistoryMetricsByBoundaryKey" : "sharedHistoryMetricsByBoundaryKey";
}

function timestampsMatch(left?: string | null, right?: string | null) {
  if (!left || !right) {
    return false;
  }

  const leftTime = new Date(left).getTime();
  const rightTime = new Date(right).getTime();
  return Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime === rightTime;
}

function stripSeconds(value: string | null | undefined, fallback = "00:00") {
  if (!value) {
    return fallback;
  }

  return value.slice(0, 5);
}

function formatTimeLabel(value: string) {
  const [hourRaw, minuteRaw] = stripSeconds(value).split(":");
  const hour = Number(hourRaw);
  const minute = Number(minuteRaw);

  if (!Number.isFinite(hour) || !Number.isFinite(minute)) {
    return value;
  }

  if (hour === 0 && minute === 0) {
    return "midnight";
  }

  const period = hour >= 12 ? "PM" : "AM";
  const normalizedHour = hour % 12 || 12;

  return `${normalizedHour}:${String(minute).padStart(2, "0")} ${period}`;
}

function nextResetLabel(resetTime: string) {
  const formatted = formatTimeLabel(resetTime);
  return formatted === "midnight" ? "Resets at midnight" : `Resets at ${formatted}`;
}

type DeviceConnectionEvidence = {
  account_removal_state: string | null;
  in_app: boolean;
  last_seen_at: string | null;
  last_snapshot_at: string | null;
  last_sync_at: string | null;
};

function resolveDeviceHistoryEraStartedAt(
  device: Pick<MappableDeviceRow, "board">,
  metrics?: Pick<DeviceHistoryMetricRow, "history_era_started_at"> | null,
) {
  return metrics?.history_era_started_at ?? device.board?.history_era_started_at ?? null;
}

function resolveDeviceTruthBoundaryState(
  device: Pick<MappableDeviceRow, "board" | "board_id" | "id" | "last_factory_reset_at">,
  metrics?: Pick<DeviceHistoryMetricRow, "history_era_started_at"> | null,
) {
  return resolveDeviceTruthBoundary({
    boardId: device.board_id ?? null,
    deviceId: device.id,
    historyEraStartedAt: resolveDeviceHistoryEraStartedAt(device, metrics),
    lastFactoryResetAt: device.last_factory_reset_at ?? null,
  });
}

function buildDeviceConnectionEvidence(
  device: Pick<MappableDeviceRow, "account_removal_state" | "in_app" | "last_seen_at" | "last_snapshot_at" | "last_sync_at">,
  snapshot?: Pick<RuntimeSnapshotRow, "created_at" | "generated_at"> | null,
): DeviceConnectionEvidence {
  return {
    account_removal_state: device.account_removal_state ?? null,
    in_app: device.in_app === true,
    last_seen_at: device.last_seen_at ?? null,
    last_snapshot_at: newestActivityTimestamp(device.last_snapshot_at ?? null, runtimeSnapshotActivityAt({
      createdAt: snapshot?.created_at ?? null,
      generatedAt: snapshot?.generated_at ?? null,
    })),
    last_sync_at: device.last_sync_at ?? null,
  };
}

function deviceConnectionState(device: DeviceConnectionEvidence) {
  return connectionGraceState({
    accountRemovalState: normalizeAccountRemovalState(device.account_removal_state),
    inApp: device.in_app,
    lastSeenAt: device.last_seen_at ?? null,
    lastSnapshotAt: device.last_snapshot_at ?? null,
    lastSyncAt: device.last_sync_at ?? null,
  });
}

function deviceSeemsOnline(device: DeviceConnectionEvidence) {
  return deviceConnectionState(device) !== "offline";
}

function normalizeRecoveryState(value?: string | null): DeviceRecoveryState {
  if (value === "needs_recovery" || value === "recovering") {
    return value;
  }

  return "ready";
}

function normalizeAccountRemovalState(value?: string | null): DeviceAccountRemovalState {
  return value === "pending_device_reset" || value === "removed" ? value : "active";
}

function deriveSyncState(
  device: Pick<MappableDeviceRow, "account_removal_state" | "recovery_state">,
  connectionEvidence: DeviceConnectionEvidence,
): SyncState {
  const connectionState = deviceConnectionState(connectionEvidence);
  const accountRemovalState = normalizeAccountRemovalState(device.account_removal_state);
  if (accountRemovalState === "pending_device_reset") {
    return connectionState === "offline" ? "offline" : "syncing";
  }

  const recoveryState = normalizeRecoveryState(device.recovery_state);
  if (recoveryState === "needs_recovery") {
    return connectionState === "offline" ? "offline" : "syncing";
  }

  if (recoveryState === "recovering") {
    return "syncing";
  }

  if (connectionState === "online") {
    return "online";
  }

  return connectionState === "checking" ? "syncing" : "offline";
}

function coercePalette(json: Json): Partial<BoardPalette> {
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    return {};
  }

  // A friend's app or board could have stored anything here, and drawing a color that is none stops the app.
  return Object.fromEntries(Object.entries(json).filter(([, color]) => typeof color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(color)));
}

function paletteIdForDevice(device: Pick<MappableDeviceRow, "palette_preset">) {
  return paletteById[device.palette_preset] ? device.palette_preset : "classic";
}

/**
 * The one projection path. Everything an owned device and a shared board have
 * in common is derived here from the same three rows.
 */
function projectDeviceRows(input: {
  device: MappableDeviceRow;
  metrics?: DeviceHistoryMetricRow | null;
  snapshot?: RuntimeSnapshotRow | null;
}) {
  const { device, metrics, snapshot } = input;
  const normalizedWeekStart = normalizeWeekStart(device.week_start);
  const currentWeekTarget = Number(metrics?.current_weekly_target ?? device.weekly_target);
  const connectionEvidence = buildDeviceConnectionEvidence(device, snapshot);
  const projection = buildRuntimeBoardProjection({
    fallbackWeeklyTarget: currentWeekTarget,
    resetTime: device.day_reset_time,
    snapshot: snapshot
      ? {
          boardDays: snapshot.board_days,
          currentWeekStart: snapshot.current_week_start,
          todayRow: snapshot.today_row,
          weekTargets: snapshot.week_targets,
        }
      : null,
    visibleWeekTargets: metrics?.visible_week_targets ?? null,
    timezone: device.timezone,
    weekStart: normalizedWeekStart,
  });
  // Mode fields: settings.recipe / anchor_date / recipe_caps and the top-level day_log.
  // Read loosely: rows from before the modes migration simply lack them (Goal mode).
  const modeFields = readSnapshotBoardMode({
    dayLog: (snapshot as { day_log?: unknown } | null | undefined)?.day_log ?? null,
    settings: snapshot?.settings ?? null,
  });
  const recipeEngine = Number((device as { recipe_engine?: unknown }).recipe_engine ?? 0);
  // The snapshot's recipe speaks first; without one, devices.recipe_id is the mode the board confirmed.
  const snapshotHasRecipe = Boolean(
    snapshot?.settings && typeof snapshot.settings === "object" && !Array.isArray(snapshot.settings) &&
      (snapshot.settings as Record<string, unknown>).recipe != null,
  );
  const confirmedMode = snapshotHasRecipe
    ? modeFields.mode
    : modeForRecipeId((device as { recipe_id?: unknown }).recipe_id) ?? modeFields.mode;

  return {
    boardModeFields: {
      animationCaps: readCaps((snapshot?.settings as Record<string, unknown> | null | undefined)?.animation_caps),
      anchorDate: modeFields.anchorDate,
      boardMode: confirmedMode,
      dayLog: modeFields.dayLog,
      knowsTimeZones: device.in_app === true || Boolean((snapshot?.settings as Record<string, unknown> | null | undefined)?.tz_table),
      recipeCaps: Math.max(modeFields.recipeCaps, Number.isFinite(recipeEngine) ? Math.floor(recipeEngine) : 0),
    },
    currentWeekTarget,
    customPalette: coercePalette(device.palette_custom),
    habitName: metrics?.current_habit_name?.trim() || device.name,
    habitStartedOnLocal: metrics?.current_habit_started_on_local ?? null,
    lastSnapshotAt: connectionEvidence.last_snapshot_at ?? null,
    connectionEvidence,
    normalizedWeekStart,
    paletteId: paletteIdForDevice(device),
    projection,
    recordedDaysTotal: Number(metrics?.recorded_days_total ?? 0),
    successfulWeeksTotal: Number(metrics?.successful_weeks_total ?? 0),
    syncState: deriveSyncState(device, connectionEvidence),
  };
}

function mapDeviceRowToAppDevice(input: {
  currentUserName: string;
  device: MappableDeviceRow;
  metrics?: DeviceHistoryMetricRow | null;
  membership: OwnedMembershipWithDevice;
  snapshot?: RuntimeSnapshotRow | null;
}): AddOneDevice {
  const { currentUserName, device, membership, metrics, snapshot } = input;
  const liveWeeklyTarget = Number(device.weekly_target);
  const historyEraStartedAt = resolveDeviceHistoryEraStartedAt(device, metrics);
  const shared = projectDeviceRows({ device, metrics, snapshot });
  const { projection } = shared;
  const reported = snapshot?.settings as Record<string, unknown> | null | undefined;

  return {
    accountRemovalDeadlineAt: device.account_removal_deadline_at ?? null,
    accountRemovalMode: device.account_removal_mode ?? null,
    accountRemovalRequestedAt: device.account_removal_requested_at ?? null,
    accountRemovalState: normalizeAccountRemovalState(device.account_removal_state),
    art: readBoardArt(reported?.art),
    artCaps: readCaps(reported?.art_caps),
    nudgeStopped: reported?.nudge_stopped === true && typeof reported.nudge_id === "string" ? reported.nudge_id : null,
    nudgeBlinks: readNudgeBlinks(reported?.nudge, Date.now()),
    boardId: device.board_id ?? null,
    dailyMinimum: metrics?.current_daily_minimum ?? "",
    id: device.id,
    isLive: deviceSeemsOnline(shared.connectionEvidence),
    lastSnapshotAt: shared.lastSnapshotAt,
    lastReportAt: snapshot ? runtimeSnapshotActivityAt({ createdAt: snapshot.created_at, generatedAt: snapshot.generated_at }) : null,
    lastSeenAt: device.last_seen_at,
    lastSyncAt: device.last_sync_at,
    habitStartedOnLocal: shared.habitStartedOnLocal,
    historyEraStartedAt,
    name: shared.habitName,
    ownerName: currentUserName,
    ownedSince: membership.approved_at ?? membership.created_at ?? null,
    recoveryState: normalizeRecoveryState(device.recovery_state),
    recordedDaysTotal: shared.recordedDaysTotal,
    runtimeRevision: Number(snapshot?.revision ?? device.last_runtime_revision ?? 0),
    successfulWeeksTotal: shared.successfulWeeksTotal,
    syncState: shared.syncState,
    weeklyTarget: liveWeeklyTarget,
    weekTargets: projection.weekTargets,
    weekStart: shared.normalizedWeekStart,
    timezone: device.timezone,
    resetTime: stripSeconds(device.day_reset_time),
    nextResetLabel: nextResetLabel(device.day_reset_time),
    paletteId: shared.paletteId,
    customPalette: shared.customPalette,
    caseColor: device.case_color,
    rewardEnabled: device.reward_enabled,
    rewardType: device.reward_type,
    rewardTrigger: device.reward_trigger,
    brightness: device.brightness,
    autoBrightness: device.ambient_auto,
    reminderEnabled: membership.reminder_enabled,
    reminderTime: stripSeconds(membership.reminder_time, "19:30"),
    firmwareVersion: device.firmware_version,
    hardwareUid: device.hardware_uid ?? null,
    inApp: device.in_app === true,
    days: projection.days,
    dateGrid: projection.dateGrid,
    logicalToday: projection.logicalToday,
    isProjectedBeyondSnapshot: projection.isProjectedBeyondSnapshot,
    needsSnapshotRefresh: projection.needsSnapshotRefresh,
    today: projection.today,
    ...shared.boardModeFields,
  };
}

function mapDeviceRowToSharedBoard(input: {
  celebrationEnabled: boolean;
  celebrationDwellSeconds: number;
  celebrationTransitionSpeed: CelebrationTransitionSpeed;
  celebrationTransition: CelebrationTransitionStyle;
  device: MappableDeviceRow;
  metrics?: DeviceHistoryMetricRow | null;
  ownerAvatarUrl?: string | null;
  ownerName: string;
  snapshot?: RuntimeSnapshotRow | null;
  viewerMembershipId: string;
}): SharedBoard {
  const { celebrationEnabled, celebrationDwellSeconds, celebrationTransition, celebrationTransitionSpeed, device, metrics, ownerAvatarUrl, ownerName, snapshot, viewerMembershipId } = input;
  const shared = projectDeviceRows({ device, metrics, snapshot });
  const { projection } = shared;

  return {
    celebrationEnabled,
    celebrationDwellSeconds,
    celebrationTransitionSpeed,
    celebrationTransition,
    customPalette: { ...shared.customPalette, ...(device.case_color ? { caseColor: device.case_color } : {}) },
    id: device.id,
    viewerMembershipId,
    ownerAvatarUrl: ownerAvatarUrl ?? null,
    ownerName,
    habitName: shared.habitName,
    habitStartedOnLocal: shared.habitStartedOnLocal,
    lastSnapshotAt: shared.lastSnapshotAt,
    recordedDaysTotal: shared.recordedDaysTotal,
    successfulWeeksTotal: shared.successfulWeeksTotal,
    syncState: shared.syncState,
    weeklyTarget: shared.currentWeekTarget,
    weekTargets: projection.weekTargets,
    paletteId: shared.paletteId,
    days: projection.days,
    dateGrid: projection.dateGrid,
    logicalToday: projection.logicalToday,
    today: projection.today,
    ...shared.boardModeFields,
  };
}

/**
 * Picks the snapshot that speaks for a device and records it as last-known.
 * `snapshotCache` is a working copy owned by the caller; this is the only
 * place that writes to it.
 *
 * Order: snapshots older than the truth boundary are ignored; then the one
 * whose activity time equals devices.last_snapshot_at; then the one whose
 * revision equals devices.last_runtime_revision; then the first row given
 * (callers pass newest first). With no valid snapshot at all, the last-known
 * snapshot for the same boundary is used.
 */
function resolveAuthoritativeSnapshotForDevice(
  snapshotCache: Record<string, RuntimeSnapshotRow | undefined>,
  device: MappableDeviceRow,
  snapshots: RuntimeSnapshotRow[],
  metrics?: Pick<DeviceHistoryMetricRow, "history_era_started_at"> | null,
) {
  const truthBoundary = resolveDeviceTruthBoundaryState(device, metrics);
  const validDeviceSnapshots = snapshots.filter(
    (row) =>
      row.device_id === device.id &&
      runtimeSnapshotIsWithinTruthBoundary(
        {
          createdAt: row.created_at ?? null,
          generatedAt: row.generated_at ?? null,
        },
        truthBoundary.validAfter,
      ),
  );

  const cacheResolvedSnapshot = (snapshot: RuntimeSnapshotRow | null) => {
    if (snapshot) {
      snapshotCache[truthBoundary.cacheKey] = snapshot;
    }

    return snapshot;
  };

  if (validDeviceSnapshots.length === 0) {
    return cacheResolvedSnapshot(snapshotCache[truthBoundary.cacheKey] ?? null);
  }

  if (device.last_snapshot_at) {
    const exactTimestampMatch = validDeviceSnapshots.find((row) =>
      timestampsMatch(runtimeSnapshotActivityAt({
        createdAt: row.created_at ?? null,
        generatedAt: row.generated_at ?? null,
      }), device.last_snapshot_at),
    );
    if (exactTimestampMatch) {
      return cacheResolvedSnapshot(exactTimestampMatch);
    }
  }

  if ((device.last_runtime_revision ?? 0) > 0) {
    const revisionMatch = validDeviceSnapshots.find((row) => Number(row.revision) === Number(device.last_runtime_revision));
    if (revisionMatch) {
      return cacheResolvedSnapshot(revisionMatch);
    }
  }

  return cacheResolvedSnapshot(validDeviceSnapshots[0] ?? null);
}

/**
 * Records freshly loaded history metrics as last-known. Rows for devices that
 * are not in `devices` are ignored. Returns the new cache; the input is not
 * changed.
 */
export function rememberHistoryMetrics(
  cache: DeviceMappingCache,
  scope: HistoryMetricsScope,
  devices: MappableDeviceRow[],
  rows: DeviceHistoryMetricRow[],
): DeviceMappingCache {
  const field = historyMetricsCacheField(scope);
  const deviceById = devices.reduce<Record<string, MappableDeviceRow>>((accumulator, device) => {
    accumulator[device.id] = device;
    return accumulator;
  }, {});
  const nextMetrics = { ...cache[field] };

  for (const row of rows) {
    const device = deviceById[row.device_id];
    if (!device) {
      continue;
    }

    nextMetrics[resolveDeviceTruthBoundaryState(device, row).cacheKey] = row;
  }

  return { ...cache, [field]: nextMetrics };
}

/**
 * Last-known history metrics for the given devices, for when the metrics call
 * could not be made. `isComplete` is false when at least one device has no
 * last-known row; shared boards must not render from a partial set.
 */
export function recallHistoryMetrics(
  cache: DeviceMappingCache,
  scope: HistoryMetricsScope,
  devices: MappableDeviceRow[],
): { isComplete: boolean; rows: DeviceHistoryMetricRow[] } {
  const metricsByBoundaryKey = cache[historyMetricsCacheField(scope)];
  const rows = devices.flatMap((device) => {
    const cachedMetrics = metricsByBoundaryKey[resolveDeviceTruthBoundaryState(device).cacheKey];
    return cachedMetrics ? [cachedMetrics] : [];
  });

  return { isComplete: rows.length === devices.length, rows };
}

/**
 * Owned devices, one per membership that carries a device row, in membership
 * order. `claimedSessions` must be newest first; the newest claimed session of
 * a device decides `pendingOnboardingFinalization`.
 */
export function mapOwnedDevices(input: {
  cache: DeviceMappingCache;
  claimedSessions: ClaimedOnboardingSessionRow[];
  currentUserName: string;
  memberships: OwnedMembershipWithDevice[];
  metrics: DeviceHistoryMetricRow[];
  snapshots: RuntimeSnapshotRow[];
}): { cache: DeviceMappingCache; devices: AddOneDevice[] } {
  const { cache, claimedSessions, currentUserName, memberships, metrics, snapshots } = input;
  const snapshotCache = { ...cache.runtimeSnapshotByBoundaryKey };

  const latestClaimedSessionByDeviceId = new Map<string, ClaimedOnboardingSessionRow>();
  for (const row of claimedSessions) {
    if (typeof row.device_id !== "string" || row.device_id.length === 0) {
      continue;
    }

    if (!latestClaimedSessionByDeviceId.has(row.device_id)) {
      latestClaimedSessionByDeviceId.set(row.device_id, row);
    }
  }

  const pendingClaimedDeviceIds = new Set(
    Array.from(latestClaimedSessionByDeviceId.entries())
      .filter(([, row]) =>
        claimedSessionShouldHideDevice({
          finalizedAt: row.finalized_at ?? null,
          flowKind: normalizeDeviceOnboardingFlowKind(row.flow_kind),
        }),
      )
      .map(([deviceId]) => deviceId),
  );
  const metricsByDevice = metrics.reduce<Record<string, DeviceHistoryMetricRow>>((accumulator, row) => {
    accumulator[row.device_id] = row;
    return accumulator;
  }, {});

  const provisionalDevices = memberships.flatMap((membership) => {
    const device = membership.device;
    if (!device) {
      return [];
    }

    const deviceMetrics =
      metricsByDevice[membership.device_id] ??
      cache.ownedHistoryMetricsByBoundaryKey[resolveDeviceTruthBoundaryState(device).cacheKey] ??
      null;

    return [
      mapDeviceRowToAppDevice({
        currentUserName,
        device,
        metrics: deviceMetrics,
        membership,
        snapshot: resolveAuthoritativeSnapshotForDevice(snapshotCache, device, snapshots, deviceMetrics),
      }),
    ];
  });

  // Canonical model: device_runtime_snapshots is the only source of truth for
  // today's cell. Previously we overlaid device_day_states on top, which was
  // the source of the split-truth bug (LEDs vs. app disagreement). Removed
  // 2026-04-19 (Theme 3.3); see Docs/AddOne_V1_Canonical_Spec.md.
  return {
    cache: { ...cache, runtimeSnapshotByBoundaryKey: snapshotCache },
    devices: provisionalDevices.map((device) => ({
      ...device,
      pendingOnboardingFinalization: pendingClaimedDeviceIds.has(device.id),
      pendingOnboardingSessionId: pendingClaimedDeviceIds.has(device.id)
        ? latestClaimedSessionByDeviceId.get(device.id)?.id ?? null
        : null,
    })),
  };
}

/**
 * Shared boards, one per viewer membership that carries a device row, in
 * membership order. Viewer preferences come from the first membership for the
 * device; a board with no owner row is shown as owned by "AddOne User".
 */
export function mapSharedBoards(input: {
  cache: DeviceMappingCache;
  memberships: SharedMembershipWithDevice[];
  metrics: DeviceHistoryMetricRow[];
  owners: SharedBoardOwnerRow[];
  snapshots: RuntimeSnapshotRow[];
}): { boards: SharedBoard[]; cache: DeviceMappingCache } {
  const { cache, memberships, metrics, owners, snapshots } = input;
  const snapshotCache = { ...cache.runtimeSnapshotByBoundaryKey };

  const ownerByDeviceId = owners.reduce<Record<string, { avatarUrl: string | null; name: string; userId: string | null }>>((accumulator, ownerRow) => {
    accumulator[ownerRow.device_id] = {
      avatarUrl: ownerRow.owner_avatar_url ?? null,
      name: ownerRow.owner_display_name ?? "AddOne User",
      userId: ownerRow.owner_user_id ?? null,
    };
    return accumulator;
  }, {});
  const metricsByDeviceId = metrics.reduce<Record<string, DeviceHistoryMetricRow>>((accumulator, row) => {
    accumulator[row.device_id] = row;
    return accumulator;
  }, {});

  const boards = memberships.flatMap((row) => {
    const device = row.device;
    if (!device) {
      return [];
    }

    const deviceMetrics =
      metricsByDeviceId[device.id] ??
      cache.sharedHistoryMetricsByBoundaryKey[resolveDeviceTruthBoundaryState(device).cacheKey] ??
      null;
    const membership = memberships.find((candidate) => candidate.device_id === device.id);

    return [
      {
        ...mapDeviceRowToSharedBoard({
          celebrationDwellSeconds: membership?.celebration_dwell_seconds ?? DEFAULT_CELEBRATION_DWELL_SECONDS,
          celebrationEnabled: membership?.celebration_enabled ?? true,
          celebrationTransition: membership?.celebration_transition ?? DEFAULT_CELEBRATION_TRANSITION,
          celebrationTransitionSpeed: membership?.celebration_transition_speed ?? DEFAULT_CELEBRATION_TRANSITION_SPEED,
          device,
          metrics: deviceMetrics,
          ownerAvatarUrl: ownerByDeviceId[device.id]?.avatarUrl ?? null,
          ownerName: ownerByDeviceId[device.id]?.name ?? "AddOne User",
          viewerMembershipId: membership?.id ?? device.id,
          snapshot: resolveAuthoritativeSnapshotForDevice(snapshotCache, device, snapshots, deviceMetrics),
        }),
        ownerUserId: ownerByDeviceId[device.id]?.userId ?? null,
        boardId: device.board_id ?? null,
      },
    ];
  });

  return {
    boards,
    cache: { ...cache, runtimeSnapshotByBoundaryKey: snapshotCache },
  };
}
