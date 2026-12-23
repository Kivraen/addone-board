#include "claim_answer.h"

#include <string.h>

namespace ClaimAnswer {
namespace {

bool equals(const char* value, const char* expected) {
  return value && strcmp(value, expected) == 0;
}

} // namespace

Decision classify(int httpCode, const char* status, const char* reason) {
  Decision decision;

  if (httpCode == 404) {
    decision.kind = Kind::FunctionMissing;
    return decision;
  }
  if (httpCode == 400) {
    decision.kind = Kind::Malformed;
    return decision;
  }
  if (httpCode < 200 || httpCode >= 300 || !status || status[0] == '\0') {
    decision.kind = Kind::Transport;
    return decision;
  }

  if (equals(status, "claimed")) {
    decision.kind = Kind::Claimed;
    return decision;
  }

  if (equals(status, "retry")) {
    decision.kind = equals(reason, "identity_key_required") ? Kind::RetryWithKey : Kind::Retry;
    return decision;
  }

  if (equals(status, "rejected") || equals(status, "failed") || equals(status, "expired")) {
    decision.kind = Kind::Final;
    decision.setConflict = equals(reason, "identity_key_mismatch");
    decision.switchToFingerprint = equals(reason, "not_registered") || equals(reason, "legacy_claim_closed");
    return decision;
  }

  // An answer this firmware does not know never clears the pending claim.
  decision.kind = Kind::Transport;
  return decision;
}

void RetryPolicy::reset() {
  transportFailures_ = 0;
  malformedAnswers_ = 0;
}

Next RetryPolicy::next(const Decision& decision, bool macMode, bool keyRetryRepeated) {
  Next next;
  switch (decision.kind) {
    case Kind::Claimed:
      next.action = Next::Action::Done;
      reset();
      return next;

    case Kind::RetryWithKey:
      if (keyRetryRepeated) {
        // Treated as identity_proof_invalid.
        next.action = Next::Action::Final;
        reset();
        return next;
      }
      next.action = Next::Action::RetryAfter;
      next.delayMs = 0;
      return next;

    case Kind::Retry:
      transportFailures_ = 0;
      next.action = Next::Action::RetryAfter;
      next.delayMs = kRetryMs;
      return next;

    case Kind::Final:
      next.action = Next::Action::Final;
      reset();
      return next;

    case Kind::FunctionMissing:
      if (macMode) {
        next.action = Next::Action::FallbackLegacy;
        return next;
      }
      next.action = Next::Action::RetryAfter;
      next.delayMs = kFunctionMissingRetryMs;
      return next;

    case Kind::Malformed:
      if (malformedAnswers_ >= kMalformedRetries) {
        next.action = Next::Action::Final;
        reset();
        return next;
      }
      ++malformedAnswers_;
      next.action = Next::Action::RetryAfter;
      next.delayMs = kRetryMs;
      return next;

    case Kind::Transport:
    default: {
      uint32_t delay = kTransportBackoffStartMs;
      for (uint8_t step = 0; step < transportFailures_ && delay < kTransportBackoffMaxMs; ++step) {
        delay *= 2;
      }
      if (delay > kTransportBackoffMaxMs) {
        delay = kTransportBackoffMaxMs;
      }
      if (transportFailures_ < 16) {
        ++transportFailures_;
      }
      next.action = Next::Action::RetryAfter;
      next.delayMs = delay;
      return next;
    }
  }
}

bool markRegisteredAfterClaim(bool macMode) {
  return !macMode;
}

EnrollDecision classifyEnroll(bool httpOk, const char* status, const char* reason) {
  EnrollDecision decision;
  const char* safeStatus = status ? status : "";
  const char* safeReason = reason ? reason : "";
  if (!httpOk) {
    return decision;
  }
  if (strcmp(safeStatus, "enrolled") == 0) {
    decision.action = EnrollAction::MarkRegistered;
    return decision;
  }
  if (strcmp(safeStatus, "rejected") == 0) {
    if (strcmp(safeReason, "identity_key_mismatch") == 0) {
      decision.action = EnrollAction::MarkConflict;
    } else if (strcmp(safeReason, "no_owner") == 0 || strcmp(safeReason, "identity_revoked") == 0) {
      decision.action = EnrollAction::StopUntilClaim;
    }
    return decision;  // an unknown rejection: retry later, never final
  }
  if (strcmp(safeStatus, "retry") == 0 && strcmp(safeReason, "token_too_new") == 0) {
    // The operating token must be a day old first: the expected wait.
    decision.log = false;
  }
  return decision;
}

void LegacyRefusalBound::reset() {
  started_ = false;
  firstRefusalAtMs_ = 0;
}

bool LegacyRefusalBound::noteRefusal(uint32_t nowMs) {
  if (!started_) {
    started_ = true;
    firstRefusalAtMs_ = nowMs;
  }
  return static_cast<uint32_t>(nowMs - firstRefusalAtMs_) >= kLegacyRefusalLimitMs;
}

} // namespace ClaimAnswer
