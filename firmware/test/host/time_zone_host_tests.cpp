// Host tests for time_zone.h: the shared examples, the rule reader, and every
// zone in the table against this computer's C library.

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <fstream>
#include <sstream>
#include <string>

#include "clock_keeper.h"
#include "day_log.h"
#include "mini_json.h"
#include "time_zone.h"
#include "time_zone_table.h"

namespace {
int checks = 0;
int failures = 0;
void check(bool ok, const std::string& what) {
  ++checks;
  if (!ok) {
    ++failures;
    std::printf("FAIL %s\n", what.c_str());
  }
}

int64_t utcOf(const std::string& text) {
  int year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0;
  if (std::sscanf(text.c_str(), "%d-%d-%dT%d:%d:%dZ", &year, &month, &day, &hour, &minute, &second) != 6) std::abort();
  return static_cast<int64_t>(DayLog::fromCivil(year, month, day)) * 86400 + hour * 3600 + minute * 60 + second;
}

// A year of a running clock that is `ppm` wrong, with a chip that is right.
int64_t errorAfterAYear(double ppm, bool chipLost) {
  ClockKeeper keeper;
  double running = 1800000000.0;
  int64_t real = 1800000000;
  for (uint32_t minute = 0; minute < 365u * 1440u; ++minute) {
    real += 60;
    running += 60.0 * (1.0 + ppm / 1e6);
    const uint32_t ms = minute * 60000u;  // wraps, as millis() does
    if (!keeper.due(ms)) continue;
    if (keeper.compare(ms, static_cast<int64_t>(running), chipLost, real) == ClockKeeper::Step::FollowChip) {
      running = static_cast<double>(real);
    }
  }
  const int64_t error = static_cast<int64_t>(running) - real;
  return error < 0 ? -error : error;
}

void clockChip() {
  using Step = ClockKeeper::Step;
  check(errorAfterAYear(20, false) <= 2, "with no internet the board follows its clock chip");
  check(errorAfterAYear(-20, false) <= 2, "also when its own clock is slow");
  check(errorAfterAYear(20, true) > 600, "a chip with no time is not followed");
  ClockKeeper keeper;
  const uint32_t t = ClockKeeper::kCompareMs;
  check(!keeper.due(1000) && keeper.due(t), "compared every five minutes");
  check(keeper.compare(t, 1000, false, 1001) == Step::None, "one second is rounding");
  check(keeper.compare(t, 100000, false, 1000) == Step::None, "a chip far off is not followed");
  check(keeper.compare(t, 1000, true, 0) == Step::SetChip, "a chip that lost its time is set");
  keeper.serverAnswered(2 * t);
  check(keeper.due(2 * t), "a time server's answer goes to the chip at once");
  check(keeper.compare(2 * t, 5000, false, 1000) == Step::SetChip, "whatever the chip says");
  check(keeper.due(2 * t + 1), "and again until it is written");
  keeper.chipSet(2 * t + 1);
  check(!keeper.due(2 * t + 2), "then not until the next comparison");
  check(keeper.compare(3 * t, 1000, false, 1010) == Step::None, "a recent server time beats the chip");
  const uint32_t later = 2 * t + ClockKeeper::kServerTimeMs;
  check(keeper.due(later) && keeper.compare(later, 1000, false, 1010) == Step::FollowChip, "an old one does not");
}

void refusingChip() {
  using Step = ClockKeeper::Step;
  ClockKeeper keeper;
  const uint32_t t = ClockKeeper::kCompareMs;
  keeper.serverAnswered(0);
  check(keeper.due(1) && keeper.compare(1, 1000, false, 5) == Step::SetChip, "the chip gets the server's time");
  keeper.chipRefused();
  check(!keeper.due(2), "a chip that did not take it is left alone");
  check(keeper.due(1 + t), "until the next comparison");
  const uint32_t later = 3 * ClockKeeper::kServerTimeMs;
  check(keeper.due(later) && keeper.compare(later, 1000, false, 1100) == Step::SetChip, "and it is never followed");
  keeper.serverAnswered(later + 1);
  check(keeper.due(later + 1), "a new answer goes to it at once");
}

std::string dateOf(int32_t day) {
  char text[11];
  DayLog::formatDate(day, text);
  return text;
}

void sharedExamples(const std::string& path) {
  std::ifstream file(path);
  std::stringstream text;
  text << file.rdbuf();
  const MiniJson::Value examples = MiniJson::Parser(text.str()).parse();
  check(examples.items.size() > 20, "the shared examples are read");
  for (const MiniJson::Value& example : examples.items) {
    const std::string& zone = example["zone"].str();
    const std::string label = zone + " " + example["utc"].str();
    TimeZone::Rule rule;
    check(TimeZone::find(zone.c_str(), rule), label + ": the zone is known");
    int hour = 0, minute = 0;
    std::sscanf(example["reset"].str().c_str(), "%d:%d", &hour, &minute);
    const int64_t utc = utcOf(example["utc"].str());
    const TimeZone::Moment local = TimeZone::localAt(rule, utc);
    char clock[32];
    std::snprintf(clock, sizeof(clock), " %02d:%02d", local.second / 3600, local.second / 60 % 60);
    check(dateOf(local.day) + clock == example["local"].str(), label + ": local time is " + dateOf(local.day) + clock);
    const int32_t day = TimeZone::habitDayAt(rule, utc, static_cast<uint16_t>(hour * 60 + minute)).day;
    check(dateOf(day) == example["day"].str(), label + ": habit day is " + dateOf(day));
  }
}

// The C library reads each POSIX rule from TZ; the zone files of this
// computer are not used, so an older one cannot fail the test.
void everyZoneAgainstTheCLibrary() {
  int zones = 0;
  for (const char* entry = TimeZoneTable::kNames; *entry; entry += std::strlen(entry) + 1) {
    TimeZone::Rule rule;
    check(TimeZone::find(entry + 1, rule), std::string(entry + 1) + " is found");
    ++zones;
  }
  check(zones > 450, "the table holds the world's zones");
  for (const char* posix : TimeZoneTable::kRules) {
    TimeZone::Rule rule;
    check(TimeZone::parseRule(posix, rule), std::string(posix) + " is read");
    setenv("TZ", posix, 1);
    tzset();
    int wrong = 0;
    for (int64_t utc = utcOf("2026-01-01T00:00:00Z"); utc < utcOf("2037-12-31T00:00:00Z"); utc += 3600) {
      const time_t moment = static_cast<time_t>(utc);
      tm local;
      localtime_r(&moment, &local);
      wrong += local.tm_gmtoff != TimeZone::offsetAt(rule, utc);
    }
    check(wrong == 0, std::string(posix) + ": " + std::to_string(wrong) + " hours differ from the C library");
  }
}

void refusals() {
  TimeZone::Rule rule = TimeZone::Rule();
  rule.offsetSeconds = 77;
  for (const char* name : {"", "Mars/Olympus", "europe/kyiv", "Europe", "UTC+14:15", "UTC-12:15", "UTC+05:50", "UTC+5:45", "UTC+05:45 "}) {
    check(!TimeZone::find(name, rule), std::string("'") + name + "' is unknown");
  }
  check(!TimeZone::find(nullptr, rule), "no name is unknown");
  for (const char* posix : {"", "EST", "EST5EDT", "EST5EDT,M3.2.0", "EST5EDT,M13.2.0,M11.1.0", "EST5EDT,M3.2.0,M11.1.0x", "<+03-3", "EST5EDT,J60,J300"}) {
    check(!TimeZone::parseRule(posix, rule), std::string("rule '") + posix + "' is refused");
  }
  check(rule.offsetSeconds == 77, "a refusal changes nothing");
}
}  // namespace

int main(int argc, char** argv) {
  clockChip();
  refusingChip();
  if (argc < 2) {
    std::printf("usage: %s <tests/fixtures>\n", argv[0]);
    return 2;
  }
  sharedExamples(std::string(argv[1]) + "/local-days.json");
  everyZoneAgainstTheCLibrary();
  refusals();
  std::printf("time zone host tests: %d checks, %d failures\n", checks, failures);
  return failures == 0 ? 0 : 1;
}
