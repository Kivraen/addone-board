#pragma once

// The board's ports for PairingCore (pairing_core.h), on the mbedTLS 2.28.7
// that ships with Arduino-ESP32 2.0.17: P-256 (MBEDTLS_ECP_DP_SECP256R1_ENABLED,
// MBEDTLS_ECDH_C), AES-256-GCM (MBEDTLS_GCM_C; with MBEDTLS_GCM_ALT
// it is software GCM over the hardware AES block), SHA-256 and HMAC through mbedtls_md.
//
// Randomness is esp_fill_random: truly random while the radio is on, which it
// is whenever the hotspot is open (R2 design, section 2).
//
// Only compiled for the board. Used by FirmwareApp's pairing core (loop task)
// and, as a separate instance, by the bench `pairing_self_test` command.

#if defined(ESP_PLATFORM)

#include <mbedtls/ecp.h>

#include "pairing_core.h"

namespace PairingMbedtls {

// Loads the P-256 group once. mbedTLS caches the comb table for G inside the
// group during the first multiplication, so one Crypto object must be used
// from one task at a time (the core already is: one task or one mutex).
class Crypto : public PairingCore::Crypto {
public:
  Crypto();
  ~Crypto() override;
  Crypto(const Crypto&) = delete;
  Crypto& operator=(const Crypto&) = delete;

  bool sha256(const uint8_t* data, size_t length, uint8_t out[PairingCore::kDigestBytes]) override;
  bool hmacSha256(const uint8_t* key,
                  size_t keyLength,
                  const uint8_t* message,
                  size_t messageLength,
                  uint8_t out[PairingCore::kDigestBytes]) override;
  PairingCore::ScalarResult publicKeyFromScalar(const uint8_t scalar[PairingCore::kScalarBytes],
                                                uint8_t outPub[PairingCore::kPointBytes]) override;
  bool validatePublicKey(const uint8_t pub[PairingCore::kPointBytes]) override;
  bool ecdhSharedX(const uint8_t scalar[PairingCore::kScalarBytes],
                   const uint8_t peerPub[PairingCore::kPointBytes],
                   uint8_t outX[PairingCore::kCoordinateBytes]) override;
  // `out` is written while decrypting, before the tag check finishes, so it
  // briefly holds unauthenticated plaintext. From the caller's view it holds
  // plaintext only after this returns true: on false it has been wiped (here,
  // and again by the core). Single task only: nothing else may read `out`
  // during the call.
  bool aesGcmOpen(const uint8_t key[PairingCore::kKeyBytes],
                  const uint8_t nonce[PairingCore::kGcmNonceBytes],
                  const uint8_t* aad,
                  size_t aadLength,
                  const uint8_t* ciphertext,
                  size_t ciphertextLength,
                  const uint8_t tag[PairingCore::kTagBytes],
                  uint8_t* out) override;

private:
  bool readPoint_(const uint8_t pub[PairingCore::kPointBytes], mbedtls_ecp_point& point);

  mbedtls_ecp_group group_;
  bool loaded_ = false;
};

class Random : public PairingCore::Random {
public:
  bool fill(uint8_t* out, size_t length) override;
};

class Clock : public PairingCore::Clock {
public:
  uint32_t nowMs() override;
};

} // namespace PairingMbedtls

#endif // ESP_PLATFORM
