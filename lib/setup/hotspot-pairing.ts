// The phone's hotspot setup over `p256-commit-sas-v1` (Docs/plans/
// r5-browser-setup-design.md 3.2 and 3.4): the downgrade guard, the transport
// to the board's hotspot and the controller that drives PairingAttempts /
// PhonePairing (lib/setup/pairing.ts), plus one plain view model for the
// screens. No React and no I/O of its own: HTTP, time and crypto come in.
//
//   Connect tap -> GET /info -> decideHotspotPath()
//     pair            -> POST pair -> POST reveal (identical body on an HTTP
//                        retry) -> digits -> They match -> status polls (one in
//                        flight, <= 1 s each, at least one a second, a fresh
//                        nonce each) -> the board's MAC-valid `confirmed` ->
//                        sealSession -> POST session (schema_version 2)
//     update_over_usb -> new setup, no pairing on /info: nothing is sent
//     plaintext_after_warning -> owned board on old firmware: the person
//                        taps Continue, then the hook sends the v1 body
//     refuse          -> "This network does not look like your board."
//
// It never starts a pairing by itself: the first one needs the Connect tap,
// every later one the Try again tap (retryAfterPersonTap("person_tap")).
//
// Never log bodies, keys, nonces, pair_id, the code, the Wi-Fi password or
// the claim token. `log` gets event names and small enums/numbers only.

import { checkProvisioningPayload } from "../ap-provisioning-codec";
import { normalizeHardwareUid } from "../device-session-binding";
import { compareFirmwareVersions } from "./firmware-plan";
import {
  PAIR_ANSWER_TIMEOUT_MS,
  PAIRING_PATHS,
  PAIRING_SCHEME,
  PairingAttempts,
  type PairingCrypto,
  type PairingFailure,
  PairingStateError,
  type PhonePairing,
  REVEAL_ANSWER_TIMEOUT_MS,
  type SessionRequestBody,
  SEND_MARGIN_MS,
  SEND_WINDOW_MS,
  type StatusPoll,
  isValidHardwareUid,
} from "./pairing";

// --- Constants ---------------------------------------------------------------------------

export const HOTSPOT_INFO_PATH = "/api/v1/provisioning/info";
export const HOTSPOT_PATHS = { info: HOTSPOT_INFO_PATH, ...PAIRING_PATHS } as const;

// The /info key that names the pairing scheme. The design (3.4) says "/info
// offers p256-commit-sas-v1" but does not name the key; this is the app's
// choice, next to `identity_scheme`. Must match the firmware.
export const INFO_PAIRING_SCHEME_KEY = "pairing_scheme";
export const INFO_PAIR_READY_KEY = "pair_ready";

// The first firmware label that answers p256-commit-sas-v1: dev and beta
// builds are 2.0.0-beta.25, the prod and public release is 2.0.0 (owner
// decision, 2026-12-13), which sorts above it. A value too low only refuses
// plaintext more often; a value too high would let a fake hotspot get the old
// plaintext path.
export const FIRST_PAIRING_FIRMWARE_VERSION = "2.0.0-beta.25";

// The first firmware that reports `hardware_uid` in /info (R2). Shipped
// boards up to 2.0.0-beta.23 send none; for an owned board whose cloud
// version is below this, a missing uid is expected (design 3.4, Revision 9).
export const FIRST_HARDWARE_UID_FIRMWARE_VERSION = "2.0.0-beta.24";

export const USB_SETUP_URL = "https://app.justadd.one/setup/";

export const INFO_TIMEOUT_MS = 5_000;
// Each status poll is timed out at this (<= 1 s, design 3.2 wiring).
export const STATUS_POLL_TIMEOUT_MS = 900;
// A new poll goes out this long after the last one was sent (or at once when
// that one ends later), so polls go out at least once a second.
export const STATUS_POLL_INTERVAL_MS = 500;
// One reveal HTTP try; retries send revealBody() inside the 10 s reveal window.
export const REVEAL_TRY_TIMEOUT_MS = 4_000;
export const REVEAL_MAX_TRIES = 3;
export const SESSION_TIMEOUT_MS = 10_000;
// After a 503 `not_available` (the board is busy with an update check, a
// reset or QA; it keeps the confirmed pairing's send window) the identical
// sealed body is sent again after this pause, inside the send window.
export const SESSION_RETRY_DELAY_MS = 2_000;
// How often the controller re-reads the pairing's clocks (mayPress freshness,
// canConfirmDigits, local deadlines).
export const VIEW_TICK_MS = 200;

// --- Transport ---------------------------------------------------------------------------

export interface HotspotRequest {
  body?: unknown;
  method: "GET" | "POST";
  path: string;
  query?: Record<string, string>;
  // Aborted when the request's deadline passes or the flow is cancelled.
  signal?: AbortSignal;
  timeoutMs: number;
}

export interface HotspotResponse {
  body: unknown;
  status: number;
}

// Resolves with any HTTP answer (2xx or not); rejects with a
// HotspotNetworkError when there was no answer.
export type HotspotHttp = (request: HotspotRequest) => Promise<HotspotResponse>;

export class HotspotNetworkError extends Error {
  constructor(public readonly kind: "network" | "timeout") {
    super(kind === "timeout" ? "The board did not answer in time." : "The board could not be reached.");
    this.name = "HotspotNetworkError";
  }
}

export interface HotspotClock {
  clearTimeout(handle: unknown): void;
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
}

// --- /info -------------------------------------------------------------------------------

