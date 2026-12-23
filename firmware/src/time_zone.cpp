#include "time_zone.h"

#include <string.h>

#include "day_log.h"
#include "time_zone_table.h"

namespace TimeZone {
namespace {

constexpr int32_t kDaySeconds = 86400;

bool isDigit(char ch) { return ch >= '0' && ch <= '9'; }
bool isLetter(char ch) { return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z'); }

bool readNumber(const char*& at, int32_t max, int32_t& out) {
  if (!isDigit(*at)) return false;
  int32_t value = 0;
  while (isDigit(*at)) {
    value = value * 10 + (*at++ - '0');
    if (value > max) return false;
  }
  out = value;
  return true;
}

// [+-]hh[:mm[:ss]], hours up to 167.
bool readTime(const char*& at, int32_t& out) {
  int32_t sign = 1;
  if (*at == '+' || *at == '-') sign = *at++ == '-' ? -1 : 1;
  int32_t total = 0;
  if (!readNumber(at, 167, total)) return false;
  total *= 3600;
  for (int32_t unit = 60; *at == ':' && unit > 0; unit /= 60) {
    int32_t part = 0;
    ++at;
    if (!readNumber(at, 59, part)) return false;
    total += part * unit;
  }
  out = sign * total;
  return true;
}

// The abbreviation: letters, or anything between < and >. Not kept.
bool skipName(const char*& at) {
  if (*at == '<') {
    const char* end = strchr(at, '>');
    if (!end) return false;
    at = end + 1;
    return true;
  }
  const char* begin = at;
  while (isLetter(*at)) ++at;
  return at - begin >= 3;
}

bool readChange(const char*& at, Change& out) {
  int32_t month = 0, week = 0, weekday = 0;
  if (*at++ != ',' || *at++ != 'M') return false;
  if (!readNumber(at, 12, month) || month < 1 || *at++ != '.') return false;
  if (!readNumber(at, 5, week) || week < 1 || *at++ != '.') return false;
  if (!readNumber(at, 6, weekday)) return false;
  out.month = static_cast<uint8_t>(month);
  out.week = static_cast<uint8_t>(week);
  out.weekday = static_cast<uint8_t>(weekday);
  out.atSeconds = 2 * 3600;
  return *at != '/' || readTime(++at, out.atSeconds);
}

// The change's moment as local seconds since 1970, by the clock before it.
int64_t changeAt(const Change& change, int year) {
  const int32_t first = DayLog::fromCivil(year, change.month, 1);
  const int32_t next = change.month == 12 ? DayLog::fromCivil(year + 1, 1, 1) : DayLog::fromCivil(year, change.month + 1, 1);
  const int32_t firstWeekday = (DayLog::weekdayMonday0(first) + 1) % 7;
  int32_t day = first + (change.weekday - firstWeekday + 7) % 7 + 7 * (change.week - 1);
  if (day >= next) day -= 7;
  return static_cast<int64_t>(day) * kDaySeconds + change.atSeconds;
}

Moment momentOf(int64_t localSeconds) {
  int64_t day = localSeconds / kDaySeconds;
  int64_t second = localSeconds % kDaySeconds;
  if (second < 0) {
    second += kDaySeconds;
    --day;
  }
  Moment moment;
  moment.day = static_cast<int32_t>(day);
  moment.second = static_cast<int32_t>(second);
  return moment;
}

bool findFixedOffset(const char* name, Rule& out) {
  const size_t length = strlen(name);
  if (length != 9 || strncmp(name, "UTC", 3) != 0 || (name[3] != '+' && name[3] != '-') || name[6] != ':' ||
      !isDigit(name[4]) || !isDigit(name[5]) || !isDigit(name[7]) || !isDigit(name[8])) {
    return false;
  }
  const int32_t minutesPart = (name[7] - '0') * 10 + (name[8] - '0');
  const int32_t minutes = ((name[4] - '0') * 10 + (name[5] - '0')) * 60 + minutesPart;
  const int32_t offset = name[3] == '-' ? -minutes : minutes;
  if (minutesPart > 45 || minutesPart % 15 != 0 || offset < -12 * 60 || offset > 14 * 60) return false;
  out = Rule();
  out.offsetSeconds = offset * 60;
  return true;
}

} // namespace

bool parseRule(const char* posix, Rule& out) {
  Rule rule = Rule();
  const char* at = posix;
  int32_t west = 0;
  if (!at || !skipName(at) || !readTime(at, west)) return false;
  rule.offsetSeconds = -west;
  if (*at != '\0') {
    if (!skipName(at)) return false;
    rule.hasSummer = true;
    rule.summerOffsetSeconds = rule.offsetSeconds + 3600;
    if (*at != ',') {
      if (!readTime(at, west)) return false;
      rule.summerOffsetSeconds = -west;
    }
    if (!readChange(at, rule.summerStart) || !readChange(at, rule.summerEnd) || *at != '\0') return false;
  }
  out = rule;
  return true;
}

bool find(const char* name, Rule& out) {
  if (!name || name[0] == '\0') return false;
  for (const char* entry = TimeZoneTable::kNames; entry[0] != '\0'; entry += strlen(entry) + 1) {
    if (strcmp(entry + 1, name) == 0) {
      return parseRule(TimeZoneTable::kRules[static_cast<uint8_t>(entry[0]) - 1], out);
    }
  }
  return findFixedOffset(name, out);
}

const char* tableVersion() {
  return TimeZoneTable::kVersion;
}

int32_t offsetAt(const Rule& rule, int64_t utc) {
  if (!rule.hasSummer) return rule.offsetSeconds;
  // The year by standard time. No zone changes its clock around New Year.
  int year = 0, month = 0, day = 0;
  DayLog::toCivil(momentOf(utc + rule.offsetSeconds).day, year, month, day);
  const int64_t start = changeAt(rule.summerStart, year) - rule.offsetSeconds;
  const int64_t end = changeAt(rule.summerEnd, year) - rule.summerOffsetSeconds;
  const bool summer = start < end ? (utc >= start && utc < end) : (utc >= start || utc < end);
  return summer ? rule.summerOffsetSeconds : rule.offsetSeconds;
}

Moment localAt(const Rule& rule, int64_t utc) {
  return momentOf(utc + offsetAt(rule, utc));
}

Moment habitDayAt(const Rule& rule, int64_t utc, uint16_t resetMinutes) {
  return momentOf(utc + offsetAt(rule, utc) - static_cast<int64_t>(resetMinutes) * 60);
}

} // namespace TimeZone
