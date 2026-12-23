#pragma once

// Dated day log (board recipes, Docs/plans/board-recipes-design.md "Contract
// (v1)"): 256 days in 32 bytes plus the newest day held. Pure: no Arduino, no
// mktime. Days are counted from 1970-01-01 in the proleptic Gregorian
// calendar, so time zones never enter the maths.

#include <stddef.h>
#include <stdint.h>

namespace DayLog {

constexpr uint16_t kDays = 256;
constexpr uint16_t kBytes = kDays / 8;
// What the board reports and accepts (`day_log.n`).
constexpr uint16_t kWindowDays = 168;
constexpr int32_t kNoDate = -2147483647 - 1;

int32_t floorDiv(int32_t value, int32_t divisor);
bool isValidCivil(int year, int month, int day);
// Days since 1970-01-01. The date must be valid (isValidCivil).
int32_t fromCivil(int year, int month, int day);
void toCivil(int32_t days, int& year, int& month, int& day);
// Strict "YYYY-MM-DD" (years 2000..2199).
bool parseDate(const char* text, int32_t& outDay);
// Writes "YYYY-MM-DD" and a terminating zero (11 bytes).
void formatDate(int32_t day, char* out);
// 0 = Monday ... 6 = Sunday.
uint8_t weekdayMonday0(int32_t day);
int32_t mondayOf(int32_t day);

struct Log {
  // Bit i (byte i / 8, mask 1 << (i % 8)) is day `end - i`.
  uint8_t bits[kBytes];
  int32_t end;
};

void clear(Log& log, int32_t end);
// Moves the newest day forward to `today`. Days coming into range start
// cleared; a `today` at or before `end` (the zone moved back) changes nothing.
void advance(Log& log, int32_t today);
// A clock correction: the newest day moves back to `today`; days after it
// are dropped, older ones keep their dates. Nothing happens when `today`
// is at or after `end`.
void rewind(Log& log, int32_t today);
bool isEmpty(const Log& log);
bool contains(const Log& log, int32_t day);
bool get(const Log& log, int32_t day);
// False (and nothing changes) when the day is outside the log.
bool set(Log& log, int32_t day, bool done);

// The contract window: bit i is day `end - i` for i < n, lowercase hex,
// two characters per byte. outSize must hold 2 * ceil(n / 8) + 1 bytes.
bool encodeWindow(const Log& log, int32_t end, uint16_t n, char* outHex, size_t outSize);
// Reads a contract window into a fresh log ending at `end`. n is 1..256 and
// the hex must be exactly 2 * ceil(n / 8) lowercase characters; bits at or
// beyond n must be clear.
bool decodeWindow(const char* hex, int32_t end, uint16_t n, Log& out);

} // namespace DayLog
