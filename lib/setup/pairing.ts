// Hotspot pairing `p256-commit-sas-v1`, the phone's side
// (Docs/plans/r5-browser-setup-design.md, 3.2). Pure: every primitive comes in
// through `PairingCrypto`, time through `now()`. No I/O; the caller sends the
// bodies this module builds and feeds back what the board answers.
//
// The board's side is firmware/src/pairing_core.*; both are checked against
// firmware/test/vectors/pairing_p256_commit_sas_v1.json.
//
//   commit   = SHA-256("addone-pair-commit-v1" || app_pub || Na)
//   uid      = the hardware_uid the board reports in /info (exact ASCII, 1-64 bytes)
//   T        = len(uid) (1 byte) || uid || app_pub || board_pub || Na || Nb
//   Z        = x-coordinate of ECDH (32 bytes)
//   prk      = HMAC-SHA256(key = SHA-256(T), msg = Z)
//   k        = HMAC-SHA256(key = prk, msg = "addone-ap-key-v1" || 0x01)
//   code     = BE32(SHA-256("addone-sas-v1" || T)[0..3]) mod 100000, 5 digits
//   AAD      = "addone-ap-session-v2" || pair_id (its 22 ASCII characters)
//   ct       = AES-256-GCM(k, 12-byte nonce, AAD, v1 JSON) || 16-byte tag
// Binary fields on the wire are base64url without padding.
//
// Who protects what: the person comparing the digits protects the phone (a
// fake hotspot runs this protocol honestly with its own keys, so nothing but
// the comparison can tell it apart); the press on the board protects the
// board. So the phone seals only after BOTH: the person tapped "They match"
// (confirmDigitsMatch) and the board says `confirmed`.
//
// Crypto ports: lib/setup/pairing-webcrypto.ts (browsers) and
// lib/setup/pairing-noble.ts (the phone app on Hermes, which has no
// WebCrypto; randomness from expo-crypto via lib/setup/pairing-native.ts).
// The hotspot wiring is lib/setup/hotspot-pairing.ts.
//
// Never log anything this module holds: keys, k, the code, or the payload.

export const PAIRING_SCHEME = "p256-commit-sas-v1";

export const PAIRING_LABELS = {
  aad: "addone-ap-session-v2",
  commit: "addone-pair-commit-v1",
  key: "addone-ap-key-v1",
  sas: "addone-sas-v1",
  statusKey: "addone-ap-status-v1",
  statusMac: "addone-pair-status-v1",
} as const;

export const POINT_BYTES = 65;
export const COORDINATE_BYTES = 32;
export const NONCE_BYTES = 16;
export const GCM_NONCE_BYTES = 12;
export const TAG_BYTES = 16;
export const PAIR_ID_CHARS = 22;
export const TRANSCRIPT_BASE_BYTES = 2 * POINT_BYTES + 2 * NONCE_BYTES;
export const MAX_HARDWARE_UID_BYTES = 64;
export const MAX_PLAINTEXT_BYTES = 1024;
export const CODE_MODULUS = 100_000;
export const CODE_DIGITS = 5;

export const REVEAL_WINDOW_MS = 30_000;
export const PRESS_WINDOW_MS = 120_000;
export const PRESS_GUARD_MS = 2_000;
export const SEND_WINDOW_MS = 300_000;
// The board answers at most PAIR_BUDGET pair requests per grant (a boot into
// setup after a power-on or the reset button, the 5 s hold that enters setup
// from tracking, the owner's cloud recovery command), however long they take,
// and at most one per PAIR_INTERVAL_MS. A short press never grants. On the
// hotspot path the app asks for no button gesture except the confirm press
// under mayPress; to re-arm it says "Unplug the board, plug it back in".
// /info's `pair_ready` says whether a pair would be answered now.
export const PAIR_BUDGET = 3;
// The phone waits this long for the board's answer to the pair request and
// for the reveal's 200, each timed from sending; then it fails (`timeout`,
// counted).
export const PAIR_ANSWER_TIMEOUT_MS = 10_000;
export const REVEAL_ANSWER_TIMEOUT_MS = 10_000;
export const PAIR_INTERVAL_MS = 2_000;
// After a pairing is replaced, refused or expires the board shows
// "interrupted" this long before any code.
export const INTERRUPTED_MS = 3_000;
// The board ends a confirmed pairing on this many failed session tags.
export const MAX_FAILED_OPENS = 3;
// "They match" is enabled only after the digits have been on screen this long.
export const MATCH_ENABLE_MS = 2_000;
// `mayPress` needs a `pending` answer for this pair_id younger than this.
export const MAY_PRESS_FRESH_MS = 1_500;
// No status answer this long while waiting for the press ends the pairing.
export const STATUS_SILENCE_MS = 10_000;
// The phone learns of the press only when it next polls, so it stops sending
// a little before the board's window would close.
export const SEND_MARGIN_MS = 15_000;

