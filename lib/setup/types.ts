// Shared types for browser and USB setup (Docs/plans/r5-browser-setup-design.md, 6).
// Pure TypeScript: no React, no network. Imported by the setup page and, later,
// by the app. The one class here (SetupCloudError) carries no behaviour.

import type { LocalSettings } from "./local";

// The AP contract `POST /session` v1 body, also sent as `setup_provision` over USB.
export interface ProvisionPayload {
  claim_token: string;
  hardware_profile_hint?: string;
  onboarding_session_id: string;
  schema_version: 1;
  wifi_password: string;
  wifi_ssid: string;
}

export type ProvisioningState = "ready" | "busy" | "provisioned" | string;

// `setup_info` result (design 2.3). Fields older firmware lacks are optional.
export interface BoardInfo {
  firmware_version: string | null;
  hardware_profile?: string | null;
  hardware_uid: string | null;
  has_operating_token?: boolean;
  identity_env?: string | null;
  identity_min_firmware_version?: string | null;
  identity_scheme?: string | null;
  identity_state?: string | null;
  last_failure_reason?: string | null;
  // Its settings, on a board that runs without an account.
  local?: LocalSettings | null;
  pending_claim?: boolean;
  protocol?: number;
  provisioning_state?: ProvisioningState | null;
  ready_for_tracking?: boolean;
  registered?: boolean;
  // A clock chip keeps the time while the board has no power.
  rtc_present?: boolean;
  // Runs without an account. Not reported at all: this firmware cannot.
  standalone?: boolean;
  state?: string | null;
  time_set?: boolean;
  wifi_connected?: boolean;
}

export interface ScannedNetwork {
  auth_mode?: string;
  rssi: number;
  secure: boolean;
  ssid: string;
}

export interface ProvisionAck {
  accepted: boolean;
  message?: string | null;
  next_step: string;
}

// The board's answer to setup_local.
export interface LocalAck {
  keepsTime: boolean;
}

// setup_home: where the board is on the home Wi-Fi (no account, no server).
export interface HomeInfo {
  // Its IP address; empty while it is not on the network.
  address: string;
  // Opens its page without the code on the lights; empty without an address.
  key: string;
  // Its own name there, "addone-xxxx.local".
  name: string;
  // The Wi-Fi it has saved; empty: none.
  network: string;
}

export type BoardEventName =
  | "wifi_connecting"
  | "wifi_connected"
  | "wifi_failed"
  | "claim_retry"
  | "claimed"
  | "claim_failed"
  | "reverted"
  | "hotspot_reopened";

// The `reason` the board puts on its own failures (setup_event), in the
// order of ProvisioningCore::Cause. Same table as kCauseWireNames in
// firmware/src/provisioning_core.cpp; tests/setup-machine.test.mjs compares them.
export const BOARD_REASONS = {
  none: "",
  wrongPassword: "wrong_password",
  deadline: "deadline",
  claimRefused: "claim_refused",
  cancelled: "cancelled",
  noNetwork: "no_network",
  storageFailed: "storage_failed",
} as const;

// The board's events in the order of ProvisioningCore::EventKind. claim_retry
// is sent by the claim loop, not the core.
export const CORE_EVENT_NAMES = [
  "wifi_connecting",
  "wifi_connected",
  "wifi_failed",
  "claimed",
  "claim_failed",
  "reverted",
  "hotspot_reopened",
] as const;

export interface BoardEvent {
  event: BoardEventName;
  // wifi_failed / claim_failed only: no more tries for this attempt.
  final?: boolean;
  // A short static text from the board. Mapped to page copy; never shown as is.
  message?: string | null;
  // The board's cause (BOARD_REASONS) on failures and endings; on claim_retry
  // the server's reason (e.g. "session_not_bound"). Optional on both.
  reason?: string | null;
  // The radio's last disconnect reason (ESP-IDF wifi_err_reason_t), e.g. 15
  // (4-way handshake timeout), 201 (no AP found). Any event may carry it.
  wifi_reason?: number;
}

// ESP-IDF disconnect reasons the page words (WIFI_REASON_*).
export const WIFI_REASONS = {
  noApFound: 201,
} as const;

export type SessionStatus = {
  lastError?: string | null;
  status: "pending" | "awaiting_ap" | "awaiting_cloud" | "claimed" | "failed" | "expired" | "cancelled" | string;
};

