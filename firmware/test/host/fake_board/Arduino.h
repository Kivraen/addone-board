#pragma once

// Just enough of a board to run TimeService and RtcClock on a computer: the
// uptime, the running clock, a DS3231 on the I2C bus and a time server. The
// test moves the real time and breaks things.

// Before the macros below, which rename time() and settimeofday().
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <fstream>
#include <iostream>
#include <map>
#include <set>
#include <sstream>
#include <string>
#include <sys/time.h>
#include <vector>

#include "day_log.h"

#if defined(__GNUC__) && !defined(__clang__)
// gcc can't know that the year of a tm has four digits. The board's build does not ask.
#pragma GCC diagnostic ignored "-Wformat-truncation"
#endif

namespace FakeBoard {

struct Chip {
  bool present = true;
  bool lostPower = false;  // the oscillator stopped flag
  int64_t aheadS = 0;      // of the real time
  int good = 0;            // so many of the next transfers still work, then
  int refuse = 0;          // so many fail; -1: all
  int flipBit = -1;        // this bit of the next burst arrives wrong
  int writes = 0;
};

struct World {
  int64_t realMs = 0;   // the real time, UTC
  uint64_t upMs = 0;    // since power on
  int64_t clockMs = 0;  // the running clock
  double ppm = 0;       // how much faster than real it runs
  double ppmRest = 0;
  Chip chip;
  bool sntpRuns = false;
  uint64_t sntpNextMs = 0;
  uint32_t sntpEveryMs = 10800000;
  const char* server[3] = {};
  int sntpStarts = 0;
};
inline World& world() {
  static World value;
  return value;
}

inline void pass(int64_t ms) {
  World& w = world();
  w.realMs += ms;
  w.upMs += static_cast<uint64_t>(ms);
  w.ppmRest += static_cast<double>(ms) * w.ppm / 1e6;
  const int64_t whole = static_cast<int64_t>(w.ppmRest);
  w.ppmRest -= static_cast<double>(whole);
  w.clockMs += ms + whole;
}

inline void powerOn(uint32_t upMs) {
  World& w = world();
  w.upMs = upMs;
  w.clockMs = 0;
  w.sntpRuns = false;
}

inline time_t now(time_t*) { return static_cast<time_t>(world().clockMs / 1000); }
inline int setNow(const timeval* tv, const void*) {
  world().clockMs = static_cast<int64_t>(tv->tv_sec) * 1000 + tv->tv_usec / 1000;
  return 0;
}

struct Print {
  void println(const char*) {}
  int printf(const char*, ...) { return 0; }
};

}  // namespace FakeBoard

#define time(out) FakeBoard::now(out)
#define settimeofday(tv, zone) FakeBoard::setNow(tv, zone)

inline unsigned long millis() { return static_cast<uint32_t>(FakeBoard::world().upMs); }
inline void delay(uint32_t ms) { FakeBoard::pass(ms); }
inline FakeBoard::Print Serial;

class String {
public:
  String() {}
  String(const char* text) : text_(text ? text : "") {}
  const char* c_str() const { return text_.c_str(); }
  bool isEmpty() const { return text_.empty(); }

private:
  std::string text_;
};