export const PAIRING_PATHS = {
  pair: "/api/v1/provisioning/pair",
  reveal: "/api/v1/provisioning/pair/reveal",
  session: "/api/v1/provisioning/session",
  status: "/api/v1/provisioning/pair/status",
} as const;

export type PairStatus = "pending" | "confirmed" | "used" | "replaced" | "refused" | "expired" | "unknown";
export const PAIR_STATUSES: readonly PairStatus[] = [
  "pending",
  "confirmed",
  "used",
  "replaced",
  "refused",
  "expired",
  "unknown",
];

// Board error names and their HTTP statuses (firmware: PairingCore::errorWireName).
export const PAIR_ERRORS = {
  pair_already_revealed: 409,
  pair_bad_request: 400,
  pair_busy: 409,
  pair_expired: 410,
  pair_internal: 500,
  pair_needs_button: 409,
  pair_not_confirmed: 409,
  pair_open_failed: 400,
  pair_rate_limited: 429,
  pair_refused: 403,
  pair_replaced: 409,
  pair_unknown: 404,
  pair_used: 409,
} as const;
export type PairErrorName = keyof typeof PAIR_ERRORS;

// --- Wire bodies ---------------------------------------------------------------------

export interface PairRequestBody {
  commit: string;
}
export interface PairAnswerBody {
  board_pub: string;
  nb: string;
  pair_id: string;
}
export interface RevealRequestBody {
  app_pub: string;
  na: string;
  pair_id: string;
}
// GET status?pair_id=…&nonce=… (nonce: 16 random bytes, base64url).
export interface StatusQuery {
  nonce: string;
  pair_id: string;
}

// One status poll in flight. The wiring sends `query`, times the request out
// at <= 1 s, polls at least once a second, and passes the answer with this
// object to onStatus(). Only the latest poll's answer counts.
export interface StatusPoll {
  readonly nonce: Uint8Array;
  readonly pairId: string;
  readonly query: StatusQuery;
  readonly sentAtMs: number;
}

export interface SessionRequestBody {
  ct: string;
  nonce: string;
  pair_id: string;
  schema_version: 2;
}

// --- Crypto port ---------------------------------------------------------------------------

export interface PairingKeyPair {
  // Opaque to this module (a CryptoKey, or bytes for a noble port).
  privateKey: unknown;
  publicKey: Uint8Array; // 65-byte uncompressed
}

export interface PairingCrypto {
  // Cryptographically strong; every random byte of a pairing comes from here.
  randomBytes(length: number): Uint8Array;
  generateKeyPair(): Promise<PairingKeyPair>;
  // x(private * peer), 32 bytes. Must refuse a point that is not on the curve.
  ecdhSharedX(privateKey: unknown, peerPublicKey: Uint8Array): Promise<Uint8Array>;
  sha256(data: Uint8Array): Promise<Uint8Array>;
  hmacSha256(key: Uint8Array, data: Uint8Array): Promise<Uint8Array>;
  // AES-256-GCM, 16-byte tag appended.
  aesGcmSeal(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, plaintext: Uint8Array): Promise<Uint8Array>;
}

// --- Bytes ------------------------------------------------------------------------------------

const encoder = new TextEncoder();
const ascii = (text: string) => encoder.encode(text);

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function wipeBytes(bytes: Uint8Array | null | undefined): void {
  bytes?.fill(0);
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

// --- base64url (strict, no padding) -------------------------------------------------------

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const B64_VALUES = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64_ALPHABET.length; i += 1) table[B64_ALPHABET.charCodeAt(i)] = i;
  return table;
})();

export function base64urlEncode(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  for (; i + 3 <= bytes.length; i += 3) {
    const v = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += B64_ALPHABET[(v >> 18) & 63] + B64_ALPHABET[(v >> 12) & 63] + B64_ALPHABET[(v >> 6) & 63] + B64_ALPHABET[v & 63];
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const v = bytes[i] << 16;
    out += B64_ALPHABET[(v >> 18) & 63] + B64_ALPHABET[(v >> 12) & 63];
  } else if (rest === 2) {
    const v = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += B64_ALPHABET[(v >> 18) & 63] + B64_ALPHABET[(v >> 12) & 63] + B64_ALPHABET[(v >> 6) & 63];
  }
  return out;
}

