#pragma once

// The part of lwIP's time client that TimeService uses. The test decides when
// an answer comes and what it says (FakeBoard::answer).

#include "Arduino.h"

extern "C" void sntp_sync_time(struct timeval* tv);

inline void sntp_set_sync_interval(uint32_t ms) { FakeBoard::world().sntpEveryMs = ms; }
inline void esp_sntp_stop() { FakeBoard::world().sntpRuns = false; }
inline void esp_sntp_setservername(uint8_t index, const char* name) { FakeBoard::world().server[index] = name; }
inline void esp_sntp_init() {
  FakeBoard::World& w = FakeBoard::world();
  if (w.sntpRuns) return;
  w.sntpRuns = true;
  w.sntpNextMs = w.upMs + 3000;
  ++w.sntpStarts;
}

namespace FakeBoard {
// The time client's next turn, if it is due: the server says `utcMs`.
inline bool answer(int64_t utcMs) {
  World& w = world();
  if (!w.sntpRuns || w.upMs < w.sntpNextMs) return false;
  w.sntpNextMs = w.upMs + w.sntpEveryMs;
  timeval tv;
  tv.tv_sec = static_cast<time_t>(utcMs / 1000);
  tv.tv_usec = static_cast<int>(utcMs % 1000 * 1000);
  sntp_sync_time(&tv);
  return true;
}
}  // namespace FakeBoard
