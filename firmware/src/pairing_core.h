#pragma once

// Hotspot pairing `p256-commit-sas-v1`, the board's side
// (Docs/plans/r5-browser-setup-design.md, 3.2). Pure C++ (host-tested):
// randomness, clock and every crypto primitive come in through ports, so the
// same file builds for the board (pairing_crypto_mbedtls.*) and for the host
// tests (firmware/test/host/pairing_host_crypto.h, OpenSSL).
//
// Wired in R5 S7 (firmware half, unreleased): the HTTP glue is
// pairing_http.* (routes in ap_server.*), the button, grants and LEDs are in
// firmware_app.cpp. Every call runs on the Arduino loop task (no mutex). The
// LEDs follow display(); tick() runs from the setup tick.
//
// Bytes (shared vectors: firmware/test/vectors/pairing_p256_commit_sas_v1.json):
//   points   65-byte uncompressed P-256 (0x04 || X || Y), validated before use
//   Na, Nb   16 bytes each
//   uid      the hardware_uid the board reports in /info, exact ASCII, 1 to 64
//            bytes of 0x21..0x7e
//   commit   = SHA-256("addone-pair-commit-v1" || app_pub || Na)
//   T        = len(uid) (1 byte) || uid || app_pub || board_pub || Na || Nb
//   Z        = x-coordinate of ECDH, 32 bytes big-endian
//   prk      = HMAC-SHA256(key = SHA-256(T), msg = Z)
//   k        = HMAC-SHA256(key = prk, msg = "addone-ap-key-v1" || 0x01)  (AES-256)
//   k_status = HMAC-SHA256(key = prk, msg = "addone-ap-status-v1" || 0x01) (status MACs only)
//   mac      = HMAC-SHA256(k_status, "addone-pair-status-v1" || pair_id || status word || poll nonce (16))
//   code     = BE32(SHA-256("addone-sas-v1" || T)[0..3]) mod 100000, shown as 5 digits
//   pair_id  = base64url(16 random bytes from the board), 22 characters
//   AAD      = "addone-ap-session-v2" || the 22 ASCII characters of pair_id
//   session  = AES-256-GCM(k, 12-byte nonce from the phone, AAD, v1 JSON); ct || 16-byte tag
// Labels are ASCII without terminator or length prefix (every field after a
// label has a fixed length or, for uid, its own length byte).
//
// Board randomness, in this order for one pair request: the private scalar
// (32 bytes, big-endian, redrawn while 0 or >= n), Nb (16), pair_id (16).
//
// Rules enforced here:
//   - pair budget: the board answers at most kPairBudget (3) pair requests per
//     grant. Only the four grant methods below give it (boot into setup with
//     a power-on or external reset, or the one-shot after a factory reset the
//     owner started: one of the two per boot; entering setup from tracking;
//     the owner's cloud command). A grant SETS the budget, never adds.
//     A hold while the setup hotspot is already open grants nothing (the core
//     refuses it). No short press and nothing else remote refills it. A used
//     session sets it to 0 (pairing mode is over). With 0 left, a pair request
//     ends any unconfirmed pairing and gets pair_needs_button
//     without any key being made. So an attacker who grinds codes by
//     abort-and-retry gets at most 3 board codes per grant; with the phone's
//     counted attempts (at most 2 per run) that is about 4 in 100,000 per
//     setup run with one grant, about 3k+1 in 100,000 for k grants;
//   - once a code has been shown, ANY ending (replaced, refused, expired,
//     used, cancelled) sets the budget to 0: a new code needs a new physical
//     grant. A grant ends any unconfirmed pairing first;
//   - at most one pair answer per 2 s (pair_rate_limited, no key made);
//   - a visible code is never replaced by another code: a pair request while a
//     code is shown ends that pairing, sets the budget to 0 and answers
//     pair_needs_button. A pair request replaces a pairing still waiting for
//     its reveal. A confirmed pairing holds the board for its send window (busy);
//   - after a pairing is replaced, refused or expires the LEDs show
//     "interrupted" for 3 s; no code is shown or can be confirmed until then
//     (display(), shownCode());
//   - the commitment is checked (constant time) before the code exists, and
//     before the board's private key is used;
//   - a failed reveal (mismatch, wrong length, bad point) ends the pairing;
//   - a short press has one meaning: confirm the visible code. It counts only
//     when the button went DOWN at least 2 s after the code became visible; in
//     every other state it is ignored. A hold is never a press;
//   - the session is opened only for a confirmed, unused pairing within 5 min
//     of the press; the tag is checked before any plaintext is returned; wrong
//     lengths change nothing; the 3rd failed tag ends the pairing; a pairing
//     opens at most once;
//   - secrets (private scalar, k, the code) are wiped when no longer needed
//     and whenever a pairing ends. Z and prk never outlive one call.
// Anyone in radio range can still interrupt a pairing (denial only).
// Never log anything this class holds, nor request bodies.

