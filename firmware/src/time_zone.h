#pragma once

// Time zones and the day rule. Pure C++ (host-tested): no Arduino, no libc TZ.
//
// The C library's own reader is not used: the board's version misreads rules
// whose change time is negative or past 24 h (Greenland, Gaza).
//
// The day rule, shared with the app and the database: a moment belongs to its
// local date, or to the date before while the local clock is still before the
// reset time. It is wall-clock arithmetic, so a clock change never moves it.
// tests/fixtures/local-days.json holds the shared examples.

#include <stddef.h>
#include <stdint.h>

namespace TimeZone {

// When a clock change happens: "Mm.w.d/time" of a POSIX rule.
struct Change {
  uint8_t month;    // 1..12
  uint8_t week;     // 1..5, 5 = the last one
  uint8_t weekday;  // 0 = Sunday
  int32_t atSeconds;  // local time of day; may be negative or past 24 h
};

struct Rule {
  int32_t offsetSeconds;  // local minus UTC
  bool hasSummer;
  int32_t summerOffsetSeconds;
  Change summerStart;
  Change summerEnd;
};

// "CET-1CEST,M3.5.0,M10.5.0/3", "<+0545>-5:45". False: not such a rule.
bool parseRule(const char* posix, Rule& out);

// A name the board knows (time_zone_table.h) or "UTC+05:45" (-12:00..+14:00
// in quarter hours). False: unknown, `out` untouched.
bool find(const char* name, Rule& out);

// The tzdata release the names come from ("2026f").
const char* tableVersion();

int32_t offsetAt(const Rule& rule, int64_t utc);

struct Moment {
  int32_t day;     // days since 1970-01-01, see day_log.h
  int32_t second;  // of that day, 0..86399
};
Moment localAt(const Rule& rule, int64_t utc);
// The wall clock moved back by the reset time: `day` is the habit day.
Moment habitDayAt(const Rule& rule, int64_t utc, uint16_t resetMinutes);

} // namespace TimeZone