// Null for anything but canonical unpadded base64url.
export function base64urlDecode(text: string): Uint8Array | null {
  if (typeof text !== "string" || text.length % 4 === 1) return null;
  const values: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    const value = code < 128 ? B64_VALUES[code] : -1;
    if (value < 0) return null;
    values.push(value);
  }
  const out = new Uint8Array(Math.floor(text.length / 4) * 3 + Math.max(0, (text.length % 4) - 1));
  let o = 0;
  let i = 0;
  for (; i + 4 <= values.length; i += 4) {
    const word = (values[i] << 18) | (values[i + 1] << 12) | (values[i + 2] << 6) | values[i + 3];
    out[o++] = (word >> 16) & 0xff;
    out[o++] = (word >> 8) & 0xff;
    out[o++] = word & 0xff;
  }
  const rest = values.length - i;
  if (rest === 2) {
    if ((values[i + 1] & 0x0f) !== 0) return null;
    out[o++] = (values[i] << 2) | (values[i + 1] >> 4);
  } else if (rest === 3) {
    if ((values[i + 2] & 0x03) !== 0) return null;
    out[o++] = (values[i] << 2) | (values[i + 1] >> 4);
    out[o++] = ((values[i + 1] & 0x0f) << 4) | (values[i + 2] >> 2);
  }
  return out;
}

const PAIR_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;
export function isPairId(value: unknown): value is string {
  return typeof value === "string" && PAIR_ID_PATTERN.test(value) && base64urlDecode(value)?.length === 16;
}

// --- P-256 point check (public values only) --------------------------------------------------

const P256_P = BigInt("0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff");
const P256_B = BigInt("0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b");

function bigFromBytes(bytes: Uint8Array): bigint {
  let value = BigInt(0);
  for (const byte of bytes) value = (value << BigInt(8)) | BigInt(byte);
  return value;
}

// 65 bytes, 0x04, both coordinates < p, on y^2 = x^3 - 3x + b. The identity
// has no such encoding. The crypto port checks again when it imports the point.
export function isValidP256Point(bytes: unknown): bytes is Uint8Array {
  if (!(bytes instanceof Uint8Array) || bytes.length !== POINT_BYTES || bytes[0] !== 0x04) return false;
  const x = bigFromBytes(bytes.subarray(1, 33));
  const y = bigFromBytes(bytes.subarray(33, 65));
  if (x >= P256_P || y >= P256_P) return false;
  const mod = (value: bigint) => ((value % P256_P) + P256_P) % P256_P;
  const left = mod(y * y);
  const right = mod(mod(mod(x * x) * x) - BigInt(3) * x + P256_B);
  return left === right;
}

// --- Derivations (shared with the vectors) -------------------------------------------------------

export function computeCommitment(crypto: PairingCrypto, appPub: Uint8Array, na: Uint8Array): Promise<Uint8Array> {
  return crypto.sha256(concatBytes(ascii(PAIRING_LABELS.commit), appPub, na));
}

// 1 to 64 bytes of 0x21..0x7e (what the board accepts as its own ID).
export function isValidHardwareUid(value: unknown): value is string {
  return typeof value === "string" && /^[\x21-\x7e]{1,64}$/.test(value);
}

export function buildTranscript(
  hardwareUid: string,
  appPub: Uint8Array,
  boardPub: Uint8Array,
  na: Uint8Array,
  nb: Uint8Array,
): Uint8Array {
  if (!isValidHardwareUid(hardwareUid)) throw new RangeError("hardware_uid must be 1 to 64 printable ASCII characters.");
  return concatBytes(Uint8Array.of(hardwareUid.length), ascii(hardwareUid), appPub, boardPub, na, nb);
}

export async function deriveSessionKey(crypto: PairingCrypto, z: Uint8Array, transcript: Uint8Array): Promise<Uint8Array> {
  const salt = await crypto.sha256(transcript);
  const prk = await crypto.hmacSha256(salt, z);
  try {
    return await crypto.hmacSha256(prk, concatBytes(ascii(PAIRING_LABELS.key), Uint8Array.of(0x01)));
  } finally {
    wipeBytes(salt);
    wipeBytes(prk);
  }
}

// k_status: a second key from the same prk, used only for status MACs.
export async function deriveStatusKey(crypto: PairingCrypto, z: Uint8Array, transcript: Uint8Array): Promise<Uint8Array> {
  const salt = await crypto.sha256(transcript);
  const prk = await crypto.hmacSha256(salt, z);
  try {
    return await crypto.hmacSha256(prk, concatBytes(ascii(PAIRING_LABELS.statusKey), Uint8Array.of(0x01)));
  } finally {
    wipeBytes(salt);
    wipeBytes(prk);
  }
}

// HMAC-SHA256(k_status, "addone-pair-status-v1" || pair_id || status word || poll nonce).
export async function computeStatusMac(
  crypto: PairingCrypto,
  statusKey: Uint8Array,
  pairId: string,
  status: PairStatus,
  nonce: Uint8Array,
): Promise<Uint8Array> {
  return crypto.hmacSha256(statusKey, concatBytes(ascii(PAIRING_LABELS.statusMac), ascii(pairId), ascii(status), nonce));
}

export async function deriveCode(crypto: PairingCrypto, transcript: Uint8Array): Promise<number> {
  const digest = await crypto.sha256(concatBytes(ascii(PAIRING_LABELS.sas), transcript));
  const value = ((digest[0] << 24) | (digest[1] << 16) | (digest[2] << 8) | digest[3]) >>> 0;
  wipeBytes(digest);
  return value % CODE_MODULUS;
}

