#pragma once

// What the board does with each answer of redeem_device_claim_with_identity
// (Docs/plans/r2-board-identity-design.md, 3.11). Pure C++ (host-tested).

#include <stdint.h>

namespace ClaimAnswer {

enum class Kind : uint8_t {
  Claimed = 0,          // final, success
  Retry = 1,            // ask again in 3 s (session_not_bound, unknown retry reason)
  RetryWithKey = 2,     // identity_key_required: ask again at once with the key
  Final = 3,            // final for this attempt: drop the claim, reopen the hotspot
  FunctionMissing = 4,  // HTTP 404: backend has no new RPC yet
  Malformed = 5,        // HTTP 400
  Transport = 6,        // network error, timeout, 5xx, 429, anything unreadable
};

struct Decision {
  Kind kind = Kind::Transport;
  bool setConflict = false;          // identity_key_mismatch
  bool switchToFingerprint = false;  // not_registered, legacy_claim_closed (provisional MAC boards only)
};

// httpCode <= 0 means no HTTP answer. status/reason may be null when the body
// could not be read.
Decision classify(int httpCode, const char* status, const char* reason);

struct Next {
  enum class Action : uint8_t {
    Done = 0,            // claimed
    RetryAfter = 1,      // keep the pending claim, ask again after delayMs
    Final = 2,           // drop the pending claim, show failure, reopen the hotspot
    FallbackLegacy = 3,  // MAC board: use redeem_device_onboarding_claim instead
  };
  Action action = Action::RetryAfter;
  uint32_t delayMs = 0;
};

constexpr uint32_t kRetryMs = 3000;
constexpr uint32_t kFunctionMissingRetryMs = 30000;
constexpr uint32_t kTransportBackoffStartMs = 3000;
constexpr uint32_t kTransportBackoffMaxMs = 60000;
constexpr uint8_t kMalformedRetries = 5;

// Per pending claim. Reset when a new claim starts or one ends.
class RetryPolicy {
public:
  void reset();
  // keyRetryRepeated: a second identity_key_required after sending the key.
  Next next(const Decision& decision, bool macMode, bool keyRetryRepeated);

private:
  uint8_t transportFailures_ = 0;
  uint8_t malformedAnswers_ = 0;
};

// After a `claimed` answer: whether the board may record that the server holds
// its key (`reg`). Never for a MAC-mode board: a claim that installs a new
// token answers `claimed` without enrolling the key, so a MAC board relies on
// enroll_device_identity. A fingerprint board's ID is its key's fingerprint,
// so the server cannot hold its record without the key.
bool markRegisteredAfterClaim(bool macMode);

// Answers of enroll_device_identity.
enum class EnrollAction : uint8_t {
  MarkRegistered = 0,  // enrolled
  MarkConflict = 1,    // rejected, identity_key_mismatch
  StopUntilClaim = 2,  // rejected, no_owner or identity_revoked
  RetryLater = 3,      // anything else, incl. retry/token_too_new and transport
};
struct EnrollDecision {
  EnrollAction action = EnrollAction::RetryLater;
  // False for the expected wait (token_too_new): nothing worth logging.
  bool log = true;
};
EnrollDecision classifyEnroll(bool httpOk, const char* status, const char* reason);

// A MAC-mode board that claims through the old RPC because its identity is
// unreadable this boot: if the server holds an identity for it, the old RPC
// refuses every time. Refusals that keep coming for this long end the claim
// attempt like any other final answer.
constexpr uint32_t kLegacyRefusalLimitMs = 15UL * 60UL * 1000UL;

class LegacyRefusalBound {
public:
  void reset();
  // One refusal at nowMs. True once refusals have lasted kLegacyRefusalLimitMs
  // since the first one (wrap-safe).
  bool noteRefusal(uint32_t nowMs);

private:
  bool started_ = false;
  uint32_t firstRefusalAtMs_ = 0;
};

} // namespace ClaimAnswer
