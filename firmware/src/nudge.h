#pragma once

#include <stdint.h>

// A friend's nudge: today's light blinks over the days until the owner presses the button. The rules
// and the blinking are here, without Arduino, so the host tests can check them; firmware_art.cpp
// keeps it, ends it and reports it.
namespace Nudge {

constexpr uint8_t kMaxColors = 4;
// From one pulse to the next. Never three times a second: that can hurt people sensitive to flashes.
constexpr int kMinBeatMs = 500;
constexpr int kMaxBeatMs = 10000;
// The strongest channel of a color has at least this, or a dim board would show nothing.
constexpr int kDarkest = 128;
// A press sooner than this is meant for the day: nobody has seen the nudge yet.
constexpr uint32_t kSeenMs = 1500;
// A press so soon after a nudge ended by itself was still meant for it.
constexpr uint32_t kLateMs = 1000;
// "until" lies an hour after the board's day ends. One closer than that is from the day before.
constexpr int64_t kReserveS = 3600;

enum Phase : uint8_t { Off = 0, Blinks, Stopped };

// Stored as it is: a change needs a new kStateVersion in firmware_art.cpp.
struct State {
  uint8_t phase = Off;
  uint8_t count = 0;
  uint16_t beatMs = 0;
  uint8_t colors[kMaxColors][3] = {};
  int32_t day = 0;       // the board's day it is for
  char until[21] = "";   // "2026-12-29T08:00:00Z"
  char id[37] = "";
};

// Seconds since 1970, or -1. Only whole seconds in UTC, exactly as above.
int64_t parseUtc(const char* text);
// "rrggbb"
bool parseColor(const char* text, uint8_t* out);
bool validId(const char* text);

// Whether it is over by itself: another day, today done, or its end has come. The press that stopped
// it stays known until the next day.
bool isOver(const State& state, int32_t today, bool todayDone, int64_t nowUtc);

// Whether a command changes what the board has. The same nudge does not come back after the press that
// stopped it; while it blinks it can get other colors, another pace or end.
bool changes(const State& now, const State& wanted);

// Today's light: 40% of a beat it comes up, 60% it goes down, softly; each beat takes the next friend's
// color. The app draws the same on Home.
void draw(const State& state, uint32_t ms, uint8_t brightness, uint8_t* out);

// What the light does while nudges come and go: a pulse that runs, or was cut off by a press, has its
// full time before the next one starts, so changes never add flashes.
class Pulse {
public:
  void set(const State& state, uint32_t nowMs);
  // shows: false while the board still changes to it, so nobody can have seen it.
  void draw(uint32_t nowMs, uint8_t brightness, uint8_t* out, bool shows = true);
  // Drawn long enough to be seen. The time under a flash or a try-out doesn't count.
  bool seen() const { return shownMs_ >= kSeenMs; }
  // Ended by the app, the server or the day while it blinked, not by a press.
  bool justEnded(uint32_t nowMs) const { return !on_ && !pressed_ && seen() && nowMs - offAtMs_ < kLateMs; }

private:
  State look_{};
  State next_{};
  uint32_t sinceMs_ = 0;
  uint32_t nextAtMs_ = 0;
  uint32_t offAtMs_ = 0;
  uint32_t drawnAtMs_ = 0;
  uint32_t shownMs_ = 0;
  bool on_ = false;
  bool waits_ = false;
  bool pressed_ = false;
};

}  // namespace Nudge