#include <stddef.h>
#include <stdint.h>

namespace PairingCore {

constexpr const char* kScheme = "p256-commit-sas-v1";
constexpr const char* kCommitLabel = "addone-pair-commit-v1";
constexpr const char* kKeyLabel = "addone-ap-key-v1";
constexpr const char* kSasLabel = "addone-sas-v1";
constexpr const char* kAadLabel = "addone-ap-session-v2";
constexpr const char* kStatusKeyLabel = "addone-ap-status-v1";
constexpr const char* kStatusMacLabel = "addone-pair-status-v1";

constexpr size_t kPointBytes = 65;
constexpr size_t kCoordinateBytes = 32;
constexpr size_t kScalarBytes = 32;
constexpr size_t kNonceBytes = 16;  // Na, Nb
constexpr size_t kDigestBytes = 32;
constexpr size_t kKeyBytes = 32;
constexpr size_t kGcmNonceBytes = 12;
constexpr size_t kTagBytes = 16;
constexpr size_t kPairIdBytes = 16;
constexpr size_t kPairIdChars = 22;  // base64url of 16 bytes, no padding
constexpr size_t kPairIdBufferBytes = kPairIdChars + 1;
constexpr size_t kMaxUidBytes = 64;
constexpr size_t kTranscriptBaseBytes = 2 * kPointBytes + 2 * kNonceBytes;  // 162
constexpr size_t kMaxTranscriptBytes = 1 + kMaxUidBytes + kTranscriptBaseBytes;
constexpr size_t kMaxPlaintextBytes = 1024;
constexpr uint32_t kCodeModulus = 100000;  // 5 digits
constexpr uint8_t kCodeDigits = 5;
constexpr uint8_t kMaxScalarDraws = 8;
constexpr uint8_t kPairBudget = 3;
constexpr uint8_t kMaxFailedOpens = 3;

constexpr uint32_t kRevealWindowMs = 30000;   // board answer -> reveal
constexpr uint32_t kPressWindowMs = 120000;   // code shown -> press
constexpr uint32_t kPressGuardMs = 2000;      // a press must go down this long after the code appears
constexpr uint32_t kSendWindowMs = 300000;    // press -> encrypted session
constexpr uint32_t kPairIntervalMs = 2000;    // at most one pair answer per interval
constexpr uint32_t kInterruptedMs = 3000;     // "interrupted" shown after a pairing ends
constexpr uint32_t kMaxShortPressMs = 1500;   // longer is a hold, never a press

class Random {
public:
  virtual ~Random() {}
  // Cryptographically strong bytes (esp_fill_random with the radio on).
  virtual bool fill(uint8_t* out, size_t length) = 0;
};

class Clock {
public:
  virtual ~Clock() {}
  // Monotonic milliseconds (millis()); wraps, compared by difference only.
  virtual uint32_t nowMs() = 0;
};

enum class ScalarResult : uint8_t { Ok = 0, OutOfRange, Failed };

class Crypto {
public:
  virtual ~Crypto() {}
  virtual bool sha256(const uint8_t* data, size_t length, uint8_t out[kDigestBytes]) = 0;
  virtual bool hmacSha256(const uint8_t* key,
                          size_t keyLength,
                          const uint8_t* message,
                          size_t messageLength,
                          uint8_t out[kDigestBytes]) = 0;
  // pub = scalar * G. OutOfRange when the scalar is 0 or >= n (redraw).
  virtual ScalarResult publicKeyFromScalar(const uint8_t scalar[kScalarBytes], uint8_t outPub[kPointBytes]) = 0;
  // Full check: on the curve, not the identity (mbedtls_ecp_check_pubkey).
  virtual bool validatePublicKey(const uint8_t pub[kPointBytes]) = 0;
  // Z = x(scalar * peer); validates peer itself as well.
  virtual bool ecdhSharedX(const uint8_t scalar[kScalarBytes],
                           const uint8_t peerPub[kPointBytes],
                           uint8_t outX[kCoordinateBytes]) = 0;
  // AES-256-GCM decrypt with a 16-byte tag. Must check the tag (constant
  // time) before writing plaintext, or zero `out` on failure.
  virtual bool aesGcmOpen(const uint8_t key[kKeyBytes],
                          const uint8_t nonce[kGcmNonceBytes],
                          const uint8_t* aad,
                          size_t aadLength,
                          const uint8_t* ciphertext,
                          size_t ciphertextLength,
                          const uint8_t tag[kTagBytes],
                          uint8_t* out) = 0;
};

// `GET /pair/status` values. None: the pair_id is not one the board knows.
enum class Status : uint8_t { None = 0, Pending, Confirmed, Used, Replaced, Refused, Expired };
constexpr uint8_t kStatusCount = 7;
const char* statusWireName(Status status);

enum class Error : uint8_t {
  Ok = 0,
  BadRequest,       // a field has the wrong length or encoding; nothing changed
  UnknownPair,      // not the current pairing, nor the last one that ended
  Replaced,         // a newer pair request replaced it
  Expired,          // a window ran out
  Refused,          // ended by a failed reveal or a failed open
  Busy,             // a confirmed pairing holds the board for its send window
  AlreadyRevealed,  // a different reveal for a pairing already revealed
  NotConfirmed,     // session before the press; nothing decrypted
  Used,             // the pairing already delivered its session
  Internal,         // randomness or crypto failed, or no hardware_uid set
  NeedsButton,      // the pair budget is spent: press the board's button
  RateLimited,      // another pair answer within 2 s
  OpenFailed,       // the session's tag failed; the pairing ends on the 3rd
};
constexpr uint8_t kErrorCount = 14;
const char* errorWireName(Error error);
int errorHttpStatus(Error error);

enum class PressResult : uint8_t {
  Ignored = 0,  // anything but a short press on a code visible for 2 s
  Confirmed,    // confirmed the pairing whose code is shown
};

// What the LEDs show (the wiring draws it; the core owns the timing).
// esp_reset_reason_t values (ESP-IDF 4.4), mirrored so the host tests need no
// ESP headers. The wiring passes static_cast<ResetReason>(esp_reset_reason()).
enum class ResetReason : uint8_t {
  Unknown = 0,
  PowerOn = 1,
  External = 2,
  Software = 3,
  Panic = 4,
  InterruptWatchdog = 5,
  TaskWatchdog = 6,
  OtherWatchdog = 7,
  DeepSleep = 8,
  Brownout = 9,
  Sdio = 10,
};

// Whether a boot with this reset reason may grant the pair budget: power-on
// and the external reset (button) only.
bool bootMayGrant(ResetReason reason);

enum class Display : uint8_t {
  Idle = 0,     // no pairing, no budget (re-arm: unplug the board and plug it back in)
  Ready,        // no pairing, budget granted: the distinct "ready" pattern (pairReady())
  Waiting,      // answered a pair request, waiting for its reveal (no digits)
  Interrupted,  // a pairing was replaced, refused or expired: the distinct pattern, >= 3 s
  Code,         // shownCode() is the code to draw
  Confirmed,    // pressed; waiting for the encrypted session
};

struct PairAnswer {
  char pairId[kPairIdBufferBytes];
  uint8_t boardPub[kPointBytes];
  uint8_t nb[kNonceBytes];
};

// --- Pure helpers (shared with the vectors) --------------------------------------

// Strict base64url, no padding: alphabet A-Z a-z 0-9 - _, length % 4 != 1,
// unused trailing bits zero. Returns false on anything else or when `capacity`
// is too small.
bool base64urlDecode(const char* text, size_t textLength, uint8_t* out, size_t capacity, size_t& outLength);
// Writes 4*ceil(n/3)-padding characters plus NUL. False when `capacity` is too small.
bool base64urlEncode(const uint8_t* data, size_t length, char* out, size_t capacity);
size_t base64urlEncodedLength(size_t length);

// Exactly 22 base64url characters at `pairId[0..length)`; no terminator needed.
bool isPairIdShape(const char* pairId, size_t length);
// 1 to 64 bytes of 0x21..0x7e.
bool isValidHardwareUid(const char* uid, size_t length);

// Length 65, prefix 0x04, X < p, Y < p, not (0, 0). The curve check is the port's.
bool hasPointShape(const uint8_t* pub, size_t length);

bool computeCommitment(Crypto& crypto,
                       const uint8_t appPub[kPointBytes],
                       const uint8_t na[kNonceBytes],
                       uint8_t out[kDigestBytes]);
// Returns the length of T, or 0 for an invalid uid or too small a buffer.
size_t buildTranscript(const char* uid,
                       size_t uidLength,
                       const uint8_t appPub[kPointBytes],
                       const uint8_t boardPub[kPointBytes],
                       const uint8_t na[kNonceBytes],
                       const uint8_t nb[kNonceBytes],
                       uint8_t* out,
                       size_t capacity);
bool deriveSessionKey(Crypto& crypto,
                      const uint8_t z[kCoordinateBytes],
                      const uint8_t* transcript,
                      size_t transcriptLength,
                      uint8_t outKey[kKeyBytes]);
bool deriveStatusKey(Crypto& crypto,
                     const uint8_t z[kCoordinateBytes],
                     const uint8_t* transcript,
                     size_t transcriptLength,
                     uint8_t outKey[kKeyBytes]);
bool computeStatusMac(Crypto& crypto,
                      const uint8_t statusKey[kKeyBytes],
                      const char* pairId,
                      size_t pairIdLength,
                      Status status,
                      const uint8_t nonce[kNonceBytes],
                      uint8_t outMac[kDigestBytes]);
bool deriveCode(Crypto& crypto, const uint8_t* transcript, size_t transcriptLength, uint32_t& outCode);
// "addone-ap-session-v2" || pairId. Returns the length, 0 if the id is not
// pair_id-shaped or `capacity` is too small.
size_t buildAad(const char* pairId, size_t pairIdLength, uint8_t* out, size_t capacity);
constexpr size_t kAadBytes = 20 + kPairIdChars;

bool constantTimeEqual(const uint8_t* a, const uint8_t* b, size_t length);
void wipe(void* data, size_t length);

// --- The board's state machine ----------------------------------------------------

class Core {
public:
  Core(Crypto& crypto, Random& random, Clock& clock);
  ~Core();

