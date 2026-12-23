#pragma once

// Bundled SHA-256 and HMAC-SHA256 (FIPS 180-4, RFC 2104) for the host tests.
// The board uses mbedTLS through the same IdentityProof::Crypto interface.

#include <stddef.h>
#include <stdint.h>
#include <string.h>

#include "identity_proof.h"

namespace HostCrypto {

class Sha256 {
public:
  Sha256() { reset(); }

  void reset() {
    static const uint32_t kInit[8] = {0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                                      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19};
    memcpy(state_, kInit, sizeof(state_));
    bufferLength_ = 0;
    totalBytes_ = 0;
  }

  void update(const uint8_t* data, size_t length) {
    for (size_t index = 0; index < length; ++index) {
      buffer_[bufferLength_++] = data[index];
      if (bufferLength_ == 64) {
        compress_(buffer_);
        bufferLength_ = 0;
      }
    }
    totalBytes_ += length;
  }

  void finish(uint8_t out[32]) {
    const uint64_t totalBits = totalBytes_ * 8;
    const uint8_t pad = 0x80;
    update(&pad, 1);
    const uint8_t zero = 0;
    while (bufferLength_ != 56) {
      update(&zero, 1);
    }
    uint8_t lengthBytes[8];
    for (int index = 0; index < 8; ++index) {
      lengthBytes[index] = static_cast<uint8_t>(totalBits >> (56 - 8 * index));
    }
    update(lengthBytes, 8);
    for (int index = 0; index < 8; ++index) {
      out[index * 4] = static_cast<uint8_t>(state_[index] >> 24);
      out[index * 4 + 1] = static_cast<uint8_t>(state_[index] >> 16);
      out[index * 4 + 2] = static_cast<uint8_t>(state_[index] >> 8);
      out[index * 4 + 3] = static_cast<uint8_t>(state_[index]);
    }
  }

private:
  static uint32_t rotr(uint32_t value, int bits) { return (value >> bits) | (value << (32 - bits)); }

  void compress_(const uint8_t block[64]) {
    static const uint32_t k[64] = {
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2};
    uint32_t w[64];
    for (int index = 0; index < 16; ++index) {
      w[index] = (static_cast<uint32_t>(block[index * 4]) << 24) | (static_cast<uint32_t>(block[index * 4 + 1]) << 16) |
                 (static_cast<uint32_t>(block[index * 4 + 2]) << 8) | static_cast<uint32_t>(block[index * 4 + 3]);
    }
    for (int index = 16; index < 64; ++index) {
      const uint32_t s0 = rotr(w[index - 15], 7) ^ rotr(w[index - 15], 18) ^ (w[index - 15] >> 3);
      const uint32_t s1 = rotr(w[index - 2], 17) ^ rotr(w[index - 2], 19) ^ (w[index - 2] >> 10);
      w[index] = w[index - 16] + s0 + w[index - 7] + s1;
    }
    uint32_t a = state_[0], b = state_[1], c = state_[2], d = state_[3];
    uint32_t e = state_[4], f = state_[5], g = state_[6], h = state_[7];
    for (int index = 0; index < 64; ++index) {
      const uint32_t s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const uint32_t ch = (e & f) ^ (~e & g);
      const uint32_t t1 = h + s1 + ch + k[index] + w[index];
      const uint32_t s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
      const uint32_t t2 = s0 + maj;
      h = g;
      g = f;
      f = e;
      e = d + t1;
      d = c;
      c = b;
      b = a;
      a = t1 + t2;
    }
    state_[0] += a;
    state_[1] += b;
    state_[2] += c;
    state_[3] += d;
    state_[4] += e;
    state_[5] += f;
    state_[6] += g;
    state_[7] += h;
  }

  uint32_t state_[8];
  uint8_t buffer_[64];
  size_t bufferLength_;
  uint64_t totalBytes_;
};

class Crypto : public IdentityProof::Crypto {
public:
  bool sha256(const uint8_t* data, size_t length, uint8_t out[32]) const override {
    Sha256 hash;
    hash.update(data, length);
    hash.finish(out);
    return true;
  }

  bool hmacSha256(const uint8_t* key,
                  size_t keyLength,
                  const uint8_t* message,
                  size_t messageLength,
                  uint8_t out[32]) const override {
    uint8_t block[64] = {0};
    if (keyLength > 64) {
      sha256(key, keyLength, block);
    } else {
      memcpy(block, key, keyLength);
    }
    uint8_t inner[64];
    uint8_t outer[64];
    for (int index = 0; index < 64; ++index) {
      inner[index] = block[index] ^ 0x36;
      outer[index] = block[index] ^ 0x5c;
    }
    uint8_t innerDigest[32];
    Sha256 hash;
    hash.update(inner, 64);
    hash.update(message, messageLength);
    hash.finish(innerDigest);
    hash.reset();
    hash.update(outer, 64);
    hash.update(innerDigest, 32);
    hash.finish(out);
    return true;
  }
};

} // namespace HostCrypto
