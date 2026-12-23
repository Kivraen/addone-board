#pragma once

// PairingCore ports for the host tests, on the system's OpenSSL libcrypto
// (Homebrew openssl@3 on macOS, libssl-dev on Linux; found by run_pairing.sh).
// The board uses mbedTLS through the same interface (pairing_crypto_mbedtls.*).
// The low-level EC_* calls are deprecated in OpenSSL 3 but still the plainest
// way to do scalar * point; run_pairing.sh defines OPENSSL_SUPPRESS_DEPRECATED.

#include <openssl/bn.h>
#include <openssl/crypto.h>
#include <openssl/ec.h>
#include <openssl/evp.h>
#include <openssl/hmac.h>
#include <openssl/obj_mac.h>
#include <openssl/sha.h>

#include <cstring>
#include <vector>

#include "pairing_core.h"

namespace PairingHost {

class Crypto : public PairingCore::Crypto {
public:
  Crypto() : group_(EC_GROUP_new_by_curve_name(NID_X9_62_prime256v1)) {}
  ~Crypto() override { EC_GROUP_free(group_); }

  // Counters for tests that check what the core did (or did not) ask for.
  int scalarCalls = 0;
  int ecdhCalls = 0;
  int validateCalls = 0;
  int openCalls = 0;
  bool failNextOpen = false;

  bool sha256(const uint8_t* data, size_t length, uint8_t out[PairingCore::kDigestBytes]) override {
    return SHA256(data, length, out) != nullptr;
  }

  bool hmacSha256(const uint8_t* key,
                  size_t keyLength,
                  const uint8_t* message,
                  size_t messageLength,
                  uint8_t out[PairingCore::kDigestBytes]) override {
    unsigned int written = 0;
    return HMAC(EVP_sha256(), key, static_cast<int>(keyLength), message, messageLength, out, &written) != nullptr &&
           written == PairingCore::kDigestBytes;
  }

  PairingCore::ScalarResult publicKeyFromScalar(const uint8_t scalar[PairingCore::kScalarBytes],
                                                uint8_t outPub[PairingCore::kPointBytes]) override {
    ++scalarCalls;
    BN_CTX* ctx = BN_CTX_new();
    BIGNUM* d = BN_bin2bn(scalar, PairingCore::kScalarBytes, nullptr);
    EC_POINT* q = EC_POINT_new(group_);
    PairingCore::ScalarResult result = PairingCore::ScalarResult::Failed;
    if (ctx && d && q) {
      if (!inRange_(d)) {
        result = PairingCore::ScalarResult::OutOfRange;
      } else if (EC_POINT_mul(group_, q, d, nullptr, nullptr, ctx) == 1 &&
                 EC_POINT_point2oct(group_, q, POINT_CONVERSION_UNCOMPRESSED, outPub, PairingCore::kPointBytes, ctx) ==
                     PairingCore::kPointBytes) {
        result = PairingCore::ScalarResult::Ok;
      }
    }
    BN_clear_free(d);
    EC_POINT_free(q);
    BN_CTX_free(ctx);
    return result;
  }

  bool validatePublicKey(const uint8_t pub[PairingCore::kPointBytes]) override {
    ++validateCalls;
    EC_POINT* point = readPoint_(pub);
    const bool ok = point != nullptr;
    EC_POINT_free(point);
    return ok;
  }

  bool ecdhSharedX(const uint8_t scalar[PairingCore::kScalarBytes],
                   const uint8_t peerPub[PairingCore::kPointBytes],
                   uint8_t outX[PairingCore::kCoordinateBytes]) override {
    ++ecdhCalls;
    BN_CTX* ctx = BN_CTX_new();
    BIGNUM* d = BN_bin2bn(scalar, PairingCore::kScalarBytes, nullptr);
    BIGNUM* x = BN_new();
    EC_POINT* peer = readPoint_(peerPub);
    EC_POINT* shared = EC_POINT_new(group_);
    bool ok = ctx && d && x && peer && shared && inRange_(d) &&
              EC_POINT_mul(group_, shared, nullptr, peer, d, ctx) == 1 && !EC_POINT_is_at_infinity(group_, shared) &&
              EC_POINT_get_affine_coordinates(group_, shared, x, nullptr, ctx) == 1 &&
              BN_bn2binpad(x, outX, PairingCore::kCoordinateBytes) == static_cast<int>(PairingCore::kCoordinateBytes);
    if (!ok) std::memset(outX, 0, PairingCore::kCoordinateBytes);
    BN_clear_free(d);
    BN_clear_free(x);
    EC_POINT_free(peer);
    EC_POINT_clear_free(shared);
    BN_CTX_free(ctx);
    return ok;
  }

