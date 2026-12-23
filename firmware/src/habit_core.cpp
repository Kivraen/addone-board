#include "habit_core.h"

#include <string.h>

using DayLog::kNoDate;

HabitCore::HabitCore()
    : weekStart(kNoDate),
      anchor(kNoDate),
      heldStart(kNoDate),
      today(kNoDate),
      minimum(kDefaultMinimum),
      isFirstWeek(true),
      anchorFromCloud(false),
      recipe(BoardRecipe::Id::Simple) {
  DayLog::clear(log, kNoDate);
  memset(&grid, 0, sizeof(grid));
  for (uint8_t week = 0; week < kWeeks; ++week) {
    grid.success[week] = -1;
    weekTargets[week] = 0;
  }
}

BoardRecipe::Id HabitCore::startingRecipe(bool hasStoredRecipe,
                                          const char* storedRecipe,
                                          size_t storedLength,
                                          bool hasStoredDays,
                                          bool& outFallback) {
  outFallback = false;
  if (!hasStoredRecipe) {
    return hasStoredDays ? BoardRecipe::Id::WeeklyGoal : BoardRecipe::Id::Simple;
  }
  BoardRecipe::Recipe recipe;
  if (BoardRecipe::parse(storedRecipe, storedLength, recipe)) {
    return recipe.id;
  }
  outFallback = true;
  return BoardRecipe::Id::Simple;
}

uint8_t HabitCore::clampTarget_(int value) {
  if (value < 1) {
    return 1;
  }
  return value > kDaysPerWeek ? kDaysPerWeek : static_cast<uint8_t>(value);
}

uint8_t HabitCore::newWeekTarget() const {
  return isSimple() ? 0 : minimum;
}

uint8_t HabitCore::weekTarget(uint8_t week) const {
  if (week >= kWeeks) {
    return newWeekTarget();
  }
  return weekTargets[week] > kDaysPerWeek ? kDaysPerWeek : weekTargets[week];
}

int32_t HabitCore::boardToday() const {
  if (today == kNoDate || (weekStart != kNoDate && weekStart > today)) {
    return weekStart;
  }
  return today;
}

void HabitCore::initEmpty(int32_t now) {
  DayLog::clear(log, now);
  for (uint8_t week = 0; week < kWeeks; ++week) {
    grid.success[week] = -1;
  }
  weekStart = DayLog::mondayOf(now);
  anchor = now;
  heldStart = kNoDate;
  today = now;
  minimum = kDefaultMinimum;
  for (uint8_t week = 0; week < kWeeks; ++week) {
    weekTargets[week] = newWeekTarget();
  }
  isFirstWeek = true;
  anchorFromCloud = false;
  refreshGrid();
}

bool HabitCore::ensureInitialized(int32_t now) {
  if (initialized()) {
    return false;
  }
  initEmpty(now);
  return true;
}

void HabitCore::migrateFromGrid(const WeeklyGrid& legacy, int32_t legacyWeekStart) {
  // Reach the Sunday of column 0 so every stored cell, today's week
  // included, keeps its date.
  DayLog::advance(log, legacyWeekStart + 6);
  for (uint8_t week = 0; week < kWeeks; ++week) {
    for (uint8_t day = 0; day < kDaysPerWeek; ++day) {
      DayLog::set(log, legacyWeekStart - 7 * week + day, legacy.days[day][week]);
    }
  }
  weekStart = legacyWeekStart;
  // The old grid never knew a start date. Its history starts where it has
  // its first done day or its oldest judged week, so judging from there
  // gives the lights the old board showed.
  settleGuessedAnchor(legacy);
  refreshGrid();
}

void HabitCore::settleGuessedAnchor(const WeeklyGrid& lights) {
  // Only a start the board guessed: one from the cloud is the habit's real
  // start and judges every week from it. A guess moves only later, to where
  // the lights' history starts, so no week the lights left dark turns red
  // (an earlier guess, such as column 20's Monday from an earlier upgrade,
  // would judge every empty week before the board was set up).
  // In Simple there are no judged lights to read, and the start is the
  // first press (followAnchor_): nothing to settle.
  if (anchorFromCloud || weekStart == kNoDate || isSimple()) {
    return;
  }
  const int32_t guess = legacyEraStart(lights, weekStart, isFirstWeek);
  if (anchor == kNoDate || guess > anchor) {
    anchor = guess;
  }
}

