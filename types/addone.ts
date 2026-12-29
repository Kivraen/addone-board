import type { BoardArtReport } from "@/lib/board-art/settings";

export type SyncState = "online" | "syncing" | "offline";
export type DeviceHistoryFreshnessState = "fully_settled" | "mirror_pending" | "projected_stale";
export type RewardType = "clock" | "paint";
export type RewardTrigger = "daily" | "weekly";
export type PixelGridMode = "display" | "edit" | "preview" | "shared";
export type PixelCellState = "future" | "socket" | "done" | "weekSuccess" | "weekFail";
export type WeekStart = "locale" | "monday" | "sunday";
/** Simple: one pixel per day, no goal. Goal: a weekly goal (the board's original behaviour). */
export type BoardMode = "simple" | "goal";
export type DeviceRecoveryState = "ready" | "needs_recovery" | "recovering";
export type DeviceAccountRemovalState = "active" | "pending_device_reset" | "removed";
export type DeviceAccountRemovalMode = "remote_reset_remove" | "account_only_remove";
export type DeviceOnboardingStatus = "awaiting_ap" | "awaiting_cloud" | "claimed" | "expired" | "cancelled" | "failed";
export type DeviceOnboardingFlowKind = "onboarding" | "recovery";
export type DeviceApProvisioningState = "ready" | "busy" | "provisioned";
export type DeviceApProvisioningNextStep = "connect_to_cloud" | "retry";
export type SetupFlowKind = "onboarding" | "recovery";
export type SetupFlowStage =
  | "intro"
  | "join_device_ap"
  | "scan_home_wifi"
  | "choose_home_wifi"
  | "reconnecting_board"
  | "restoring_board"
  | "success"
  | "failure";
export type SetupFlowFailureCode =
  | "ap_not_joined"
  | "wifi_join_failed"
  | "scan_empty"
  | "cloud_claim_timeout"
  | "restore_failed"
  | "session_stale"
  | "board_not_confirmed";
export type SetupFlowProgressState = "active" | "complete" | "pending";
export type DeviceFirmwareOtaState =
  | "requested"
  | "downloading"
  | "downloaded"
  | "verifying"
  | "staged"
  | "rebooting"
  | "pending_confirm"
  | "succeeded"
  | "failed_download"
  | "failed_verify"
  | "failed_stage"
  | "failed_boot"
  | "rolled_back"
  | "recovery_needed"
  | "blocked";
export type DeviceFirmwareInstallPolicy = "user_triggered" | "auto_apply";
export type DeviceFirmwareProofScenario = "no-update" | "available" | "in-progress" | "failed" | "succeeded";

export interface EmailPreferences {
  allNonServiceEmailEnabled: boolean;
  boardProgressEnabled: boolean;
  habitCoachingEnabled: boolean;
  productNewsEnabled: boolean;
  source: string;
  updatedAt: string | null;
  userId: string;
}

export interface EmailPreferencesUpdate {
  allNonServiceEmailEnabled: boolean;
  boardProgressEnabled: boolean;
  habitCoachingEnabled: boolean;
  productNewsEnabled: boolean;
}

export interface DeviceApScannedNetwork {
  authMode?: string | null;
  rssi: number | null;
  secure: boolean;
  ssid: string;
}

export interface BoardPalette {
  id: string;
  name: string;
  dayOn: string;
  weekSuccess: string;
  weekFail: string;
  socket: string;
  socketEdge: string;
  rewardPrimary: string;
  rewardSecondary: string;
  /** On the boards of others: what the case was printed in. Never sent to a board. */
  caseColor?: string;
}

export interface TodayPointer {
  weekIndex: number;
  dayIndex: number;
}

