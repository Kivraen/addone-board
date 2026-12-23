#include "pairing_core.h"

#include <string.h>

namespace PairingCore {

namespace {

// P-256 field prime p, big-endian.
const uint8_t kFieldPrime[kCoordinateBytes] = {
    0xff, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff};

const char kAlphabet[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

int decodeChar(char c) {
  if (c >= 'A' && c <= 'Z') return c - 'A';
  if (c >= 'a' && c <= 'z') return c - 'a' + 26;
  if (c >= '0' && c <= '9') return c - '0' + 52;
  if (c == '-') return 62;
  if (c == '_') return 63;
  return -1;
}

// Big-endian a < b (public values only; not constant time).
bool lessThan(const uint8_t* a, const uint8_t* b, size_t length) {
  for (size_t index = 0; index < length; ++index) {
    if (a[index] != b[index]) {
      return a[index] < b[index];
    }
  }
  return false;
}

bool sameId(const char* a, const char* b) {
  // Public identifiers, but compare without an early exit anyway.
  uint8_t diff = 0;
  for (size_t index = 0; index < kPairIdChars; ++index) {
    diff |= static_cast<uint8_t>(a[index] ^ b[index]);
  }
  return diff == 0;
}

} // namespace

bool isPairIdShape(const char* pairId, size_t length) {
  if (pairId == nullptr || length != kPairIdChars) return false;
  for (size_t index = 0; index < length; ++index) {
    if (decodeChar(pairId[index]) < 0) return false;
  }
  // 22 characters carry 132 bits; the last 4 must be zero (canonical 16 bytes).
  return (decodeChar(pairId[kPairIdChars - 1]) & 0x0f) == 0;
}

bool isValidHardwareUid(const char* uid, size_t length) {
  if (uid == nullptr || length == 0 || length > kMaxUidBytes) return false;
  for (size_t index = 0; index < length; ++index) {
    const uint8_t c = static_cast<uint8_t>(uid[index]);
    if (c < 0x21 || c > 0x7e) return false;
  }
  return true;
}

// --- Wire names --------------------------------------------------------------------

const char* statusWireName(Status status) {
  switch (status) {
    case Status::Pending:
      return "pending";
    case Status::Confirmed:
      return "confirmed";
    case Status::Used:
      return "used";
    case Status::Replaced:
      return "replaced";
    case Status::Refused:
      return "refused";
    case Status::Expired:
      return "expired";
    case Status::None:
    default:
      return "unknown";
  }
}

const char* errorWireName(Error error) {
  switch (error) {
    case Error::Ok:
      return "ok";
    case Error::BadRequest:
      return "pair_bad_request";
    case Error::UnknownPair:
      return "pair_unknown";
    case Error::Replaced:
      return "pair_replaced";
    case Error::Expired:
      return "pair_expired";
    case Error::Refused:
      return "pair_refused";
    case Error::Busy:
      return "pair_busy";
    case Error::AlreadyRevealed:
      return "pair_already_revealed";
    case Error::NotConfirmed:
      return "pair_not_confirmed";
    case Error::Used:
      return "pair_used";
    case Error::NeedsButton:
      return "pair_needs_button";
    case Error::RateLimited:
      return "pair_rate_limited";
    case Error::OpenFailed:
      return "pair_open_failed";
    case Error::Internal:
    default:
      return "pair_internal";
  }
}

int errorHttpStatus(Error error) {
  switch (error) {
    case Error::Ok:
      return 200;
    case Error::BadRequest:
    case Error::OpenFailed:
      return 400;
    case Error::Refused:
      return 403;
    case Error::UnknownPair:
      return 404;
    case Error::Replaced:
    case Error::Busy:
    case Error::AlreadyRevealed:
    case Error::NotConfirmed:
    case Error::Used:
    case Error::NeedsButton:
      return 409;
    case Error::Expired:
      return 410;
    case Error::RateLimited:
      return 429;
    case Error::Internal:
    default:
      return 500;
  }
}

// --- Helpers -------------------------------------------------------------------------

void wipe(void* data, size_t length) {
  volatile uint8_t* bytes = static_cast<volatile uint8_t*>(data);
  while (length-- > 0) {
    *bytes++ = 0;
  }
}

bool constantTimeEqual(const uint8_t* a, const uint8_t* b, size_t length) {
  volatile uint8_t diff = 0;
  for (size_t index = 0; index < length; ++index) {
    diff = static_cast<uint8_t>(diff | (a[index] ^ b[index]));
  }
  return diff == 0;
}

size_t base64urlEncodedLength(size_t length) {
  return (length / 3) * 4 + ((length % 3) == 0 ? 0 : (length % 3) + 1);
}

bool base64urlEncode(const uint8_t* data, size_t length, char* out, size_t capacity) {
  const size_t needed = base64urlEncodedLength(length);
  if (out == nullptr || capacity < needed + 1) return false;
  size_t o = 0;
  size_t i = 0;
  while (i + 3 <= length) {
    const uint32_t v = (static_cast<uint32_t>(data[i]) << 16) | (static_cast<uint32_t>(data[i + 1]) << 8) | data[i + 2];
    out[o++] = kAlphabet[(v >> 18) & 0x3f];
    out[o++] = kAlphabet[(v >> 12) & 0x3f];
    out[o++] = kAlphabet[(v >> 6) & 0x3f];
    out[o++] = kAlphabet[v & 0x3f];
    i += 3;
  }
  const size_t rest = length - i;
  if (rest == 1) {
    const uint32_t v = static_cast<uint32_t>(data[i]) << 16;
    out[o++] = kAlphabet[(v >> 18) & 0x3f];
    out[o++] = kAlphabet[(v >> 12) & 0x3f];
  } else if (rest == 2) {
    const uint32_t v = (static_cast<uint32_t>(data[i]) << 16) | (static_cast<uint32_t>(data[i + 1]) << 8);
    out[o++] = kAlphabet[(v >> 18) & 0x3f];
    out[o++] = kAlphabet[(v >> 12) & 0x3f];
    out[o++] = kAlphabet[(v >> 6) & 0x3f];
  }
  out[o] = '\0';
  return true;
}

bool base64urlDecode(const char* text, size_t textLength, uint8_t* out, size_t capacity, size_t& outLength) {
  outLength = 0;
  if (text == nullptr || (textLength % 4) == 1) return false;
  const size_t needed = (textLength / 4) * 3 + ((textLength % 4) == 0 ? 0 : (textLength % 4) - 1);
  if (needed > capacity) return false;
  size_t o = 0;
  size_t i = 0;
  while (i + 4 <= textLength) {
    int v[4];
    for (int k = 0; k < 4; ++k) {
      v[k] = decodeChar(text[i + k]);
      if (v[k] < 0) return false;
    }
    const uint32_t word = (static_cast<uint32_t>(v[0]) << 18) | (static_cast<uint32_t>(v[1]) << 12) |
                          (static_cast<uint32_t>(v[2]) << 6) | static_cast<uint32_t>(v[3]);
    out[o++] = static_cast<uint8_t>(word >> 16);
    out[o++] = static_cast<uint8_t>(word >> 8);
    out[o++] = static_cast<uint8_t>(word);
    i += 4;
  }
  const size_t rest = textLength - i;
  if (rest == 2) {
    const int a = decodeChar(text[i]);
    const int b = decodeChar(text[i + 1]);
    if (a < 0 || b < 0 || (b & 0x0f) != 0) return false;
    out[o++] = static_cast<uint8_t>((a << 2) | (b >> 4));
  } else if (rest == 3) {
    const int a = decodeChar(text[i]);
    const int b = decodeChar(text[i + 1]);
    const int c = decodeChar(text[i + 2]);
    if (a < 0 || b < 0 || c < 0 || (c & 0x03) != 0) return false;
    out[o++] = static_cast<uint8_t>((a << 2) | (b >> 4));
    out[o++] = static_cast<uint8_t>(((b & 0x0f) << 4) | (c >> 2));
  }
  outLength = o;
  return true;
}

bool hasPointShape(const uint8_t* pub, size_t length) {
  if (pub == nullptr || length != kPointBytes || pub[0] != 0x04) return false;
  const uint8_t* x = pub + 1;
  const uint8_t* y = pub + 1 + kCoordinateBytes;
  if (!lessThan(x, kFieldPrime, kCoordinateBytes) || !lessThan(y, kFieldPrime, kCoordinateBytes)) return false;
  uint8_t any = 0;
  for (size_t index = 1; index < kPointBytes; ++index) any |= pub[index];
  return any != 0;
}

bool computeCommitment(Crypto& crypto,
                       const uint8_t appPub[kPointBytes],
                       const uint8_t na[kNonceBytes],
                       uint8_t out[kDigestBytes]) {
  const size_t labelLength = strlen(kCommitLabel);
  uint8_t input[21 + kPointBytes + kNonceBytes];
  if (labelLength != 21) return false;
  memcpy(input, kCommitLabel, labelLength);
  memcpy(input + labelLength, appPub, kPointBytes);
  memcpy(input + labelLength + kPointBytes, na, kNonceBytes);
  const bool ok = crypto.sha256(input, sizeof(input), out);
  wipe(input, sizeof(input));
  return ok;
}

size_t buildTranscript(const char* uid,
                       size_t uidLength,
                       const uint8_t appPub[kPointBytes],
                       const uint8_t boardPub[kPointBytes],
                       const uint8_t na[kNonceBytes],
                       const uint8_t nb[kNonceBytes],
                       uint8_t* out,
                       size_t capacity) {
  const size_t length = 1 + uidLength + kTranscriptBaseBytes;
  if (!isValidHardwareUid(uid, uidLength) || out == nullptr || capacity < length) return 0;
  uint8_t* cursor = out;
  *cursor++ = static_cast<uint8_t>(uidLength);
  memcpy(cursor, uid, uidLength);
  cursor += uidLength;
  memcpy(cursor, appPub, kPointBytes);
  cursor += kPointBytes;
  memcpy(cursor, boardPub, kPointBytes);
  cursor += kPointBytes;
  memcpy(cursor, na, kNonceBytes);
  cursor += kNonceBytes;
  memcpy(cursor, nb, kNonceBytes);
  return length;
}

bool deriveSessionKey(Crypto& crypto,
                      const uint8_t z[kCoordinateBytes],
                      const uint8_t* transcript,
                      size_t transcriptLength,
                      uint8_t outKey[kKeyBytes]) {
  uint8_t salt[kDigestBytes];
  uint8_t prk[kDigestBytes];
  uint8_t info[16 + 1];
  bool ok = strlen(kKeyLabel) == 16;
  memcpy(info, kKeyLabel, 16);
  info[16] = 0x01;
  ok = ok && transcript != nullptr && transcriptLength > 0 && crypto.sha256(transcript, transcriptLength, salt);
  ok = ok && crypto.hmacSha256(salt, sizeof(salt), z, kCoordinateBytes, prk);
  ok = ok && crypto.hmacSha256(prk, sizeof(prk), info, sizeof(info), outKey);
  wipe(salt, sizeof(salt));
  wipe(prk, sizeof(prk));
  if (!ok) wipe(outKey, kKeyBytes);
  return ok;
}

bool deriveStatusKey(Crypto& crypto,
                     const uint8_t z[kCoordinateBytes],
                     const uint8_t* transcript,
                     size_t transcriptLength,
                     uint8_t outKey[kKeyBytes]) {
  uint8_t salt[kDigestBytes];
  uint8_t prk[kDigestBytes];
  uint8_t info[19 + 1];
  bool ok = strlen(kStatusKeyLabel) == 19;
  memcpy(info, kStatusKeyLabel, 19);
  info[19] = 0x01;
  ok = ok && transcript != nullptr && transcriptLength > 0 && crypto.sha256(transcript, transcriptLength, salt);
  ok = ok && crypto.hmacSha256(salt, sizeof(salt), z, kCoordinateBytes, prk);
  ok = ok && crypto.hmacSha256(prk, sizeof(prk), info, sizeof(info), outKey);
  wipe(salt, sizeof(salt));
  wipe(prk, sizeof(prk));
  if (!ok) wipe(outKey, kKeyBytes);
  return ok;
}

bool computeStatusMac(Crypto& crypto,
                      const uint8_t statusKey[kKeyBytes],
                      const char* pairId,
                      size_t pairIdLength,
                      Status status,
                      const uint8_t nonce[kNonceBytes],
                      uint8_t outMac[kDigestBytes]) {
  const size_t labelLength = strlen(kStatusMacLabel);
  const char* word = statusWireName(status);
  const size_t wordLength = strlen(word);
  uint8_t input[21 + kPairIdChars + 9 + kNonceBytes];
  if (labelLength != 21 || !isPairIdShape(pairId, pairIdLength) || wordLength > 9) return false;
  size_t length = 0;
  memcpy(input, kStatusMacLabel, labelLength);
  length += labelLength;
  memcpy(input + length, pairId, kPairIdChars);
  length += kPairIdChars;
  memcpy(input + length, word, wordLength);
  length += wordLength;
  memcpy(input + length, nonce, kNonceBytes);
  length += kNonceBytes;
  const bool ok = crypto.hmacSha256(statusKey, kKeyBytes, input, length, outMac);
  wipe(input, sizeof(input));
  return ok;
}

bool deriveCode(Crypto& crypto, const uint8_t* transcript, size_t transcriptLength, uint32_t& outCode) {
  uint8_t input[13 + kMaxTranscriptBytes];
  uint8_t digest[kDigestBytes];
  outCode = 0;
  if (strlen(kSasLabel) != 13 || transcript == nullptr || transcriptLength == 0 ||
      transcriptLength > kMaxTranscriptBytes) {
    return false;
  }
  memcpy(input, kSasLabel, 13);
  memcpy(input + 13, transcript, transcriptLength);
  const bool ok = crypto.sha256(input, 13 + transcriptLength, digest);
  if (ok) {
    const uint32_t value = (static_cast<uint32_t>(digest[0]) << 24) | (static_cast<uint32_t>(digest[1]) << 16) |
                           (static_cast<uint32_t>(digest[2]) << 8) | static_cast<uint32_t>(digest[3]);
    outCode = value % kCodeModulus;
  }
  wipe(input, sizeof(input));
  wipe(digest, sizeof(digest));
  return ok;
}

size_t buildAad(const char* pairId, size_t pairIdLength, uint8_t* out, size_t capacity) {
  const size_t labelLength = strlen(kAadLabel);
  if (!isPairIdShape(pairId, pairIdLength) || out == nullptr || capacity < labelLength + kPairIdChars) return 0;
  memcpy(out, kAadLabel, labelLength);
  memcpy(out + labelLength, pairId, kPairIdChars);
  return labelLength + kPairIdChars;
}

// --- Core ------------------------------------------------------------------------------

Core::Core(Crypto& crypto, Random& random, Clock& clock) : crypto_(crypto), random_(random), clock_(clock) {
  wipe(pairId_, sizeof(pairId_));
  wipe(commit_, sizeof(commit_));
  wipe(scalar_, sizeof(scalar_));
  wipe(boardPub_, sizeof(boardPub_));
  wipe(nb_, sizeof(nb_));
  wipe(appPub_, sizeof(appPub_));
  wipe(na_, sizeof(na_));
  wipe(key_, sizeof(key_));
  wipe(statusKey_, sizeof(statusKey_));
  wipe(lastPairId_, sizeof(lastPairId_));
  wipe(uid_, sizeof(uid_));
}

Core::~Core() {
  end_(Status::Expired);
  wipe(uid_, sizeof(uid_));
}

bool Core::isZero_(const uint8_t* data, size_t length) const {
  uint8_t any = 0;
  for (size_t index = 0; index < length; ++index) any |= data[index];
  return any == 0;
}

bool Core::allSecretsZero() const {
  return isZero_(scalar_, sizeof(scalar_)) && isZero_(key_, sizeof(key_)) && isZero_(statusKey_, sizeof(statusKey_)) &&
         code_ == 0;
}

bool Core::secretsWipedForPhase() const {
  switch (phase_) {
    case Phase::Idle:
      return allSecretsZero();
    case Phase::AwaitingReveal:
      return isZero_(key_, sizeof(key_)) && isZero_(statusKey_, sizeof(statusKey_)) && code_ == 0;
    case Phase::CodeShown:
      return isZero_(scalar_, sizeof(scalar_));
    case Phase::Confirmed:
      return isZero_(scalar_, sizeof(scalar_)) && code_ == 0;
  }
  return false;
}

bool Core::setHardwareUid(const char* uid, size_t length) {
  if (!isValidHardwareUid(uid, length)) return false;
  if (length != uidLength_ || memcmp(uid, uid_, length) != 0) {
    end_(Status::Expired);
    wipe(uid_, sizeof(uid_));
    memcpy(uid_, uid, length);
    uidLength_ = length;
  }
  return true;
}

bool bootMayGrant(ResetReason reason) {
  return reason == ResetReason::PowerOn || reason == ResetReason::External;
}

void Core::grant_() {
  // A code shown before the grant must not survive with a fresh budget: any
  // unconfirmed pairing ends first ("interrupted"). A confirmed one keeps its
  // send window. The budget is set, never added to.
  if (phase_ == Phase::AwaitingReveal || phase_ == Phase::CodeShown) {
    end_(Status::Replaced);
  }
  budget_ = kPairBudget;
  setupOpen_ = true;
}

bool Core::grantFromBoot(ResetReason reason) {
  if (bootGrantSeen_) return false;  // one grant per boot at most
  bootGrantSeen_ = true;
  if (!bootMayGrant(reason)) return false;
  grant_();
  return true;
}

bool Core::grantOnEnteringSetup() {
  if (setupOpen_) return false;  // a hold with the setup hotspot open grants nothing
  grant_();
  return true;
}

void Core::grantFromOwnerCommand() {
  grant_();
}

bool Core::grantAfterFactoryReset() {
  if (bootGrantSeen_) return false;  // shares the once-per-boot latch with grantFromBoot
  bootGrantSeen_ = true;
  grant_();
  return true;
}

void Core::enterSetupWithoutGrant() {
  setupOpen_ = true;
}

void Core::leaveSetup() {
  end_(Status::Expired);
  budget_ = 0;
  setupOpen_ = false;
}

bool Core::setupOpen() const {
  return setupOpen_;
}

uint8_t Core::pairBudget() const { return budget_; }

bool Core::pairReady() {
  expire_();
  return budget_ > 0 && phase_ == Phase::Idle;
}

bool Core::interruptedNow_() {
  if (!interrupted_) return false;
  if (clock_.nowMs() - lastEndMs_ < kInterruptedMs) return true;
  interrupted_ = false;  // so the millis wrap never brings it back
  return false;
}

bool Core::codeVisible_() {
  return phase_ == Phase::CodeShown && static_cast<int32_t>(clock_.nowMs() - codeVisibleMs_) >= 0;
}

Display Core::display() {
  expire_();
  if (phase_ == Phase::Confirmed) return Display::Confirmed;
  if (interruptedNow_()) return Display::Interrupted;
  if (phase_ == Phase::CodeShown) return Display::Code;
  if (phase_ == Phase::AwaitingReveal) return Display::Waiting;
  return budget_ > 0 ? Display::Ready : Display::Idle;
}

void Core::end_(Status outcome) {
  if (phase_ == Phase::CodeShown || phase_ == Phase::Confirmed) {
    // Once a code has been shown, any ending needs a new physical grant.
    budget_ = 0;
  }
  if (phase_ != Phase::Idle) {
    memcpy(lastPairId_, pairId_, sizeof(lastPairId_));
    lastStatus_ = outcome;
    if (outcome != Status::Used) {
      // Replaced, refused or expired: the LEDs show "interrupted" and no code
      // can be shown or confirmed for kInterruptedMs.
      interrupted_ = true;
      lastEndMs_ = clock_.nowMs();
    }
  }
  failedOpens_ = 0;
  codeVisibleMs_ = 0;
  phase_ = Phase::Idle;
  wipe(scalar_, sizeof(scalar_));
  wipe(key_, sizeof(key_));
  wipe(statusKey_, sizeof(statusKey_));
  code_ = 0;
  wipe(commit_, sizeof(commit_));
  wipe(boardPub_, sizeof(boardPub_));
  wipe(nb_, sizeof(nb_));
  wipe(appPub_, sizeof(appPub_));
  wipe(na_, sizeof(na_));
  wipe(pairId_, sizeof(pairId_));
  phaseStartedMs_ = 0;
}

void Core::expire_() {
  if (phase_ == Phase::Idle) return;
  const uint32_t elapsed = clock_.nowMs() - phaseStartedMs_;
  uint32_t window = 0;
  switch (phase_) {
    case Phase::AwaitingReveal:
      window = kRevealWindowMs;
      break;
    case Phase::CodeShown:
      window = kPressWindowMs;
      break;
    case Phase::Confirmed:
      window = kSendWindowMs;
      break;
    case Phase::Idle:
      return;
  }
  if (elapsed >= window) {
    end_(Status::Expired);
  }
}

void Core::tick() {
  expire_();
}

void Core::cancel() {
  end_(Status::Expired);
  budget_ = 0;
}

bool Core::isCurrent_(const char* pairId, size_t length) const {
  return phase_ != Phase::Idle && isPairIdShape(pairId, length) && sameId(pairId, pairId_);
}

bool Core::isLast_(const char* pairId, size_t length) const {
  return lastStatus_ != Status::None && isPairIdShape(pairId, length) && sameId(pairId, lastPairId_);
}

Error Core::endedError_(const char* pairId, size_t length) const {
  if (!isLast_(pairId, length)) {
    return Error::UnknownPair;
  }
  switch (lastStatus_) {
    case Status::Replaced:
      return Error::Replaced;
    case Status::Refused:
      return Error::Refused;
    case Status::Used:
      return Error::Used;
    case Status::Expired:
    default:
      return Error::Expired;
  }
}

Error Core::authenticatedStatus(const char* pairId,
                               size_t pairIdLength,
                               const uint8_t* nonce,
                               size_t nonceLength,
                               Status& outStatus,
                               uint8_t outMac[kDigestBytes],
                               bool& outHasMac) {
  outHasMac = false;
  wipe(outMac, kDigestBytes);
  outStatus = status(pairId, pairIdLength);
  if (nonce == nullptr || nonceLength != kNonceBytes) {
    return Error::BadRequest;
  }
  // Only the current pairing, once its reveal was accepted (the key exists).
  if (!isCurrent_(pairId, pairIdLength) || (phase_ != Phase::CodeShown && phase_ != Phase::Confirmed)) {
    return Error::Ok;
  }
  outHasMac = computeStatusMac(crypto_, statusKey_, pairId_, kPairIdChars, outStatus, nonce, outMac);
  if (!outHasMac) wipe(outMac, kDigestBytes);
  return Error::Ok;
}

Status Core::status(const char* pairId, size_t length) {
  expire_();
  if (isCurrent_(pairId, length)) {
    return phase_ == Phase::Confirmed ? Status::Confirmed : Status::Pending;
  }
  return isLast_(pairId, length) ? lastStatus_ : Status::None;
}

Error Core::pair(const uint8_t* commit, size_t commitLength, PairAnswer& out) {
  memset(&out, 0, sizeof(out));
  if (commit == nullptr || commitLength != kDigestBytes) {
    return Error::BadRequest;
  }
  expire_();
  if (phase_ == Phase::Confirmed) {
    return Error::Busy;
  }
  // A visible code is never replaced by another code: a request while a code
  // is shown ends that pairing and spends the budget, so the next code needs
  // a press while no digits are shown.
  if (phase_ == Phase::CodeShown) {
    end_(Status::Replaced);
    budget_ = 0;
    return Error::NeedsButton;
  }
  // Nothing below generates a key unless the request is going to be answered.
  // With the budget spent, an unconfirmed pairing ends first, so the press
  // that re-arms can never confirm a code someone left behind.
  if (budget_ == 0) {
    if (phase_ != Phase::Idle) end_(Status::Replaced);
    return Error::NeedsButton;
  }
  const uint32_t now = clock_.nowMs();
  if (answeredBefore_ && now - lastAnswerMs_ < kPairIntervalMs) {
    return Error::RateLimited;
  }
  if (uidLength_ == 0) {
    return Error::Internal;
  }
  if (phase_ != Phase::Idle) {
    end_(Status::Replaced);
  }

  // Private scalar (redrawn while out of range), then Nb, then pair_id.
  ScalarResult scalar = ScalarResult::OutOfRange;
  for (uint8_t draw = 0; draw < kMaxScalarDraws && scalar == ScalarResult::OutOfRange; ++draw) {
    if (!random_.fill(scalar_, sizeof(scalar_))) {
      scalar = ScalarResult::Failed;
      break;
    }
    scalar = crypto_.publicKeyFromScalar(scalar_, boardPub_);
  }
  uint8_t idBytes[kPairIdBytes];
  bool ok = scalar == ScalarResult::Ok && hasPointShape(boardPub_, sizeof(boardPub_)) &&
            random_.fill(nb_, sizeof(nb_)) && random_.fill(idBytes, sizeof(idBytes)) &&
            base64urlEncode(idBytes, sizeof(idBytes), pairId_, sizeof(pairId_));
  wipe(idBytes, sizeof(idBytes));
  if (ok && lastStatus_ != Status::None && sameId(pairId_, lastPairId_)) {
    ok = false;  // a repeated id would make /pair/status ambiguous
  }
  if (!ok) {
    // Not a pairing yet: wipe without recording an outcome or spending budget.
    phase_ = Phase::Idle;
    end_(Status::None);
    return Error::Internal;
  }

  --budget_;
  answeredBefore_ = true;
  lastAnswerMs_ = now;
  memcpy(commit_, commit, kDigestBytes);
  phase_ = Phase::AwaitingReveal;
  phaseStartedMs_ = now;

  memcpy(out.pairId, pairId_, sizeof(out.pairId));
  memcpy(out.boardPub, boardPub_, sizeof(out.boardPub));
  memcpy(out.nb, nb_, sizeof(out.nb));
  return Error::Ok;
}

Error Core::reveal(const char* pairId,
                   size_t pairIdLength,
                   const uint8_t* appPub,
                   size_t appPubLength,
                   const uint8_t* na,
                   size_t naLength) {
  expire_();
  if (!isCurrent_(pairId, pairIdLength)) {
    return endedError_(pairId, pairIdLength);
  }
  if (phase_ != Phase::AwaitingReveal) {
    // An exact repeat of the accepted reveal is an HTTP retry; anything else
    // is refused without touching the pairing.
    if (appPub == nullptr || na == nullptr || appPubLength != kPointBytes || naLength != kNonceBytes) {
      return Error::AlreadyRevealed;
    }
    const bool samePub = constantTimeEqual(appPub, appPub_, kPointBytes);
    const bool sameNa = constantTimeEqual(na, na_, kNonceBytes);
    return (samePub && sameNa) ? Error::Ok : Error::AlreadyRevealed;
  }

  // 1. The commitment, before anything derived from the board's key exists.
  bool ok = appPub != nullptr && na != nullptr && appPubLength == kPointBytes && naLength == kNonceBytes;
  if (ok) {
    uint8_t expected[kDigestBytes];
    ok = computeCommitment(crypto_, appPub, na, expected) && constantTimeEqual(expected, commit_, kDigestBytes);
    wipe(expected, sizeof(expected));
  }
  // 2. The point.
  ok = ok && hasPointShape(appPub, appPubLength) && crypto_.validatePublicKey(appPub) &&
       !constantTimeEqual(appPub, boardPub_, kPointBytes);
  if (!ok) {
    end_(Status::Refused);
    return Error::Refused;
  }

  memcpy(appPub_, appPub, kPointBytes);
  memcpy(na_, na, kNonceBytes);

  uint8_t z[kCoordinateBytes];
  uint8_t transcript[kMaxTranscriptBytes];
  const size_t transcriptLength =
      buildTranscript(uid_, uidLength_, appPub_, boardPub_, na_, nb_, transcript, sizeof(transcript));
  bool derived = transcriptLength > 0 && crypto_.ecdhSharedX(scalar_, appPub_, z);
  wipe(scalar_, sizeof(scalar_));  // one use only
  derived = derived && deriveSessionKey(crypto_, z, transcript, transcriptLength, key_);
  derived = derived && deriveStatusKey(crypto_, z, transcript, transcriptLength, statusKey_);
  derived = derived && deriveCode(crypto_, transcript, transcriptLength, code_);
  wipe(z, sizeof(z));
  wipe(transcript, sizeof(transcript));
  if (!derived) {
    end_(Status::Refused);
    return Error::Internal;
  }

  const uint32_t now = clock_.nowMs();
  phase_ = Phase::CodeShown;
  phaseStartedMs_ = now;  // the 120 s press window
  // The code becomes visible once any "interrupted" interval is over; the
  // press guard counts from then.
  codeVisibleMs_ = interruptedNow_() ? lastEndMs_ + kInterruptedMs : now;
  return Error::Ok;
}

PressResult Core::press(uint32_t downMs, uint32_t upMs) {
  expire_();
  const uint32_t now = clock_.nowMs();
  // A short press has one meaning: confirm the code visible now. Anything
  // else is ignored: no code (idle, ready, waiting, interrupted), confirmed,
  // a time in the future, or a hold (never a press, whatever the wiring does).
  // (up < down wraps to a huge hold, so it is refused by the length check.)
  if (static_cast<int32_t>(now - upMs) < 0 || upMs - downMs > kMaxShortPressMs) {
    return PressResult::Ignored;
  }
  if (!codeVisible_()) {
    return PressResult::Ignored;
  }
  // The button must have gone down at least the guard time after this code
  // became visible; a press that began before (or just after) does not count.
  const int32_t sinceCode = static_cast<int32_t>(downMs - codeVisibleMs_);
  if (sinceCode < static_cast<int32_t>(kPressGuardMs)) {
    return PressResult::Ignored;
  }
  phase_ = Phase::Confirmed;
  phaseStartedMs_ = now;
  code_ = 0;
  return PressResult::Confirmed;
}

bool Core::shownCode(uint32_t& outCode) {
  expire_();
  if (!codeVisible_()) {
    outCode = 0;
    return false;
  }
  outCode = code_;
  return true;
}

Error Core::openSession(const char* pairId,
                        size_t pairIdLength,
                        const uint8_t* nonce,
                        size_t nonceLength,
                        const uint8_t* ciphertext,
                        size_t ciphertextLength,
                        uint8_t* out,
                        size_t outCapacity,
                        size_t& outLength) {
  outLength = 0;
  expire_();
  if (!isCurrent_(pairId, pairIdLength)) {
    return endedError_(pairId, pairIdLength);
  }
  if (phase_ != Phase::Confirmed) {
    return Error::NotConfirmed;  // nothing decrypted
  }

  // Wrong lengths are refused before decrypting and change nothing.
  const bool shaped = nonce != nullptr && nonceLength == kGcmNonceBytes && ciphertext != nullptr &&
                      ciphertextLength > kTagBytes && ciphertextLength - kTagBytes <= kMaxPlaintextBytes &&
                      out != nullptr && outCapacity >= ciphertextLength - kTagBytes;
  uint8_t aad[kAadBytes];
  const size_t aadLength = shaped ? buildAad(pairId_, kPairIdChars, aad, sizeof(aad)) : 0;
  if (aadLength != kAadBytes) {
    wipe(aad, sizeof(aad));
    return Error::BadRequest;
  }
  // A failed tag never releases plaintext. A sniffer's junk must not end a
  // confirmed pairing at once, so the pairing ends on the kMaxFailedOpens-th.
  const size_t plainLength = ciphertextLength - kTagBytes;
  const bool ok = crypto_.aesGcmOpen(key_, nonce, aad, aadLength, ciphertext, plainLength, ciphertext + plainLength, out);
  wipe(aad, sizeof(aad));
  if (!ok) {
    wipe(out, plainLength);
    if (++failedOpens_ >= kMaxFailedOpens) {
      end_(Status::Refused);
      return Error::Refused;
    }
    return Error::OpenFailed;
  }
  outLength = plainLength;
  end_(Status::Used);  // ends a confirmed pairing: the budget is 0, pairing mode is over
  return Error::Ok;
}

} // namespace PairingCore