  // The hardware_uid /info reports (exact bytes). Pairing refuses (Internal)
  // until one is set. Ends any pairing when it changes.
  bool setHardwareUid(const char* uid, size_t length);

  // The pair budget: 3 answers, however long they take. These four methods
  // are the ONLY way to get one. Each SETS the budget (an unused earlier grant
  // never carries over) and first ends any unconfirmed pairing.
  //
  // At boot, when the board boots straight into setup: grants only for a
  // power-on or external (reset button) reset, and only for the first call
  // per boot (per Core). Never for unknown, software, panic, watchdog,
  // brownout, deep-sleep or SDIO resets. Opens setup.
  bool grantFromBoot(ResetReason reason);
  // The runtime 5-second hold (Config::kRecoveryHoldMs) that ENTERS setup
  // from tracking: no hotspot was open, so no attacker's code can be on the
  // LEDs. Refused (false) while setup is already open: a hold with the setup
  // hotspot open grants nothing, and the wiring must not call this then
  // (tickSetupRecovery_ discards long holds in setup; keep it so).
  bool grantOnEnteringSetup();
  // The owner's authenticated cloud recovery command. Opens setup.
  void grantFromOwnerCommand();
  // The first boot after a factory reset the owner started with the boot
  // hold or the cloud command (its own reboot is a software reset, so
  // grantFromBoot refuses it). The wiring decides whether this boot qualifies
  // (PairingWiring::bootGrant: a one-shot flag tied to the reset epoch); the
  // core only makes it once per boot, sharing grantFromBoot's latch: at most
  // one of the two grants per boot (per Core). Opens setup.
  bool grantAfterFactoryReset();
  // Every other entry into setup (a boot that grants nothing, a reconnect
  // escalation, an accepted USB attempt): setup is open, no budget. So a later
  // hold in setup is refused by grantOnEnteringSetup() whatever the wiring did.
  void enterSetupWithoutGrant();
  // The board left setup (joined Wi-Fi, back to tracking): ends any pairing,
  // budget 0, so the next entry into setup gives its own grant.
  void leaveSetup();
  bool setupOpen() const;
  // Never grant when the hotspot re-opens after a failed or reverted attempt:
  // a fake home network can cause that.
  uint8_t pairBudget() const;
  // Whether a pair request would be answered now (budget left and no pairing
  // in progress): /info carries it as `pair_ready`.
  bool pairReady();
  Display display();

