#pragma once

#include <stdint.h>
#include <string.h>

#include <algorithm>

// When a board that belongs to an account calls the server. A board nobody is
// using stays quiet, and boards that lost the server come back spread out, not
// all at once. The numbers are part of the cloud contract
// (Docs/AddOne_Device_Cloud_Contract.md, pull_device_commands).
// Pure (no Arduino), tested by test/host/cloud_timing_host_tests.cpp.
namespace CloudPoll {

// For this long after a start, a press, a claim or a command, a board without
// the live connection asks for commands every kActivePollMs.
constexpr uint32_t kActiveForMs = 120000;
constexpr uint32_t kActivePollMs = 5000;
// After that it waits what the server's Retry-After says, within these limits.
constexpr uint32_t kIdlePollDefaultS = 50;
constexpr uint32_t kIdlePollMinS = 5;
constexpr uint32_t kIdlePollMaxS = 900;
constexpr uint32_t kIdleJitterMs = 5000;
constexpr uint32_t kLongestBackoffMs = 300000;

// 0 (no header, or not a number) is the default.
constexpr uint32_t idleWaitMs(uint32_t retryAfterS) {
  return (retryAfterS == 0               ? kIdlePollDefaultS
          : retryAfterS < kIdlePollMinS  ? kIdlePollMinS
          : retryAfterS > kIdlePollMaxS  ? kIdlePollMaxS
                                         : retryAfterS) *
         1000UL;
}

// A command that needs the day waits this long for the time (internet time comes
// some seconds after Wi-Fi). After that it runs and reports what is missing.
constexpr uint32_t kWaitForTimeMs = 60000;

inline bool waitsForTime(const char* kind, bool hasTime, uint32_t queuedForMs) {
  if (hasTime || queuedForMs >= kWaitForTimeMs) {
    return false;
  }
  for (const char* needsTime : {"set_day_state", "apply_history_draft", "apply_device_settings", "apply_board_recipe",
                                "request_runtime_snapshot", "reset_history", "apply_board_art"}) {
    if (strcmp(kind, needsTime) == 0) {
      return true;
    }
  }
  return false;
}

// One kind of call that is repeated: due() says when, and after each try
// waitFor() or failed() sets the next wait. `random` is any 32-bit random number.
class Timer {
public:
  explicit Timer(uint32_t firstBackoffMs) : firstBackoffMs_(firstBackoffMs) {}

  // `quickMs` shortens the normal wait, never the wait after a failure.
  bool due(uint32_t nowMs, uint32_t quickMs = UINT32_MAX) const {
    return !tried_ || nowMs - triedAtMs_ >= (failures_ > 0 ? waitMs_ : std::min(waitMs_, quickMs));
  }

  // The normal wait, with earlier failures forgotten.
  void waitFor(uint32_t nowMs, uint32_t waitMs, uint32_t jitterMs, uint32_t random) {
    failures_ = 0;
    set_(nowMs, waitMs + (jitterMs > 0 ? random % (jitterMs + 1) : 0));
  }

  // Doubles from the first wait up to five minutes, then takes a random point
  // in the upper half.
  void failed(uint32_t nowMs, uint32_t random) {
    uint32_t wait = firstBackoffMs_;
    for (uint8_t i = 0; i < failures_ && wait < kLongestBackoffMs; ++i) {
      wait *= 2;
    }
    wait = std::min(wait, kLongestBackoffMs);
    if (failures_ < UINT8_MAX) {
      ++failures_;
    }
    set_(nowMs, wait - random % (wait / 2 + 1));
  }

  // Due now, with earlier failures forgotten.
  void restart() {
    tried_ = false;
    failures_ = 0;
  }

private:
  void set_(uint32_t nowMs, uint32_t waitMs) {
    tried_ = true;
    triedAtMs_ = nowMs;
    waitMs_ = waitMs;
  }

  uint32_t firstBackoffMs_;
  uint32_t triedAtMs_ = 0;
  uint32_t waitMs_ = 0;
  uint8_t failures_ = 0;
  bool tried_ = false;
};

} // namespace CloudPoll
