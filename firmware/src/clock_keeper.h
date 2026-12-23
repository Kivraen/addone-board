#pragma once

#include <stdint.h>

// Which clock the board follows once it runs. The ESP32's own clock drifts by
// minutes a month; the clock chip by a minute or two a year; a time server is
// right. So the chip is set only from a time server (or by a person), and
// between those the board follows the chip. Pure, host-tested.
class ClockKeeper {
public:
  // How often the two clocks are compared, and how long after a time server
  // the ESP32's own clock is still the better one.
  static constexpr uint32_t kCompareMs = 5UL * 60UL * 1000UL;
  static constexpr uint32_t kServerTimeMs = 2UL * 60UL * 60UL * 1000UL;
  // The chip counts whole seconds. A gap over an hour is not drift: one of
  // the two is broken, and the running clock stays.
  static constexpr int64_t kSmallestGap = 2;
  static constexpr int64_t kLargestGap = 3600;

  enum class Step : uint8_t { None, SetChip, FollowChip };

  // A time server just set the running clock.
  void serverAnswered(uint32_t nowMs) {
    server_ = chipBehind_ = true;
    serverAtMs_ = nowMs;
  }
  // The chip was set (from here or by a person).
  void chipSet(uint32_t nowMs) {
    chipBehind_ = false;
    comparedAtMs_ = nowMs;
  }
  bool serverIsRecent() const { return server_; }
  // True when it is time to read the chip and call compare().
  bool due(uint32_t nowMs) {
    if (server_ && nowMs - serverAtMs_ >= kServerTimeMs) server_ = false;
    return chipBehind_ || nowMs - comparedAtMs_ >= kCompareMs;
  }
  // `chipLost`: the chip lost its power and holds no time.
  Step compare(uint32_t nowMs, int64_t running, bool chipLost, int64_t chip) {
    comparedAtMs_ = nowMs;
    if (chipBehind_ || chipLost) return Step::SetChip;
    const int64_t gap = chip > running ? chip - running : running - chip;
    return !server_ && gap >= kSmallestGap && gap <= kLargestGap ? Step::FollowChip : Step::None;
  }

private:
  bool server_ = false;
  bool chipBehind_ = false;
  uint32_t serverAtMs_ = 0;
  uint32_t comparedAtMs_ = 0;
};