export interface HotspotBoardInfo {
  firmwareVersion: string | null;
  // Exactly as the board sent it (not trimmed): T and the cloud bind use it.
  hardwareUid: string | null;
  pairReady: boolean | null;
  // Exactly as sent; only PAIRING_SCHEME counts as pairing.
  pairingScheme: string | null;
}

export function readHotspotBoardInfo(body: unknown): HotspotBoardInfo | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  return {
    firmwareVersion: text(record.firmware_version),
    hardwareUid: text(record.hardware_uid),
    pairReady: typeof record[INFO_PAIR_READY_KEY] === "boolean" ? (record[INFO_PAIR_READY_KEY] as boolean) : null,
    pairingScheme: text(record[INFO_PAIRING_SCHEME_KEY]),
  };
}

// --- Downgrade guard (3.4) ------------------------------------------------------------------

export interface CloudBoardRecord {
  firmwareVersion: string | null;
  hardwareUid: string | null;
}

export type HotspotSetupContext =
  | { kind: "new_setup" }
  | { cloud: CloudBoardRecord; kind: "owned_wifi_change" };

export type HotspotRefusal =
  | "bad_hardware_uid" // pairing offered, but the uid cannot be used for T and the bind
  | "cloud_says_pairing" // owned: the cloud's version has pairing, /info does not offer it
  | "cloud_version_unknown" // owned: the cloud's version cannot be read, so plaintext is not allowed
  | "hardware_uid_changed" // a later /info in this run names another board
  | "hardware_uid_mismatch" // owned: /info names a board, the cloud record names none (or /info's is not exact)
  | "replacement_board" // owned: /info names another well-formed board than the cloud record
  | "hardware_uid_missing" // owned: /info names no board, and the cloud's version should have sent one
  | "pairing_seen_before"; // this run saw pairing, now /info lacks it

export type HotspotPath =
  | { hardwareUid: string; kind: "pair"; pairReady: boolean | null }
  | { kind: "update_over_usb" }
  | { hardwareUid: string; kind: "plaintext_after_warning" }
  | { kind: "refuse"; reason: HotspotRefusal };

export interface HotspotRunFacts {
  // The uid this run already pairs with (null before the first pairing).
  hardwareUid: string | null;
  // Some /info of this run offered PAIRING_SCHEME.
  pairingSeen: boolean;
}

// true: the cloud's recorded version has pairing; false: older; null: unreadable.
export function cloudVersionHasPairing(firmwareVersion: string | null | undefined): boolean | null {
  const order = compareFirmwareVersions(firmwareVersion, FIRST_PAIRING_FIRMWARE_VERSION);
  return order === null ? null : order >= 0;
}

// The uid string used for T is the one sent to the cloud bind; it must pass both checks unchanged.
export function isPairingHardwareUid(value: unknown): value is string {
  return isValidHardwareUid(value) && normalizeHardwareUid(value) === value;
}

export function decideHotspotPath(
  info: HotspotBoardInfo,
  context: HotspotSetupContext,
  run: HotspotRunFacts = { hardwareUid: null, pairingSeen: false },
): HotspotPath {
  const offersPairing = info.pairingScheme === PAIRING_SCHEME; // exact string only
  const uid = info.hardwareUid;

  if (run.hardwareUid !== null && uid !== run.hardwareUid) {
    return { kind: "refuse", reason: "hardware_uid_changed" };
  }

  // Wi-Fi recovery on another board (a replacement): the cloud (R2 redeem)
  // refuses a recovery session claimed by a board other than the one it
  // names (session_bound_to_other_board), so nothing is sent; the person is
  // handed over to onboarding, which sets the new board up.
  if (
    context.kind === "owned_wifi_change" &&
    context.cloud.hardwareUid !== null &&
    isPairingHardwareUid(uid) &&
    uid !== context.cloud.hardwareUid
  ) {
    return { kind: "refuse", reason: "replacement_board" };
  }

  // Pairing offered -> pair (new setup, or the owned board itself).
  if (offersPairing) {
    if (!isPairingHardwareUid(uid)) return { kind: "refuse", reason: "bad_hardware_uid" };
    if (context.kind === "owned_wifi_change" && uid !== context.cloud.hardwareUid) {
      return { kind: "refuse", reason: "hardware_uid_mismatch" };
    }
    return { hardwareUid: uid, kind: "pair", pairReady: info.pairReady };
  }

  // No pairing (absent or an unknown scheme name).
  if (run.pairingSeen) return { kind: "refuse", reason: "pairing_seen_before" };
  if (context.kind === "new_setup") return { kind: "update_over_usb" };

  const cloudUid = context.cloud.hardwareUid;
  if (uid === null) {
    // Shipped firmware (below FIRST_HARDWARE_UID_FIRMWARE_VERSION) sends no
    // uid: plaintext after the warning, bound with the cloud's uid. An evil
    // twin gains nothing here: it could copy the uid or leave it out anyway.
    const uidEra = compareFirmwareVersions(context.cloud.firmwareVersion, FIRST_HARDWARE_UID_FIRMWARE_VERSION);
    if (uidEra === null) return { kind: "refuse", reason: "cloud_version_unknown" };
    if (uidEra >= 0 || cloudUid === null) return { kind: "refuse", reason: "hardware_uid_missing" };
    return { hardwareUid: cloudUid, kind: "plaintext_after_warning" };
  }
  if (cloudUid === null || uid !== cloudUid) return { kind: "refuse", reason: "hardware_uid_mismatch" };

  const hasPairing = cloudVersionHasPairing(context.cloud.firmwareVersion);
  if (hasPairing === null) return { kind: "refuse", reason: "cloud_version_unknown" };
  if (hasPairing) return { kind: "refuse", reason: "cloud_says_pairing" };
  return { hardwareUid: uid, kind: "plaintext_after_warning" };
}