void HabitCore::settleGuessedAnchorFromStoredLights() {
  if (anchorFromCloud || weekStart == kNoDate || isSimple()) {
    return;
  }
  WeeklyGrid lights;
  for (uint8_t week = 0; week < kWeeks; ++week) {
    lights.success[week] = grid.success[week];
    for (uint8_t day = 0; day < kDaysPerWeek; ++day) {
      lights.days[day][week] = DayLog::get(log, weekStart - 7 * static_cast<int32_t>(week) + day);
    }
  }
  settleGuessedAnchor(lights);
}

int32_t HabitCore::firstDoneDay_() const {
  if (weekStart == kNoDate) {
    return kNoDate;
  }
  for (int32_t date = weekStart - 7 * (kWeeks - 1); date <= weekStart + 6; ++date) {
    if (DayLog::get(log, date)) {
      return date;
    }
  }
  return kNoDate;
}

int32_t HabitCore::legacyEraStart(const WeeklyGrid& legacy, int32_t legacyWeekStart, bool firstWeek) {
  // The history is the run of judged weeks back from last week; the newest
  // dark past week ends it (older firmware's graced first week, or a week
  // before the board existed). In its first week the board has no judged
  // history at all. Lights older than that (history edits before or during
  // the first week) are left out: judging from them would turn the dark
  // weeks between red. Within the run, oldest column first: the first
  // evidence found is the earliest. Past its first week the old board judged
  // this whole week, so the era starts no later than this Monday.
  int oldest = firstWeek ? 0 : kWeeks - 1;
  for (int week = 1; week < kWeeks && !firstWeek; ++week) {
    if (legacy.success[week] < 0) {
      oldest = week;
      break;
    }
  }
  for (int week = oldest; week >= 0; --week) {
    const int32_t monday = legacyWeekStart - 7 * week;
    if (week > 0 && legacy.success[week] >= 0) {
      return monday;
    }
    for (uint8_t day = 0; day < kDaysPerWeek; ++day) {
      if (legacy.days[day][week]) {
        return (!firstWeek && monday + day > legacyWeekStart) ? legacyWeekStart : monday + day;
      }
    }
  }
  return legacyWeekStart;
}

void HabitCore::refreshGrid() {
  if (weekStart == kNoDate) {
    // Not initialised: nothing to date (and no arithmetic on kNoDate).
    for (uint8_t week = 0; week < kWeeks; ++week) {
      for (uint8_t day = 0; day < kDaysPerWeek; ++day) {
        grid.days[day][week] = false;
      }
      grid.success[week] = -1;
    }
    return;
  }
  const int32_t last = boardToday();
  const int32_t start = judgingStart();
  for (uint8_t week = 0; week < kWeeks; ++week) {
    const int32_t monday = weekStart - 7 * static_cast<int32_t>(week);
    uint8_t done = 0;
    uint8_t inEra = 0;
    for (uint8_t day = 0; day < kDaysPerWeek; ++day) {
      const int32_t date = monday + day;
      const bool isDone = DayLog::get(log, date);
      grid.days[day][week] = isDone;
      // A day counts from the era start up to today (the app's visible days).
      if ((start == kNoDate || date >= start) && (last == kNoDate || date <= last)) {
        inEra |= static_cast<uint8_t>(1U << day);
        done |= isDone ? static_cast<uint8_t>(1U << day) : 0;
      }
    }
    grid.success[week] = BoardLayout::weekStatus(done, inEra, weekTarget(week), week == 0);
  }
}

bool HabitCore::followAnchor_(int32_t now) {
  // No era start from the cloud and nothing recorded from the guessed start
  // on: the era starts with the first recorded day. In Simple the first
  // press is row 0 of column 0 (also after a factory reset without the
  // time); in Goal a board nobody has pressed judges no week, however long
  // it waits, until its first press or a start date from the cloud. (A day
  // before the guessed start, such as an old history edit, does not count.)
  // Only forward: a clock a day or two behind (a zone change) moves no start.
  if (anchorFromCloud || (anchor != kNoDate && anchor >= now) || hasDoneDayFrom_(anchor, now)) {
    return false;
  }
  anchor = now;
  return true;
}