export interface AddOneDevice {
  accountRemovalDeadlineAt: string | null;
  accountRemovalMode: DeviceAccountRemovalMode | null;
  accountRemovalRequestedAt: string | null;
  accountRemovalState: DeviceAccountRemovalState;
  boardId: string | null;
  dailyMinimum: string;
  id: string;
  name: string;
  ownerName: string;
  // When this account became the board's owner (owner membership). Orders the home pages,
  // oldest first (lib/owned-boards.ts). Null when unknown; absent for shared boards.
  ownedSince?: string | null;
  recoveryState: DeviceRecoveryState;
  syncState: SyncState;
  isLive: boolean;
  lastSnapshotAt: string | null;
  /** When the days shown here were reported: the snapshot's own time. Null before the first one; absent for shared boards. */
  lastReportAt?: string | null;
  lastSeenAt?: string | null;
  lastSyncAt?: string | null;
  runtimeRevision: number;
  weeklyTarget: number;
  weekTargets: number[] | null;
  weekStart: WeekStart;
  timezone: string;
  resetTime: string;
  nextResetLabel: string;
  paletteId: string;
  customPalette?: Partial<BoardPalette>;
  /** What the case was printed in, null for speckled white. Missing from a server that doesn't know it. */
  caseColor?: string | null;
  rewardEnabled: boolean;
  rewardType: RewardType;
  rewardTrigger: RewardTrigger;
  brightness: number;
  autoBrightness: boolean;
  reminderEnabled: boolean;
  reminderTime: string;
  firmwareVersion: string;
  // The board's hardware_uid as the cloud records it (owners only; viewers
  // and demo boards have null). The hotspot Wi-Fi change compares it to /info.
  hardwareUid?: string | null;
  /** A habit without a board (devices.in_app): the cloud keeps its days, so nothing about Wi-Fi, light or firmware applies. */
  inApp?: boolean;
  habitStartedOnLocal: string | null;
  historyEraStartedAt: string | null;
  recordedDaysTotal: number;
  successfulWeeksTotal: number;
  days: boolean[][];
  dateGrid?: string[][];
  logicalToday: string;
  isProjectedBeyondSnapshot: boolean;
  needsSnapshotRefresh: boolean;
  pendingOnboardingFinalization?: boolean;
  /** The claimed setup that was never finished, when pendingOnboardingFinalization is set. */
  pendingOnboardingSessionId?: string | null;
  today: TodayPointer;
  /** The mode the board confirms (snapshot settings.recipe). Absent = Goal. */
  boardMode?: BoardMode;
  /** Era start the Simple layout counts from (snapshot settings.anchor_date). */
  anchorDate?: string | null;
  /** 1 when the board's firmware can switch modes (snapshot settings.recipe_caps). */
  recipeCaps?: number;
  /** 1 when the board's firmware has the newer friend animations (snapshot settings.animation_caps). */
  animationCaps?: number;
  /** The board follows every time zone, not only the short list (snapshot settings.tz_table). */
  knowsTimeZones?: boolean;
  /** 1 when the board can show art after a check-in (snapshot settings.art_caps). */
  artCaps?: number;
  /** The board blinks for a nudge until a press; from artCaps 2 on (snapshot settings.nudge). */
  nudgeBlinks?: boolean;
  /** The nudge whose light a press stopped, by its id. */
  nudgeStopped?: string | null;
  /** What the board reports it does after a check-in (snapshot settings.art). */
  art?: BoardArtReport | null;
  /** Days from the board's dated day log, by local date. The 21x7 `days` grid wins where both have a date. */
  dayLog?: Record<string, boolean> | null;
}

export interface PendingDeviceMirrorState {
  boardMode?: BoardMode;
  currentWeekStart?: string | null;
  dailyMinimum?: string;
  /**
   * The board's revision the change was made on. A newer one has the change in it, together with
   * whatever else happened, so from then on the board itself is shown.
   */
  madeOnRevision?: number;
  /** Simple history edits older than the 21x7 grid, by local date. */
  dayLog?: Record<string, boolean>;
  days?: boolean[][];
  habitStartedOnLocal?: string | null;
  name?: string;
  recordedDaysTotal?: number;
  successfulWeeksTotal?: number;
  weeklyTarget?: number;
  weekTargets?: number[] | null;
}

export interface TodayToggleSnapshot {
  days: boolean[][];
  recordedDaysTotal: number;
  successfulWeeksTotal: number;
}

export interface TodayToggleSession {
  desiredState: boolean;
  localDate: string;
  phase: "applying" | "awaiting_confirmation" | "confirmed" | "reverting";
  startedAt: number;
  confirmedAt?: number | null;
  optimisticSnapshot: TodayToggleSnapshot;
  rollbackSnapshot: TodayToggleSnapshot;
}

export interface Board {
  id: string;
  ownerUserId: string;
  activeHistoryEra: number;
  archivedAt: string | null;
  historyEraStartedAt: string | null;
}

export interface BoardBackup {
  id: string;
  boardId: string;
  backupDay?: string;
  boardDays: boolean[][];
  currentWeekStart: string;
  historyEra?: number;
  weekTargets?: number[] | null;
  todayRow: number;
  backedUpAt: string;
  sourceDeviceId: string | null;
  sourceSnapshotRevision: number;
  sourceSnapshotHash: string | null;
}

export interface RestoreCandidate {
  backupId: string;
  boardId: string;
  boardName: string;
  backedUpAt: string;
  sourceDeviceId: string | null;
  sourceDeviceName: string | null;
}

