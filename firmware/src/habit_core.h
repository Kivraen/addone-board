#pragma once

// The habit state the board owns, without storage or Arduino (HabitTracker
// wraps it with NVS and JSON). Days live in the dated day log; the 21x7
// calendar-week grid of older firmware is derived from it (and still stored,
// so a rollback keeps its days). Week goals are per week, 0 = no goal.
// Dates are day numbers (DayLog: days since 1970-01-01).
//
// Week judging (the app's rule, lib/board.ts buildBoardCells): every status
// light is recomputed from the day log, the era start (anchor) and the week
// goals after every change and at boot (refreshGrid, BoardLayout::weekStatus).
// Nothing judged is kept from before, so moving the start date, editing a day
// or changing a goal rejudges every visible week.

#include <stddef.h>
#include <stdint.h>

#include "board_layout.h"
#include "board_recipe.h"
#include "day_log.h"

class HabitCore {
public:
  static constexpr uint8_t kWeeks = 21;
  static constexpr uint8_t kDaysPerWeek = 7;
  static constexpr uint8_t kDefaultMinimum = 3;
  // History edits reach back this many days (today included).
  static constexpr int32_t kEditableDays = DayLog::kWindowDays;
  // A clock this many days or more before the newest day seen is a
  // correction (a smaller step back is a zone change and moves nothing).
  static constexpr int32_t kClockCorrectionDays = 3;

  // The bytes older firmware stores under "grid" (keep the layout).
  struct WeeklyGrid {
    bool days[kDaysPerWeek][kWeeks];
    int8_t success[kWeeks];
  };

  enum class RecipeResult : uint8_t {
    Applied = 0,
    Unsupported = 1,  // not a recipe this board knows: nothing changed
    Invalid = 2,      // anchor, target or week start missing: nothing changed
  };

  HabitCore();

  // Board defaults (contract): a stored recipe wins; an unreadable one gives
  // Simple and sets outFallback; with none stored, a board with stored days
  // (upgraded from older firmware) keeps the weekly goal and a factory-fresh
  // board starts in Simple.
  static BoardRecipe::Id startingRecipe(bool hasStoredRecipe,
                                        const char* storedRecipe,
                                        size_t storedLength,
                                        bool hasStoredDays,
                                        bool& outFallback);

  DayLog::Log log;
  WeeklyGrid grid;  // days and week status derived from the log (refreshGrid)
  uint8_t weekTargets[kWeeks];
  int32_t weekStart;  // Monday of grid column 0; kNoDate until initialised
  int32_t anchor;     // era start: days before it never count
  // A start from the cloud the clock went back past (a correction to before
  // it): the board judges and places days from this day instead until its
  // clock reaches the start, so a press in between is never swallowed. The
  // anchor itself (what the board reports) stays the real start. kNoDate
  // when the clock is at or past the start.
  int32_t heldStart;
  int32_t today;      // newest logical day seen
  uint8_t minimum;    // the remembered goal, 1..7
  // Still in the board's first week (no week boundary passed since a fresh
  // start). Older firmware graced that week; here it is kept for a rollback
  // and for legacyEraStart. Judging itself does not read it.
  bool isFirstWeek;
  // The anchor came from the cloud (apply_board_recipe or a restore): the
  // habit's real start. Otherwise it is a guess: a board with nothing
  // recorded moves it to today (both modes), and at boot it is settled
  // against the stored lights (settleGuessedAnchor).
  bool anchorFromCloud;
  BoardRecipe::Id recipe;

  bool initialized() const { return weekStart != DayLog::kNoDate; }
  bool isSimple() const { return recipe == BoardRecipe::Id::Simple; }
  // The goal a week coming into view gets: 0 in Simple.
  uint8_t newWeekTarget() const;
  uint8_t weekTarget(uint8_t week) const;
  int8_t currentWeekSuccess() const { return grid.success[0]; }
  // The day the picture is drawn for (today, or column 0 if the zone moved
  // back over a Monday).
  int32_t boardToday() const;
  // The start days are judged and placed from: the anchor, or heldStart
  // while the clock is before a start from the cloud.
  int32_t judgingStart() const {
    return (heldStart != DayLog::kNoDate && (anchor == DayLog::kNoDate || heldStart < anchor)) ? heldStart : anchor;
  }

  void initEmpty(int32_t now);
  // True when the state had to start empty (persist it).
  bool ensureInitialized(int32_t now);
  // Lays the stored grid over the log: the one-time migration on the first
  // boot of this firmware (empty log), and on every boot after it, since a
  // rollback to older firmware may have changed the grid in between. A start
  // the board only guessed is settled against the old grid
  // (settleGuessedAnchor), so the recomputed lights equal the old ones.
  void migrateFromGrid(const WeeklyGrid& legacy, int32_t legacyWeekStart);
  // The era an old grid implies: the earliest of its first done day and the
  // Monday of its oldest judged past week, looking back only as far as the
  // newest dark past week (older lights would turn the dark weeks between
  // red), and no later than column 0's Monday once the old board's first
  // week is over (firstWeek false); with no evidence, column 0's Monday.
  static int32_t legacyEraStart(const WeeklyGrid& legacy, int32_t legacyWeekStart, bool firstWeek);
  // A Goal board's start it guessed (anchorFromCloud false) is not trusted:
  // it moves later to legacyEraStart(lights), never earlier, so no week the
  // given lights left dark is judged. A start from the cloud, and a Simple
  // board's start (its first press), are untouched.
  void settleGuessedAnchor(const WeeklyGrid& lights);
  // The same with the stored lights (grid.success as loaded, days from the
  // log); call before refreshGrid at boot.
  void settleGuessedAnchorFromStoredLights();
  // Rebuilds grid.days and grid.success from the log, anchor and goals.
  void refreshGrid();

