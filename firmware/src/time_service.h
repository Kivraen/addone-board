#pragma once

#include <Arduino.h>

#include "clock_keeper.h"
#include "device_settings.h"
#include "rtc_clock.h"
#include "time_zone.h"

class TimeService {
public:
  void applySettings(const DeviceSettingsState& settings);
  void begin();
  String currentLocalDate() const;
  String currentLogicalDate() const;
  String currentUtcIsoTimestamp() const;
  time_t currentUtc() const;
  bool hasAuthoritativeTime() const;
  bool hasValidTime() const;
  // A time server answered in the last hours: no other clock is better.
  bool fromServer() const { return keeper_.serverIsRecent(); }
  uint32_t serverAnsweredAtMs() const { return serverAnsweredAtMs_; }
  bool isRtcPresent() const { return rtc_.isPresent(); }
  bool nowLogical(tm& outLocalTime) const;
  bool nowLocal(tm& outLocalTime) const;
  bool readRtcUtc(time_t& outUtc) const;
  bool rtcLostPower() const { return rtc_.lostPower(); }
  bool setRtcUtc(time_t utc);
  // The time given over USB: the system clock, and the clock chip if there is one.
  bool setUtc(time_t utc);
  void update(bool wifiConnected);

private:
  void applyTimezone_(const char* timezoneValue);
  bool loadRtcToSystem_();
  static bool saneUtc_(time_t utc);
  void setSystemUtc_(time_t utc);
  void keepClocks_();
  void takeServerTime_();
  void startNtpSync_();

  TimeZone::Rule zone_{};
  uint16_t dayResetMinutes_ = 0;
  bool ntpStarted_ = false;
  uint32_t serverAnsweredAtMs_ = 0;
  bool askAgain_ = false;  // the last answer of a time server was not believed
  uint8_t serverTurn_ = 0;
  uint32_t chipTriedAtMs_ = 0;
  bool rtcLoaded_ = false;  // the running clock was set: the chip's time is not needed any more
  unsigned long lastNtpKickAtMs_ = 0;  // or the last answer
  ClockKeeper keeper_{};
  RtcClock rtc_{};
};
