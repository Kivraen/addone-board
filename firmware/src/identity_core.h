#pragma once

// Board identity storage rules, ID mode and ensure()
// (Docs/plans/r2-board-identity-design.md, section 2).
//
// Pure C++ so it runs on the host against a fake store. The board adapter
// (device_identity.cpp) supplies the ao_ident namespace through `Store`
// (nvs_* calls), the radio state, randomness and a mutex through `Platform`,
// and mbedTLS through IdentityProof::Crypto.
//
// Rules this module enforces:
// - Absent  = `id` not found AND `mode`, `reg`, `conflict` not found. Only then
//             may an identity be created.
// - Present = `id` reads back with the right size, version and CRC.
// - Error   = anything else. Never creates. Structural faults (wrong size,
//             version, CRC, a flag key without `id`) are StorageError; a read
//             that failed (open/read error) is Unavailable for this boot and
//             is read again on the next boot.
// - Creation writes one blob (one set + commit), reads it back and compares.
//   Nothing else is written to the namespace before the blob exists. At most
//   one creation attempt per boot.
// - The ID mode is worked out once at boot from other namespaces and never
//   re-read; creation stores that boot-time value. Later changes (lock, the
//   one-time switch to a fingerprint ID) go to the `mode` key, only once the
//   blob exists.
// - ensure() never changes the radio. With the radio off and no identity it
//   returns false and writes nothing.
// - root and K live on the stack only while they are used, then are zeroed.

#include <stddef.h>
#include <stdint.h>

#include "identity_proof.h"

namespace IdentityCore {

constexpr const char* kIdKey = "id";
constexpr const char* kModeKey = "mode";
constexpr const char* kRegKey = "reg";
constexpr const char* kConflictKey = "conflict";

constexpr uint8_t kBlobVersion = 1;
constexpr size_t kBlobBytes = 40;  // version, mode, 2 reserved, 32-byte root, CRC32 (LE)

enum class ReadStatus : uint8_t {
  Ok = 0,
  NotFound = 1,   // key (or namespace) does not exist
  WrongSize = 2,  // exists, but does not fit the expected size
  Error = 3,      // open or read failed
};

class Store {
public:
  virtual ~Store() = default;
  virtual ReadStatus readBlob(const char* key, uint8_t* out, size_t capacity, size_t& outLength) = 0;
  virtual ReadStatus readU8(const char* key, uint8_t& out) = 0;
  virtual ReadStatus readString(const char* key, char* out, size_t capacity) = 0;
  // Each write is one set plus one commit. Returns true only if both succeeded.
  virtual bool writeBlob(const char* key, const uint8_t* data, size_t length) = 0;
  virtual bool writeU8(const char* key, uint8_t value) = 0;
  virtual bool writeString(const char* key, const char* value) = 0;
  virtual bool eraseKey(const char* key) = 0;
};

class Platform {
public:
  virtual ~Platform() = default;
  virtual bool radioOn() = 0;
  virtual void fillRandom(uint8_t* out, size_t length) = 0;
  virtual uint32_t microsNow() = 0;
  virtual void lock() = 0;
  virtual void unlock() = 0;
};

enum class Evidence : uint8_t {
  Absent = 0,
  Present = 1,
  Error = 2,
};

// What other namespaces show at the start of boot.
struct BootEvidence {
  Evidence readyForTracking = Evidence::Absent;  // Present only when ao_claim/readyTrack is true
  Evidence mqttUsername = Evidence::Absent;      // ao_cloud/mqttUser
  Evidence deviceAuthToken = Evidence::Absent;   // ao_cloud/deviceAuth
  Evidence resetEpoch = Evidence::Absent;        // ao_claim/resetEpoch
};

enum class IdMode : uint8_t {
  MacProvisional = 0,
  MacLocked = 1,
  FingerprintLocked = 2,
};

// The mode table. A read error never yields a fingerprint ID.
IdMode modeFromBootEvidence(const BootEvidence& evidence);

enum class State : uint8_t {
  NotLoaded = 0,
  Absent = 1,        // creation allowed
  Ready = 2,         // identity loaded
  Unavailable = 3,   // a read failed this boot; try again next boot
  StorageError = 4,  // structural fault; only a full wipe recovers
  CreateFailed = 5,  // the one creation attempt this boot did not verify
};

const char* stateName(State state);
const char* modeName(IdMode mode);

uint32_t crc32(const uint8_t* data, size_t length);

class Identity {
public:
  Identity(Store& store, Platform& platform, const IdentityProof::Crypto& crypto);

  // Start of boot. Reads only. mac: 6 bytes in the order printed in AO_ IDs.
  void begin(const uint8_t mac[6], const char* envLabel, const BootEvidence& evidence);

  // Loads or creates the identity. Runs to completion once; afterwards returns
  // the cached result without touching storage. Thread-safe.
  bool ensure();

  State state() const;
  IdMode mode() const;
  IdMode bootMode() const;
  bool hasIdentity() const;
  bool isMacMode() const;

  // The board ID for every cloud call: AO_<MAC> in a MAC mode (always
  // available), the fingerprint in fingerprint mode (empty until the identity
  // exists). Returns false and writes "" when there is none.
  bool hardwareUid(char* out, size_t outSize) const;

  // hex(K) for registration or enrolment. Re-reads the root from storage.
  bool proofKeyHex(char out[IdentityProof::kHexDigestBufferBytes]) const;

  // The proof over one claim, with the ID it was computed for. Re-reads the
  // root from storage. outUid needs IdentityProof::kUidBufferBytes.
  bool claimProof(const char* claimToken,
                  const char* deviceAuthToken,
                  uint32_t resetEpoch,
                  char* outUid,
                  size_t outUidSize,
                  char outProof[IdentityProof::kHexDigestBufferBytes]) const;

  // `reg`: the server holds K for this environment.
  bool isRegistered() const;
  bool markRegistered();
  void clearRegistered();

  // `conflict`: the server holds a different key.
  bool hasConflict() const;
  void markConflict();
  bool clearConflict();

  // MacProvisional -> MacLocked (first successful claim).
  bool lockMacMode();
  // MacProvisional -> FingerprintLocked, once (not_registered / legacy_claim_closed).
  bool switchToFingerprint();

private:
  class Guard {
  public:
    explicit Guard(Platform& platform) : platform_(platform) { platform_.lock(); }
    ~Guard() { platform_.unlock(); }
    Guard(const Guard&) = delete;
    Guard& operator=(const Guard&) = delete;

  private:
    Platform& platform_;
  };

  void load_();
  void create_();
  bool readRoot_(uint8_t outRoot[IdentityProof::kRootBytes]) const;
  bool readProofKey_(uint8_t outKey[IdentityProof::kKeyBytes]) const;
  bool currentUid_(char* out, size_t outSize) const;

  Store& store_;
  Platform& platform_;
  const IdentityProof::Crypto& crypto_;
  State state_ = State::NotLoaded;
  IdMode bootMode_ = IdMode::MacProvisional;
  IdMode mode_ = IdMode::MacProvisional;
  bool registered_ = false;
  bool conflict_ = false;
  bool creationAttempted_ = false;
  uint8_t mac_[6] = {0};
  char macUid_[IdentityProof::kUidBufferBytes] = {0};
  char fingerprintUid_[IdentityProof::kUidBufferBytes] = {0};
  char envLabel_[IdentityProof::kMaxEnvLabelChars + 1] = {0};
};

} // namespace IdentityCore