// --- Copy (3.2 table, 3.4) ------------------------------------------------------------------

export const DONT_PRESS = "Don't press the button.";
export const DONT_PRESS_YET = "Don't press yet.";

export const PAIRING_COPY = {
  busyMoment: "Don't press the button. The board is busy. Tap Try again in a moment.",
  checking: "Don't press the button. Checking the board…",
  connecting: "Don't press the button. Connecting to the board…",
  interference: "Don't press the button. Someone nearby may be interfering. Set it up over USB.",
  interrupted: "Don't press the button. Pairing was interrupted. Tap Try again.",
  mismatch: "Don't press the button. Someone nearby may be imitating your board. Move closer, or set it up over USB.",
  notYourBoard: "This network does not look like your board. Move closer and try again, or use USB.",
  // Recovery reached another board than the one being recovered.
  otherBoard: "This is a different board from the one you are recovering. Set it up as a new board instead.",
  plaintextWarning:
    "Your board's firmware is old; your Wi-Fi password will be sent unprotected. Update it over USB to avoid this.",
  // One copy for new and owned boards: the firmware re-arms an owned board in
  // Wi-Fi recovery on a power-on boot too (it remembers recovery was opened).
  replug: "Don't press the button. Unplug the board, plug it back in, then tap Try again.",
  // The session POST got 409 busy and the sealed body may still be sent.
  sessionBusy: "Don't press the button. The board is busy. Wait a moment, then tap Try again.",
  // The details break a board rule (lib/ap-provisioning-codec.ts): nothing was sent.
  payloadInvalid:
    "Don't press the button. The board can't use these Wi-Fi details. Go back, check the network name and password, then tap Connect.",
  sending: "Don't press the button. Sending your Wi-Fi details…",
  sessionFailed:
    "Don't press the button. The board did not take the Wi-Fi details. Unplug the board, plug it back in, then tap Try again.",
  stopped: "Don't press the button. Pairing stopped. Tap Try again.",
  stoppedAnswering:
    "Don't press the button. The board stopped answering. Check you are still on the AddOne network, then tap Try again.",
  updateOverUsb: "This board needs a firmware update first. Update it over USB at app.justadd.one/setup.",
} as const;

export function digitsQuestion(code: string): string {
  return `Does the board show ${code}?`;
}

export function pressInstruction(code: string): string {
  return `Now press the board's button once — only if the board shows ${code}.`;
}

// "12345" -> "1 2 3 4 5", so a screen reader reads separate digits.
export function spokenDigits(code: string): string {
  return code.split("").join(" ");
}

export type HotspotFailureReason =
  | PairingFailure
  | "info_unreachable"
  | "not_ready"
  | "payload_invalid"
  | "session_busy"
  | "session_failed";

// Reasons whose way out is a replug (a new physical grant).
export function needsReplug(reason: HotspotFailureReason): boolean {
  return reason === "needs_replug" || reason === "busy" || reason === "not_ready" || reason === "session_failed";
}

export function failureCopy(reason: HotspotFailureReason, interference: boolean): string {
  if (reason === "payload_invalid") return PAIRING_COPY.payloadInvalid;
  if (interference) return PAIRING_COPY.interference;
  switch (reason) {
    case "replaced":
    case "refused":
    case "expired":
    case "unknown":
      return PAIRING_COPY.interrupted;
    case "digits_mismatch":
      return PAIRING_COPY.mismatch;
    case "needs_replug":
    case "busy":
    case "not_ready":
      return PAIRING_COPY.replug;
    case "session_failed":
      return PAIRING_COPY.sessionFailed;
    case "session_busy":
      return PAIRING_COPY.sessionBusy;
    case "timeout":
    case "network_error":
    case "info_unreachable":
      return PAIRING_COPY.stoppedAnswering;
    case "rate_limited":
      return PAIRING_COPY.busyMoment;
    default:
      // silence, out_of_order, crypto_failed, board_error, bad_answer, used,
      // abandoned, cancelled
      return PAIRING_COPY.stopped;
  }
}

// --- View model -------------------------------------------------------------------------------

export type HotspotScreen =
  | "idle"
  | "connecting" // reading /info, pair, reveal
  | "digits" // "Don't press yet." / "Does the board show 12345?"
  | "press" // after They match: press only while mayPress
  | "sending"
  | "done"
  | "failure"
  | "update_over_usb"
  | "plaintext_warning"
  | "refused";

export interface HotspotSetupView {
  canConfirmDigits: boolean;
  canRetry: boolean; // show Try again
  code: string | null;
  // true on every screen except "press" while mayPress
  dontPress: boolean;
  failureReason: HotspotFailureReason | null;
  hotspotRetryAllowed: boolean;
  // The screen's text, in order (the first is the "Don't press" line where there is one).
  lines: string[];
  mayPress: boolean;
  recommendUsb: boolean;
  refusal: HotspotRefusal | null;
  screen: HotspotScreen;
  // `lines` for a screen reader: digits read one by one.
  spokenLines: string[];
}

function splitLines(text: string): string[] {
  if (text.startsWith(`${DONT_PRESS} `)) return [DONT_PRESS, text.slice(DONT_PRESS.length + 1)];
  return [text];
}

function spokenFor(lines: string[], code: string | null): string[] {
  if (!code) return lines;
  return lines.map((line) => line.split(code).join(spokenDigits(code)));
}