export function formatCode(code: number): string {
  return String(code).padStart(CODE_DIGITS, "0");
}

export function buildAad(pairId: string): Uint8Array {
  return concatBytes(ascii(PAIRING_LABELS.aad), ascii(pairId));
}

// --- The phone's state machine ---------------------------------------------------------------------

export type PairingFailure =
  | "bad_answer" // the board's answer was malformed or reused our own key
  | "board_error" // an error the phone cannot act on (bad request, internal)
  | "busy" // another phone's confirmed pairing holds the board
  | "abandoned" // the person tapped Try again or cancelled while this pairing was unfinished (counted)
  | "cancelled" // cancelled before anything was sent (not counted)
  | "crypto_failed"
  | "digits_mismatch" // the person said the board shows other digits
  | "expired"
  | "needs_replug" // pair_needs_button: no budget; unplug the board and plug it back in
  | "network_error" // the request failed or the hotspot dropped (counted)
  | "out_of_order" // a status that cannot follow what the phone sent
  | "rate_limited"
  | "silence" // no status answer for STATUS_SILENCE_MS while waiting for the press
  | "timeout" // no answer to the pair request or the reveal within 10 s of sending
  | "refused" // the board refused the reveal or the session
  | "replaced" // someone else's pair request replaced ours
  | "unknown" // the board does not know this pairing (rebooted?)
  | "used";

// `digitsConfirmed`: the person tapped "They match".
export type PhonePairingState =
  | { name: "idle" }
  | { name: "committed" }
  | { name: "answered"; pairId: string }
  | { name: "awaiting_press"; pairId: string; code: string; digitsConfirmed: boolean }
  | { name: "confirmed"; pairId: string; code: string; digitsConfirmed: boolean }
  | { name: "sent"; pairId: string }
  // Every failure: the UI shows "Don't press the button." until the person taps.
  | { name: "failed"; reason: PairingFailure; dontPress: true };

export class PairingStateError extends Error {
  constructor(expected: string, actual: string) {
    super(`Pairing step needs state ${expected}, not ${actual}.`);
    this.name = "PairingStateError";
  }
}

// A step failed and ended the pairing; `reason` is also in state.reason.
export class PairingFailedError extends Error {
  constructor(public readonly reason: PairingFailure) {
    super(`Pairing ended: ${reason}.`);
    this.name = "PairingFailedError";
  }
}

export interface PhonePairingOptions {
  crypto: PairingCrypto;
  // The hardware_uid from GET /info, exactly as the board sent it.
  hardwareUid: string;
  now: () => number;
}

function errorFailure(name: string): PairingFailure {
  switch (name) {
    case "pair_replaced":
      return "replaced";
    case "pair_expired":
      return "expired";
    case "pair_refused":
      return "refused";
    case "pair_busy":
      return "busy";
    case "pair_used":
      return "used";
    case "pair_unknown":
      return "unknown";
    case "pair_needs_button":
      return "needs_replug";
    case "pair_rate_limited":
      return "rate_limited";
    default:
      return "board_error";
  }
}

function statusFailure(status: PairStatus): PairingFailure | null {
  switch (status) {
    case "replaced":
    case "refused":
    case "expired":
    case "used":
    case "unknown":
      return status;
    default:
      return null;
  }
}

// One pairing, used once. The caller (screens in the design, 3.2):
//   1. POST start()                         -> board answers {pair_id, board_pub, nb}
//   2. POST acceptPairAnswer(answer)        -> reveal body (send at once: 30 s;
//      revealBody() gives it again for an HTTP retry)
//   3. revealAccepted() on a 200, or boardError(name)
//   4. show `code` with "Does the board show 12345?", "Don't press yet." and
//      two buttons (They match enabled once canConfirmDigits):
//      confirmDigitsMatch() / digitsDoNotMatch(); poll status with
//      beginStatusPoll() at least once a second, one poll in flight, each
//      timed out at <= 1 s, and pass every answer to onStatus(answer, poll)
//   5. "Now press the board's button once — only if the board shows 12345"
//      ONLY while mayPress; otherwise "Don't press the button" (checking...)
// Every screen before step 5 says "Don't press the button" / "Don't press yet".
// Windows count from when each request was SENT, never from its answer.
//   6. once both the person and the board confirmed: POST sealSession(v1 JSON)
// Fails closed: every failure sets dontPress.
// It never starts another pairing; PairingAttempts does, on a person's tap.
export class PhonePairing {
  private stateValue: PhonePairingState = { name: "idle" };
  private readonly crypto: PairingCrypto;
  private readonly now: () => number;
  private readonly hardwareUid: string;

