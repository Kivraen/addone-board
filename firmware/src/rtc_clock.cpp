#include "rtc_clock.h"

#include <Wire.h>
#include <string.h>

#include "config.h"
#include "day_log.h"

namespace {
constexpr uint8_t kAddress = 0x68;
// Registers 0x00 (seconds) to 0x0F (status), in one transfer, so that they
// belong together.
constexpr size_t kRegisters = 16;
constexpr uint8_t kStatus = 15;
constexpr uint8_t kStopped = 0x80;  // in the status: the clock stood still, its time is lost

bool isSaneUtc(time_t utc) {
  const time_t kMin = 1577836800;
  const time_t kMax = 2145916800;
  return utc >= kMin && utc <= kMax;
}

// The I2C bus has no checksum: only two readings in a row that are the same count.
bool readRegisters(uint8_t* out) {
  uint8_t before[kRegisters];
  bool haveBefore = false;
  for (uint8_t tries = 0; tries < 6; ++tries) {
    Wire.beginTransmission(kAddress);
    Wire.write(static_cast<uint8_t>(0));
    Wire.endTransmission(false);
    if (Wire.requestFrom(kAddress, kRegisters, true) != kRegisters) {
      haveBefore = false;
      continue;
    }
    Wire.readBytes(out, kRegisters);
    out[kStatus] &= kStopped;
    if (haveBefore && memcmp(before, out, kRegisters) == 0) {
      return true;
    }
    memcpy(before, out, kRegisters);
    haveBefore = true;
  }
  return false;
}

uint8_t toBcd(int value) { return static_cast<uint8_t>(value / 10 * 16 + value % 10); }

// 100 and more when these are not two digits.
int fromBcd(uint8_t value) { return (value & 15) > 9 ? 100 : (value >> 4) * 10 + (value & 15); }
} // namespace

bool RtcClock::begin() {
  Wire.begin(Config::kI2cSdaPin, Config::kI2cSclPin);
  Wire.setClock(Config::kI2cClockHz);

  uint8_t registers[kRegisters];
  present_ = readRegisters(registers);
  lostPower_ = present_ && registers[kStatus] != 0;
  return present_;
}

bool RtcClock::readUtc(time_t& outUtc) const {
  uint8_t registers[kRegisters];
  if (!present_ || !readRegisters(registers) || registers[kStatus] != 0) {
    return false;
  }

  const int second = fromBcd(registers[0]);
  const int minute = fromBcd(registers[1]);
  const int hour = fromBcd(registers[2]);
  const int day = fromBcd(registers[4]);
  const int month = fromBcd(registers[5] & 0x7f);  // the top bit is the century
  const int year = 2000 + fromBcd(registers[6]);
  if (second > 59 || minute > 59 || hour > 23 || !DayLog::isValidCivil(year, month, day)) {
    return false;
  }
  const time_t utc = static_cast<time_t>(DayLog::fromCivil(year, month, day)) * 86400 + hour * 3600 + minute * 60 + second;
  if (!isSaneUtc(utc)) {
    return false;
  }

  outUtc = utc;
  return true;
}

bool RtcClock::setUtc(time_t utc) {
  if (!isSaneUtc(utc)) {
    return false;
  }
  // The board has the time now, whatever the chip makes of it.
  lostPower_ = false;
  if (!present_) {
    return false;
  }

  const int32_t date = static_cast<int32_t>(utc / 86400);
  const int second = static_cast<int>(utc % 86400);
  int year = 0, month = 0, day = 0;
  DayLog::toCivil(date, year, month, day);
  const uint8_t message[1 + kRegisters] = {
      0,  // the first register
      toBcd(second % 60), toBcd(second / 60 % 60), toBcd(second / 3600),
      static_cast<uint8_t>(DayLog::weekdayMonday0(date) + 1), toBcd(day), toBcd(month), toBcd(year - 2000),
      0, 0, 0, 0, 0, 0, 0,  // no alarms
      0x1c, 0x08,           // control and status as the chip starts, "stopped" cleared
  };
  for (uint8_t tries = 0; tries < 3; ++tries) {
    Wire.beginTransmission(kAddress);
    Wire.write(message, sizeof(message));
    Wire.endTransmission();
    time_t kept = 0;
    if (readUtc(kept) && kept >= utc && kept <= utc + 2) {
      return true;
    }
  }
  return false;
}