  // POST /pair {commit}. Replaces a pairing waiting for its reveal; ends a
  // shown code (pair_needs_button, budget 0); with no budget ends any
  // unconfirmed pairing (pair_needs_button). A malformed or rate-limited
  // request changes nothing.
  Error pair(const uint8_t* commit, size_t commitLength, PairAnswer& out);

  // POST /pair/reveal {pair_id, app_pub, na}. Ok also for an exact repeat of
  // the reveal already accepted (an HTTP retry); a different one is refused
  // without changing anything.
  Error reveal(const char* pairId,
               size_t pairIdLength,
               const uint8_t* appPub,
               size_t appPubLength,
               const uint8_t* na,
               size_t naLength);

  // A short press of the board's button, released: `downMs` and `upMs` on the
  // same clock. Its only meaning is "confirm the code visible now"; it counts
  // only if the button went down at least 2 s after the code became visible
  // and was held at most kMaxShortPressMs. It never grants anything.
  PressResult press(uint32_t downMs, uint32_t upMs);

  // POST /session {schema_version: 2, pair_id, nonce, ct}. `ciphertext` is
  // ct || tag as sent. On Ok `out` holds the v1 JSON (not NUL-terminated).
  Error openSession(const char* pairId,
                    size_t pairIdLength,
                    const uint8_t* nonce,
                    size_t nonceLength,
                    const uint8_t* ciphertext,
                    size_t ciphertextLength,
                    uint8_t* out,
                    size_t outCapacity,
                    size_t& outLength);