  private privateKey: unknown = null;
  private appPub: Uint8Array | null = null;
  private na: Uint8Array | null = null;
  private key: Uint8Array | null = null;
  private statusKey: Uint8Array | null = null;
  private currentPoll: StatusPoll | null = null;
  private failedAtPairRequest = false;
  private codeValue: string | null = null;
  private phaseStartedAt = 0;
  private revealAcceptedAt = 0;
  private revealSentAt = 0;
  private lastPendingAt: number | null = null;
  private lastStatusAt = 0;
  private codeShownAt = 0;
  private revealBodyValue: RevealRequestBody | null = null;

  constructor(options: PhonePairingOptions) {
    if (!isValidHardwareUid(options.hardwareUid)) {
      throw new RangeError("hardware_uid must be 1 to 64 printable ASCII characters.");
    }
    this.crypto = options.crypto;
    this.now = options.now;
    this.hardwareUid = options.hardwareUid;
  }

  get state(): PhonePairingState {
    this.tick();
    return this.stateValue;
  }

  // The code to show: only once the board has accepted the reveal, until sent.
  get code(): string | null {
    this.tick();
    const state = this.stateValue;
    return state.name === "awaiting_press" || state.name === "confirmed" ? state.code : null;
  }

  async start(): Promise<PairRequestBody> {
    this.expect("idle");
    try {
      const pair = await this.crypto.generateKeyPair();
      if (!isValidP256Point(pair.publicKey)) throw new Error("bad key");
      this.privateKey = pair.privateKey;
      this.appPub = Uint8Array.from(pair.publicKey);
      this.na = this.crypto.randomBytes(NONCE_BYTES);
      if (!(this.na instanceof Uint8Array) || this.na.length !== NONCE_BYTES) throw new Error("bad nonce");
      const commit = await computeCommitment(this.crypto, this.appPub, this.na);
      this.stateValue = { name: "committed" };
      this.phaseStartedAt = this.now(); // the pair request is sent now: the reveal window counts from here
      return { commit: base64urlEncode(commit) };
    } catch {
      this.fail("crypto_failed");
      throw new PairingFailedError("crypto_failed");
    }
  }

  // Validates the board's answer and derives k and the code. The answer is
  // accepted once: a second one throws (a request gets one answer).
  async acceptPairAnswer(answer: unknown): Promise<RevealRequestBody> {
    this.tick(); // an answer after PAIR_ANSWER_TIMEOUT_MS is not taken
    this.expect("committed");
    const record = typeof answer === "object" && answer !== null ? (answer as Record<string, unknown>) : {};
    const pairId = record.pair_id;
    const boardPub = typeof record.board_pub === "string" ? base64urlDecode(record.board_pub) : null;
    const nb = typeof record.nb === "string" ? base64urlDecode(record.nb) : null;
    if (
      !isPairId(pairId) ||
      !isValidP256Point(boardPub) ||
      !(nb instanceof Uint8Array) ||
      nb.length !== NONCE_BYTES ||
      bytesEqual(boardPub, this.appPub as Uint8Array)
    ) {
      this.fail("bad_answer");
      throw new PairingFailedError("bad_answer");
    }
    const appPub = this.appPub as Uint8Array;
    const na = this.na as Uint8Array;
    let z: Uint8Array | null = null;
    try {
      z = await this.crypto.ecdhSharedX(this.privateKey, boardPub);
      if (!(z instanceof Uint8Array) || z.length !== COORDINATE_BYTES) throw new Error("bad shared secret");
      const transcript = buildTranscript(this.hardwareUid, appPub, boardPub, na, nb);
      this.key = await deriveSessionKey(this.crypto, z, transcript);
      this.statusKey = await deriveStatusKey(this.crypto, z, transcript);
      this.codeValue = formatCode(await deriveCode(this.crypto, transcript));
      wipeBytes(transcript);
    } catch {
      this.fail("crypto_failed");
      throw new PairingFailedError("crypto_failed");
    } finally {
      wipeBytes(z);
    }
    this.privateKey = null; // one use; a CryptoKey cannot be zeroed, only dropped
    this.revealSentAt = this.now(); // the reveal is sent now: the press window counts from here
    this.stateValue = { name: "answered", pairId };
    this.revealBodyValue = { app_pub: base64urlEncode(appPub), na: base64urlEncode(na), pair_id: pairId };
    return { ...this.revealBodyValue };
  }

  // The same reveal body again, for an HTTP retry before the board's 200
  // (the board answers an exact repeat with 200). Nothing is re-derived.
  revealBody(): RevealRequestBody {
    this.tick();
    this.expect("answered");
    return { ...(this.revealBodyValue as RevealRequestBody) };
  }

  // Whether "They match" may be enabled: the digits have been on screen at
  // least MATCH_ENABLE_MS.
  get canConfirmDigits(): boolean {
    this.tick();
    const state = this.stateValue;
    return (
      (state.name === "awaiting_press" || state.name === "confirmed") && this.now() - this.codeShownAt >= MATCH_ENABLE_MS
    );
  }

