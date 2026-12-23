#pragma once

// Board identity proof, scheme hmac-sha256-v1
// (Docs/plans/r2-board-identity-design.md, section 2, "Definitions").
//
// Pure C++: no Arduino or ESP-IDF includes, so the same file is compiled into
// the firmware and into the host tests (firmware/test/host). SHA-256 and HMAC
// come in through the Crypto interface: mbedTLS on the board, a bundled
// implementation on the host.
//
//   K          = HMAC-SHA256(key = root, msg = "addone/cloud-proof/v1/" + env)
//   uid        = "AK_" + UPPERHEX(first 12 bytes of SHA-256("addone-uid-v1" LF || K))
//   claim_msg  = "addone-claim-v1" LF uid LF claim_token LF token_hash LF reset_epoch
//   token_hash = lowerhex(SHA-256(device_auth_token))
//   proof      = lowerhex(HMAC-SHA256(key = K, msg = claim_msg))
//
// Every function refuses (returns false / 0) rather than repairs input that
// breaks the encoding rules. Callers must never print root, K or a buffer
// that held them; secureZero() them when done.

#include <stddef.h>
#include <stdint.h>

namespace IdentityProof {

constexpr const char* kScheme = "hmac-sha256-v1";
constexpr size_t kRootBytes = 32;
constexpr size_t kKeyBytes = 32;
constexpr size_t kDigestBytes = 32;
constexpr size_t kHexDigestChars = 64;
constexpr size_t kHexDigestBufferBytes = kHexDigestChars + 1;
constexpr size_t kFingerprintUidChars = 27;  // "AK_" + 24 upper-case hex
// The server accepts IDs of 6 to 40 characters; every buffer that holds an ID
// must have room for the longest one plus the terminator.
constexpr size_t kMaxUidChars = 40;
constexpr size_t kUidBufferBytes = kMaxUidChars + 1;
// The server accepts tokens of 1 to 256 characters.
constexpr size_t kMaxTokenChars = 256;
constexpr size_t kMaxEnvLabelChars = 16;

class Crypto {
public:
  virtual ~Crypto() = default;
  virtual bool sha256(const uint8_t* data, size_t length, uint8_t out[kDigestBytes]) const = 0;
  virtual bool hmacSha256(const uint8_t* key,
                          size_t keyLength,
                          const uint8_t* message,
                          size_t messageLength,
                          uint8_t out[kDigestBytes]) const = 0;
};

// K from the root. envLabel: 1 to 16 characters of [a-z0-9_-].
bool deriveProofKey(const Crypto& crypto,
                    const uint8_t root[kRootBytes],
                    const char* envLabel,
                    uint8_t outKey[kKeyBytes]);

// The fingerprint ID of K. outSize must be at least kFingerprintUidChars + 1.
bool uidFromProofKey(const Crypto& crypto, const uint8_t key[kKeyBytes], char* out, size_t outSize);

// The claim message. Returns its length (no terminator counted), or 0 when an
// input breaks the encoding rules or the buffer is too small.
size_t buildClaimMessage(const Crypto& crypto,
                         const char* hardwareUid,
                         const char* claimToken,
                         const char* deviceAuthToken,
                         uint32_t resetEpoch,
                         char* out,
                         size_t outSize);

// The proof as 64 lower-case hex characters plus terminator.
bool claimProofHex(const Crypto& crypto,
                   const uint8_t key[kKeyBytes],
                   const char* hardwareUid,
                   const char* claimToken,
                   const char* deviceAuthToken,
                   uint32_t resetEpoch,
                   char out[kHexDigestBufferBytes]);

// Lower-case hex; out must hold 2 * length + 1 bytes.
void toLowerHex(const uint8_t* bytes, size_t length, char* out);

// ^[A-Z0-9_]{6,40}$
bool isWellFormedUid(const char* uid);
// ^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$, 1 to 256 characters.
bool isCleanToken(const char* value);
bool isValidEnvLabel(const char* label);

// Overwrites memory in a way the compiler may not remove.
void secureZero(void* data, size_t length);

} // namespace IdentityProof