  Status status(const char* pairId, size_t pairIdLength);
  // GET status with the phone's 16-byte poll nonce. For the current pairing
  // after its reveal was accepted, `outMac` authenticates (pair_id, status,
  // nonce) under k_status; otherwise no MAC (ending statuses, unknown ids,
  // waiting for a reveal). BadRequest for a nonce of the wrong length.
  Error authenticatedStatus(const char* pairId,
                            size_t pairIdLength,
                            const uint8_t* nonce,
                            size_t nonceLength,
                            Status& outStatus,
                            uint8_t outMac[kDigestBytes],
                            bool& outHasMac);
  void tick();
  // The hotspot closed or setup moved on: ends any pairing (Expired) and
  // spends the budget.
  void cancel();

  // The code the LEDs show, only while it is visible (after the reveal and
  // after any "interrupted" interval).
  bool shownCode(uint32_t& outCode);
  // Any pairing in progress (pending or confirmed).
  bool hasActivePairing() const { return phase_ != Phase::Idle; }

  // Test hook: only the secrets the current phase needs are held:
  //   idle: none; awaiting reveal: the scalar; code shown: k and the code
  //   (the scalar is gone); confirmed: k only.
  bool secretsWipedForPhase() const;
  // Test hook: true when every secret buffer is all zero.
  bool allSecretsZero() const;

private:
  enum class Phase : uint8_t { Idle = 0, AwaitingReveal, CodeShown, Confirmed };

  void expire_();
  bool interruptedNow_();
  bool codeVisible_();
  void end_(Status outcome);
  void grant_();
  Error endedError_(const char* pairId, size_t length) const;
  bool isCurrent_(const char* pairId, size_t length) const;
  bool isLast_(const char* pairId, size_t length) const;
  bool isZero_(const uint8_t* data, size_t length) const;

  Crypto& crypto_;
  Random& random_;
  Clock& clock_;

  Phase phase_ = Phase::Idle;
  char pairId_[kPairIdBufferBytes];
  uint8_t commit_[kDigestBytes];
  uint8_t scalar_[kScalarBytes];
  uint8_t boardPub_[kPointBytes];
  uint8_t nb_[kNonceBytes];
  uint8_t appPub_[kPointBytes];
  uint8_t na_[kNonceBytes];
  uint8_t key_[kKeyBytes];
  uint8_t statusKey_[kKeyBytes];
  uint32_t code_ = 0;
  uint32_t phaseStartedMs_ = 0;
  uint32_t codeVisibleMs_ = 0;
  uint8_t failedOpens_ = 0;

  char uid_[kMaxUidBytes];
  size_t uidLength_ = 0;

  uint8_t budget_ = 0;
  bool setupOpen_ = false;
  bool bootGrantSeen_ = false;
  bool interrupted_ = false;
  uint32_t lastEndMs_ = 0;
  bool answeredBefore_ = false;
  uint32_t lastAnswerMs_ = 0;

  char lastPairId_[kPairIdBufferBytes];
  Status lastStatus_ = Status::None;
};

} // namespace PairingCore
