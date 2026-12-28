#include "habit_tracker.h"

#include <ArduinoJson.h>
#include <Preferences.h>
#include <string.h>

using DayLog::kNoDate;

namespace {
constexpr const char* kNotStored = "The board could not store the change.";
// A failed write is tried again after 2, 4, 8 ... seconds, at last about once
// an hour: often enough for a short fault, too seldom to wear the flash out.
constexpr uint8_t kMaxRetryShift = 12;

// HabitStore's keys on Preferences (older firmware's types: u8, u32, blob).
class PreferencesKv : public HabitKv {
public:
  explicit PreferencesKv(Preferences& prefs) : prefs_(prefs) {}
  bool isKey(const char* key) override { return prefs_.isKey(key); }
  bool getBlob(const char* key, void* out, size_t length) override {
    return prefs_.isKey(key) && prefs_.getBytesLength(key) == length && prefs_.getBytes(key, out, length) == length;
  }
  bool putBlob(const char* key, const void* data, size_t length) override {
    return prefs_.putBytes(key, data, length) == length;
  }
  bool getU8(const char* key, uint8_t& out) override {
    if (!prefs_.isKey(key)) {
      return false;
    }
    out = prefs_.getUChar(key, out);
    return true;
  }
  bool putU8(const char* key, uint8_t value) override { return prefs_.putUChar(key, value) == 1; }
  bool getU32(const char* key, uint32_t& out) override {
    if (!prefs_.isKey(key)) {
      return false;
    }
    out = prefs_.getULong(key, out);
    return true;
  }
  bool putU32(const char* key, uint32_t value) override { return prefs_.putULong(key, value) == 4; }
  bool getI32(const char* key, int32_t& out) override {
    if (!prefs_.isKey(key)) {
      return false;
    }
    out = prefs_.getInt(key, out);
    return true;
  }
  bool getString(const char* key, char* out, size_t capacity) override {
    if (!prefs_.isKey(key)) {
      return false;
    }
    const String value = prefs_.getString(key, "");
    if (value.length() + 1 > capacity) {
      return false;
    }
    memcpy(out, value.c_str(), value.length() + 1);
    return true;
  }
  bool putString(const char* key, const char* value) override { return prefs_.putString(key, value) == strlen(value); }

private:
  Preferences& prefs_;
};
} // namespace

int32_t HabitTracker::dayNumber(const tm& date) {
  return DayLog::fromCivil(date.tm_year + 1900, date.tm_mon + 1, date.tm_mday);
}

int32_t HabitTracker::dayNumber(const WeekDate& date) {
  if (!DayLog::isValidCivil(date.year, date.month, date.day)) {
    return kNoDate;
  }
  return DayLog::fromCivil(date.year, date.month, date.day);
}

HabitTracker::WeekDate HabitTracker::weekDateOf(int32_t day) {
  WeekDate result;
  if (day != kNoDate) {
    DayLog::toCivil(day, result.year, result.month, result.day);
  }
  return result;
}

bool HabitTracker::parseLocalDate_(const String& localDate, int32_t& outDay) {
  WeekDate date;
  if (sscanf(localDate.c_str(), "%d-%d-%d", &date.year, &date.month, &date.day) != 3) {
    return false;
  }
  outDay = dayNumber(date);
  return outDay != kNoDate;
}

bool HabitTracker::parseWeekTargetsJson(const String& weekTargetsJson, uint8_t* outTargets) {
  if (!outTargets) {
    return false;
  }

  DynamicJsonDocument doc(2048);
  if (deserializeJson(doc, weekTargetsJson)) {
    return false;
  }

  JsonArrayConst weeks = doc.as<JsonArrayConst>();
  if (weeks.isNull() || weeks.size() != Config::kWeeks) {
    return false;
  }

  for (uint8_t week = 0; week < Config::kWeeks; ++week) {
    if (!weeks[week].is<int>()) {
      return false;
    }
    const int target = weeks[week].as<int>();
    if (target < 0 || target > Config::kDaysPerWeek) {
      return false;
    }
    outTargets[week] = static_cast<uint8_t>(target);
  }

  return true;
}

void HabitTracker::begin() {
  load_();
}

