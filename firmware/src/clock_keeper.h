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

  // A time server says it is `server`; `running` is the running clock, 0
  // without one. True: set it. An answer over an hour off could move the days,
  // so it counts only when a second one says the same.
  bool believes(uint32_t nowMs, int64_t server, int64_t running) {
    const bool agrees = running == 0 || near_(server, running) ||
                        (doubted_ != 0 && near_(server, doubted_ + (nowMs - doubtedAtMs_) / 1000));
    doubted_ = agrees ? 0 : server;
    doubtedAtMs_ = nowMs;
    return agrees;
  }
  // A time server just set the running clock.
  void serverAnswered(uint32_t nowMs) {
    server_ = chipBehind_ = true;
    chipRefused_ = false;
    serverAtMs_ = nowMs;
  }
  // The chip was set (from here or by a person).
  void chipSet(uint32_t nowMs) {
    chipBehind_ = chipRefused_ = false;
    comparedAtMs_ = nowMs;
  }
  // The chip did not take the time: tried again at the next comparison.
  void chipRefused() { chipBehind_ = chipRefused_ = true; }
  bool serverIsRecent() const { return server_; }
  // True when it is time to read the chip and call compare().
  bool due(uint32_t nowMs) {
    if (server_ && nowMs - serverAtMs_ >= kServerTimeMs) server_ = false;
    return (chipBehind_ && !chipRefused_) || nowMs - comparedAtMs_ >= kCompareMs;
  }
  // `chipLost`: the chip lost its power and holds no time.
  Step compare(uint32_t nowMs, int64_t running, bool chipLost, int64_t chip) {
    comparedAtMs_ = nowMs;
    if (chipBehind_ || chipLost) return Step::SetChip;
    const int64_t gap = chip > running ? chip - running : running - chip;
    return !server_ && gap >= kSmallestGap && gap <= kLargestGap ? Step::FollowChip : Step::None;
  }

private:
  static bool near_(int64_t a, int64_t b) { return (a > b ? a - b : b - a) <= kLargestGap; }

  bool server_ = false;
  bool chipBehind_ = false;
  bool chipRefused_ = false;
  uint32_t serverAtMs_ = 0;
  uint32_t comparedAtMs_ = 0;
  int64_t doubted_ = 0;  // the last answer, when it was not believed
  uint32_t doubtedAtMs_ = 0;
};
