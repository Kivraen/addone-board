#include "identity_core.h"

#include <stdio.h>
#include <string.h>

namespace IdentityCore {
namespace {

using IdentityProof::kKeyBytes;
using IdentityProof::kRootBytes;
using IdentityProof::secureZero;

constexpr size_t kBlobVersionOffset = 0;
constexpr size_t kBlobModeOffset = 1;
constexpr size_t kBlobRootOffset = 4;
constexpr size_t kBlobCrcOffset = kBlobRootOffset + kRootBytes;  // 36
constexpr size_t kRandomDrawBytes = 64;
constexpr uint8_t kRandomDrawAttempts = 4;

bool isValidStoredMode(uint8_t value) {
  return value == static_cast<uint8_t>(IdMode::MacProvisional) ||
         value == static_cast<uint8_t>(IdMode::MacLocked) ||
         value == static_cast<uint8_t>(IdMode::FingerprintLocked);
}

bool isMac(IdMode mode) {
  return mode == IdMode::MacProvisional || mode == IdMode::MacLocked;
}

bool allBytesEqual(const uint8_t* data, size_t length, uint8_t value) {
  for (size_t index = 0; index < length; ++index) {
    if (data[index] != value) {
      return false;
    }
  }
  return true;
}

void writeLe32(uint8_t* out, uint32_t value) {
  out[0] = static_cast<uint8_t>(value & 0xFF);
  out[1] = static_cast<uint8_t>((value >> 8) & 0xFF);
  out[2] = static_cast<uint8_t>((value >> 16) & 0xFF);
  out[3] = static_cast<uint8_t>((value >> 24) & 0xFF);
}

uint32_t readLe32(const uint8_t* in) {
  return static_cast<uint32_t>(in[0]) | (static_cast<uint32_t>(in[1]) << 8) |
         (static_cast<uint32_t>(in[2]) << 16) | (static_cast<uint32_t>(in[3]) << 24);
}

// Parses a stored blob. False for wrong version, CRC, reserved bytes or mode.
bool parseBlob(const uint8_t* blob, size_t length, uint8_t outRoot[kRootBytes], IdMode& outMode) {
  if (length != kBlobBytes) {
    return false;
  }
  if (blob[kBlobVersionOffset] != kBlobVersion || blob[2] != 0 || blob[3] != 0) {
    return false;
  }
  if (!isValidStoredMode(blob[kBlobModeOffset])) {
    return false;
  }
  if (crc32(blob, kBlobCrcOffset) != readLe32(blob + kBlobCrcOffset)) {
    return false;
  }
  memcpy(outRoot, blob + kBlobRootOffset, kRootBytes);
  outMode = static_cast<IdMode>(blob[kBlobModeOffset]);
  return true;
}

void copyText(char* out, size_t outSize, const char* text) {
  if (!out || outSize == 0) {
    return;
  }
  const size_t length = text ? strlen(text) : 0;
  if (length >= outSize) {
    out[0] = '\0';
    return;
  }
  if (length > 0) {
    memcpy(out, text, length);
  }
  out[length] = '\0';
}

} // namespace

uint32_t crc32(const uint8_t* data, size_t length) {
  uint32_t crc = 0xFFFFFFFFu;
  for (size_t index = 0; index < length; ++index) {
    crc ^= data[index];
    for (uint8_t bit = 0; bit < 8; ++bit) {
      crc = (crc & 1u) ? (crc >> 1) ^ 0xEDB88320u : (crc >> 1);
    }
  }
  return ~crc;
}

IdMode modeFromBootEvidence(const BootEvidence& evidence) {
  // Row 1: the board has been claimed.
  if (evidence.readyForTracking == Evidence::Present || evidence.mqttUsername == Evidence::Present) {
    return IdMode::MacLocked;
  }
  // A read we could not trust never makes a board look blank.
  if (evidence.readyForTracking == Evidence::Error || evidence.mqttUsername == Evidence::Error ||
      evidence.deviceAuthToken == Evidence::Error || evidence.resetEpoch == Evidence::Error) {
    return IdMode::MacProvisional;
  }
  // Row 2: blank board.
  if (evidence.deviceAuthToken == Evidence::Absent && evidence.resetEpoch == Evidence::Absent) {
    return IdMode::FingerprintLocked;
  }
  // Row 3: old firmware ran, nothing proves a claim.
  return IdMode::MacProvisional;
}

const char* stateName(State state) {
  switch (state) {
    case State::NotLoaded:
      return "not_loaded";
    case State::Absent:
      return "not_created";
    case State::Ready:
      return "ready";
    case State::Unavailable:
      return "unavailable";
    case State::StorageError:
      return "storage_error";
    case State::CreateFailed:
      return "create_failed";
  }
  return "unknown";
}

const char* modeName(IdMode mode) {
  switch (mode) {
    case IdMode::MacProvisional:
      return "mac_provisional";
    case IdMode::MacLocked:
      return "mac";
    case IdMode::FingerprintLocked:
      return "fingerprint";
  }
  return "unknown";
}

Identity::Identity(Store& store, Platform& platform, const IdentityProof::Crypto& crypto)
    : store_(store), platform_(platform), crypto_(crypto) {}

void Identity::begin(const uint8_t mac[6], const char* envLabel, const BootEvidence& evidence) {
  Guard guard(platform_);
  if (state_ != State::NotLoaded) {
    return;
  }

  memcpy(mac_, mac, sizeof(mac_));
  snprintf(macUid_, sizeof(macUid_), "AO_%02X%02X%02X%02X%02X%02X", mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  bootMode_ = modeFromBootEvidence(evidence);
  mode_ = bootMode_;

  if (!IdentityProof::isValidEnvLabel(envLabel)) {
    state_ = State::Unavailable;
    return;
  }
  copyText(envLabel_, sizeof(envLabel_), envLabel);
  load_();
}

void Identity::load_() {
  uint8_t blob[kBlobBytes + 8];
  size_t blobLength = 0;
  const ReadStatus idStatus = store_.readBlob(kIdKey, blob, sizeof(blob), blobLength);

  uint8_t storedMode = 0;
  const ReadStatus modeStatus = store_.readU8(kModeKey, storedMode);
  char reg[IdentityProof::kMaxEnvLabelChars + 1] = {0};
  const ReadStatus regStatus = store_.readString(kRegKey, reg, sizeof(reg));
  uint8_t conflict = 0;
  const ReadStatus conflictStatus = store_.readU8(kConflictKey, conflict);

  const bool anyFlagExists = modeStatus == ReadStatus::Ok || modeStatus == ReadStatus::WrongSize ||
                             regStatus == ReadStatus::Ok || regStatus == ReadStatus::WrongSize ||
                             conflictStatus == ReadStatus::Ok || conflictStatus == ReadStatus::WrongSize;
  const bool anyFlagReadFailed =
      modeStatus == ReadStatus::Error || regStatus == ReadStatus::Error || conflictStatus == ReadStatus::Error;

  if (idStatus == ReadStatus::Error) {
    secureZero(blob, sizeof(blob));
    state_ = State::Unavailable;
    return;
  }

  if (idStatus == ReadStatus::NotFound) {
    if (anyFlagExists) {
      state_ = State::StorageError;
    } else if (anyFlagReadFailed) {
      state_ = State::Unavailable;
    } else {
      state_ = State::Absent;
    }
    return;
  }

  uint8_t root[kRootBytes];
  IdMode blobMode = IdMode::MacProvisional;
  if (idStatus != ReadStatus::Ok || !parseBlob(blob, blobLength, root, blobMode)) {
    secureZero(blob, sizeof(blob));
    secureZero(root, sizeof(root));
    state_ = State::StorageError;
    return;
  }
  secureZero(blob, sizeof(blob));

  if (anyFlagReadFailed) {
    secureZero(root, sizeof(root));
    state_ = State::Unavailable;
    return;
  }

  IdMode effectiveMode = blobMode;
  if (modeStatus == ReadStatus::Ok) {
    if (!isValidStoredMode(storedMode)) {
      secureZero(root, sizeof(root));
      state_ = State::StorageError;
      return;
    }
    const IdMode overrideMode = static_cast<IdMode>(storedMode);
    // `mode` only ever records a change away from MacProvisional.
    if (overrideMode != blobMode && blobMode != IdMode::MacProvisional) {
      secureZero(root, sizeof(root));
      state_ = State::StorageError;
      return;
    }
    effectiveMode = overrideMode;
  } else if (modeStatus == ReadStatus::WrongSize) {
    secureZero(root, sizeof(root));
    state_ = State::StorageError;
    return;
  }

  // A provisional board that has since been claimed (the lock write was lost,
  // or the claim ran on firmware without the lock) is locked, and the lock is
  // written now: a later factory reset removes the claim evidence, and the
  // board must never become able to switch to AK_ then. The blob exists here,
  // so writing `mode` keeps the storage rules. This is the one write made
  // while loading; if it fails the lock still holds in memory for this boot.
  if (effectiveMode == IdMode::MacProvisional && bootMode_ == IdMode::MacLocked) {
    effectiveMode = IdMode::MacLocked;
    store_.writeU8(kModeKey, static_cast<uint8_t>(IdMode::MacLocked));
  }

  uint8_t key[kKeyBytes];
  const bool derived = IdentityProof::deriveProofKey(crypto_, root, envLabel_, key) &&
                       IdentityProof::uidFromProofKey(crypto_, key, fingerprintUid_, sizeof(fingerprintUid_));
  secureZero(root, sizeof(root));
  secureZero(key, sizeof(key));
  if (!derived) {
    fingerprintUid_[0] = '\0';
    state_ = State::Unavailable;
    return;
  }

  mode_ = effectiveMode;
  // A `reg` that does not fit is not this environment: the board sends its key.
  registered_ = regStatus == ReadStatus::Ok && strcmp(reg, envLabel_) == 0;
  conflict_ = conflictStatus == ReadStatus::Ok && conflict != 0;
  state_ = State::Ready;
}

bool Identity::ensure() {
  Guard guard(platform_);
  if (state_ == State::Ready) {
    return true;
  }
  if (state_ != State::Absent || creationAttempted_) {
    return false;
  }
  // Creating needs entropy, which needs the radio. Never start it from here.
  if (!platform_.radioOn()) {
    return false;
  }
  create_();
  return state_ == State::Ready;
}

void Identity::create_() {
  creationAttempted_ = true;

  uint8_t material[kRandomDrawBytes + 6 + 4];
  bool drawn = false;
  for (uint8_t attempt = 0; attempt < kRandomDrawAttempts; ++attempt) {
    platform_.fillRandom(material, kRandomDrawBytes);
    if (!allBytesEqual(material, kRandomDrawBytes, 0x00) && !allBytesEqual(material, kRandomDrawBytes, 0xFF)) {
      drawn = true;
      break;
    }
  }
  if (!drawn) {
    secureZero(material, sizeof(material));
    state_ = State::CreateFailed;
    return;
  }
  memcpy(material + kRandomDrawBytes, mac_, 6);
  writeLe32(material + kRandomDrawBytes + 6, platform_.microsNow());

  uint8_t blob[kBlobBytes] = {0};
  blob[kBlobVersionOffset] = kBlobVersion;
  // The mode worked out at the start of boot, never re-read here.
  blob[kBlobModeOffset] = static_cast<uint8_t>(bootMode_);
  const bool hashed = crypto_.sha256(material, sizeof(material), blob + kBlobRootOffset);
  secureZero(material, sizeof(material));
  if (!hashed || allBytesEqual(blob + kBlobRootOffset, kRootBytes, 0x00)) {
    secureZero(blob, sizeof(blob));
    state_ = State::CreateFailed;
    return;
  }
  writeLe32(blob + kBlobCrcOffset, crc32(blob, kBlobCrcOffset));

  const bool written = store_.writeBlob(kIdKey, blob, sizeof(blob));

  uint8_t readBack[kBlobBytes + 8];
  size_t readBackLength = 0;
  const ReadStatus readStatus = store_.readBlob(kIdKey, readBack, sizeof(readBack), readBackLength);
  const bool verified = written && readStatus == ReadStatus::Ok && readBackLength == kBlobBytes &&
                        memcmp(readBack, blob, kBlobBytes) == 0;
  secureZero(readBack, sizeof(readBack));

  if (!verified) {
    secureZero(blob, sizeof(blob));
    state_ = State::CreateFailed;
    return;
  }

  uint8_t key[kKeyBytes];
  const bool derived = IdentityProof::deriveProofKey(crypto_, blob + kBlobRootOffset, envLabel_, key) &&
                       IdentityProof::uidFromProofKey(crypto_, key, fingerprintUid_, sizeof(fingerprintUid_));
  secureZero(blob, sizeof(blob));
  secureZero(key, sizeof(key));
  if (!derived) {
    fingerprintUid_[0] = '\0';
    state_ = State::CreateFailed;
    return;
  }

  mode_ = bootMode_;
  registered_ = false;
  conflict_ = false;
  state_ = State::Ready;
}

bool Identity::readRoot_(uint8_t outRoot[kRootBytes]) const {
  uint8_t blob[kBlobBytes + 8];
  size_t blobLength = 0;
  IdMode blobMode = IdMode::MacProvisional;
  const bool ok = store_.readBlob(kIdKey, blob, sizeof(blob), blobLength) == ReadStatus::Ok &&
                  parseBlob(blob, blobLength, outRoot, blobMode);
  secureZero(blob, sizeof(blob));
  if (!ok) {
    secureZero(outRoot, kRootBytes);
  }
  return ok;
}

bool Identity::readProofKey_(uint8_t outKey[kKeyBytes]) const {
  if (state_ != State::Ready) {
    return false;
  }
  uint8_t root[kRootBytes];
  if (!readRoot_(root)) {
    return false;
  }
  char uid[IdentityProof::kUidBufferBytes];
  const bool ok = IdentityProof::deriveProofKey(crypto_, root, envLabel_, outKey) &&
                  IdentityProof::uidFromProofKey(crypto_, outKey, uid, sizeof(uid)) &&
                  strcmp(uid, fingerprintUid_) == 0;  // same root as at load
  secureZero(root, sizeof(root));
  if (!ok) {
    secureZero(outKey, kKeyBytes);
  }
  return ok;
}

bool Identity::currentUid_(char* out, size_t outSize) const {
  if (isMac(mode_)) {
    copyText(out, outSize, macUid_);
  } else if (state_ == State::Ready) {
    copyText(out, outSize, fingerprintUid_);
  } else {
    copyText(out, outSize, "");
  }
  return out && outSize > 0 && out[0] != '\0';
}

State Identity::state() const {
  Guard guard(platform_);
  return state_;
}

IdMode Identity::mode() const {
  Guard guard(platform_);
  return mode_;
}

IdMode Identity::bootMode() const {
  Guard guard(platform_);
  return bootMode_;
}

bool Identity::hasIdentity() const {
  Guard guard(platform_);
  return state_ == State::Ready;
}

bool Identity::isMacMode() const {
  Guard guard(platform_);
  return isMac(mode_);
}

bool Identity::hardwareUid(char* out, size_t outSize) const {
  Guard guard(platform_);
  return currentUid_(out, outSize);
}

bool Identity::proofKeyHex(char out[IdentityProof::kHexDigestBufferBytes]) const {
  Guard guard(platform_);
  out[0] = '\0';
  uint8_t key[kKeyBytes];
  if (!readProofKey_(key)) {
    return false;
  }
  IdentityProof::toLowerHex(key, kKeyBytes, out);
  secureZero(key, sizeof(key));
  return true;
}

bool Identity::claimProof(const char* claimToken,
                          const char* deviceAuthToken,
                          uint32_t resetEpoch,
                          char* outUid,
                          size_t outUidSize,
                          char outProof[IdentityProof::kHexDigestBufferBytes]) const {
  Guard guard(platform_);
  outProof[0] = '\0';
  if (!currentUid_(outUid, outUidSize)) {
    return false;
  }
  uint8_t key[kKeyBytes];
  if (!readProofKey_(key)) {
    return false;
  }
  const bool ok = IdentityProof::claimProofHex(crypto_, key, outUid, claimToken, deviceAuthToken, resetEpoch, outProof);
  secureZero(key, sizeof(key));
  return ok;
}

bool Identity::isRegistered() const {
  Guard guard(platform_);
  return state_ == State::Ready && registered_;
}

bool Identity::markRegistered() {
  Guard guard(platform_);
  if (state_ != State::Ready) {
    return false;
  }
  if (registered_) {
    return true;
  }
  if (!store_.writeString(kRegKey, envLabel_)) {
    return false;
  }
  registered_ = true;
  return true;
}

void Identity::clearRegistered() {
  Guard guard(platform_);
  if (state_ != State::Ready) {
    return;
  }
  // In memory first: a failed erase still makes this boot send its key.
  registered_ = false;
  store_.eraseKey(kRegKey);
}

bool Identity::hasConflict() const {
  Guard guard(platform_);
  return state_ == State::Ready && conflict_;
}

void Identity::markConflict() {
  Guard guard(platform_);
  if (state_ != State::Ready) {
    return;
  }
  conflict_ = true;
  store_.writeU8(kConflictKey, 1);
}

bool Identity::clearConflict() {
  Guard guard(platform_);
  if (state_ != State::Ready || !conflict_) {
    return state_ == State::Ready;
  }
  if (!store_.eraseKey(kConflictKey)) {
    return false;
  }
  conflict_ = false;
  return true;
}

bool Identity::lockMacMode() {
  Guard guard(platform_);
  if (mode_ == IdMode::MacLocked) {
    return true;
  }
  if (mode_ != IdMode::MacProvisional) {
    return false;
  }
  // Locked in memory first, whatever happens to the write: the one-time
  // switch is gone for this boot.
  mode_ = IdMode::MacLocked;
  if (state_ != State::Ready) {
    // No blob yet (or unreadable this boot): `mode` may not be written without
    // a blob. A blob created later this boot records the lock itself; on later
    // boots the claim evidence (ao_claim/readyTrack) locks the board.
    bootMode_ = IdMode::MacLocked;
    return true;
  }
  return store_.writeU8(kModeKey, static_cast<uint8_t>(IdMode::MacLocked));
}

bool Identity::switchToFingerprint() {
  Guard guard(platform_);
  if (state_ != State::Ready || mode_ != IdMode::MacProvisional) {
    return false;
  }
  if (!store_.writeU8(kModeKey, static_cast<uint8_t>(IdMode::FingerprintLocked))) {
    return false;
  }
  uint8_t readBack = 0;
  if (store_.readU8(kModeKey, readBack) != ReadStatus::Ok ||
      readBack != static_cast<uint8_t>(IdMode::FingerprintLocked)) {
    return false;
  }
  mode_ = IdMode::FingerprintLocked;
  // The server never held a key for this new ID.
  registered_ = false;
  store_.eraseKey(kRegKey);
  return true;
}

} // namespace IdentityCore
