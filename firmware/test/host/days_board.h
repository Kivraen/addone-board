#pragma once

// A whole board as far as days go, for tests that run years in seconds: the
// real TimeService and RtcClock on a fake clock chip and time server
// (fake_board/), the real HabitCore, ClockJumpGuard and HabitStore, and the
// order in which firmware_app.cpp and habit_tracker.cpp use them.

#include <map>
#include <string>
#include <vector>

#include "Arduino.h"
#include "esp_sntp.h"
#include "habit_core.h"
#include "habit_store.h"
#include "time_service.h"

class MemoryKv : public HabitKv {
public:
  bool isKey(const char* key) override { return entries.count(key) > 0; }
  bool getBlob(const char* key, void* out, size_t length) override { return get_(key, out, length); }
  bool putBlob(const char* key, const void* data, size_t length) override { return put_(key, data, length); }
  bool getU8(const char* key, uint8_t& out) override { return get_(key, &out, 1); }
  bool putU8(const char* key, uint8_t value) override { return put_(key, &value, 1); }
  bool getU32(const char* key, uint32_t& out) override { return get_(key, &out, 4); }
  bool putU32(const char* key, uint32_t value) override { return put_(key, &value, 4); }
  bool getI32(const char* key, int32_t& out) override { return get_(key, &out, 4); }
  bool getString(const char* key, char* out, size_t capacity) override {
    const auto found = entries.find(key);
    if (found == entries.end() || found->second.size() + 1 > capacity) return false;
    memcpy(out, found->second.c_str(), found->second.size() + 1);
    return true;
  }
  bool putString(const char* key, const char* value) override { return put_(key, value, strlen(value)); }

private:
  bool get_(const char* key, void* out, size_t length) {
    const auto found = entries.find(key);
    if (found == entries.end() || found->second.size() != length) return false;
    memcpy(out, found->second.data(), length);
    return true;
  }
  bool put_(const char* key, const void* data, size_t length) {
    entries[key] = std::string(static_cast<const char*>(data), length);
    return true;
  }
  std::map<std::string, std::string> entries;
};

struct DaysBoard {
  MemoryKv flash;
  DeviceSettingsState settings;
  bool standalone = false;
  bool wifi = false;
  int64_t serverAheadS = 0;           // what the time servers get wrong
  std::vector<int64_t> wrongAnswers;  // one each for the next answers, then serverAheadS

  TimeService clock;
  HabitCore core;
  ClockJumpGuard guard;
  uint32_t revision = 0;
  bool recipeDirty = false;
  bool on = false;

  void powerOn(uint32_t upMs = 5000) {
    FakeBoard::powerOn(upMs);
    clock = TimeService();
    guard = ClockJumpGuard();
    HabitStore::State state;
    const bool persistNow = HabitStore::load(flash, state);
    core = state.core;
    revision = state.revision;
    recipeDirty = state.recipeDirty;
    if (persistNow) persist();
    clock.begin();
    clock.applySettings(settings);
    on = true;
    if (hasAuthoritativeTime()) prepare();
  }

  void useZone(const std::string& zone, int resetMinutes) {
    snprintf(settings.timezone, sizeof(settings.timezone), "%s", zone.c_str());
    snprintf(settings.dayResetTime, sizeof(settings.dayResetTime), "%02d:%02d:00", resetMinutes / 60, resetMinutes % 60);
    if (on) clock.applySettings(settings);
  }

  int32_t today() const {
    tm now{};
    if (!clock.nowLogical(now)) return DayLog::kNoDate;
    return DayLog::fromCivil(now.tm_year + 1900, now.tm_mon + 1, now.tm_mday);
  }

  // FirmwareApp::hasAuthoritativeTime_
  bool hasAuthoritativeTime() const {
    if (!clock.hasAuthoritativeTime()) return false;
    return (!standalone && clock.fromServer()) || !guard.isBehind(core, today());
  }

  // One turn of the main loop. True: a press was counted.
  bool tick(bool press = false) {
    if (!on) return false;
    if (wifi) {
      const int64_t ahead = wrongAnswers.empty() ? serverAheadS : wrongAnswers.front();
      if (FakeBoard::answer(FakeBoard::world().realMs + ahead * 1000) && !wrongAnswers.empty()) {
        wrongAnswers.erase(wrongAnswers.begin());
      }
    }
    clock.update(wifi);
    if (!hasAuthoritativeTime()) return false;  // TimeInvalid drops the press
    prepare();
    bool done = false;
    if (!press || !core.toggleToday(today(), done)) return false;
    ++revision;
    persist();
    return true;
  }

  void pass(int64_t seconds, int64_t stepS = 300) {
    while (seconds > 0) {
      const int64_t step = seconds < stepS ? seconds : stepS;
      FakeBoard::pass(step * 1000);
      tick();
      seconds -= step;
    }
  }

  bool useRecipe(const char* recipe, int32_t start, int target) {
    tick();
    HabitCore next = core;
    if (next.applyRecipe(recipe, strlen(recipe), start, static_cast<uint8_t>(target), DayLog::mondayOf(today()), today()) !=
        HabitCore::RecipeResult::Applied) {
      return false;
    }
    if (guard.pending()) {
      guard.carryRecipe(recipe, strlen(recipe), start, static_cast<uint8_t>(target), DayLog::mondayOf(today()));
    }
    core = next;
    ++revision;
    recipeDirty = true;
    persist();
    return true;
  }

private:
  // HabitTracker::prepare_
  void prepare() {
    const int32_t now = today();
    const ClockJumpGuard::Step step = guard.observe(core, now, millis());
    const bool changed = core.checkWeekBoundary(now);
    if (changed || step == ClockJumpGuard::Step::Confirmed || step == ClockJumpGuard::Step::Corrected) persist();
  }
  void persist() {
    if (guard.pending()) return;
    HabitStore::persist(flash, core, revision, recipeDirty);
    recipeDirty = false;
  }
};

// device_settings.cpp needs the whole Arduino world; this is its one function
// that TimeService calls.
uint16_t DeviceSettingsState::dayResetMinutes() const {
  int hour = 0, minute = 0;
  sscanf(dayResetTime, "%d:%d", &hour, &minute);
  return static_cast<uint16_t>(hour * 60 + minute);
}
