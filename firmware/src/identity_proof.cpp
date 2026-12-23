#include "identity_proof.h"

#include <stdio.h>
#include <string.h>

namespace IdentityProof {
namespace {

constexpr const char* kProofKeyLabelPrefix = "addone/cloud-proof/v1/";
constexpr const char* kUidLabel = "addone-uid-v1\n";
constexpr const char* kClaimLabel = "addone-claim-v1";
constexpr size_t kFingerprintDigestBytes = 12;
// "addone-claim-v1" LF uid(40) LF token(256) LF hash(64) LF epoch(10)
constexpr size_t kClaimMessageCapacity = 15 + 1 + kMaxUidChars + 1 + kMaxTokenChars + 1 + kHexDigestChars + 1 + 10 + 1;

bool appendText(char* out, size_t outSize, size_t& used, const char* text) {
  const size_t length = strlen(text);
  if (used + length >= outSize) {
    return false;
  }
  memcpy(out + used, text, length);
  used += length;
  out[used] = '\0';
  return true;
}

bool appendChar(char* out, size_t outSize, size_t& used, char value) {
  if (used + 1 >= outSize) {
    return false;
  }
  out[used++] = value;
  out[used] = '\0';
  return true;
}

} // namespace

void secureZero(void* data, size_t length) {
  volatile uint8_t* bytes = static_cast<volatile uint8_t*>(data);
  while (length-- > 0) {
    *bytes++ = 0;
  }
}

void toLowerHex(const uint8_t* bytes, size_t length, char* out) {
  static constexpr char kHex[] = "0123456789abcdef";
  for (size_t index = 0; index < length; ++index) {
    out[index * 2] = kHex[(bytes[index] >> 4) & 0x0F];
    out[index * 2 + 1] = kHex[bytes[index] & 0x0F];
  }
  out[length * 2] = '\0';
}

bool isWellFormedUid(const char* uid) {
  if (!uid) {
    return false;
  }
  const size_t length = strlen(uid);
  if (length < 6 || length > kMaxUidChars) {
    return false;
  }
  for (size_t index = 0; index < length; ++index) {
    const char c = uid[index];
    const bool ok = (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_';
    if (!ok) {
      return false;
    }
  }
  return true;
}

bool isCleanToken(const char* value) {
  if (!value) {
    return false;
  }
  const size_t length = strlen(value);
  if (length < 1 || length > kMaxTokenChars) {
    return false;
  }
  for (size_t index = 0; index < length; ++index) {
    const unsigned char c = static_cast<unsigned char>(value[index]);
    if (c < 0x20 || c > 0x7E) {
      return false;
    }
  }
  // No leading or trailing space (other whitespace is already a control character).
  return value[0] != ' ' && value[length - 1] != ' ';
}

bool isValidEnvLabel(const char* label) {
  if (!label) {
    return false;
  }
  const size_t length = strlen(label);
  if (length < 1 || length > kMaxEnvLabelChars) {
    return false;
  }
  for (size_t index = 0; index < length; ++index) {
    const char c = label[index];
    const bool ok = (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '-';
    if (!ok) {
      return false;
    }
  }
  return true;
}

bool deriveProofKey(const Crypto& crypto,
                    const uint8_t root[kRootBytes],
                    const char* envLabel,
                    uint8_t outKey[kKeyBytes]) {
  if (!root || !outKey || !isValidEnvLabel(envLabel)) {
    return false;
  }

  char label[48];
  const int written = snprintf(label, sizeof(label), "%s%s", kProofKeyLabelPrefix, envLabel);
  if (written <= 0 || static_cast<size_t>(written) >= sizeof(label)) {
    return false;
  }

  return crypto.hmacSha256(root, kRootBytes, reinterpret_cast<const uint8_t*>(label), static_cast<size_t>(written), outKey);
}

bool uidFromProofKey(const Crypto& crypto, const uint8_t key[kKeyBytes], char* out, size_t outSize) {
  if (!key || !out || outSize < kFingerprintUidChars + 1) {
    return false;
  }

  uint8_t input[14 + kKeyBytes];
  const size_t labelLength = strlen(kUidLabel);
  memcpy(input, kUidLabel, labelLength);
  memcpy(input + labelLength, key, kKeyBytes);

  uint8_t digest[kDigestBytes];
  const bool ok = crypto.sha256(input, labelLength + kKeyBytes, digest);
  secureZero(input, sizeof(input));
  if (!ok) {
    secureZero(digest, sizeof(digest));
    return false;
  }

  static constexpr char kUpperHex[] = "0123456789ABCDEF";
  out[0] = 'A';
  out[1] = 'K';
  out[2] = '_';
  for (size_t index = 0; index < kFingerprintDigestBytes; ++index) {
    out[3 + index * 2] = kUpperHex[(digest[index] >> 4) & 0x0F];
    out[3 + index * 2 + 1] = kUpperHex[digest[index] & 0x0F];
  }
  out[kFingerprintUidChars] = '\0';
  secureZero(digest, sizeof(digest));
  return true;
}

size_t buildClaimMessage(const Crypto& crypto,
                         const char* hardwareUid,
                         const char* claimToken,
                         const char* deviceAuthToken,
                         uint32_t resetEpoch,
                         char* out,
                         size_t outSize) {
  if (!out || outSize == 0) {
    return 0;
  }
  out[0] = '\0';

  if (!isWellFormedUid(hardwareUid) || !isCleanToken(claimToken) || !isCleanToken(deviceAuthToken)) {
    return 0;
  }

  uint8_t tokenDigest[kDigestBytes];
  if (!crypto.sha256(reinterpret_cast<const uint8_t*>(deviceAuthToken), strlen(deviceAuthToken), tokenDigest)) {
    return 0;
  }
  char tokenHash[kHexDigestBufferBytes];
  toLowerHex(tokenDigest, kDigestBytes, tokenHash);

  // Decimal, no sign, no leading zeros.
  char epoch[12];
  snprintf(epoch, sizeof(epoch), "%lu", static_cast<unsigned long>(resetEpoch));

  size_t used = 0;
  const bool ok = appendText(out, outSize, used, kClaimLabel) &&
                  appendChar(out, outSize, used, '\n') &&
                  appendText(out, outSize, used, hardwareUid) &&
                  appendChar(out, outSize, used, '\n') &&
                  appendText(out, outSize, used, claimToken) &&
                  appendChar(out, outSize, used, '\n') &&
                  appendText(out, outSize, used, tokenHash) &&
                  appendChar(out, outSize, used, '\n') &&
                  appendText(out, outSize, used, epoch);
  if (!ok) {
    out[0] = '\0';
    return 0;
  }
  return used;
}

bool claimProofHex(const Crypto& crypto,
                   const uint8_t key[kKeyBytes],
                   const char* hardwareUid,
                   const char* claimToken,
                   const char* deviceAuthToken,
                   uint32_t resetEpoch,
                   char out[kHexDigestBufferBytes]) {
  if (!key || !out) {
    return false;
  }
  out[0] = '\0';

  char message[kClaimMessageCapacity];
  const size_t length = buildClaimMessage(crypto, hardwareUid, claimToken, deviceAuthToken, resetEpoch, message, sizeof(message));
  if (length == 0) {
    return false;
  }

  uint8_t digest[kDigestBytes];
  const bool ok = crypto.hmacSha256(key, kKeyBytes, reinterpret_cast<const uint8_t*>(message), length, digest);
  secureZero(message, sizeof(message));
  if (!ok) {
    secureZero(digest, sizeof(digest));
    return false;
  }
  toLowerHex(digest, kDigestBytes, out);
  secureZero(digest, sizeof(digest));
  return true;
}

} // namespace IdentityProof