bool HabitCore::hasDoneDayFrom_(int32_t from, int32_t to) const {
  if (DayLog::isEmpty(log)) {
    return false;
  }
  const int32_t oldest = log.end - static_cast<int32_t>(DayLog::kBytes) * 8 + 1;
  if (from == kNoDate || from < oldest) {
    from = oldest;
  }
  for (int32_t date = to; date >= from; --date) {
    if (DayLog::get(log, date)) {
      return true;
    }
  }
  return false;
}

void HabitCore::rewindTo_(int32_t now) {
  DayLog::rewind(log, now);
  today = now;
  const int32_t newMonday = DayLog::mondayOf(now);
  if (weekStart != kNoDate && newMonday < weekStart) {
    const int32_t back = (weekStart - newMonday) / 7;
    for (int week = 0; week < kWeeks; ++week) {
      const int32_t source = week + back;
      weekTargets[week] = source < kWeeks ? weekTargets[source] : newWeekTarget();
    }
    weekStart = newMonday;
  }
  // A guessed start after the corrected today moves to it. A start from the
  // cloud is the habit's real start and stays (clamping it would leave a
  // wrong start the cloud has no reason to send again); the board runs from
  // the corrected day until its clock reaches the start (heldStart), so a
  // press in between is placed and counted, not swallowed.
  if (anchor != kNoDate && anchor > now) {
    if (!anchorFromCloud) {
      anchor = now;
    } else if (heldStart == kNoDate || heldStart > now) {
      heldStart = now;
    }
  }
  refreshGrid();
}

bool HabitCore::checkWeekBoundary(int32_t now) {
  if (ensureInitialized(now)) {
    return true;
  }
  bool changed = false;
  // Far before the newest day seen: the clock was wrong and is now put
  // right. Move back so today's button works again.
  const int32_t reference = today != kNoDate ? today : log.end;
  if (reference != kNoDate && now + kClockCorrectionDays < reference) {
    rewindTo_(now);
    changed = true;
  }
  if (today == kNoDate || now > today) {
    today = now;
    changed = true;
  }
  if (heldStart != kNoDate && (anchor == kNoDate || today >= anchor)) {
    // The clock reached the start: it counts from the start again.
    heldStart = kNoDate;
    changed = true;
  }
  // Days coming into range start clear, so the grid does not change here.
  DayLog::advance(log, now);
  changed = followAnchor_(now) || changed;
  const int32_t currentMonday = DayLog::mondayOf(now);
  const int32_t weeksDiff = (currentMonday - weekStart) / 7;
  if (weeksDiff <= 0) {
    if (changed) {
      refreshGrid();
    }
    return changed;
  }

  // The week that ended (and any skipped while the board was off) is judged
  // by refreshGrid like every other week; an empty one is missed.
  isFirstWeek = false;
  const int shift = weeksDiff > kWeeks ? kWeeks : static_cast<int>(weeksDiff);
  for (int week = kWeeks - 1; week >= 0; --week) {
    const int source = week - shift;
    weekTargets[week] = source >= 0 ? weekTargets[source] : newWeekTarget();
  }

  weekStart = currentMonday;
  refreshGrid();
  return true;
}

bool HabitCore::toggleToday(int32_t now, bool& outDone) {
  const bool next = !DayLog::get(log, now);
  if (!DayLog::set(log, now, next)) {
    return false;
  }
  outDone = next;
  refreshGrid();
  return true;
}

bool HabitCore::setDay(int32_t day, bool done, int32_t now, bool& outChanged) {
  const int32_t start = judgingStart();
  if (day > now || now - day >= kEditableDays || (start != kNoDate && day < start)) {
    return false;
  }
  const bool before = DayLog::get(log, day);
  if (!DayLog::set(log, day, done)) {
    return false;
  }
  outChanged = before != done;
  refreshGrid();
  return true;
}