bool HabitTracker::prepare_(const tm& nowDate) {
  const int32_t now = dayNumber(nowDate);
  const ClockJumpGuard::Step step = clockGuard_.observe(core_, now, millis());
  const bool changed = core_.checkWeekBoundary(now);
  const bool storeAgain =
      failedWrites_ != 0 && !clockGuard_.pending() && millis() - failedWriteAtMs_ >= (1000UL << failedWrites_);
  if (changed || storeAgain || step == ClockJumpGuard::Step::Confirmed || step == ClockJumpGuard::Step::Corrected) {
    persist_();
    return true;
  }
  return false;
}

bool HabitTracker::applyBoardRecipe(const String& recipeJson,
                                    const String& anchorDate,
                                    int weeklyTarget,
                                    const String& effectiveWeekStart,
                                    const tm& nowDate,
                                    String& failureReason) {
  prepare_(nowDate);

  int32_t anchor = kNoDate;
  int32_t effective = kNoDate;
  DayLog::parseDate(anchorDate.c_str(), anchor);
  DayLog::parseDate(effectiveWeekStart.c_str(), effective);
  const uint8_t target = (weeklyTarget >= 1 && weeklyTarget <= Config::kDaysPerWeek) ? weeklyTarget : 0;

  HabitCore next = core_;
  switch (next.applyRecipe(recipeJson.c_str(), recipeJson.length(), anchor, target, effective, dayNumber(nowDate))) {
    case HabitCore::RecipeResult::Unsupported:
      failureReason = "recipe_unsupported";
      return false;
    case HabitCore::RecipeResult::Invalid:
      failureReason = "apply_board_recipe needs anchor_date, weekly_target 1..7 and effective_week_start.";
      return false;
    case HabitCore::RecipeResult::Applied:
    default:
      break;
  }

  // Stored first: the board never runs a recipe it could not save.
  const bool fallback = recipeFallback_;
  recipeFallback_ = false;
  recipeDirty_ = true;
  if (!commit_(next, runtimeRevision_ + 1)) {
    recipeFallback_ = fallback;
    failureReason = kNotStored;
    return false;
  }
  if (clockGuard_.pending()) {
    clockGuard_.carryRecipe(recipeJson.c_str(), recipeJson.length(), anchor, target, effective);
  }
  return true;
}

bool HabitTracker::applyCloudState(const String& localDate,
                                   bool isDone,
                                   const tm& nowDate,
                                   uint32_t expectedRevision,
                                   String& failureReason) {
  prepare_(nowDate);

  int32_t day = kNoDate;
  if (!parseLocalDate_(localDate, day)) {
    failureReason = "Invalid local date.";
    return false;
  }

  const bool onlySettingsSince = runtimeRevision_ == settingsOnlyTo_ && expectedRevision >= settingsOnlyFrom_ && expectedRevision < runtimeRevision_;
  if (runtimeRevision_ != expectedRevision && !onlySettingsSince) {
    if (runtimeRevision_ > expectedRevision && DayLog::contains(core_.log, day) && core_.isDone(day) == isDone) {
      return true;
    }

    failureReason = "Runtime revision conflict.";
    return false;
  }

  HabitCore next = core_;
  bool changed = false;
  if (!next.setDay(day, isDone, dayNumber(nowDate), changed)) {
    failureReason = "Failed to apply cloud day state.";
    return false;
  }

  if (changed && !commit_(next, runtimeRevision_ + 1)) {
    failureReason = kNotStored;
    return false;
  }

  return true;
}

