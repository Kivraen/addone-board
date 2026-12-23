#pragma once

// Boot-time button hold gesture (Docs/plans/r2-board-identity-design.md, 3.12)
// as a pure state machine over button samples and time, so it can be tested
// on the host. firmware_app.cpp samples the button about every 16 ms, renders
// `stage` and acts on `outcome` once `done`.
//
// Held from power-on, then released:
//   < 3 s          nothing
//   3 s .. 5 s     arm factory QA (as before)
//   5 s .. 10 s    Wi-Fi recovery (as before)
//   10 s .. 15 s   factory reset, on release
//   15 s .. 45 s   wipe stage. After release the button is ignored for 500 ms,
//                  then a 10 s window opens. A press held for 3 s that
//                  completes inside the window confirms the wipe. A tap, no
//                  press, or a hold that does not complete in time: factory
//                  reset.
//   >= 45 s        stuck button: stop, normal boot.
// While an update awaits boot confirmation the hold ends at 10 s and nothing
// runs (outcome None), as before.

#include <stdint.h>

namespace BootHold {

enum class Stage : uint8_t {
  Holding = 0,
  RecoveryReady = 1,
  FactoryResetReady = 2,
  WipeReady = 3,
  WipeConfirmPrompt = 4,   // released in the wipe stage; waiting for the confirm hold
  WipeConfirmHolding = 5,  // confirm hold in progress
};

enum class Outcome : uint8_t {
  None = 0,
  FactoryQaArm = 1,
  Recovery = 2,
  FactoryReset = 3,
  Wipe = 4,
  StuckButton = 5,
};

struct Timings {
  uint32_t qaArmMs = 3000;
  uint32_t recoveryMs = 5000;
  uint32_t factoryResetMs = 10000;
  uint32_t wipeMs = 15000;
  uint32_t stuckMs = 45000;
  uint32_t ignoreAfterReleaseMs = 500;
  uint32_t confirmWindowMs = 10000;
  uint32_t confirmHoldMs = 3000;
  uint32_t releaseDebounceMs = 30;
};

struct Result {
  bool done = false;
  Outcome outcome = Outcome::None;
  Stage stage = Stage::Holding;
  uint32_t heldMs = 0;           // length of the power-on hold
  uint32_t confirmHeldMs = 0;    // progress of the confirm hold
};

class Machine {
public:
  explicit Machine(const Timings& timings = Timings{});

  // The button is pressed at nowMs (the caller checked).
  void start(uint32_t nowMs, bool pendingUpdate);
  Result step(bool pressed, uint32_t nowMs);
  const Result& last() const { return result_; }

private:
  enum class Phase : uint8_t {
    Holding = 0,
    IgnoreAfterRelease = 1,
    ConfirmWindow = 2,
    ConfirmHolding = 3,
    Done = 4,
  };

  Outcome classifyRelease_(uint32_t heldMs) const;
  Stage holdingStage_(uint32_t heldMs) const;
  Result finish_(Outcome outcome);

  Timings timings_;
  Result result_{};
  Phase phase_ = Phase::Done;
  bool pendingUpdate_ = false;
  uint32_t startedAtMs_ = 0;
  uint32_t releasedAtMs_ = 0;
  uint32_t confirmPressAtMs_ = 0;
  uint32_t releaseCandidateAtMs_ = 0;
  bool releaseCandidate_ = false;
  bool confirmArmed_ = false;
};

} // namespace BootHold