  // Advances the log to `now` and moves the columns on a new week; a clock
  // far before the newest day seen moves everything back (future days
  // dropped). True when something to store changed (persist).
  bool checkWeekBoundary(int32_t now);
  bool toggleToday(int32_t now, bool& outDone);
  bool isDone(int32_t day) const { return DayLog::get(log, day); }
  // A history edit (Weekly goal too): anchor <= day <= now, within kEditableDays of now.
  bool setDay(int32_t day, bool done, int32_t now, bool& outChanged);
  // History-draft week goals (21 entries, 0..7, column 0 = sourceWeekStart).
  bool applyVisibleTargets(const uint8_t* sourceTargets, int32_t sourceWeekStart, int32_t now);
  // apply_device_settings weekly_target. In Simple only the remembered value.
  void applyWeeklyTarget(uint8_t target, int32_t effectiveWeekStart, int32_t now);
  void resetHistory(int32_t now, uint8_t target);
  // Factory-fresh: Simple, empty, anchor today.
  void clearToDefaults(int32_t now);
  // restore_board_backup. days are relative to sourceWeekStart; targets may
  // be null (every week gets newWeekTarget()); eraStart may be kNoDate;
  // dayLog (optional) replaces the days when given.
  void restore(const bool days[kDaysPerWeek][kWeeks],
               const uint8_t* targets,
               int32_t eraStart,
               int32_t sourceWeekStart,
               uint8_t target,
               const DayLog::Log* dayLog);
  // An anchor more than one day after the newest day seen (`now`, or
  // `today` when the clock is a little behind it) is Invalid; one day after
  // is taken as that day.
  RecipeResult applyRecipe(const char* recipeJson,
                           size_t recipeLength,
                           int32_t newAnchor,
                           uint8_t target,
                           int32_t effectiveWeekStart,
                           int32_t now);

  void render(uint8_t out[BoardLayout::kRows][BoardLayout::kCols]) const;

private:
  static uint8_t clampTarget_(int value);
  bool followAnchor_(int32_t now);
  int32_t firstDoneDay_() const;
  bool hasDoneDayFrom_(int32_t from, int32_t to) const;
  void rewindTo_(int32_t now);
};

// A clock that jumps far forward (a sane-looking but wrong RTC) must not
// scroll every recorded day away. On such a jump the guard keeps the last
// confirmed state; the board runs on the new date in RAM only (the caller
// does not persist while pending()). The jump is confirmed when the clock
// keeps agreeing for kConfirmMs; if it comes back first, the saved state is
// put back.
class ClockJumpGuard {
public:
  static constexpr int32_t kForwardJumpDays = 30;
  static constexpr uint32_t kConfirmMs = 10UL * 60UL * 1000UL;

  enum class Step : uint8_t {
    Normal = 0,
    Pending = 1,    // keep running, do not persist
    Confirmed = 2,  // persist the current state
    Corrected = 3,  // the saved state is back in `core`: persist it
  };

  // Before every use of `core` at logical day `now`.
  Step observe(HabitCore& core, int32_t now, uint32_t monotonicMs);
  // A recipe (start date) the board applied while a jump is pending goes
  // into the saved state too, so a correction does not lose it: the cloud
  // would not send the same start again.
  void carryRecipe(const char* recipeJson, size_t recipeLength, int32_t anchor, uint8_t target,
                   int32_t effectiveWeekStart);
  bool pending() const { return pending_; }
  // The person says it is `day`: would the board lose days it recorded? It
  // drops days after a clock that goes back, and scrolls days away when it
  // goes far forward. While a jump is pending, going back to the saved days
  // loses nothing.
  bool wouldDropDays(const HabitCore& core, int32_t day) const;
  // Is any day marked, on the board or in the days kept while a jump is pending?
  bool hasDays(const HabitCore& core) const { return !DayLog::isEmpty((pending_ ? saved_ : core).log); }
  // The clock says a day so far before the newest one the board has seen that
  // checkWeekBoundary() would move the board back and drop the days after it.
  bool isBehind(const HabitCore& core, int32_t day) const;
  // Forget a pending jump (factory reset: the state is replaced anyway).
  void reset() { pending_ = false; }

private:
  HabitCore saved_{};
  int32_t savedReference_ = DayLog::kNoDate;
  int32_t candidate_ = DayLog::kNoDate;
  uint32_t sinceMs_ = 0;
  bool pending_ = false;
};