bool HabitCore::applyVisibleTargets(const uint8_t* sourceTargets, int32_t sourceWeekStart, int32_t now) {
  const int32_t currentMonday = DayLog::mondayOf(now);
  const int32_t sourceMonday = DayLog::mondayOf(sourceWeekStart);
  bool changed = false;
  for (uint8_t week = 0; week < kWeeks; ++week) {
    uint8_t next = newWeekTarget();
    const int32_t visibleMonday = currentMonday - 7 * static_cast<int32_t>(week);
    const int32_t sourceIndex = (sourceMonday - visibleMonday) / 7;
    if (sourceIndex >= 0 && sourceIndex < kWeeks) {
      next = sourceTargets[sourceIndex] > kDaysPerWeek ? kDaysPerWeek : sourceTargets[sourceIndex];
    }
    if (weekTargets[week] != next) {
      weekTargets[week] = next;
      changed = true;
    }
  }
  if (changed) {
    refreshGrid();
  }
  return changed;
}

void HabitCore::applyWeeklyTarget(uint8_t target, int32_t effectiveWeekStart, int32_t now) {
  minimum = clampTarget_(target);
  if (isSimple()) {
    return;
  }
  int32_t affected = (DayLog::mondayOf(now) - DayLog::mondayOf(effectiveWeekStart)) / 7;
  if (affected < 0) {
    affected = 0;
  } else if (affected >= kWeeks) {
    affected = kWeeks - 1;
  }
  for (int32_t week = 0; week <= affected; ++week) {
    weekTargets[week] = minimum;
  }
  refreshGrid();
}

void HabitCore::resetHistory(int32_t now, uint8_t target) {
  initEmpty(now);
  minimum = clampTarget_(target);
  for (uint8_t week = 0; week < kWeeks; ++week) {
    weekTargets[week] = newWeekTarget();
  }
  refreshGrid();
}

void HabitCore::clearToDefaults(int32_t now) {
  recipe = BoardRecipe::Id::Simple;
  initEmpty(now);
}

void HabitCore::restore(const bool days[kDaysPerWeek][kWeeks],
                        const uint8_t* targets,
                        int32_t eraStart,
                        int32_t sourceWeekStart,
                        uint8_t target,
                        const DayLog::Log* dayLog) {
  weekStart = DayLog::mondayOf(sourceWeekStart);
  if (dayLog) {
    log = *dayLog;
  } else {
    DayLog::clear(log, weekStart + 6);
    for (uint8_t week = 0; week < kWeeks; ++week) {
      for (uint8_t day = 0; day < kDaysPerWeek; ++day) {
        if (days[day][week]) {
          DayLog::set(log, weekStart - 7 * week + day, true);
        }
      }
    }
  }
  if (today != kNoDate) {
    DayLog::advance(log, today);
  }

  minimum = clampTarget_(target);
  for (uint8_t week = 0; week < kWeeks; ++week) {
    weekTargets[week] = targets ? (targets[week] > kDaysPerWeek ? kDaysPerWeek : targets[week]) : newWeekTarget();
  }
  // Without a start date the start is guessed from the days: the first done
  // day (no empty week before it is judged), or today with none.
  anchorFromCloud = eraStart != kNoDate;
  heldStart = kNoDate;
  if (anchorFromCloud) {
    anchor = eraStart;
  } else {
    const int32_t first = firstDoneDay_();
    anchor = first != kNoDate ? first : (today != kNoDate ? today : weekStart);
  }
  refreshGrid();
  isFirstWeek = false;
}