bool HabitTracker::applyHistoryDraft(const HistoryDraftUpdate* updates,
                                     size_t updateCount,
                                     const String& weekTargetsJson,
                                     const WeekDate* weekTargetsCurrentWeekStart,
                                     const tm& nowDate,
                                     uint32_t expectedRevision,
                                     String& failureReason) {
  prepare_(nowDate);

  if (runtimeRevision_ != expectedRevision) {
    failureReason = "Runtime revision conflict.";
    return false;
  }

  if ((!updates || updateCount == 0) && weekTargetsJson.isEmpty()) {
    failureReason = "History draft is empty.";
    return false;
  }

  // Applied to a copy: a draft with one bad entry changes nothing.
  HabitCore next = core_;
  const int32_t today = dayNumber(nowDate);
  bool anyChanged = false;
  if (!weekTargetsJson.isEmpty()) {
    const int32_t sourceWeekStart =
        weekTargetsCurrentWeekStart ? dayNumber(*weekTargetsCurrentWeekStart) : kNoDate;
    if (sourceWeekStart == kNoDate) {
      failureReason = "History draft week targets are missing a valid week start.";
      return false;
    }

    uint8_t parsedTargets[Config::kWeeks]{};
    if (!parseWeekTargetsJson(weekTargetsJson, parsedTargets)) {
      failureReason = "History draft week targets are invalid.";
      return false;
    }

    anyChanged = next.applyVisibleTargets(parsedTargets, sourceWeekStart, today);
  }

  for (size_t index = 0; index < updateCount; ++index) {
    int32_t day = kNoDate;
    if (!parseLocalDate_(updates[index].localDate, day)) {
      failureReason = "History draft contains an invalid local date.";
      return false;
    }

    bool changed = false;
    if (!next.setDay(day, updates[index].isDone, today, changed)) {
      failureReason = "Failed to apply one or more history updates.";
      return false;
    }

    anyChanged = anyChanged || changed;
  }

  if (!anyChanged) {
    return true;
  }

  if (!commit_(next, runtimeRevision_ + 1)) {
    failureReason = kNotStored;
    return false;
  }

  return true;
}

bool HabitTracker::applyWeeklyTargetChange(uint8_t minimum,
                                           const WeekDate& effectiveWeekStart,
                                           const tm& nowDate,
                                           String& failureReason) {
  prepare_(nowDate);

  const int32_t effective = dayNumber(effectiveWeekStart);
  if (effective == kNoDate) {
    failureReason = "Weekly target change is missing a valid effective week start.";
    return false;
  }

  HabitCore next = core_;
  next.applyWeeklyTarget(minimum, effective, dayNumber(nowDate));
  return commit_(next, runtimeRevision_);
}

String HabitTracker::buildDayLogJson() const {
  const int32_t today = core_.boardToday();
  char end[11];
  char bits[DayLog::kWindowDays / 4 + 1];
  DayLog::formatDate(today, end);
  DayLog::encodeWindow(core_.log, today, DayLog::kWindowDays, bits, sizeof(bits));

  String json = "{\"end\":\"";
  json += end;
  json += "\",\"n\":";
  json += String(DayLog::kWindowDays);
  json += ",\"bits\":\"";
  json += bits;
  json += "\"}";
  return json;
}

void HabitTracker::bumpRevisionForSettings() {
  if (settingsOnlyTo_ != runtimeRevision_) {
    settingsOnlyFrom_ = runtimeRevision_;
  }
  settingsOnlyTo_ = ++runtimeRevision_;
  persist_();
}

bool HabitTracker::checkWeekBoundary(const tm& nowDate) {
  return prepare_(nowDate);
}

bool HabitTracker::clearToDefaults(const tm& nowDate) {
  clockGuard_.reset();
  core_.clearToDefaults(dayNumber(nowDate));
  runtimeRevision_ = 0;
  recipeFallback_ = false;
  recipeDirty_ = true;
  return persist_();
}

bool HabitTracker::currentWeekStart(WeekDate& outDate) const {
  if (!core_.initialized()) {
    return false;
  }

  outDate = weekDateOf(core_.weekStart);
  return true;
}

bool HabitTracker::queueLocalToggleToday(const tm& nowDate, bool& outIsDone) {
  prepare_(nowDate);
  if (!core_.toggleToday(dayNumber(nowDate), outIsDone)) {
    return false;
  }

  runtimeRevision_++;
  persist_();
  return true;
}

bool HabitTracker::resetHistory(const tm& nowDate, uint8_t minimum, uint32_t expectedRevision, String& failureReason) {
  prepare_(nowDate);

  if (runtimeRevision_ != expectedRevision) {
    failureReason = "Runtime revision conflict.";
    return false;
  }

  HabitCore next = core_;
  next.resetHistory(dayNumber(nowDate), minimum);
  if (!commit_(next, expectedRevision + 1)) {
    failureReason = kNotStored;
    return false;
  }
  return true;
}