export type LinkKind = "usb" | "hotspot" | "demo";

export interface BoardLink {
  readonly kind: LinkKind;
  // setup_cancel: the board drops a pending attempt and returns to its saved network.
  cancel(): Promise<void>;
  close(): Promise<void>;
  onEvent(cb: (event: BoardEvent) => void): () => void;
  open(): Promise<BoardInfo>;
  provision(payload: ProvisionPayload): Promise<ProvisionAck>;
  // setup_home. Null: this firmware does not use the home network. A saved
  // network without an address is asked again for a while (it may be joining).
  readHome(): Promise<HomeInfo | null>;
  scanNetworks(): Promise<ScannedNetwork[]>;
  // setup_local: run without an account. `utcSeconds` sets the board's clock.
  setUpLocally(settings: LocalSettings, utcSeconds: number, confirmDate: boolean): Promise<LocalAck>;
  // The parts test: starts the board's bench mode and looks at its clock.
  // `onSignal` hears the button until endTest(). Null: this board has no test now.
  startTest?(utcSeconds: number, onSignal: (signal: TestSignal) => void): Promise<ClockVerdict | null>;
  // Back to setup. When the board does not confirm it, the board is restarted.
  endTest?(): Promise<void>;
}

// "missing": no clock chip answers. "stopped": it answers, but cannot be set or does not run.
export type ClockVerdict = "working" | "missing" | "stopped";
// "open": this board has the test, and it began. "restarted": it started again in the middle of it.
export type TestSignal = "open" | "press" | "hold" | "restarted";

// --- Flashing ----------------------------------------------------------------

export type FlashMode = "qio" | "qout" | "dio" | "dout";
export type FlashFreq = "80m" | "40m" | "26m" | "20m";
export type FlashSize = "1MB" | "2MB" | "4MB" | "8MB" | "16MB";

export type FirmwarePartName = "bootloader" | "partitions" | "boot_app0" | "firmware";

export interface FirmwarePart {
  name: FirmwarePartName;
  offset: number;
  sha256: string;
  size: number;
}

// One release as `manifest.json` describes it (design 4.2).
export interface FirmwareRelease {
  flashFreq: FlashFreq;
  flashMode: FlashMode;
  flashSize: FlashSize;
  // Our partition table as the board stores it at 0x8000 (partitions.bin).
  partitionTable: Uint8Array;
  parts: FirmwarePart[];
  version: string;
}

// What the page read from the board before deciding (design 4.3).
export interface ProbeResult {
  // The chip's own address, burnt in at the factory: tells two boards apart.
  // null when it was not read.
  chipId?: string | null;
  // Every text line the board printed during the 3 s listen.
  bootLines: string[];
  // setup_info or device_info result, when the board answered one.
  info?: Partial<BoardInfo> | null;
  // Bytes read at 0x8000 (0xC00 of them); null when the read failed.
  partitionTable: Uint8Array | null;
  // A second read of the table, taken when the first did not match ours: a
  // mismatch counts only when both reads agree.
  partitionTableReread?: Uint8Array | null;
  // Bytes read from 0x9000 to 0xE000; null when the read failed.
  storage: Uint8Array | null;
}

export type FlashPlanKind =
  | "install" // fresh or unidentified: write all four parts
  | "update" // AddOne board, older firmware: write without erase
  | "none" // same version, or the owner's own firmware: nothing to write unless asked
  | "newer" // the board is newer than the release: nothing to write, the older one needs an erase
  | "probe_incomplete"; // a read failed: retry the probe, decide nothing

// may_have_account: the release has no server and the board may belong to an account.
export type FlashWarning = "grows_slots" | "identity_env_not_prod" | "may_have_account" | "own_firmware" | "own_layout" | "version_unknown";

export interface FlashPlan {
  // "Start fresh (erase)" may be offered (always true unless the probe failed).
  eraseOffered: boolean;
  // Erase ticked by default.
  erasePreTicked: boolean;
  // Erase cannot be unticked (partition table differs).
  eraseRequired: boolean;
  flashFreq: FlashFreq;
  flashMode: FlashMode;
  flashSize: FlashSize;
  // Ask the user to choose between keeping and erasing unidentified data.
  askKeepOrErase: boolean;
  addOneSeen: boolean;
  boardVersion: string | null;
  kind: FlashPlanKind;
  parts: FirmwarePart[];
  releaseVersion: string;
  // probe_incomplete only: what to do before planning again.
  retry: "read_again" | "reread_table" | null;
  warnings: FlashWarning[];
}