  bool aesGcmOpen(const uint8_t key[PairingCore::kKeyBytes],
                  const uint8_t nonce[PairingCore::kGcmNonceBytes],
                  const uint8_t* aad,
                  size_t aadLength,
                  const uint8_t* ciphertext,
                  size_t ciphertextLength,
                  const uint8_t tag[PairingCore::kTagBytes],
                  uint8_t* out) override {
    ++openCalls;
    if (failNextOpen) {
      failNextOpen = false;
      std::memset(out, 0, ciphertextLength);
      return false;
    }
    EVP_CIPHER_CTX* ctx = EVP_CIPHER_CTX_new();
    int length = 0;
    bool ok = ctx && EVP_DecryptInit_ex(ctx, EVP_aes_256_gcm(), nullptr, nullptr, nullptr) == 1 &&
              EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_SET_IVLEN, PairingCore::kGcmNonceBytes, nullptr) == 1 &&
              EVP_DecryptInit_ex(ctx, nullptr, nullptr, key, nonce) == 1 &&
              EVP_DecryptUpdate(ctx, nullptr, &length, aad, static_cast<int>(aadLength)) == 1 &&
              EVP_DecryptUpdate(ctx, out, &length, ciphertext, static_cast<int>(ciphertextLength)) == 1 &&
              EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_SET_TAG, PairingCore::kTagBytes, const_cast<uint8_t*>(tag)) == 1;
    int finalLength = 0;
    ok = ok && EVP_DecryptFinal_ex(ctx, out + length, &finalLength) == 1;  // the tag check
    EVP_CIPHER_CTX_free(ctx);
    if (!ok) std::memset(out, 0, ciphertextLength);
    return ok;
  }

  // The phone's side, for tests only.
  bool aesGcmSeal(const uint8_t key[PairingCore::kKeyBytes],
                  const uint8_t nonce[PairingCore::kGcmNonceBytes],
                  const uint8_t* aad,
                  size_t aadLength,
                  const uint8_t* plaintext,
                  size_t plaintextLength,
                  std::vector<uint8_t>& ctWithTag) {
    ctWithTag.assign(plaintextLength + PairingCore::kTagBytes, 0);
    EVP_CIPHER_CTX* ctx = EVP_CIPHER_CTX_new();
    int length = 0;
    int finalLength = 0;
    const bool ok =
        ctx && EVP_EncryptInit_ex(ctx, EVP_aes_256_gcm(), nullptr, nullptr, nullptr) == 1 &&
        EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_SET_IVLEN, PairingCore::kGcmNonceBytes, nullptr) == 1 &&
        EVP_EncryptInit_ex(ctx, nullptr, nullptr, key, nonce) == 1 &&
        EVP_EncryptUpdate(ctx, nullptr, &length, aad, static_cast<int>(aadLength)) == 1 &&
        EVP_EncryptUpdate(ctx, ctWithTag.data(), &length, plaintext, static_cast<int>(plaintextLength)) == 1 &&
        EVP_EncryptFinal_ex(ctx, ctWithTag.data() + length, &finalLength) == 1 &&
        EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_GET_TAG, PairingCore::kTagBytes, ctWithTag.data() + plaintextLength) == 1;
    EVP_CIPHER_CTX_free(ctx);
    return ok;
  }

private:
  bool inRange_(const BIGNUM* d) const {
    const BIGNUM* order = EC_GROUP_get0_order(group_);
    return !BN_is_zero(d) && !BN_is_negative(d) && BN_cmp(d, order) < 0;
  }

  // Uncompressed only, on the curve, not the identity; nullptr otherwise.
  EC_POINT* readPoint_(const uint8_t pub[PairingCore::kPointBytes]) const {
    if (pub[0] != 0x04) return nullptr;
    EC_POINT* point = EC_POINT_new(group_);
    if (!point) return nullptr;
    if (EC_POINT_oct2point(group_, point, pub, PairingCore::kPointBytes, nullptr) != 1 ||
        EC_POINT_is_at_infinity(group_, point) || EC_POINT_is_on_curve(group_, point, nullptr) != 1) {
      EC_POINT_free(point);
      return nullptr;
    }
    return point;
  }

  EC_GROUP* group_;
};

// Yields the bytes it was given, then fails (a test that asks for more than it
// scripted is a bug the test should see).
class ScriptedRandom : public PairingCore::Random {
public:
  std::vector<uint8_t> bytes;
  size_t position = 0;
  bool failAll = false;

  bool fill(uint8_t* out, size_t length) override {
    if (failAll || position + length > bytes.size()) return false;
    std::memcpy(out, bytes.data() + position, length);
    position += length;
    return true;
  }
};

// OpenSSL's generator, for tests that need fresh unpredictable keys.
class SystemRandom : public PairingCore::Random {
public:
  bool fill(uint8_t* out, size_t length) override;
};

class ManualClock : public PairingCore::Clock {
public:
  uint32_t now = 1000;
  uint32_t nowMs() override { return now; }
  void advance(uint32_t ms) { now += ms; }
};

} // namespace PairingHost

#include <openssl/rand.h>

inline bool PairingHost::SystemRandom::fill(uint8_t* out, size_t length) {
  return RAND_bytes(out, static_cast<int>(length)) == 1;
}