bool HabitTracker::restoreFromSnapshot(const String& boardDaysJson,
                                      const String& weekTargetsJson,
                                      const String& habitStartedOnLocal,
                                      const WeekDate& weekStart,
                                      uint8_t minimum,
                                      uint32_t nextRevision,
                                      const DayLog::Log* dayLog,
                                      String& failureReason) {
  const int32_t sourceWeekStart = dayNumber(weekStart);
  if (sourceWeekStart == kNoDate) {
    failureReason = "Snapshot week start is invalid.";
    return false;
  }

  DynamicJsonDocument doc(4096);
  if (deserializeJson(doc, boardDaysJson)) {
    failureReason = "Snapshot board payload could not be parsed.";
    return false;
  }

  JsonArrayConst weeks = doc.as<JsonArrayConst>();
  if (weeks.isNull() || weeks.size() != Config::kWeeks) {
    failureReason = "Snapshot board payload has the wrong number of weeks.";
    return false;
  }

  bool days[Config::kDaysPerWeek][Config::kWeeks]{};
  for (uint8_t week = 0; week < Config::kWeeks; ++week) {
    JsonArrayConst weekDays = weeks[week].as<JsonArrayConst>();
    if (weekDays.isNull() || weekDays.size() != Config::kDaysPerWeek) {
      failureReason = "Snapshot board payload has an invalid week shape.";
      return false;
    }

    for (uint8_t day = 0; day < Config::kDaysPerWeek; ++day) {
      days[day][week] = weekDays[day].as<bool>();
    }
  }

  uint8_t targets[Config::kWeeks]{};
  const bool hasTargets = !weekTargetsJson.isEmpty();
  if (hasTargets && !parseWeekTargetsJson(weekTargetsJson, targets)) {
    failureReason = "Snapshot week target payload is invalid.";
    return false;
  }

  int32_t eraStart = kNoDate;
  if (!habitStartedOnLocal.isEmpty() && !parseLocalDate_(habitStartedOnLocal, eraStart)) {
    eraStart = kNoDate;
  }

  HabitCore next = core_;
  next.restore(days, hasTargets ? targets : nullptr, eraStart, sourceWeekStart, minimum, dayLog);
  if (!commit_(next, nextRevision)) {
    failureReason = kNotStored;
    return false;
  }
  return true;
}

bool HabitTracker::setMinimum(uint8_t minimum) {
  const uint8_t nextMinimum = constrain(minimum, 1, Config::kDaysPerWeek);
  if (core_.minimum == nextMinimum) {
    return true;
  }

  core_.minimum = nextMinimum;
  return persist_();
}

uint8_t HabitTracker::todayRow(const tm& nowDate) const {
  const int32_t today = core_.boardToday();
  return DayLog::weekdayMonday0(today != kNoDate ? today : dayNumber(nowDate));
}

void HabitTracker::load_() {
  Preferences prefs;
  if (!prefs.begin(kNamespace, false)) {
    // Nothing readable: a factory-fresh board starts in Simple.
    core_.recipe = BoardRecipe::Id::Simple;
    recipeDirty_ = true;
    return;
  }
  PreferencesKv kv(prefs);
  HabitStore::State state;
  const bool persistNow = HabitStore::load(kv, state);
  prefs.end();

  core_ = state.core;
  runtimeRevision_ = state.revision;
  recipeFallback_ = state.recipeFallback;
  recipeDirty_ = state.recipeDirty;
  if (persistNow) {
    persist_();
  }
}

bool HabitTracker::commit_(const HabitCore& next, uint32_t revision) {
  if (clockGuard_.pending()) {
    // Running on an unconfirmed clock jump: keep the stored state as it is.
    core_ = next;
    runtimeRevision_ = revision;
    return true;
  }
  Preferences prefs;
  bool stored = false;
  if (prefs.begin(kNamespace, false)) {
    PreferencesKv kv(prefs);
    stored = HabitStore::commit(kv, core_, runtimeRevision_, next, revision, recipeDirty_ && !recipeFallback_,
                                recipeFallback_);
    prefs.end();
  }
  if (stored) {
    recipeDirty_ = recipeDirty_ && recipeFallback_;
    failedWrites_ = 0;
  } else {
    Serial.println("Storing the days failed; trying again soon.");
    failedWriteAtMs_ = millis();
    if (failedWrites_ < kMaxRetryShift) {
      failedWrites_++;
    }
  }
  return stored;
}