  // The board answered the reveal with 200. Throws in any other state (a late
  // 200 after a failure is not trusted).
  revealAccepted(): void {
    this.tick();
    const state = this.expect("answered");
    // The press window keeps counting from when the reveal was SENT.
    this.phaseStartedAt = this.revealSentAt;
    this.codeShownAt = this.now();
    // The early-`confirmed` guard counts from here (the 200). A real board
    // confirms only on a press that went down 2 s after its code became
    // visible, and the phone asks for the press only after "They match",
    // itself 2 s after this moment, so a real confirmation always comes later.
    this.revealAcceptedAt = this.codeShownAt;
    this.lastStatusAt = this.codeShownAt;
    this.lastPendingAt = null;
    this.stateValue = {
      code: this.codeValue as string,
      digitsConfirmed: false,
      name: "awaiting_press",
      pairId: state.pairId,
    };
  }

  // The person tapped "They match" on "Does the board show 1234?".
  confirmDigitsMatch(): void {
    this.tick();
    const state = this.stateValue;
    if (state.name !== "awaiting_press" && state.name !== "confirmed") {
      throw new PairingStateError("awaiting_press or confirmed", state.name);
    }
    if (this.now() - this.codeShownAt < MATCH_ENABLE_MS) {
      throw new PairingStateError("the digits on screen for 2 s", "shown just now");
    }
    this.stateValue = { ...state, digitsConfirmed: true };
  }

  // The person tapped "They don't match": someone may be in the middle.
  digitsDoNotMatch(): void {
    if (this.stateValue.name === "failed" || this.stateValue.name === "sent") return;
    this.fail("digits_mismatch");
  }

  // The board answered any pairing call with an error body {error: name}.
  boardError(name: string): void {
    if (this.stateValue.name === "failed" || this.stateValue.name === "sent") return;
    // Only a pair_needs_button answering the pair request itself may go uncounted.
    this.failedAtPairRequest = this.stateValue.name === "committed" && name === "pair_needs_button";
    this.fail(errorFailure(name));
  }

  // Whether the UI may say "Now press the board's button once — only if the
  // board shows 12345": this pairing waits for the press, the person tapped
  // "They match", and a MAC-valid `pending` for THIS pair_id answered a poll
  // SENT less than MAY_PRESS_FRESH_MS ago. Otherwise "Don't press the button".
  get mayPress(): boolean {
    this.tick();
    const state = this.stateValue;
    return (
      state.name === "awaiting_press" &&
      state.digitsConfirmed &&
      this.lastPendingAt !== null &&
      this.now() - this.lastPendingAt < MAY_PRESS_FRESH_MS
    );
  }

  // When mayPress turns false by itself (the latest fresh `pending` gets too
  // old), so the UI can drop "Now press" at that exact moment. Null while
  // mayPress is false.
  get mayPressUntil(): number | null {
    return this.mayPress ? (this.lastPendingAt as number) + MAY_PRESS_FRESH_MS : null;
  }

  // Whether this pairing failed with pair_needs_button as the answer to the
  // pair request itself (PairingAttempts may leave one such failure uncounted).
  get neededReplugAtPairRequest(): boolean {
    return this.stateValue.name === "failed" && this.stateValue.reason === "needs_replug" && this.failedAtPairRequest;
  }

  // A request of this pairing failed at the network level (no HTTP answer,
  // the hotspot dropped, a fetch timeout). Counted as a failure.
  networkError(): void {
    if (this.stateValue.name === "failed" || this.stateValue.name === "sent") return;
    this.fail("network_error");
  }

  // Starts a status poll with a fresh nonce; it replaces any earlier poll, so
  // an answer to an older poll no longer counts.
  beginStatusPoll(): StatusPoll {
    this.tick();
    const state = this.stateValue;
    if (state.name !== "answered" && state.name !== "awaiting_press" && state.name !== "confirmed") {
      throw new PairingStateError("answered, awaiting_press or confirmed", state.name);
    }
    const nonce = this.crypto.randomBytes(NONCE_BYTES);
    if (!(nonce instanceof Uint8Array) || nonce.length !== NONCE_BYTES) throw new Error("bad nonce");
    const poll: StatusPoll = {
      nonce: Uint8Array.from(nonce),
      pairId: state.pairId,
      query: { nonce: base64urlEncode(nonce), pair_id: state.pairId },
      sentAtMs: this.now(),
    };
    this.currentPoll = poll;
    return poll;
  }

