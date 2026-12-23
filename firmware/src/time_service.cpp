#include "time_service.h"

#include <esp_sntp.h>
#include <sys/time.h>
#include <time.h>

#include "config.h"

namespace {
// The C library runs in UTC; the local clock is worked out by time_zone.h.
constexpr const char* kSystemTimezone = "UTC0";

// Set on the network task, read by update().
volatile bool serverAnswered = false;
void onServerTime(timeval*) { serverAnswered = true; }

tm toTm(const TimeZone::Moment& moment) {
  const time_t seconds = static_cast<time_t>(moment.day) * 86400 + moment.second;
  tm result{};
  gmtime_r(&seconds, &result);
  return result;
}
} // namespace

void TimeService::applySettings(const DeviceSettingsState& settings) {
  applyTimezone_(settings.timezone);
  dayResetMinutes_ = settings.dayResetMinutes();
}

void TimeService::begin() {
  setenv("TZ", kSystemTimezone, 1);
  tzset();
  applyTimezone_(Config::kDefaultTimezoneIana);
  rtc_.begin();
  loadRtcToSystem_();
}

String TimeService::currentLocalDate() const {
  tm now{};
  if (!nowLocal(now)) {
    return String();
  }

  char buffer[11];
  snprintf(buffer,
           sizeof(buffer),
           "%04d-%02d-%02d",
           now.tm_year + 1900,
           now.tm_mon + 1,
           now.tm_mday);
  return String(buffer);
}

String TimeService::currentLogicalDate() const {
  tm now{};
  if (!nowLogical(now)) {
    return String();
  }

  char buffer[11];
  snprintf(buffer,
           sizeof(buffer),
           "%04d-%02d-%02d",
           now.tm_year + 1900,
           now.tm_mon + 1,
           now.tm_mday);
  return String(buffer);
}

String TimeService::currentUtcIsoTimestamp() const {
  if (!hasValidTime()) {
    return String();
  }

  const time_t utc = time(nullptr);
  tm utcTm{};
  gmtime_r(&utc, &utcTm);

  char buffer[21];
  snprintf(buffer,
           sizeof(buffer),
           "%04d-%02d-%02dT%02d:%02d:%02dZ",
           utcTm.tm_year + 1900,
           utcTm.tm_mon + 1,
           utcTm.tm_mday,
           utcTm.tm_hour,
           utcTm.tm_min,
           utcTm.tm_sec);
  return String(buffer);
}

time_t TimeService::currentUtc() const {
  return time(nullptr);
}

bool TimeService::hasAuthoritativeTime() const {
  return hasValidTime() && !rtc_.lostPower();
}

bool TimeService::hasValidTime() const {
  return saneUtc_(time(nullptr));
}

bool TimeService::loadRtcToSystem_() {
  if (rtcLoaded_) {
    return true;
  }

  if (rtc_.lostPower()) {
    return false;
  }

  time_t rtcUtc = 0;
  if (!rtc_.readUtc(rtcUtc)) {
    return false;
  }

  timeval tv{.tv_sec = rtcUtc, .tv_usec = 0};
  settimeofday(&tv, nullptr);
  rtcLoaded_ = true;
  return true;
}

bool TimeService::nowLocal(tm& outLocalTime) const {
  if (!hasValidTime()) {
    return false;
  }
  outLocalTime = toTm(TimeZone::localAt(zone_, time(nullptr)));
  return true;
}

bool TimeService::readRtcUtc(time_t& outUtc) const {
  return rtc_.readUtc(outUtc);
}

bool TimeService::nowLogical(tm& outLocalTime) const {
  if (!hasValidTime()) {
    return false;
  }
  outLocalTime = toTm(TimeZone::habitDayAt(zone_, time(nullptr), dayResetMinutes_));
  return true;
}

void TimeService::applyTimezone_(const char* timezoneValue) {
  if (TimeZone::find(timezoneValue, zone_)) {
    return;
  }
  // Settings are checked before they are stored; this is a value an older
  // firmware kept.
  Serial.printf("Unknown time zone %s; using %s.\n", timezoneValue ? timezoneValue : "", Config::kDefaultTimezoneIana);
  TimeZone::find(Config::kDefaultTimezoneIana, zone_);
}

bool TimeService::saneUtc_(time_t utc) {
  return utc >= 1577836800 && utc <= 2145916800;
}

void TimeService::startNtpSync_() {
  sntp_set_time_sync_notification_cb(onServerTime);
  configTzTime(kSystemTimezone,
               Config::kNtpServer,
               Config::kNtpServer2,
               Config::kNtpServer3);
  ntpStarted_ = true;
  lastNtpKickAtMs_ = millis();
}

void TimeService::keepClocks_() {
  if (serverAnswered) {
    serverAnswered = false;
    keeper_.serverAnswered(millis());
  }
  if (!rtc_.isPresent() || !hasValidTime() || !(rtc_.lostPower() || keeper_.due(millis()))) {
    return;
  }
  time_t chip = 0;
  const bool chipLost = rtc_.lostPower() || !rtc_.readUtc(chip);
  const time_t running = time(nullptr);
  switch (keeper_.compare(millis(), running, chipLost, chip)) {
    case ClockKeeper::Step::SetChip:
      if (rtc_.setUtc(running)) keeper_.chipSet(millis());
      break;
    case ClockKeeper::Step::FollowChip:
      setSystemUtc_(chip);
      break;
    case ClockKeeper::Step::None:
      break;
  }
}

bool TimeService::setRtcUtc(time_t utc) {
  if (!rtc_.setUtc(utc)) {
    return false;
  }
  setSystemUtc_(utc);
  rtcLoaded_ = true;
  keeper_.chipSet(millis());
  return true;
}

bool TimeService::setUtc(time_t utc) {
  if (!saneUtc_(utc)) {
    return false;
  }
  if (!setRtcUtc(utc)) {
    // No clock chip: the time holds until the board loses power.
    setSystemUtc_(utc);
  }
  return true;
}

void TimeService::setSystemUtc_(time_t utc) {
  timeval tv{.tv_sec = utc, .tv_usec = 0};
  settimeofday(&tv, nullptr);
}

void TimeService::update(bool wifiConnected) {
  if (!rtcLoaded_) {
    loadRtcToSystem_();
  }

  if (wifiConnected) {
    if (!ntpStarted_ || millis() - lastNtpKickAtMs_ >= Config::kNtpResyncMs) {
      startNtpSync_();
    }
  }

  keepClocks_();
}