export interface OnboardingRestoreSource {
  boardId: string | null;
  capturedAt: string;
  dateGrid?: string[][];
  days: boolean[][];
  habitStartedOnLocal: string | null;
  logicalToday: string;
  recordedDaysTotal: number;
  sourceRuntimeRevision: number;
  successfulWeeksTotal: number;
  today: TodayPointer;
  weekTargets: number[] | null;
  /** The board's mode and era start, as its snapshot reported them (left out for old boards). */
  boardMode?: BoardMode;
  anchorDate?: string | null;
  recipeCaps?: number;
  /** Dated days from the snapshot's day log (left out when the board sent none). */
  dayLog?: Record<string, boolean> | null;
  settings: {
    autoBrightness: boolean;
    brightness: number;
    customPalette?: Partial<BoardPalette>;
    dailyMinimum: string;
    name: string;
    paletteId: string;
    resetTime: string;
    rewardEnabled: boolean;
    rewardTrigger: RewardTrigger;
    rewardType: RewardType;
    timezone: string;
    weeklyTarget: number;
  };
  sourceDeviceId: string;
  sourceDeviceName: string;
}

export type RestoreChoice = "restore" | "fresh";
export type ResetFlowState = "idle" | "confirming" | "queued";
export type CelebrationTransitionStyle =
  | "column_wipe"
  | "reverse_wipe"
  | "center_split"
  | "top_drop"
  | "diagonal_wave"
  | "constellation"
  | "bottom_rise"
  | "edge_close"
  | "reverse_diagonal"
  | "matrix_rain"
  | "venetian"
  | "pulse_ring"
  | "laser_scan"
  | "spiral_collapse"
  | "glitch_overwrite"
  | "comet_overwrite"
  | "rearrange"
  | "plus_one"
  | "fireworks"
  | "heartbeat"
  | "gravity"
  | "slot_machine"
  | "black_hole"
  | "water_drop"
  | "equalizer"
  | "snake"
  | "shooting_stars"
  | "aurora";
export type CelebrationTransitionSpeed = "very_fast" | "fast" | "balanced" | "slow" | "even_slower";

export interface SharedBoard {
  celebrationEnabled: boolean;
  celebrationDwellSeconds: number;
  celebrationTransitionSpeed: CelebrationTransitionSpeed;
  celebrationTransition: CelebrationTransitionStyle;
  customPalette: Partial<BoardPalette>;
  id: string;
  viewerMembershipId: string;
  /** The owner's user id and the board id, when the shared-board read has them (cloud); the Friends card links to the person page through them. */
  ownerUserId?: string | null;
  boardId?: string | null;
  ownerAvatarUrl?: string | null;
  /**
   * "community" for a board followed through the community
   * (list_following_boards: polled, no device id, flash through
   * set_follow_flash); "legacy" or absent for a share-code board (live).
   */
  source?: "legacy" | "community";
  /** The owner's handle, when the read gives it (community boards). */
  ownerHandle?: string | null;
  ownerName: string;
  habitName: string;
  habitStartedOnLocal: string | null;
  syncState: SyncState;
  lastSnapshotAt?: string | null;
  /**
   * Community boards only: when a day was last changed. Their picture has no
   * time zone, so lib/community/today.ts needs it to know whether "today" is.
   */
  lastActivityAt?: string | null;
  /** Community boards I follow: the hour of the last check-in. A report alone doesn't move it. */
  lastCheckInAt?: string | null;
  recordedDaysTotal: number;
  successfulWeeksTotal: number;
  weeklyTarget: number;
  weekTargets: number[] | null;
  paletteId: string;
  days: boolean[][];
  dateGrid?: string[][];
  logicalToday: string;
  today: TodayPointer;
  boardMode?: BoardMode;
  anchorDate?: string | null;
  recipeCaps?: number;
  dayLog?: Record<string, boolean> | null;
}

export interface DeviceFirmwareReleaseSummary {
  firmwareVersion: string;
  installPolicy: DeviceFirmwareInstallPolicy;
  minimumAppVersion: string | null;
  minimumConfirmedFirmwareVersion: string | null;
  releaseId: string;
}