  // The answer {pair_id, status, mac?} to `poll`. Answers without this
  // pair_id are ignored. Ending statuses (replaced, refused, expired, used,
  // unknown) end the pairing without a MAC: they only stop the press. A
  // `pending` or `confirmed` counts only with a valid MAC for this poll's
  // nonce, and only for the latest poll; anything else is ignored.
  async onStatus(answer: unknown, poll?: StatusPoll): Promise<void> {
    this.tick();
    const record = typeof answer === "object" && answer !== null ? (answer as Record<string, unknown>) : {};
    const status = record.status;
    if (!PAIR_STATUSES.includes(status as PairStatus)) return;
    const state = this.stateValue;
    if (state.name === "failed" || state.name === "sent" || state.name === "idle" || state.name === "committed") return;
    if (record.pair_id !== state.pairId) return;
    const failure = statusFailure(status as PairStatus);
    if (failure) {
      this.fail(failure);
      return;
    }
    // pending or confirmed: authenticated, for the latest poll only.
    if (!poll || poll.pairId !== state.pairId || this.statusKey === null) return;
    const mac = typeof record.mac === "string" ? base64urlDecode(record.mac) : null;
    if (!(mac instanceof Uint8Array)) return; // bytesEqual refuses a wrong length
    const expected = await computeStatusMac(this.crypto, this.statusKey, state.pairId, status as PairStatus, poll.nonce);
    const valid = bytesEqual(expected, mac);
    wipeBytes(expected);
    // Only the latest poll counts; the state may have moved on while the MAC was computed.
    if (!valid || this.stateValue !== state || poll !== this.currentPoll) return;
    this.currentPoll = null; // one answer per poll
    this.lastStatusAt = this.now();
    if (status === "pending") {
      if (state.name === "awaiting_press") this.lastPendingAt = poll.sentAtMs;
      return;
    }
    // confirmed
    if (state.name === "awaiting_press") {
      if (!state.digitsConfirmed) {
        this.fail("out_of_order"); // the board confirmed before the person said the digits match
        return;
      }
      if (this.now() - this.revealAcceptedAt < PRESS_GUARD_MS) {
        this.fail("out_of_order"); // a real board cannot confirm this soon
        return;
      }
      this.phaseStartedAt = poll.sentAtMs; // the send window, from the poll's send time
      this.stateValue = { ...state, name: "confirmed" };
    } else if (state.name !== "confirmed") {
      this.fail("out_of_order"); // confirmed before the board accepted our reveal
    }
  }

  // Encrypts the v1 JSON once, only after the person confirmed the digits AND
  // the board confirmed the press. The key is wiped afterwards.
  async sealSession(payloadJson: string): Promise<SessionRequestBody> {
    this.tick();
    const state = this.expect("confirmed");
    if (!state.digitsConfirmed) {
      throw new PairingStateError("confirmed with the digits confirmed by the person", "digits not confirmed");
    }
    const plaintext = encoder.encode(payloadJson);
    if (plaintext.length === 0 || plaintext.length > MAX_PLAINTEXT_BYTES) {
      wipeBytes(plaintext);
      throw new RangeError(`The setup payload must be 1 to ${MAX_PLAINTEXT_BYTES} bytes.`);
    }
    const key = this.key as Uint8Array;
    // Single use: no second message can ever reuse (k, nonce).
    this.stateValue = { name: "sent", pairId: state.pairId };
    try {
      const nonce = this.crypto.randomBytes(GCM_NONCE_BYTES);
      if (!(nonce instanceof Uint8Array) || nonce.length !== GCM_NONCE_BYTES) throw new Error("bad nonce");
      const ct = await this.crypto.aesGcmSeal(key, nonce, buildAad(state.pairId), plaintext);
      if (ct.length !== plaintext.length + TAG_BYTES) throw new Error("bad ciphertext");
      return { ct: base64urlEncode(ct), nonce: base64urlEncode(nonce), pair_id: state.pairId, schema_version: 2 };
    } catch {
      this.fail("crypto_failed");
      throw new PairingFailedError("crypto_failed");
    } finally {
      wipeBytes(plaintext);
      this.wipe();
    }
  }

  // Nothing sent yet: `cancelled` (not counted). Unfinished: `abandoned`, a
  // counted failure (an attempt that reached the board may have given a
  // relaying attacker one comparison).
  cancel(): void {
    const name = this.stateValue.name;
    if (name === "failed" || name === "sent") return;
    this.fail(name === "idle" ? "cancelled" : "abandoned");
  }

  // Local deadlines, mirroring the board's windows.
  tick(): void {
    const state = this.stateValue;
    const elapsed = this.now() - this.phaseStartedAt;
    if (
      (state.name === "committed" && elapsed >= PAIR_ANSWER_TIMEOUT_MS) ||
      (state.name === "answered" && this.now() - this.revealSentAt >= REVEAL_ANSWER_TIMEOUT_MS)
    ) {
      this.fail("timeout");
    } else if (
      // (The 10 s + 10 s deadlines above keep the phone inside the board's
      // 30 s reveal window, so `answered` needs no check of its own.)
      (state.name === "awaiting_press" && elapsed >= PRESS_WINDOW_MS) ||
      (state.name === "confirmed" && elapsed >= SEND_WINDOW_MS - SEND_MARGIN_MS)
    ) {
      this.fail("expired");
    } else if (state.name === "awaiting_press" && this.now() - this.lastStatusAt >= STATUS_SILENCE_MS) {
      this.fail("silence");
    }
  }