HabitCore::RecipeResult HabitCore::applyRecipe(const char* recipeJson,
                                               size_t recipeLength,
                                               int32_t newAnchor,
                                               uint8_t target,
                                               int32_t effectiveWeekStart,
                                               int32_t now) {
  BoardRecipe::Recipe parsed;
  if (!BoardRecipe::parse(recipeJson, recipeLength, parsed)) {
    return RecipeResult::Unsupported;
  }
  // The newest day the board has seen: the cloud clamps the start to the
  // board's today as its snapshot reports it, which a clock a day or two
  // behind (a zone change) has not reached yet.
  const int32_t latest = (today != kNoDate && today > now) ? today : now;
  if (newAnchor == kNoDate || effectiveWeekStart == kNoDate || target < 1 || target > kDaysPerWeek ||
      newAnchor > latest + 1) {
    return RecipeResult::Invalid;
  }
  if (newAnchor > latest) {
    // One day ahead: the sender's zone is already in tomorrow.
    newAnchor = latest;
  }

  const bool goalAdded = isSimple() && parsed.id == BoardRecipe::Id::WeeklyGoal;
  recipe = parsed.id;
  anchor = newAnchor;
  anchorFromCloud = true;
  // Behind the board's clock: the board runs from today until it gets there.
  heldStart = (today != kNoDate && newAnchor > today) ? today : kNoDate;
  minimum = target;

  int32_t affected = (DayLog::mondayOf(now) - DayLog::mondayOf(effectiveWeekStart)) / 7;
  if (affected < 0) {
    affected = 0;
  } else if (affected >= kWeeks) {
    affected = kWeeks - 1;
  }
  const uint8_t goal = newWeekTarget();
  for (int32_t week = 0; week <= affected; ++week) {
    weekTargets[week] = goal;
  }
  // Days already logged this week count towards a goal added mid-week; a
  // new anchor rejudges every week.
  refreshGrid();
  if (goalAdded) {
    // Only for a rollback: older firmware graces the week the goal arrived.
    isFirstWeek = true;
  }
  return RecipeResult::Applied;
}

void HabitCore::render(uint8_t out[BoardLayout::kRows][BoardLayout::kCols]) const {
  BoardLayout::render(recipe, log, judgingStart(), boardToday(), recipe == BoardRecipe::Id::WeeklyGoal ? grid.success : nullptr, out);
}

void ClockJumpGuard::carryRecipe(const char* recipeJson,
                                 size_t recipeLength,
                                 int32_t anchor,
                                 uint8_t target,
                                 int32_t effectiveWeekStart) {
  if (!pending_) {
    return;
  }
  // The saved state's newest day, or the anchor if that is later (sent for
  // the jumped-to date; the saved state then runs from its own today until
  // it reaches it, heldStart).
  int32_t now = saved_.today != kNoDate ? saved_.today : savedReference_;
  if (anchor != kNoDate && anchor > now) {
    now = anchor;
  }
  saved_.applyRecipe(recipeJson, recipeLength, anchor, target, effectiveWeekStart, now);
}

bool ClockJumpGuard::wouldDropDays(const HabitCore& core, int32_t day) const {
  const HabitCore& kept = pending_ ? saved_ : core;
  if (!kept.initialized() || DayLog::isEmpty(kept.log)) {
    return false;
  }
  const int32_t newest = kept.today != kNoDate ? kept.today : kept.log.end;
  if (day > newest + kForwardJumpDays) {
    return true;
  }
  for (int32_t lost = kept.log.end; lost > day && DayLog::contains(kept.log, lost); --lost) {
    if (DayLog::get(kept.log, lost)) {
      return true;
    }
  }
  return false;
}

bool ClockJumpGuard::isBehind(const HabitCore& core, int32_t day) const {
  const HabitCore& kept = pending_ ? saved_ : core;
  const int32_t newest = kept.today != kNoDate ? kept.today : kept.log.end;
  return kept.initialized() && newest != kNoDate && day + HabitCore::kClockCorrectionDays < newest;
}

ClockJumpGuard::Step ClockJumpGuard::observe(HabitCore& core, int32_t now, uint32_t monotonicMs) {
  if (pending_) {
    if (now <= savedReference_ + kForwardJumpDays) {
      core = saved_;
      pending_ = false;
      return Step::Corrected;
    }
    if (now < candidate_ - 1 || now > candidate_ + 2) {
      candidate_ = now;
      sinceMs_ = monotonicMs;
      return Step::Pending;
    }
    if (now > candidate_) {
      candidate_ = now;
    }
    if (monotonicMs - sinceMs_ >= kConfirmMs) {
      pending_ = false;
      return Step::Confirmed;
    }
    return Step::Pending;
  }
  if (!core.initialized() || DayLog::isEmpty(core.log)) {
    return Step::Normal;
  }
  const int32_t reference = core.today != kNoDate ? core.today : core.log.end;
  if (reference == kNoDate || now <= reference + kForwardJumpDays) {
    return Step::Normal;
  }
  saved_ = core;
  savedReference_ = reference;
  candidate_ = now;
  sinceMs_ = monotonicMs;
  pending_ = true;
  return Step::Pending;
}