export interface DeviceFirmwareUpdateSummary {
  availabilityReason: string;
  availableRelease: DeviceFirmwareReleaseSummary | null;
  canRequestUpdate: boolean;
  confirmedReleaseId: string | null;
  currentFirmwareChannel: string | null;
  currentFirmwareVersion: string;
  currentState: DeviceFirmwareOtaState | null;
  deviceId: string;
  lastFailureCode: string | null;
  lastFailureDetail: string | null;
  lastReportedAt: string | null;
  lastRequestedAt: string | null;
  otaCompletedAt: string | null;
  otaStartedAt: string | null;
  reportedFirmwareVersion: string | null;
  targetReleaseId: string | null;
  updateAvailable: boolean;
}

export interface DeviceViewer {
  approvedAt: string | null;
  avatarUrl?: string | null;
  displayName: string;
  membershipId: string;
  userId: string;
}

export interface DeviceShareRequest {
  createdAt: string;
  id: string;
  requesterAvatarUrl?: string | null;
  requesterDisplayName: string;
  requesterUserId: string;
  status: "pending" | "approved" | "rejected" | "cancelled";
}

export interface DeviceSharingState {
  code: string | null;
  pendingRequests: DeviceShareRequest[];
  viewers: DeviceViewer[];
}

export interface SocialProfile {
  avatarUrl: string | null;
  displayName: string;
  firstName: string | null;
  lastName: string | null;
  updatedAt: string | null;
  userId: string;
  username: string | null;
}

export interface SocialProfilePhotoAsset {
  mimeType?: string | null;
  uri: string;
}

export interface SocialProfileUpdateInput {
  avatarAsset?: SocialProfilePhotoAsset | null;
  clearAvatar?: boolean;
  firstName: string;
  lastName: string;
  username: string;
}

export interface HighlightTarget {
  row: number;
  col: number;
}

export interface DeviceOnboardingSession {
  id: string;
  claimToken?: string | null;
  claimTokenPrefix: string;
  claimedAt: string | null;
  createdAt: string;
  deviceId: string | null;
  expiresAt: string;
  finalizedAt: string | null;
  flowKind: DeviceOnboardingFlowKind;
  hardwareProfileHint: string | null;
  isExpired: boolean;
  lastError: string | null;
  status: DeviceOnboardingStatus;
  waitingForDeviceAt: string | null;
}

export interface SetupFlowFailureState {
  code: SetupFlowFailureCode;
  message: string;
  retryable: boolean;
  title: string;
}

export interface SetupFlowOverlayState {
  body: string;
  title: string;
  tone: "error" | "neutral" | "success";
}

export interface SetupFlowProgressRow {
  key: "submit" | "join" | "restore" | "finish";
  label: string;
  state: SetupFlowProgressState;
}

export interface ApProvisioningDraft {
  /** The name came from the board's own list, not from the keyboard. */
  isPicked?: boolean;
  wifiPassword: string;
  wifiSsid: string;
}

export interface ApProvisioningPayload {
  schema_version: 1;
  claim_token: string;
  hardware_profile_hint: string | null;
  onboarding_session_id: string;
  wifi_password: string;
  wifi_ssid: string;
}

export interface ApProvisioningRequest {
  endpoint: string;
  method: "POST";
  payload: ApProvisioningPayload;
}

export interface ApProvisioningValidationResult {
  errors: {
    claimToken?: string;
    onboardingSessionId?: string;
    wifiPassword?: string;
    wifiSsid?: string;
  };
  isValid: boolean;
}

export interface DeviceApProvisioningInfo {
  device_ap_ssid: string;
  failure_code?: SetupFlowFailureCode | null;
  firmware_version: string | null;
  hardware_profile: string | null;
  // R2 firmware only; null on older firmware or when malformed.
  hardware_uid?: string | null;
  identity_scheme?: string | null;
  last_failure_reason?: string | null;
  provisioning_state: DeviceApProvisioningState;
  schema_version: 1;
}

export interface DeviceApProvisioningResponse {
  accepted: boolean;
  message?: string | null;
  next_step: DeviceApProvisioningNextStep;
  reboot_required: boolean;
  schema_version: 1;
}

export interface DeviceApNetworkScanResponse {
  networks: DeviceApScannedNetwork[];
  schema_version: 1;
}

export interface HistoryDraftUpdate {
  isDone: boolean;
  localDate: string;
}

export interface DeviceSettingsPatch {
  ambient_auto?: boolean;
  /** Only with update_active_habit_metadata_from_app: the mode to switch to. */
  recipe_id?: "simple" | "weekly_goal";
  brightness?: number;
  day_reset_time?: string;
  name?: string;
  palette_custom?: Partial<BoardPalette>;
  palette_preset?: string;
  reward_enabled?: boolean;
  reward_trigger?: RewardTrigger;
  reward_type?: RewardType;
  timezone?: string;
  weekly_target?: number;
}
