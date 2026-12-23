#include "provisioning_core.h"

#include <string.h>

namespace ProvisioningCore {

using ProvisioningCodec::ProvisionRequest;

namespace {

// Index = Cause. Keep in step with BOARD_REASONS in lib/setup/types.ts.
const char* const kCauseWireNames[kCauseCount] = {
    "",                // None
    "wrong_password",  // WrongPassword
    "deadline",        // Deadline
    "claim_refused",   // ClaimRefused
    "cancelled",       // Cancelled
    "no_network",      // NoNetwork
    "storage_failed",  // StorageFailed
};

const char* const kEventWireNames[] = {
    "wifi_connecting", "wifi_connected", "wifi_failed", "claimed", "claim_failed", "reverted", "hotspot_reopened",
};

} // namespace

const char* causeWireName(Cause cause) {
  const uint8_t index = static_cast<uint8_t>(cause);
  return index < kCauseCount ? kCauseWireNames[index] : "";
}

const char* eventWireName(EventKind kind) {
  const uint8_t index = static_cast<uint8_t>(kind);
  return index < sizeof(kEventWireNames) / sizeof(kEventWireNames[0]) ? kEventWireNames[index] : "";
}

// Constant time over the whole buffers (both are zero-padded after the value),
// so the time taken says nothing about how much of a token matched.
bool sameSender(const ProvisionRequest& a, const ProvisionRequest& b) {
  uint8_t diff = 0;
  for (size_t i = 0; i < sizeof(a.claimToken); ++i) {
    diff |= static_cast<uint8_t>(a.claimToken[i] ^ b.claimToken[i]);
  }
  for (size_t i = 0; i < sizeof(a.onboardingSessionId); ++i) {
    diff |= static_cast<uint8_t>(a.onboardingSessionId[i] ^ b.onboardingSessionId[i]);
  }
  return diff == 0 && a.claimToken[0] != '\0';
}

bool isHandshakeFailure(uint8_t reason) {
  return reason == 15 || reason == 202 || reason == 204;
}

Core::Core(Storage& storage, Clock& clock, Radio& radio, Events& events)
    : storage_(storage), clock_(clock), radio_(radio), events_(events) {
  memset(&request_, 0, sizeof(request_));
  memset(&saved_, 0, sizeof(saved_));
}

void Core::emit_(EventKind kind, Cause cause, bool isFinal) {
  Event event;
  event.kind = kind;
  event.cause = cause;
  event.wifiReason = lastReason_;
  event.isFinal = isFinal;
  events_.emit(event);
}

Boot Core::boot() {
  memset(&saved_, 0, sizeof(saved_));
  hasSaved_ = storage_.readNetwork(Key::SavedNetwork, saved_) && saved_.ssid[0] != '\0';
  if (!hasSaved_) {
    memset(&saved_, 0, sizeof(saved_));
  }

  memset(&request_, 0, sizeof(request_));
  const bool hasToken = storage_.readString(Key::ClaimToken, request_.claimToken, sizeof(request_.claimToken)) &&
                        request_.claimToken[0] != '\0';
  const bool hasSession =
      hasToken && storage_.readString(Key::SessionId, request_.onboardingSessionId, sizeof(request_.onboardingSessionId)) &&
      request_.onboardingSessionId[0] != '\0';

  if (!hasSession) {
    // No attempt: whatever an interrupted save or clear left behind goes.
    clearAttempt_();
    if (hasSaved_) {
      phase_ = Phase::Idle;
      radio_.join(saved_.ssid, saved_.pass);
      return Boot::JoinSaved;
    }
    phase_ = Phase::Hotspot;
    radio_.openHotspot();
    return Boot::OpenHotspot;
  }

  if (!storage_.readString(Key::ProfileHint, request_.hardwareProfileHint, sizeof(request_.hardwareProfileHint))) {
    request_.hardwareProfileHint[0] = '\0';
  }
  Network candidate;
  memset(&candidate, 0, sizeof(candidate));
  hasCandidate_ = storage_.readNetwork(Key::Candidate, candidate) && candidate.ssid[0] != '\0';
  if (!hasCandidate_) {
    // A claim from older firmware, mid-setup: it runs on the saved network.
    storage_.remove(Key::Candidate);
    candidate = saved_;
  }
  memcpy(request_.wifiSsid, candidate.ssid, sizeof(request_.wifiSsid));
  memcpy(request_.wifiPassword, candidate.pass, sizeof(request_.wifiPassword));

  uint32_t minutes = 0;
  if (!storage_.readU32(Key::CandMinutes, minutes)) {
    minutes = 0;
  }
  // The minute cut short by the reboot counts as a whole one, so a board that
  // reboots every few seconds still reaches the deadline.
  minutes_ = minutes + 1;

  pending_ = true;
  minuteMarkMs_ = clock_.nowMs();
  handshakeFailures_ = 0;
  lastReason_ = 0;

  if (!hasCandidate_ && !hasSaved_) {
    clearAttempt_();
    revert_(Cause::NoNetwork);
    return phase_ == Phase::Hotspot ? Boot::OpenHotspot : Boot::JoinSaved;
  }
  // Without a recorded minute this boot makes no progress toward the deadline,
  // and a board that keeps rebooting would resume forever: end it now.
  if (!storage_.writeU32(Key::CandMinutes, minutes_)) {
    finalFailure_(EventKind::WifiFailed, Cause::StorageFailed);
    return phase_ == Phase::Hotspot ? Boot::OpenHotspot : Boot::JoinSaved;
  }
  if (minutes_ >= kDeadlineMinutes) {
    finalFailure_(EventKind::WifiFailed, Cause::Deadline);
    return phase_ == Phase::Hotspot ? Boot::OpenHotspot : Boot::JoinSaved;
  }
  startJoin_();
  return hasCandidate_ ? Boot::ResumeCandidate : Boot::ClaimOnSaved;
}

Submit Core::submit(const ProvisionRequest& request, Source source, bool boardSetUp) {
  if (source == Source::PlaintextHotspot && !boardSetUp) {
    return Submit::PairingRequired;
  }
  if (pending_ && ProvisioningCodec::sameCommand(request_, request)) {
    return Submit::AcceptedRepeat;
  }
  // Plaintext never takes over someone else's attempt. The same sender (same
  // session and claim token) may correct its own network name or password.
  if (pending_ && source == Source::PlaintextHotspot && !sameSender(request_, request)) {
    return Submit::Busy;
  }

  const bool replacing = pending_;
  if (replacing) {
    clearAttempt_();
  }
  if (!writeAttempt_(request)) {
    clearAttempt_();
    if (replacing) {
      revert_(Cause::StorageFailed);
    }
    return Submit::StorageFailed;
  }

  memcpy(&request_, &request, sizeof(request_));
  pending_ = true;
  hasCandidate_ = true;
  minutes_ = 0;
  minuteMarkMs_ = clock_.nowMs();
  handshakeFailures_ = 0;
  lastReason_ = 0;
  startJoin_();
  return Submit::Accepted;
}

bool Core::writeAttempt_(const ProvisionRequest& request) {
  Network candidate;
  memset(&candidate, 0, sizeof(candidate));
  memcpy(candidate.ssid, request.wifiSsid, sizeof(candidate.ssid));
  memcpy(candidate.pass, request.wifiPassword, sizeof(candidate.pass));
  return storage_.writeNetwork(Key::Candidate, candidate) &&
         storage_.writeU32(Key::CandMinutes, 0) &&
         storage_.writeString(Key::ProfileHint, request.hardwareProfileHint) &&
         storage_.writeString(Key::SessionId, request.onboardingSessionId) &&
         storage_.writeString(Key::ClaimToken, request.claimToken);  // last: marks the attempt
}

void Core::clearAttempt_() {
  storage_.remove(Key::ClaimToken);  // first: the attempt ends here
  storage_.remove(Key::SessionId);
  storage_.remove(Key::ProfileHint);
  storage_.remove(Key::Candidate);
  storage_.remove(Key::CandMinutes);
  memset(&request_, 0, sizeof(request_));
  pending_ = false;
  hasCandidate_ = false;
  minutes_ = 0;
}

void Core::cancel() {
  if (!pending_) {
    return;
  }
  const bool onSavedAlready = !hasCandidate_ && phase_ == Phase::Connected;
  clearAttempt_();
  if (onSavedAlready) {
    phase_ = Phase::Idle;
    emit_(EventKind::Reverted, Cause::Cancelled, true);
    return;
  }
  revert_(Cause::Cancelled);
}

void Core::startJoin_() {
  phase_ = Phase::Joining;
  joinStartedMs_ = clock_.nowMs();
  emit_(EventKind::WifiConnecting, Cause::None, false);
  joinAgain_();
}

void Core::retryIn_(uint32_t ms) {
  retryFromMs_ = clock_.nowMs();
  retryAfterMs_ = ms;
}

void Core::joinAgain_() {
  retryIn_(kJoinRetryMs);
  if (phase_ == Phase::Joining) {
    radio_.join(request_.wifiSsid, request_.wifiPassword);
  } else if (hasSaved_) {
    radio_.join(saved_.ssid, saved_.pass);
  } else {
    radio_.joinStored();
  }
}

void Core::finalFailure_(EventKind kind, Cause cause) {
  const bool onSavedAlready = !hasCandidate_ && phase_ == Phase::Connected;
  clearAttempt_();
  emit_(kind, cause, true);
  if (onSavedAlready) {
    phase_ = Phase::Idle;
    emit_(EventKind::Reverted, cause, true);
    return;
  }
  revert_(cause);
}

void Core::revert_(Cause cause) {
  handshakeFailures_ = 0;
  if (!hasSaved_ && !storedFallback_) {
    reopenHotspot_(Cause::NoNetwork);
    return;
  }
  phase_ = Phase::Reverting;
  joinStartedMs_ = clock_.nowMs();
  emit_(EventKind::Reverted, cause, true);
  joinAgain_();
}

void Core::reopenHotspot_(Cause cause) {
  phase_ = Phase::Hotspot;
  emit_(EventKind::HotspotReopened, cause, true);
  radio_.openHotspot();
}

void Core::onWifiConnected() {
  handshakeFailures_ = 0;
  if (phase_ == Phase::Joining) {
    phase_ = Phase::Connected;
    emit_(EventKind::WifiConnected, Cause::None, false);
  } else if (phase_ == Phase::Reverting) {
    phase_ = Phase::Idle;
    emit_(EventKind::WifiConnected, Cause::None, false);
  }
}

void Core::onWifiDisconnected(uint8_t reason) {
  lastReason_ = reason;
  if (phase_ == Phase::Connected) {
    phase_ = Phase::Joining;
    joinStartedMs_ = clock_.nowMs();
  }
  if (phase_ != Phase::Joining && phase_ != Phase::Reverting) {
    return;
  }
  retryIn_(reason == 202 ? kRefusedRetryMs : kJoinRetryMs);
  if (!isHandshakeFailure(reason)) {
    handshakeFailures_ = 0;  // "in a row": any other failure breaks the run
    return;
  }
  if (handshakeFailures_ == 0) {
    firstRefusalMs_ = clock_.nowMs();
  }
  if (handshakeFailures_ < kHandshakeFailuresForWrongPassword) {
    ++handshakeFailures_;
  }
  if (handshakeFailures_ < kHandshakeFailuresForWrongPassword ||
      static_cast<uint32_t>(clock_.nowMs() - firstRefusalMs_) < kWrongPasswordMinMs) {
    return;
  }
  if (phase_ == Phase::Joining) {
    finalFailure_(EventKind::WifiFailed, Cause::WrongPassword);
  } else {
    reopenHotspot_(Cause::WrongPassword);
  }
}

ClaimAnswerResult Core::onClaimAnswer(const char* sessionId, ClaimAnswer answer) {
  // Only the current attempt, and only while on its network: a late answer for
  // a replaced attempt must neither save an untested network nor end the new one.
  if (!pending_ || phase_ != Phase::Connected || !sessionId ||
      strcmp(sessionId, request_.onboardingSessionId) != 0) {
    return ClaimAnswerResult::Stale;
  }
  if (answer == ClaimAnswer::Final) {
    finalFailure_(EventKind::ClaimFailed, Cause::ClaimRefused);
    return ClaimAnswerResult::Applied;
  }
  if (hasCandidate_) {
    Network tested;
    memset(&tested, 0, sizeof(tested));
    memcpy(tested.ssid, request_.wifiSsid, sizeof(tested.ssid));
    memcpy(tested.pass, request_.wifiPassword, sizeof(tested.pass));
    // Saved first, in one write; the claim is cleared only once the tested
    // network is kept. A failed write keeps the attempt: the redeem is
    // idempotent, so the next `claimed` answer commits again.
    if (!storage_.writeNetwork(Key::SavedNetwork, tested)) {
      return ClaimAnswerResult::CommitFailed;
    }
    saved_ = tested;  // from here a revert goes to the tested network
    hasSaved_ = true;
    storedFallback_ = false;
    // Best effort: the claim is done and the saved network is the truth. The
    // shell retries a failed copy (and checks it again at the next boot).
    storage_.mirrorSavedNetwork(tested);
  }
  clearAttempt_();
  phase_ = Phase::Idle;
  emit_(EventKind::Claimed, Cause::None, true);
  return ClaimAnswerResult::Applied;
}

void Core::tick() {
  const uint32_t now = clock_.nowMs();
  if (pending_) {
    // nowMs is monotonic (millis()). Were it to step backwards, the unsigned
    // difference reads as a very long time and the attempt ends at its
    // deadline: the safe direction. Capped, so one tick does one write.
    const uint32_t elapsed = static_cast<uint32_t>(now - minuteMarkMs_);
    if (elapsed >= kMinuteMs) {
      uint32_t whole = elapsed / kMinuteMs;
      minuteMarkMs_ += whole * kMinuteMs;
      if (whole > kDeadlineMinutes) whole = kDeadlineMinutes;
      minutes_ += whole;
      if (minutes_ > kDeadlineMinutes) minutes_ = kDeadlineMinutes;
      storage_.writeU32(Key::CandMinutes, minutes_);  // a failed write is caught at the next boot
      if (minutes_ >= kDeadlineMinutes) {
        finalFailure_(phase_ == Phase::Connected ? EventKind::ClaimFailed : EventKind::WifiFailed, Cause::Deadline);
        return;
      }
    }
  }
  if (phase_ == Phase::Joining && static_cast<uint32_t>(now - joinStartedMs_) >= kJoinTimeoutMs) {
    // Not final: a router back from a power cut can take minutes.
    emit_(EventKind::WifiFailed, Cause::None, false);
    joinStartedMs_ = now;
    joinAgain_();
  } else if (phase_ == Phase::Reverting && static_cast<uint32_t>(now - joinStartedMs_) >= kJoinTimeoutMs) {
    reopenHotspot_(Cause::NoNetwork);
  } else if ((phase_ == Phase::Joining || (phase_ == Phase::Reverting && hasSaved_)) &&
             static_cast<uint32_t>(now - retryFromMs_) >= retryAfterMs_ && !radio_.linked()) {
    joinAgain_();
  }
}

} // namespace ProvisioningCore
