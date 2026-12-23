#pragma once

// Device self-test for hotspot pairing (Docs/plans/r5-browser-setup-design.md
// 3.2, "Device self-test before B13"). Pure C++: runs the board's crypto port
// against the shared vectors' known answers. On the board it runs from the
// bench QA command `pairing_self_test` (FirmwareApp), on the loop task, which
// is the task that runs the pairing core; on the host against OpenSSL
// (pairing_http_host_tests.cpp).
//
// Checks: commitment, key generation (board_pub from the vector scalar),
// ECDH (Z), session key k, k_status, the code, both status MACs, the GCM open
// of the vector ct (and a tampered tag refused with the output zeroed), every
// invalid point in the vectors refused, and the whole board flow through
// PairingCore::Core. It reports the time of one key generation, one ECDH and
// one GCM open, and the calling task's stack high-water mark afterwards.
// Nothing secret is reported (vector values are public test values).

#include <stddef.h>
#include <stdint.h>

#include "pairing_core.h"

namespace PairingSelfTest {

class Probe {
public:
  virtual ~Probe() {}
  virtual uint32_t micros() = 0;
  // The least free stack the calling task has had since it started (bytes).
  virtual uint32_t stackFreeMinBytes() = 0;
};

struct Result {
  bool commitment = false;
  bool keygen = false;
  bool ecdh = false;
  bool sessionKey = false;
  bool statusKey = false;
  bool code = false;
  bool statusMacs = false;
  bool gcmOpen = false;
  bool gcmTamperRefused = false;
  bool invalidPoints = false;
  bool coreRun = false;
  uint8_t invalidPointsRefused = 0;
  uint8_t invalidPointsTotal = 0;
  uint32_t keygenUs = 0;  // the first multiplication by G (mbedTLS builds its comb table then)
  uint32_t ecdhUs = 0;
  uint32_t gcmOpenUs = 0;
  uint32_t stackFreeMinBytes = 0;
  bool allPassed() const;
};

Result run(PairingCore::Crypto& crypto, Probe& probe);

// The embedded vector values (the host test compares them with the JSON).
namespace Vectors {
extern const char kHardwareUid[];
extern const char kPairId[];
extern const uint32_t kCode;
extern const size_t kPlaintextBytes;
extern const size_t kInvalidPointCount;
extern const uint8_t kAppPub[65];
extern const uint8_t kNa[16];
extern const uint8_t kCommit[32];
extern const uint8_t kBoardPrivate[32];
extern const uint8_t kBoardPub[65];
extern const uint8_t kNb[16];
extern const uint8_t kPairIdBytes[16];
extern const uint8_t kZ[32];
extern const uint8_t kSessionKey[32];
extern const uint8_t kStatusKey[32];
extern const uint8_t kStatusNonce[16];
extern const uint8_t kPendingMac[32];
extern const uint8_t kConfirmedMac[32];
extern const uint8_t kGcmNonce[12];
extern const uint8_t kCiphertextWithTag[256];
extern const uint8_t kPlaintextSha256[32];
extern const uint8_t kInvalidPointBytes[813];
extern const uint8_t kInvalidPointLengths[14];
} // namespace Vectors

} // namespace PairingSelfTest
