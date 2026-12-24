#pragma once

#include <stddef.h>
#include <stdint.h>
#include <string.h>

// The signature at the end of a firmware file that comes over the internet.
// The last 96 bytes of the file: 16 bytes of kMagic, one byte with the length
// of the signature, the signature (ECDSA P-256 over the SHA-256 of everything
// before these 96 bytes, DER), zeros. Older firmware ignores them.
// tools/firmware-release/sign.mjs writes them. Pure C++ (host-tested).
namespace OtaSignature {

constexpr size_t kTrailerBytes = 96;
constexpr size_t kMagicBytes = 16;
constexpr const char* kMagic = "ADDONE-OTA-SIG-1";
constexpr size_t kMinSignatureBytes = 8;
constexpr size_t kMaxSignatureBytes = 72;

// How many bytes of the file are signed; 0 when it is too short to be signed.
inline uint32_t signedBytes(uint32_t fileBytes) {
  return fileBytes > kTrailerBytes ? fileBytes - static_cast<uint32_t>(kTrailerBytes) : 0;
}

// How many bytes of a piece that starts at `offset` belong to the signed part;
// the others belong to the trailer.
inline size_t signedPart(uint32_t offset, size_t length, uint32_t fileBytes) {
  const uint32_t end = signedBytes(fileBytes);
  if (offset >= end) {
    return 0;
  }
  return length < end - offset ? length : end - offset;
}

// Finds the signature in the trailer. False for anything but the exact form.
inline bool parse(const uint8_t trailer[kTrailerBytes], const uint8_t*& signature, size_t& length) {
  if (memcmp(trailer, kMagic, kMagicBytes) != 0) {
    return false;
  }
  length = trailer[kMagicBytes];
  if (length < kMinSignatureBytes || length > kMaxSignatureBytes) {
    return false;
  }
  signature = trailer + kMagicBytes + 1;
  for (size_t i = kMagicBytes + 1 + length; i < kTrailerBytes; ++i) {
    if (trailer[i] != 0) {
      return false;
    }
  }
  return true;
}

// A public key as 130 hex digits (uncompressed point) to bytes.
inline bool keyFromHex(const char* hex, uint8_t out[65]) {
  if (strlen(hex) != 130) {
    return false;
  }
  for (size_t i = 0; i < 130; ++i) {
    const char c = hex[i];
    const int digit = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : -1;
    if (digit < 0) {
      return false;
    }
    out[i / 2] = static_cast<uint8_t>(i % 2 == 0 ? digit << 4 : out[i / 2] | digit);
  }
  return out[0] == 0x04;
}

} // namespace OtaSignature