export interface Flasher {
  flash(plan: FlashPlan, options: { erase: boolean }, onProgress: (fraction: number) => void): Promise<void>;
  probe(): Promise<ProbeResult>;
}

// --- Cloud ---------------------------------------------------------------------

export type SetupFlowKind = "onboarding" | "recovery";

// What the cloud may need to know about the board when a session starts.
export interface SessionContext {
  hardwareProfile?: string | null;
  hardwareUid?: string | null;
}

// Why a cloud step failed, when the machine must act on it:
//   signed_out      the sign-in ended (expired or signed out): sign in again;
//   not_in_account  a set-up board that is not in this account (design 1.2).
//   board_limit     the account has as many boards as it can have;
//   not_owner       the habit step's board is not this account's to name (given
//                   away or removed): trying again cannot help;
//   session_gone    the habit step's session is gone or not claimed.
//   simple_unsupported  the habit step asked for Simple and the cloud said this
//                   board cannot do it yet (old firmware, recipe_engine 0):
//                   Goal still works.
// Anything else is a plain Error.
export type SetupCloudFailure = "signed_out" | "not_in_account" | "board_limit" | "not_owner" | "session_gone" | "simple_unsupported";

export class SetupCloudError extends Error {
  constructor(
    public readonly reason: SetupCloudFailure,
    message?: string,
  ) {
    super(message ?? reason);
    this.name = "SetupCloudError";
  }
}

// A new board that was claimed but whose habit was never named: the app
// hides such a board until its session is finalized.
export interface UnfinishedSetup {
  deviceId: string;
  // The board's ID (AK_...), from the owner-only devices read.
  hardwareUid?: string | null;
  sessionId: string;
}

// The habit as the page saves it (lib/setup/habit.ts checks it).
export interface HabitToSave {
  name: string;
  // null: Simple (no goal). 1..7: Goal.
  weeklyTarget: number | null;
}

export interface SetupCloud {
  bind(sessionId: string, hardwareUid: string): Promise<void>;
  // Start over: the session ends in the cloud too. Optional; errors are ignored.
  cancelSession?(sessionId: string): Promise<void>;
  createSession(flow: SetupFlowKind, context?: SessionContext): Promise<{ claimToken: string; sessionId: string }>;
  // The habit step (optional: a cloud without them fails that step).
  // finalizeSession: complete_device_onboarding_session, safe to repeat.
  finalizeSession?(sessionId: string): Promise<void>;
  // The newest unfinished new-board setup of the signed-in account, or null.
  // hardwareUid: only that board's.
  findUnfinishedSetup?(hardwareUid?: string): Promise<UnfinishedSetup | null>;
  markWaiting(sessionId: string): Promise<void>;
  // Whether the signed-in account owns this board. Asked before an erase.
  ownsBoard?(hardwareUid: string): Promise<boolean>;
  // A board started over and claimed by the same account: puts its saved habit
  // and days back and finishes the setup. False: nothing saved, name a habit.
  // ask: the board has days of its own; "ask" comes back and nothing is sent.
  restoreDays?(sessionId: string, options?: { ask?: boolean }): Promise<boolean | "ask" | "app">;
  // The answer to that: the board's own days stay, the earlier ones are not sent.
  keepDays?(sessionId: string): Promise<void>;
  // update_active_habit_metadata_from_app for the session's claimed board, safe to repeat.
  // `saved`: the mode as the cloud's answer gives it (recipe_id), when it does.
  saveHabit?(sessionId: string, habit: HabitToSave, dayReset?: string): Promise<{ deviceId: string; saved?: { weeklyTarget: number | null } }>;
  // The newest of these sessions the board has claimed and nobody finished, or null.
  findClaimed?(sessionIds: string[]): Promise<string | null>;
  // earlier: sessions sent to the board before this one. A claim of one of them
  // is reported too, with its id: the board may finish the first after all.
  watchSession(sessionId: string, cb: (status: SessionStatus, sessionId?: string) => void, earlier?: string[]): () => void;
}
