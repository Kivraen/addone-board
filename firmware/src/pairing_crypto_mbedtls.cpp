#include "pairing_crypto_mbedtls.h"

#if defined(ESP_PLATFORM)

#include <Arduino.h>
#include <esp_random.h>
#include <mbedtls/ecdh.h>
#include <mbedtls/ecp.h>
#include <mbedtls/gcm.h>
#include <mbedtls/md.h>

namespace PairingMbedtls {

namespace {

// Randomness for mbedTLS's own side-channel blinding in ecp_mul; never the
// key material itself (that comes from the core's Random port).
int blindingRandom(void*, unsigned char* out, size_t length) {
  esp_fill_random(out, length);
  return 0;
}

} // namespace

Crypto::Crypto() {
  mbedtls_ecp_group_init(&group_);
  loaded_ = mbedtls_ecp_group_load(&group_, MBEDTLS_ECP_DP_SECP256R1) == 0;
}

Crypto::~Crypto() { mbedtls_ecp_group_free(&group_); }

// Reads and fully checks a 65-byte uncompressed point.
bool Crypto::readPoint_(const uint8_t pub[PairingCore::kPointBytes], mbedtls_ecp_point& point) {
  return pub[0] == 0x04 && mbedtls_ecp_point_read_binary(&group_, &point, pub, PairingCore::kPointBytes) == 0 &&
         mbedtls_ecp_check_pubkey(&group_, &point) == 0;
}

bool Crypto::sha256(const uint8_t* data, size_t length, uint8_t out[PairingCore::kDigestBytes]) {
  const mbedtls_md_info_t* info = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  return info && mbedtls_md(info, data, length, out) == 0;
}

bool Crypto::hmacSha256(const uint8_t* key,
                        size_t keyLength,
                        const uint8_t* message,
                        size_t messageLength,
                        uint8_t out[PairingCore::kDigestBytes]) {
  const mbedtls_md_info_t* info = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  return info && mbedtls_md_hmac(info, key, keyLength, message, messageLength, out) == 0;
}

PairingCore::ScalarResult Crypto::publicKeyFromScalar(const uint8_t scalar[PairingCore::kScalarBytes],
                                                      uint8_t outPub[PairingCore::kPointBytes]) {
  if (!loaded_) return PairingCore::ScalarResult::Failed;
  mbedtls_mpi d;
  mbedtls_ecp_point q;
  mbedtls_mpi_init(&d);
  mbedtls_ecp_point_init(&q);
  PairingCore::ScalarResult result = PairingCore::ScalarResult::Failed;
  if (mbedtls_mpi_read_binary(&d, scalar, PairingCore::kScalarBytes) == 0) {
    if (mbedtls_ecp_check_privkey(&group_, &d) != 0) {
      result = PairingCore::ScalarResult::OutOfRange;  // 0 or >= n
    } else {
      size_t written = 0;
      if (mbedtls_ecp_mul(&group_, &q, &d, &group_.G, blindingRandom, nullptr) == 0 &&
          mbedtls_ecp_point_write_binary(&group_, &q, MBEDTLS_ECP_PF_UNCOMPRESSED, &written, outPub,
                                         PairingCore::kPointBytes) == 0 &&
          written == PairingCore::kPointBytes) {
        result = PairingCore::ScalarResult::Ok;
      }
    }
  }
  mbedtls_mpi_free(&d);  // zeroizes
  mbedtls_ecp_point_free(&q);
  if (result != PairingCore::ScalarResult::Ok) PairingCore::wipe(outPub, PairingCore::kPointBytes);
  return result;
}

bool Crypto::validatePublicKey(const uint8_t pub[PairingCore::kPointBytes]) {
  if (!loaded_) return false;
  mbedtls_ecp_point point;
  mbedtls_ecp_point_init(&point);
  const bool ok = readPoint_(pub, point);
  mbedtls_ecp_point_free(&point);
  return ok;
}

bool Crypto::ecdhSharedX(const uint8_t scalar[PairingCore::kScalarBytes],
                         const uint8_t peerPub[PairingCore::kPointBytes],
                         uint8_t outX[PairingCore::kCoordinateBytes]) {
  if (!loaded_) return false;
  mbedtls_mpi d;
  mbedtls_mpi z;
  mbedtls_ecp_point peer;
  mbedtls_mpi_init(&d);
  mbedtls_mpi_init(&z);
  mbedtls_ecp_point_init(&peer);
  const bool ok = mbedtls_mpi_read_binary(&d, scalar, PairingCore::kScalarBytes) == 0 &&
                  mbedtls_ecp_check_privkey(&group_, &d) == 0 && readPoint_(peerPub, peer) &&
                  mbedtls_ecdh_compute_shared(&group_, &z, &peer, &d, blindingRandom, nullptr) == 0 &&
                  mbedtls_mpi_write_binary(&z, outX, PairingCore::kCoordinateBytes) == 0;
  mbedtls_mpi_free(&d);
  mbedtls_mpi_free(&z);
  mbedtls_ecp_point_free(&peer);
  if (!ok) PairingCore::wipe(outX, PairingCore::kCoordinateBytes);
  return ok;
}

bool Crypto::aesGcmOpen(const uint8_t key[PairingCore::kKeyBytes],
                        const uint8_t nonce[PairingCore::kGcmNonceBytes],
                        const uint8_t* aad,
                        size_t aadLength,
                        const uint8_t* ciphertext,
                        size_t ciphertextLength,
                        const uint8_t tag[PairingCore::kTagBytes],
                        uint8_t* out) {
  mbedtls_gcm_context gcm;
  mbedtls_gcm_init(&gcm);
  // mbedtls_gcm_auth_decrypt compares the tag in constant time and zeroes
  // `out` when it does not match (also with MBEDTLS_GCM_ALT, which is
  // software GCM over the hardware AES block).
  const bool ok = mbedtls_gcm_setkey(&gcm, MBEDTLS_CIPHER_ID_AES, key, PairingCore::kKeyBytes * 8) == 0 &&
                  mbedtls_gcm_auth_decrypt(&gcm, ciphertextLength, nonce, PairingCore::kGcmNonceBytes, aad, aadLength,
                                           tag, PairingCore::kTagBytes, ciphertext, out) == 0;
  mbedtls_gcm_free(&gcm);
  if (!ok) PairingCore::wipe(out, ciphertextLength);
  return ok;
}

bool Random::fill(uint8_t* out, size_t length) {
  esp_fill_random(out, length);
  return true;
}

uint32_t Clock::nowMs() { return millis(); }

} // namespace PairingMbedtls

#endif // ESP_PLATFORM
