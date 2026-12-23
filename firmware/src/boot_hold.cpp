#include "boot_hold.h"

namespace BootHold {

Machine::Machine(const Timings& timings) : timings_(timings) {}

void Machine::start(uint32_t nowMs, bool pendingUpdate) {
  result_ = Result{};
  phase_ = Phase::Holding;
  pendingUpdate_ = pendingUpdate;
  startedAtMs_ = nowMs;
  releasedAtMs_ = 0;
  confirmPressAtMs_ = 0;
  releaseCandidate_ = false;
  releaseCandidateAtMs_ = 0;
  confirmArmed_ = false;
}

Outcome Machine::classifyRelease_(uint32_t heldMs) const {
  if (heldMs >= timings_.factoryResetMs) {
    return Outcome::FactoryReset;
  }
  if (heldMs >= timings_.recoveryMs) {
    return Outcome::Recovery;
  }
  if (heldMs >= timings_.qaArmMs) {
    return Outcome::FactoryQaArm;
  }
  return Outcome::None;
}

Stage Machine::holdingStage_(uint32_t heldMs) const {
  if (!pendingUpdate_ && heldMs >= timings_.wipeMs) {
    return Stage::WipeReady;
  }
  if (heldMs >= timings_.factoryResetMs) {
    return Stage::FactoryResetReady;
  }
  if (heldMs >= timings_.recoveryMs) {
    return Stage::RecoveryReady;
  }
  return Stage::Holding;
}

Result Machine::finish_(Outcome outcome) {
  phase_ = Phase::Done;
  result_.done = true;
  result_.outcome = outcome;
  return result_;
}

Result Machine::step(bool pressed, uint32_t nowMs) {
  if (phase_ == Phase::Done) {
    return result_;
  }

  // A release counts once the button has read released for the debounce time;
  // it is dated at the first released sample.
  bool released = false;
  uint32_t releasedAt = nowMs;
  if (phase_ == Phase::Holding || phase_ == Phase::ConfirmHolding) {
    if (pressed) {
      releaseCandidate_ = false;
    } else {
      if (!releaseCandidate_) {
        releaseCandidate_ = true;
        releaseCandidateAtMs_ = nowMs;
      }
      if (nowMs - releaseCandidateAtMs_ >= timings_.releaseDebounceMs) {
        released = true;
        releasedAt = releaseCandidateAtMs_;
        releaseCandidate_ = false;
      }
    }
  }

  switch (phase_) {
    case Phase::Holding: {
      const uint32_t heldMs = (released ? releasedAt : nowMs) - startedAtMs_;
      result_.heldMs = heldMs;

      if (pendingUpdate_) {
        // As before: the loop ends at the factory-reset threshold and no
        // gesture runs while an update awaits boot confirmation.
        if (released || heldMs >= timings_.factoryResetMs) {
          if (heldMs > timings_.factoryResetMs) {
            result_.heldMs = timings_.factoryResetMs;
          }
          result_.stage = holdingStage_(result_.heldMs);
          return finish_(Outcome::None);
        }
        result_.stage = holdingStage_(heldMs);
        return result_;
      }

      if (!released && heldMs >= timings_.stuckMs) {
        result_.stage = Stage::Holding;
        return finish_(Outcome::StuckButton);
      }

      if (!released) {
        result_.stage = holdingStage_(heldMs);
        return result_;
      }

      if (heldMs >= timings_.wipeMs) {
        releasedAtMs_ = releasedAt;
        phase_ = Phase::IgnoreAfterRelease;
        result_.stage = Stage::WipeConfirmPrompt;
        return result_;
      }

      result_.stage = holdingStage_(heldMs);
      return finish_(classifyRelease_(heldMs));
    }

    case Phase::IgnoreAfterRelease: {
      result_.stage = Stage::WipeConfirmPrompt;
      if (nowMs - releasedAtMs_ < timings_.ignoreAfterReleaseMs) {
        return result_;
      }
      phase_ = Phase::ConfirmWindow;
      // A press that began during the ignore period does not count; it must be
      // let go first.
      confirmArmed_ = !pressed;
      // Evaluate the window with the same sample.
      return step(pressed, nowMs);
    }

    case Phase::ConfirmWindow: {
      result_.stage = Stage::WipeConfirmPrompt;
      const uint32_t windowEndsAtMs = releasedAtMs_ + timings_.ignoreAfterReleaseMs + timings_.confirmWindowMs;
      if (static_cast<int32_t>(nowMs - windowEndsAtMs) >= 0) {
        return finish_(Outcome::FactoryReset);
      }
      if (!pressed) {
        confirmArmed_ = true;
        return result_;
      }
      if (!confirmArmed_) {
        return result_;
      }
      phase_ = Phase::ConfirmHolding;
      confirmPressAtMs_ = nowMs;
      releaseCandidate_ = false;
      result_.stage = Stage::WipeConfirmHolding;
      result_.confirmHeldMs = 0;
      return result_;
    }

    case Phase::ConfirmHolding: {
      const uint32_t windowEndsAtMs = releasedAtMs_ + timings_.ignoreAfterReleaseMs + timings_.confirmWindowMs;
      const uint32_t heldMs = (released ? releasedAt : nowMs) - confirmPressAtMs_;
      result_.confirmHeldMs = heldMs;
      if (heldMs >= timings_.confirmHoldMs &&
          static_cast<int32_t>((confirmPressAtMs_ + timings_.confirmHoldMs) - windowEndsAtMs) <= 0) {
        result_.stage = Stage::WipeConfirmHolding;
        return finish_(Outcome::Wipe);
      }
      if (static_cast<int32_t>(nowMs - windowEndsAtMs) >= 0) {
        result_.stage = Stage::WipeConfirmPrompt;
        return finish_(Outcome::FactoryReset);
      }
      if (released) {
        // A tap, or a hold shorter than 3 s: back to waiting.
        phase_ = Phase::ConfirmWindow;
        confirmArmed_ = true;
        result_.confirmHeldMs = 0;
        result_.stage = Stage::WipeConfirmPrompt;
        return result_;
      }
      result_.stage = Stage::WipeConfirmHolding;
      return result_;
    }

    case Phase::Done:
      break;
  }

  return result_;
}

} // namespace BootHold
