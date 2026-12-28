#pragma once

#include <Arduino.h>

#include "config.h"
#include "habit_core.h"
#include "habit_store.h"

// HabitCore with NVS storage and the JSON shapes of the cloud commands.
class HabitTracker {
public:
  struct HistoryDraftUpdate {
    String localDate{};
    bool isDone = false;
  };

  struct WeekDate {
    int year = 0;
    int month = 0;
    int day = 0;
  };

  using WeeklyGrid = HabitCore::WeeklyGrid;

  void begin();
  bool applyBoardRecipe(const String& recipeJson,
                        const String& anchorDate,
                        int weeklyTarget,
                        const String& effectiveWeekStart,
                        const tm& nowDate,
                        String& failureReason);
  bool applyCloudState(const String& localDate,
                       bool isDone,
                       const tm& nowDate,
                       uint32_t expectedRevision,
                       String& failureReason);
  bool applyHistoryDraft(const HistoryDraftUpdate* updates,
                         size_t updateCount,
                         const String& weekTargetsJson,
                         const WeekDate* weekTargetsCurrentWeekStart,
                         const tm& nowDate,
                         uint32_t expectedRevision,
                         String& failureReason);
  bool applyWeeklyTargetChange(uint8_t minimum,
                               const WeekDate& effectiveWeekStart,
                               const tm& nowDate,
                               String& failureReason);
  // `{"end":"YYYY-MM-DD","n":168,"bits":"..."}` ending on the board's today
  // (current_week_start + today_row).
  String buildDayLogJson() const;
  // The days in use are not the stored ones: a far forward clock jump is not
  // yet confirmed, or a write failed and is tried again. No snapshot should be
  // sent.
  bool notStored() const { return clockGuard_.pending() || failedWrites_ != 0; }
  bool hasDays() const { return clockGuard_.hasDays(core_); }
  bool clockIsBehind(const tm& nowDate) const { return clockGuard_.isBehind(core_, dayNumber(nowDate)); }
  bool dayWouldDropDays(int32_t today) const { return clockGuard_.wouldDropDays(core_, today); }
  // A settings change, stored already, gets a revision; the days stay.
  void bumpRevisionForSettings();
  bool checkWeekBoundary(const tm& nowDate);
  bool clearToDefaults(const tm& nowDate);
  const HabitCore& core() const { return core_; }
  bool currentWeekStart(WeekDate& outDate) const;
  int8_t currentWeekSuccess() const { return core_.currentWeekSuccess(); }
  const WeeklyGrid& grid() const { return core_.grid; }
  bool isDoneOn(const tm& date) const { return core_.isDone(dayNumber(date)); }
  bool isInitialized() const { return core_.initialized(); }
  bool isSimple() const { return core_.isSimple(); }
  uint8_t minimum() const { return core_.minimum; }
  bool recipeFallback() const { return recipeFallback_; }
  uint32_t runtimeRevision() const { return runtimeRevision_; }
  uint8_t weekTarget(uint8_t weekIdx) const { return core_.weekTarget(weekIdx); }
  bool queueLocalToggleToday(const tm& nowDate, bool& outIsDone);
  bool resetHistory(const tm& nowDate, uint8_t minimum, uint32_t expectedRevision, String& failureReason);
  bool restoreFromSnapshot(const String& boardDaysJson,
                           const String& weekTargetsJson,
                           const String& habitStartedOnLocal,
                           const WeekDate& weekStart,
                           uint8_t minimum,
                           uint32_t nextRevision,
                           const DayLog::Log* dayLog,
                           String& failureReason);
  bool setMinimum(uint8_t minimum);
  // The weekday of the board's today (equal to the clock's except while the
  // zone moved back over a Monday).
  uint8_t todayRow(const tm& nowDate) const;

  static int32_t dayNumber(const tm& date);
  static int32_t dayNumber(const WeekDate& date);
  static WeekDate weekDateOf(int32_t day);
  // Week goals, 21 entries of 0..7 (0 = no goal that week).
  static bool parseWeekTargetsJson(const String& weekTargetsJson, uint8_t* outTargets);

private:
  static constexpr const char* kNamespace = "ao_habit";

  static bool parseLocalDate_(const String& localDate, int32_t& outDay);

  bool prepare_(const tm& nowDate);
  // For what is in use already: a press, a new day. A write that fails is
  // tried again from prepare_.
  bool persist_() { return commit_(core_, runtimeRevision_); }
  // For a change from the cloud: used, and answered with "applied", only once
  // it is stored.
  bool commit_(const HabitCore& next, uint32_t revision);
  void load_();

  HabitCore core_{};
  ClockJumpGuard clockGuard_{};
  uint32_t runtimeRevision_ = 0;
  // Between these revisions only settings changed, so a day change that names
  // one of them is not out of date. Not kept over a restart.
  uint32_t settingsOnlyFrom_ = 0;
  uint32_t settingsOnlyTo_ = 0;
  // The stored recipe could not be read: Simple, reported, never overwritten
  // until a valid recipe arrives.
  bool recipeFallback_ = false;
  bool recipeDirty_ = false;
  // Failed writes since the last one that worked, and when the last was tried.
  uint8_t failedWrites_ = 0;
  uint32_t failedWriteAtMs_ = 0;
};
