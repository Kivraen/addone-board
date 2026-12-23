#pragma once

// `setup_local`: the USB command that sets a board up with no account and no
// server (Docs/AddOne_Device_AP_Provisioning_Contract.md, "Setup without an
// account"). The same command changes the habit or the time later. Pure C++
// (host-tested): no Arduino includes, no heap.

#include <stddef.h>
#include <stdint.h>

namespace LocalSetup {

constexpr size_t kNameMaxBytes = 63;      // DeviceSettingsState::name
constexpr size_t kTimezoneMaxBytes = 63;  // DeviceSettingsState::timezone

// No computer or phone has a date before this firmware was written
// (2026-12-01): an earlier one is a clock that lost its battery.
constexpr int64_t kEarliestUtc = 1796083200;

struct Request {
  int64_t utc;                           // seconds since 1970, the computer's clock
  char habitName[kNameMaxBytes + 1];
  char timezone[kTimezoneMaxBytes + 1];  // an IANA name; the board checks that it knows it
  char dayReset[6];                      // "HH:MM"
  bool weeklyGoal;                       // false: Simple
  uint8_t weeklyTarget;                  // 1..7 with a weekly goal, else 0
  bool confirmDate;                      // the date is right even if days are lost ("date_check")
};

// nullptr when `out` holds a complete request; otherwise the text to answer
// with, and `out` is empty. Never cuts a value short. Unknown members are
// ignored (`cmd`, `id` and `tx` pass).
const char* parse(const char* json, size_t length, Request& out);

// "HH:MM" of a parsed request, in minutes.
uint16_t minutesOfDay(const char* dayReset);

// The day the habit starts once this setup is saved. A new board starts today.
// So does one on which no day was ever marked: it is often set up first and
// built weeks later, and a weekly goal would count that time as missed weeks.
// A board with days keeps its start, unless its clock has not reached it yet.
inline int32_t startDay(int32_t savedStart, int32_t today, bool hasDays) {
  return hasDays && savedStart <= today ? savedStart : today;
}

struct Reply {
  const char* error = nullptr;  // "busy", "has_account", "timezone_unknown", "time_invalid", "date_check", "storage_failed"
  const char* message = "";
  bool keepsTime = false;       // a clock chip holds the time while the board has no power
  char today[11] = "";          // the board's habit day, "YYYY-MM-DD"
};

// What setup_info says about a board that runs without an account.
struct Current {
  const char* habitName = "";
  const char* timezone = "";
  const char* dayReset = "";  // "HH:MM:SS" as stored; the first five are sent
  bool weeklyGoal = false;
  uint8_t weeklyTarget = 0;
};

class Port {
public:
  virtual ~Port() {}
  virtual void setUpLocally(const Request& request, Reply& reply) = 0;
};

} // namespace LocalSetup
