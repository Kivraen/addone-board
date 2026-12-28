#include "time_service.h"

#include <esp_sntp.h>
#include <sys/time.h>
#include <time.h>

#include "config.h"

namespace {
// The C library runs in UTC; the local clock is worked out by time_zone.h.
constexpr const char* kSystemTimezone = "UTC0";

// A board without a chip, or one whose chip fails, is not asked at every turn.
constexpr uint32_t kChipRetryMs = 1000;
// Another server is asked this long after an answer that was not believed.
constexpr uint32_t kAskAgainMs = 15000;

// A time server's answer: written on the network task, read by update().
volatile time_t serverUtc = 0;
volatile uint32_t serverUtcAtMs = 0;
volatile bool serverAnswered = false;

tm toTm(const TimeZone::Moment& moment) {
  const time_t seconds = static_cast<time_t>(moment.day) * 86400 + moment.second;
  tm result{};
  gmtime_r(&seconds, &result);
  return result;
}
} // namespace

// The ESP-IDF's own version (declared weak) sets the clock at once. Here
// update() looks at the answer first.
extern "C" void sntp_sync_time(struct timeval* tv) {
  serverUtc = tv->tv_sec;
  serverUtcAtMs = millis() - tv->tv_usec / 1000;
  serverAnswered = true;
}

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

  // A board that still has no time looks for a chip that did not answer at the start.
  if ((!rtc_.isPresent() && !rtc_.begin()) || rtc_.lostPower()) {
    return false;
  }

  time_t rtcUtc = 0;
  if (!rtc_.readUtc(rtcUtc)) {
    return false;
  }

  setSystemUtc_(rtcUtc);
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
  // The time client then asks by itself every kNtpResyncMs. Only the esp_
  // functions may be called from here: they pass the call on to lwIP's task.
  static const char* const kServers[] = {Config::kNtpServer, Config::kNtpServer2, Config::kNtpServer3};
  esp_sntp_stop();
  for (uint8_t index = 0; index < 3; ++index) {
    // Each start begins with another server, so a second answer comes from elsewhere.
    esp_sntp_setservername(index, kServers[(index + serverTurn_) % 3]);
  }
  serverTurn_ = (serverTurn_ + 1) % 3;
  sntp_set_sync_interval(Config::kNtpResyncMs);
  esp_sntp_init();
  ntpStarted_ = true;
  askAgain_ = false;
  lastNtpKickAtMs_ = millis();
}

void TimeService::takeServerTime_() {
  if (!serverAnswered) {
    return;
  }
  serverAnswered = false;
  const uint32_t nowMs = millis();
  serverAnsweredAtMs_ = nowMs;
  const time_t utc = serverUtc + (nowMs - serverUtcAtMs) / 1000;
  askAgain_ = !saneUtc_(utc) || !keeper_.believes(nowMs, utc, hasValidTime() ? time(nullptr) : 0);
  if (!askAgain_) {
    setSystemUtc_(utc);
    keeper_.serverAnswered(nowMs);
  }
  lastNtpKickAtMs_ = nowMs;
}

void TimeService::keepClocks_() {
  if (!rtc_.isPresent() || !hasValidTime() || !(rtc_.lostPower() || keeper_.due(millis()))) {
    return;
  }
  time_t chip = 0;
  const bool chipLost = rtc_.lostPower() || !rtc_.readUtc(chip);
  const time_t running = time(nullptr);
  switch (keeper_.compare(millis(), running, chipLost, chip)) {
    case ClockKeeper::Step::SetChip:
      if (rtc_.setUtc(running)) {
        keeper_.chipSet(millis());
      } else {
        keeper_.chipRefused();
      }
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
    keeper_.chipRefused();
    return false;
  }
  setSystemUtc_(utc);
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
  rtcLoaded_ = true;
}

void TimeService::update(bool wifiConnected) {
  if (!rtcLoaded_ && millis() - chipTriedAtMs_ >= kChipRetryMs) {
    loadRtcToSystem_();
    chipTriedAtMs_ = millis();
  }

  takeServerTime_();
  // Started again only when nothing came for two turns.
  if (wifiConnected &&
      (!ntpStarted_ || millis() - lastNtpKickAtMs_ >= (askAgain_ ? kAskAgainMs : 2 * Config::kNtpResyncMs))) {
    startNtpSync_();
  }

  keepClocks_();
}
