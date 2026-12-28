#pragma once

#include <stdint.h>

// millis() starts over at 0 every 49.7 days, so a moment of it is never compared
// with < or >: only how long ago something was, or stillWaits() for a moment
// ahead. Pure, host-tested.
namespace Uptime {

// True during the `lastsMs` before `untilMs`.
inline bool stillWaits(uint32_t nowMs, uint32_t untilMs, uint32_t lastsMs) {
  return untilMs - nowMs - 1 < lastsMs;
}

} // namespace Uptime