export const HOTSPOT_IDLE_VIEW: HotspotSetupView = {
  canConfirmDigits: false,
  canRetry: false,
  code: null,
  dontPress: true,
  failureReason: null,
  hotspotRetryAllowed: true,
  lines: [],
  mayPress: false,
  recommendUsb: false,
  refusal: null,
  screen: "idle",
  spokenLines: [],
};

// --- Controller ---------------------------------------------------------------------------------

export type HotspotOutcome =
  // The board took the encrypted session (HTTP 2xx). `response` is its body.
  | { hardwareUid: string; kind: "accepted"; response: unknown }
  // The person tapped Continue on the old-firmware warning: the hook sends v1.
  | { hardwareUid: string; kind: "send_plaintext" };

export type HotspotLogDetails = Record<string, boolean | number | string | null>;

export interface HotspotSetupControllerOptions {
  clock: HotspotClock;
  context: HotspotSetupContext;
  crypto: PairingCrypto;
  http: HotspotHttp;
  log?: (event: string, details?: HotspotLogDetails) => void;
  onOutcome: (outcome: HotspotOutcome) => void;
}

type Phase =
  | { name: "idle" }
  | { name: "checking" }
  | { name: "not_ready" } // /info said pair_ready: false; told to replug before trying
  | { name: "info_failed" }
  | { name: "pairing" }
  | { name: "sending" }
  | { name: "session_failed"; error: string }
  // 409 busy to the session inside the send window: Try again resends `body`.
  | { body: SessionRequestBody; deadline: number; hardwareUid: string; name: "session_busy" }
  | { name: "payload_invalid" }
  | { name: "backgrounded" } // the app left the foreground while reading /info
  | { name: "done" }
  | { name: "path"; path: Exclude<HotspotPath, { kind: "pair" }> };

function boardErrorName(body: unknown): string {
  const error = typeof body === "object" && body !== null ? (body as Record<string, unknown>).error : null;
  return typeof error === "string" && /^pair_[a-z_]{1,32}$/.test(error) ? error : "";
}

// The session's failure answers: the v1 body with accepted: false and an
// `error` (pairing_required, busy, not_available, session_invalid,
// storage_failed), or a pairing error name (pair_*).
const SESSION_ERRORS = new Set(["busy", "not_available", "pairing_required", "session_invalid", "storage_failed"]);
function sessionErrorName(body: unknown): string {
  const error = typeof body === "object" && body !== null ? (body as Record<string, unknown>).error : null;
  if (typeof error !== "string") return "";
  return SESSION_ERRORS.has(error) || /^pair_[a-z_]{1,32}$/.test(error) ? error : "";
}

function isHotspotResponse(value: unknown): value is HotspotResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    Number.isInteger((value as HotspotResponse).status) &&
    (value as HotspotResponse).status >= 100 &&
    (value as HotspotResponse).status <= 599
  );
}

export class HotspotSetupController {
  private readonly options: HotspotSetupControllerOptions;
  private readonly listeners = new Set<(view: HotspotSetupView) => void>();
  private phase: Phase = { name: "idle" };
  private attempts: PairingAttempts | null = null;
  private runHardwareUid: string | null = null;
  private pairingSeen = false;
  private payload: object | null = null;
  private generation = 0;
  private disposed = false;
  private tickHandle: unknown = null;
  private pollInFlight = false;
  private nextPollAt = 0;
  private sealing = false;
  private sendDeadline: number | null = null;
  private expiryHandle: unknown = null;
  private expiryAt: number | null = null;
  private waitHandle: unknown = null;
  private readonly aborts = new Set<AbortController>();
  private lastViewKey = "";
  private viewValue: HotspotSetupView = HOTSPOT_IDLE_VIEW;

  constructor(options: HotspotSetupControllerOptions) {
    this.options = options;
  }

  get view(): HotspotSetupView {
    return this.viewValue;
  }

  // Test and UI hook: the pairing run (null before the first pairing).
  get pairingAttempts(): PairingAttempts | null {
    return this.attempts;
  }

  // Test hook: whether the plaintext setup details are still held here.
  get holdsSetupDetails(): boolean {
    return this.payload !== null;
  }

