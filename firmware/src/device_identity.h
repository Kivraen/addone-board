#pragma once

#include <Arduino.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>

#include "identity_core.h"
#include "identity_proof.h"

// The board's identity (Docs/plans/r2-board-identity-design.md, section 2):
// the board ID used for every cloud call, the root secret in `ao_ident`, and
// the proof made from it. The rules live in identity_core (host-tested); this
// class connects them to nvs, the radio, esp_fill_random and mbedTLS.
//
// Never prints, logs or returns the root or the proof key except through
// proofKeyHex(), whose caller sends it once over TLS and zeroes the buffer.
class DeviceIdentity {
public:
  DeviceIdentity();

  // Start of boot, before anything else touches storage. Reads only: works
  // out the ID mode and loads an existing identity. Never creates one.
  void begin();

  // Loads or creates the identity; needs the radio on to create. Thread-safe.
  bool ensure();

  bool hasIdentity() const;
  // AO_<MAC> for MAC-mode boards; the fingerprint for AK_ boards; empty for
  // an AK_ board whose identity does not exist yet.
  String hardwareUid() const;
  String apSsid() const;

  bool isMacMode() const;
  bool isProvisionalMacMode() const;
  // Declared storage fault: the board keeps working locally, refuses claim
  // and enrolment, and needs a full wipe.
  bool isStorageError() const;
  // Claim and enrolment are impossible this boot (fault, unreadable storage
  // or a failed creation).
  bool isUnusable() const;
  const char* stateName() const;
  const char* modeName() const;
  const char* identityScheme() const;

  bool proofKeyHex(char out[IdentityProof::kHexDigestBufferBytes]) const;
  bool claimProof(const char* claimToken,
                  const char* deviceAuthToken,
                  uint32_t resetEpoch,
                  char* outUid,
                  size_t outUidSize,
                  char outProof[IdentityProof::kHexDigestBufferBytes]) const;

  // The server holds this board's key for this environment.
  bool isRegisteredWithServer() const;
  bool markRegistered();
  void clearRegistered();
  bool hasConflict() const;
  void markConflict();
  bool clearConflict();
  bool lockMacMode();
  bool switchToFingerprint();

  static bool readStorageUsage(uint32_t& usedEntries, uint32_t& freeEntries);
  // Full wipe: erases the whole nvs partition. The caller restarts.
  static bool wipeAllStorage();

  class NvsStore : public IdentityCore::Store {
  public:
    IdentityCore::ReadStatus readBlob(const char* key, uint8_t* out, size_t capacity, size_t& outLength) override;
    IdentityCore::ReadStatus readU8(const char* key, uint8_t& out) override;
    IdentityCore::ReadStatus readString(const char* key, char* out, size_t capacity) override;
    bool writeBlob(const char* key, const uint8_t* data, size_t length) override;
    bool writeU8(const char* key, uint8_t value) override;
    bool writeString(const char* key, const char* value) override;
    bool eraseKey(const char* key) override;
  };

  class EspPlatform : public IdentityCore::Platform {
  public:
    void init();
    bool radioOn() override;
    void fillRandom(uint8_t* out, size_t length) override;
    uint32_t microsNow() override;
    void lock() override;
    void unlock() override;

  private:
    StaticSemaphore_t mutexBuffer_{};
    SemaphoreHandle_t mutex_ = nullptr;
  };

  class MbedCrypto : public IdentityProof::Crypto {
  public:
    bool sha256(const uint8_t* data, size_t length, uint8_t out[IdentityProof::kDigestBytes]) const override;
    bool hmacSha256(const uint8_t* key,
                    size_t keyLength,
                    const uint8_t* message,
                    size_t messageLength,
                    uint8_t out[IdentityProof::kDigestBytes]) const override;
  };

private:
  mutable NvsStore store_{};
  mutable EspPlatform platform_{};
  MbedCrypto crypto_{};
  mutable IdentityCore::Identity core_;
};