  // Test hook: no private key, k, nonce or code is held.
  secretsWiped(): boolean {
    const zero = (bytes: Uint8Array | null) => bytes === null || bytes.every((byte) => byte === 0);
    return (
      this.privateKey === null && zero(this.key) && zero(this.statusKey) && zero(this.na) && this.codeValue === null
    );
  }

  private expect<N extends PhonePairingState["name"]>(name: N): Extract<PhonePairingState, { name: N }> {
    if (this.stateValue.name !== name) throw new PairingStateError(name, this.stateValue.name);
    return this.stateValue as Extract<PhonePairingState, { name: N }>;
  }

  private fail(reason: PairingFailure): void {
    this.wipe();
    this.lastPendingAt = null;
    this.stateValue = { dontPress: true, name: "failed", reason };
  }

  private wipe(): void {
    this.privateKey = null;
    wipeBytes(this.key);
    wipeBytes(this.statusKey);
    wipeBytes(this.na);
    this.key = null;
    this.statusKey = null;
    this.currentPoll = null;
    this.na = null;
    this.codeValue = null;
    this.revealBodyValue = null;
  }
}

// The pairings of one setup run. The first starts with the flow; every later
// one needs the person's tap ("Try again"), so the phone never re-pairs by
// itself after it has committed (an abort-and-retry loop is what lets an
// attacker grind codes). Two failed pairings in a row raise
// `mayBeInterference`, for the UI to say someone nearby may be interfering.
// `pairReady`: what /info said (`pair_ready`) just before this attempt. One
// `pair_needs_button` per run is not counted: the first that answers the pair
// request itself after pair_ready: false (the UI asks to unplug and plug the
// board back in first). Any later one, or one at the reveal or after, counts.
// Timeouts, network errors and a Try again on an unfinished pairing count.
// Bound: at most 2 counted attempts per run, so a relaying attacker gets at
// most 3 board codes per grant plus the phone's 2 attempts: about 4 in 100,000
// per run with one grant, about 3k+1 in 100,000 for k grants.
export interface AttemptOptions {
  pairReady?: boolean;
}

export class PairingAttempts {
  private readonly options: PhonePairingOptions;
  private readonly attempts: PhonePairing[] = [];
  private readonly announcedNotReady: boolean[] = [];

  constructor(options: PhonePairingOptions) {
    this.options = options;
  }

  get current(): PhonePairing | null {
    return this.attempts[this.attempts.length - 1] ?? null;
  }

  // The first pairing of this run.
  first(options: AttemptOptions = {}): PhonePairing {
    if (this.attempts.length > 0) throw new PairingStateError("no pairing yet", "already started");
    return this.push(options);
  }

  // Only from the person's tap on "Try again". Ends the current pairing if it
  // is still running, which counts as a failure (`abandoned`).
  retryAfterPersonTap(trigger: "person_tap", options: AttemptOptions = {}): PhonePairing {
    if (trigger !== "person_tap") throw new PairingStateError("a tap from the person", String(trigger));
    if (this.attempts.length === 0) throw new PairingStateError("a first pairing", "none");
    const current = this.current as PhonePairing;
    if (current.state.name === "sent") throw new PairingStateError("an unfinished pairing", "sent");
    current.cancel(); // an unfinished pairing counts (abandoned) before the check below
    if (this.mayBeInterference) {
      // Stop offering hotspot retries: the UI recommends setup over USB.
      throw new PairingStateError("no interference", "two failed pairings in a row");
    }
    return this.push(options);
  }

  // Failed pairings in a row, counting the current one once it has failed.
  // A pairing cancelled before it sent anything does not count, nor one
  // announced pair_needs_button (below); a sent one resets.
  get consecutiveFailures(): number {
    // At most one pair_needs_button per run goes uncounted: the first one that
    // answered POST /pair itself after /info said pair_ready: false.
    const excused = this.attempts.findIndex((a, i) => this.announcedNotReady[i] && a.neededReplugAtPairRequest);
    let count = 0;
    for (let i = this.attempts.length - 1; i >= 0; i -= 1) {
      const state = this.attempts[i].state;
      if (state.name === "sent") break;
      if (state.name !== "failed" || state.reason === "cancelled" || i === excused) continue;
      count += 1;
    }
    return count;
  }

  // False once interference is suspected: offer USB instead of "Try again".
  get hotspotRetryAllowed(): boolean {
    return this.attempts.length > 0 && !this.mayBeInterference && this.current?.state.name !== "sent";
  }

  get mayBeInterference(): boolean {
    return this.consecutiveFailures >= 2;
  }

  private push(options: AttemptOptions): PhonePairing {
    const pairing = new PhonePairing(this.options);
    this.attempts.push(pairing);
    this.announcedNotReady.push(options.pairReady === false);
    return pairing;
  }
}