  subscribe(listener: (view: HotspotSetupView) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // The person tapped Connect with these v1 setup details. Kept in memory
  // only until they are sealed (or handed back for the plaintext path).
  async begin(payload: object): Promise<void> {
    if (this.disposed || this.isBusy()) return;
    if (!this.acceptPayload(payload)) return;
    if (!this.retryAllowed()) {
      // Interference was suspected in this run: show it again, send nothing.
      this.phase = { name: "pairing" };
      this.emit();
      return;
    }
    await this.runFromInfo();
  }

  // The person tapped Try again (or "Check again" on a refusal). After a
  // session was sealed the details are gone from here; the caller passes
  // them again (the form still holds them).
  async tryAgain(payload?: object): Promise<void> {
    if (this.disposed || this.isBusy()) return;
    if (this.phase.name === "session_busy") return this.resendBusySession(this.phase);
    if (payload && !this.acceptPayload(payload)) return;
    if (!this.payload) return;
    if (!this.retryAllowed()) return; // USB only now
    await this.runFromInfo();
  }

  confirmDigitsMatch(): void {
    const pairing = this.current();
    if (!pairing) return;
    try {
      pairing.confirmDigitsMatch();
      this.log("pairing_digits_confirmed");
    } catch {
      // Disabled in the UI until canConfirmDigits; a stale tap does nothing.
    }
    this.evaluate();
  }

  digitsDoNotMatch(): void {
    const pairing = this.current();
    if (!pairing) return;
    pairing.digitsDoNotMatch();
    this.evaluate();
  }

  // The person tapped Continue on the old-firmware warning.
  continuePlaintext(): void {
    if (this.phase.name !== "path" || this.phase.path.kind !== "plaintext_after_warning") return;
    const hardwareUid = this.phase.path.hardwareUid;
    this.payload = null;
    this.phase = { name: "done" };
    this.log("hotspot_plaintext_continue");
    this.emit();
    this.options.onOutcome({ hardwareUid, kind: "send_plaintext" });
  }

  // The app went to the background (or inactive): an unfinished pairing ends
  // (`abandoned`, counted) so no "Now press" survives in the app switcher
  // snapshot or comes back stale. On return the failure screen shows.
  appBackgrounded(): void {
    if (this.disposed) return;
    const name = this.phase.name;
    const state = this.current()?.state.name;
    const pairingUnfinished = name === "pairing" && state !== undefined && state !== "failed" && state !== "sent";
    if (name !== "checking" && !pairingUnfinished) return;
    this.halt();
    if (pairingUnfinished) {
      this.current()?.cancel();
    } else {
      this.phase = { name: "backgrounded" };
    }
    this.log("hotspot_backgrounded");
    this.emit();
  }

  // Leave the hotspot flow (back to the form, or the screen closed). An
  // unfinished pairing ends as `abandoned` (counted). In-flight requests are
  // aborted and no outcome fires afterwards.
  cancel(): void {
    this.halt();
    this.current()?.cancel();
    this.payload = null;
    this.phase = { name: "idle" };
    this.emit();
  }

  dispose(): void {
    this.cancel();
    this.disposed = true;
    this.listeners.clear();
  }

  // --- internals ---

  // The board's payload rules, before any request: a payload it refuses
  // after opening would spend the pairing (and cost a replug).
  private acceptPayload(payload: object): boolean {
    const check = checkProvisioningPayload(payload);
    if (!check.ok) {
      this.payload = null;
      this.phase = { name: "payload_invalid" };
      this.log("hotspot_payload_invalid", { error: check.error });
      this.emit();
      return false;
    }
    this.payload = payload;
    return true;
  }

  private async resendBusySession(phase: Extract<Phase, { name: "session_busy" }>): Promise<void> {
    this.halt();
    const generation = this.generation;
    if (this.options.clock.now() >= phase.deadline) {
      // The send window is over: the board drops the pairing; a replug starts again.
      this.phase = { error: "busy", name: "session_failed" };
      this.emit();
      return;
    }
    this.log("pairing_session_retry", { try: 0 });
    this.phase = { name: "sending" };
    this.emit();
    await this.postSession(phase.body, phase.hardwareUid, phase.deadline, generation);
  }

  // Stops everything in flight: timers, requests, and any late answer (stale).
  private halt(): void {
    this.generation += 1;
    this.stopTicking();
    if (this.waitHandle !== null) this.options.clock.clearTimeout(this.waitHandle);
    this.waitHandle = null;
    for (const abort of [...this.aborts]) abort.abort();
    this.aborts.clear();
  }

  private isBusy(): boolean {
    const name = this.phase.name;
    if (name === "checking" || name === "sending" || name === "done") return true;
    if (name !== "pairing") return false;
    const state = this.current()?.state.name;
    return state !== undefined && state !== "failed";
  }

  // Before the first pairing of the run a retry is always allowed; after a
  // sent session (it failed) the next tap starts a new run.
  private retryAllowed(): boolean {
    if (!this.attempts || this.attempts.current === null) return true;
    if (this.attempts.current.state.name === "sent") return true;
    return this.attempts.hotspotRetryAllowed;
  }

  // The request got no answer: `timeout` if the pairing's own deadline has
  // passed (reading `state` ticks it), else `network_error`. Both count.
  private noAnswer(pairing: PhonePairing): void {
    if (pairing.state.name !== "failed") pairing.networkError();
  }

  private current(): PhonePairing | null {
    return this.attempts?.current ?? null;
  }

  private log(event: string, details?: HotspotLogDetails): void {
    this.options.log?.(event, details);
  }

  // One request with its own deadline and abort. Resolves only with a real
  // HTTP answer; anything else (no answer, a deadline, an abort, a transport
  // that resolves null or garbage) rejects with HotspotNetworkError.
  private request(request: HotspotRequest): Promise<HotspotResponse> {
    const { clock, http } = this.options;
    const abort = new AbortController();
    this.aborts.add(abort);
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error: HotspotNetworkError | null, response?: HotspotResponse) => {
        if (settled) return;
        settled = true;
        clock.clearTimeout(handle);
        this.aborts.delete(abort);
        if (error) {
          abort.abort();
          reject(error);
        } else {
          resolve(response as HotspotResponse);
        }
      };
      const handle = clock.setTimeout(() => finish(new HotspotNetworkError("timeout")), request.timeoutMs);
      abort.signal.addEventListener("abort", () => finish(new HotspotNetworkError("network")));
      let pending: Promise<unknown>;
      try {
        pending = Promise.resolve(http({ ...request, signal: abort.signal }));
      } catch (error) {
        pending = Promise.reject(error);
      }
      pending.then(
        (response) =>
          isHotspotResponse(response) ? finish(null, response) : finish(new HotspotNetworkError("network")),
        (error: unknown) =>
          finish(error instanceof HotspotNetworkError ? error : new HotspotNetworkError("network")),
      );
    });
  }

  private wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.waitHandle = this.options.clock.setTimeout(() => {
        this.waitHandle = null;
        resolve();
      }, ms);
    });
  }

  private async runFromInfo(): Promise<void> {
    const previous = this.phase.name;
    const previousReason = this.viewValue.failureReason;
    this.halt();
    const generation = this.generation;
    this.phase = { name: "checking" };
    this.emit();

    let info: HotspotBoardInfo | null = null;
    try {
      const response = await this.request({ method: "GET", path: HOTSPOT_PATHS.info, timeoutMs: INFO_TIMEOUT_MS });
      info = response.status >= 200 && response.status < 300 ? readHotspotBoardInfo(response.body) : null;
    } catch {
      info = null;
    }
    if (this.stale(generation)) return;
    if (!info) {
      this.log("hotspot_info_failed");
      this.phase = { name: "info_failed" };
      this.emit();
      return;
    }

    const path = decideHotspotPath(info, this.options.context, {
      hardwareUid: this.runHardwareUid,
      pairingSeen: this.pairingSeen,
    });
    this.log("hotspot_path", { kind: path.kind, ...(path.kind === "refuse" ? { reason: path.reason } : {}) });
    if (path.kind !== "pair") {
      if (path.kind === "update_over_usb") this.payload = null; // nothing will be sent
      this.phase = { name: "path", path };
      this.emit();
      return;
    }

    this.pairingSeen = true;
    this.runHardwareUid = path.hardwareUid;
    // A sealed session that failed used up its pairing: a new run starts.
    if (this.attempts?.current?.state.name === "sent") this.attempts = null;
    if (!this.attempts) {
      this.attempts = new PairingAttempts({
        crypto: this.options.crypto,
        hardwareUid: path.hardwareUid,
        now: () => this.options.clock.now(),
      });
    }

    // pair_ready: false -> say "unplug, plug back in" BEFORE trying, unless
    // the screen the person just tapped Try again on already said so.
    const replugJustShown =
      previous === "not_ready" ||
      previous === "session_failed" ||
      (previous === "pairing" && (previousReason === "needs_replug" || previousReason === "busy"));
    if (path.pairReady === false && !replugJustShown) {
      this.log("pairing_not_ready");
      this.phase = { name: "not_ready" };
      this.emit();
      return;
    }

    let pairing: PhonePairing;
    const attemptOptions = path.pairReady === null ? {} : { pairReady: path.pairReady };
    try {
      pairing =
        this.attempts.current === null
          ? this.attempts.first(attemptOptions)
          : this.attempts.retryAfterPersonTap("person_tap", attemptOptions);
    } catch (error) {
      // Interference (two failures in a row) or a sent run: no more hotspot attempts.
      if (!(error instanceof PairingStateError)) throw error;
      this.phase = { name: "pairing" };
      this.emit();
      return;
    }
    this.phase = { name: "pairing" };
    this.log("pairing_attempt", { pairReady: path.pairReady });
    this.emit();
    await this.runPairing(pairing, generation);
  }

  private stale(generation: number): boolean {
    return this.disposed || generation !== this.generation;
  }

  private async runPairing(pairing: PhonePairing, generation: number): Promise<void> {
    // 1. pair
    let pairBody;
    try {
      pairBody = await pairing.start();
    } catch {
      return this.afterStep(generation);
    }
    if (this.stale(generation)) return;
    let pairAnswer: HotspotResponse;
    try {
      pairAnswer = await this.request({
        body: pairBody,
        method: "POST",
        path: HOTSPOT_PATHS.pair,
        timeoutMs: PAIR_ANSWER_TIMEOUT_MS,
      });
    } catch {
      if (this.stale(generation)) return;
      this.noAnswer(pairing);
      return this.afterStep(generation);
    }
    if (this.stale(generation)) return;
    if (pairAnswer.status !== 200) {
      pairing.boardError(boardErrorName(pairAnswer.body));
      return this.afterStep(generation);
    }
    let revealBody;
    try {
      revealBody = await pairing.acceptPairAnswer(pairAnswer.body);
    } catch {
      return this.afterStep(generation);
    }
    if (this.stale(generation)) return;

    // 2. reveal, the same body again on an HTTP retry, inside the 10 s window
    const revealSentAt = this.options.clock.now();
    for (let tryNumber = 1; ; tryNumber += 1) {
      const remaining = REVEAL_ANSWER_TIMEOUT_MS - (this.options.clock.now() - revealSentAt);
      if (pairing.state.name !== "answered") return this.afterStep(generation);
      let answer: HotspotResponse;
      try {
        const body = tryNumber === 1 ? revealBody : pairing.revealBody();
        answer = await this.request({
          body,
          method: "POST",
          path: HOTSPOT_PATHS.reveal,
          timeoutMs: Math.max(1, Math.min(REVEAL_TRY_TIMEOUT_MS, remaining)),
        });
      } catch {
        if (this.stale(generation)) return;
        const left = REVEAL_ANSWER_TIMEOUT_MS - (this.options.clock.now() - revealSentAt);
        if (pairing.state.name === "answered" && tryNumber < REVEAL_MAX_TRIES && left > 0) {
          this.log("pairing_reveal_retry", { try: tryNumber + 1 });
          continue;
        }
        this.noAnswer(pairing);
        return this.afterStep(generation);
      }
      if (this.stale(generation)) return;
      if (answer.status !== 200) {
        pairing.boardError(boardErrorName(answer.body));
        return this.afterStep(generation);
      }
      try {
        pairing.revealAccepted();
      } catch {
        return this.afterStep(generation);
      }
      break;
    }

    // 3. digits on screen; status polls start now
    this.nextPollAt = this.options.clock.now();
    this.sealing = false;
    this.sendDeadline = null;
    this.evaluate();
  }

  private afterStep(generation: number): void {
    if (this.stale(generation)) return;
    this.evaluate();
  }

  // Re-reads the pairing (its clocks tick on every read), starts a poll when
  // one is due, seals when both confirmations are in, and updates the view.
  private evaluate(): void {
    if (this.disposed) return;
    const pairing = this.current();
    if (this.phase.name !== "pairing" || !pairing) {
      this.emit();
      return;
    }
    const state = pairing.state;
    if (state.name === "failed") {
      this.stopTicking();
      this.log("pairing_failed", { reason: state.reason });
    } else if (state.name === "confirmed" && state.digitsConfirmed) {
      this.stopTicking();
      if (!this.sealing) {
        this.sealing = true;
        void this.send(pairing, this.generation);
      }
    } else if (state.name === "awaiting_press") {
      if (!this.pollInFlight && this.options.clock.now() >= this.nextPollAt) this.startPoll(pairing);
      this.ensureTicking();
      this.scheduleMayPressExpiry(pairing.mayPressUntil);
    }
    this.emit();
  }

  // "Now press" must not outlive mayPress by a tick: re-evaluate at the
  // exact moment the latest fresh `pending` gets too old.
  private scheduleMayPressExpiry(until: number | null): void {
    if (until === null || until === this.expiryAt) return;
    if (this.expiryHandle !== null) this.options.clock.clearTimeout(this.expiryHandle);
    this.expiryAt = until;
    this.expiryHandle = this.options.clock.setTimeout(() => {
      this.expiryHandle = null;
      this.expiryAt = null;
      this.evaluate();
    }, Math.max(0, until - this.options.clock.now()));
  }

  private startPoll(pairing: PhonePairing): void {
    let poll: StatusPoll;
    try {
      poll = pairing.beginStatusPoll();
    } catch {
      return;
    }
    const generation = this.generation;
    this.pollInFlight = true;
    this.nextPollAt = poll.sentAtMs + STATUS_POLL_INTERVAL_MS;
    this.request({
      method: "GET",
      path: HOTSPOT_PATHS.status,
      query: { nonce: poll.query.nonce, pair_id: poll.query.pair_id },
      timeoutMs: STATUS_POLL_TIMEOUT_MS,
    }).then(
      async (response) => {
        if (this.stale(generation)) return;
        try {
          if (response.status === 200) {
            await pairing.onStatus(response.body, poll);
            // The send window counts from the poll that brought `confirmed`.
            if (pairing.state.name === "confirmed" && this.sendDeadline === null) {
              this.sendDeadline = poll.sentAtMs + SEND_WINDOW_MS - SEND_MARGIN_MS;
            }
          } else {
            pairing.boardError(boardErrorName(response.body));
          }
        } catch {
          // onStatus ignores what it cannot use; nothing here may throw past the poll.
        }
        if (this.stale(generation)) return;
        this.pollInFlight = false;
        this.evaluate();
      },
      (error: unknown) => {
        if (this.stale(generation)) return;
        this.pollInFlight = false;
        // Deliberate split (design 3.2 wiring, "<= 1 s" per poll): a poll
        // that times out is "no answer", left to the pairing's 10 s silence
        // rule (STATUS_SILENCE_MS), so one slow answer on a busy hotspot does
        // not end the pairing; a request that failed outright (no route, the
        // hotspot dropped, a garbage answer) is networkError(), counted.
        if (!(error instanceof HotspotNetworkError && error.kind === "timeout")) this.noAnswer(pairing);
        this.evaluate();
      },
    );
  }

  private async send(pairing: PhonePairing, generation: number): Promise<void> {
    const hardwareUid = this.runHardwareUid as string;
    const payload = this.payload;
    const check = payload ? checkProvisioningPayload(payload) : null;
    if (!check?.ok) {
      // Checked at begin; never seal what the board would refuse.
      pairing.cancel();
      return this.afterStep(generation);
    }
    let body: SessionRequestBody;
    try {
      body = await pairing.sealSession(check.json);
    } catch {
      return this.afterStep(generation); // kept: Try again can seal it on a new pairing
    }
    this.payload = null; // sealed once; the plaintext is not kept here
    if (this.stale(generation)) return;
    this.phase = { name: "sending" };
    this.log("pairing_session_sending");
    this.emit();
    const deadline = this.sendDeadline ?? this.options.clock.now() + SESSION_TIMEOUT_MS;
    await this.postSession(body, hardwareUid, deadline, generation);
  }

  // One message per key: every send of this pairing's session is the
  // IDENTICAL sealed body, never a new seal. The session's failure answers
  // are the v1 body with accepted: false and `error`:
  //   503 not_available  the board did not open it: resent after a pause, inside the send window
  //   409 busy           not opened either: "busy, tap Try again" (resend) while the window lasts
  //   400 session_invalid, 500 storage_failed, 403 pairing_required, pair_*: the pairing is
  //                      spent once opened: replug copy
  private async postSession(
    body: SessionRequestBody,
    hardwareUid: string,
    deadline: number,
    generation: number,
  ): Promise<void> {
    for (let tryNumber = 1; ; tryNumber += 1) {
      let answer: HotspotResponse | null = null;
      try {
        answer = await this.request({ body, method: "POST", path: HOTSPOT_PATHS.session, timeoutMs: SESSION_TIMEOUT_MS });
      } catch {
        answer = null;
      }
      if (this.stale(generation)) return;
      if (answer && answer.status >= 200 && answer.status < 300) {
        this.phase = { name: "done" };
        this.emit();
        this.log("pairing_session_accepted", { httpStatus: answer.status, try: tryNumber });
        this.options.onOutcome({ hardwareUid, kind: "accepted", response: answer.body });
        return;
      }
      const error = answer ? sessionErrorName(answer.body) : "";
      const now = this.options.clock.now();
      if (answer?.status === 503 && error === "not_available" && now + SESSION_RETRY_DELAY_MS < deadline) {
        this.log("pairing_session_retry", { try: tryNumber + 1 });
        await this.wait(SESSION_RETRY_DELAY_MS);
        if (this.stale(generation)) return;
        continue;
      }
      this.log("pairing_session_failed", { error: error || null, httpStatus: answer?.status ?? null });
      if (answer?.status === 409 && error === "busy" && now < deadline) {
        this.phase = { body, deadline, hardwareUid, name: "session_busy" };
      } else {
        this.phase = { error: error || (answer ? "http_error" : "no_answer"), name: "session_failed" };
      }
      this.emit();
      return;
    }
  }

  private ensureTicking(): void {
    if (this.tickHandle !== null || this.disposed) return;
    this.tickHandle = this.options.clock.setTimeout(() => {
      this.tickHandle = null;
      this.evaluate();
    }, VIEW_TICK_MS);
  }

  private stopTicking(): void {
    if (this.tickHandle !== null) this.options.clock.clearTimeout(this.tickHandle);
    if (this.expiryHandle !== null) this.options.clock.clearTimeout(this.expiryHandle);
    this.tickHandle = null;
    this.expiryHandle = null;
    this.expiryAt = null;
    this.pollInFlight = false;
  }

  private computeView(): HotspotSetupView {
    const phase = this.phase;
    const attempts = this.attempts;
    const hotspotRetryAllowed = this.retryAllowed();
    const interference = attempts?.mayBeInterference ?? false;
    const base = { ...HOTSPOT_IDLE_VIEW, hotspotRetryAllowed };
    const failure = (reason: HotspotFailureReason): HotspotSetupView => {
      const lines = splitLines(failureCopy(reason, interference));
      const canRetry = reason === "session_busy" || (hotspotRetryAllowed && !interference && reason !== "payload_invalid");
      return {
        ...base,
        canRetry,
        failureReason: reason,
        lines,
        recommendUsb: reason !== "payload_invalid" && reason !== "session_busy" && (!canRetry || reason === "digits_mismatch"),
        screen: "failure",
        spokenLines: lines,
      };
    };
    const simple = (screen: HotspotScreen, text: string): HotspotSetupView => {
      const lines = splitLines(text);
      return { ...base, lines, screen, spokenLines: lines };
    };

    switch (phase.name) {
      case "idle":
        return base;
      case "checking":
        return simple("connecting", PAIRING_COPY.connecting);
      case "not_ready":
        return failure("not_ready");
      case "info_failed":
        return failure("info_unreachable");
      case "backgrounded":
        return failure("abandoned");
      case "session_failed":
        return failure("session_failed");
      case "session_busy":
        return failure("session_busy");
      case "payload_invalid":
        return failure("payload_invalid");
      case "sending":
        return simple("sending", PAIRING_COPY.sending);
      case "done":
        return simple("done", PAIRING_COPY.sending);
      case "path": {
        const path = phase.path;
        if (path.kind === "update_over_usb" || path.kind === "plaintext_after_warning") {
          const lines = [DONT_PRESS, path.kind === "update_over_usb" ? PAIRING_COPY.updateOverUsb : PAIRING_COPY.plaintextWarning];
          const screen = path.kind === "update_over_usb" ? "update_over_usb" : "plaintext_warning";
          return { ...base, lines, recommendUsb: true, screen, spokenLines: lines };
        }
        const lines = [
          DONT_PRESS,
          path.reason === "replacement_board" ? PAIRING_COPY.otherBoard : PAIRING_COPY.notYourBoard,
        ];
        // A replacement board: no retry here and no USB push; the screen offers "Set up as a new board".
        const replacement = path.reason === "replacement_board";
        return {
          ...base,
          canRetry: !replacement,
          lines,
          recommendUsb: !replacement,
          refusal: path.reason,
          screen: "refused",
          spokenLines: lines,
        };
      }
      case "pairing":
        break;
    }

    const pairing = this.current();
    if (!pairing) return failure("cancelled");
    const state = pairing.state;
    switch (state.name) {
      case "idle":
      case "committed":
      case "answered":
        return simple("connecting", PAIRING_COPY.connecting);
      case "awaiting_press": {
        const code = state.code;
        if (!state.digitsConfirmed) {
          const lines = [DONT_PRESS_YET, digitsQuestion(code)];
          return {
            ...base,
            canConfirmDigits: pairing.canConfirmDigits,
            code,
            lines,
            screen: "digits",
            spokenLines: spokenFor(lines, code),
          };
        }
        const mayPress = pairing.mayPress;
        const lines = mayPress ? [pressInstruction(code)] : splitLines(PAIRING_COPY.checking);
        return {
          ...base,
          code,
          dontPress: !mayPress,
          lines,
          mayPress,
          screen: "press",
          spokenLines: spokenFor(lines, code),
        };
      }
      case "confirmed":
      case "sent":
        return simple("sending", PAIRING_COPY.sending);
      case "failed":
        return failure(state.reason);
    }
  }

  private emit(): void {
    const view = this.computeView();
    const key = JSON.stringify(view);
    if (key === this.lastViewKey) return;
    this.lastViewKey = key;
    this.viewValue = view;
    for (const listener of [...this.listeners]) listener(view);
  }
}
