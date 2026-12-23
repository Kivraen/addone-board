#include "habit_store.h"

#include <string.h>

using DayLog::kNoDate;

namespace HabitStore {
namespace {

constexpr const char* kCoreKey = "hcore";
constexpr const char* kMarkKey = "gridMark";
constexpr const char* kRecipeKey = "recipe";
constexpr const char* kGridKey = "grid";
constexpr const char* kWeekStartKey = "weekStart";
constexpr const char* kMinimumKey = "minimum";
constexpr const char* kWeekTargetsKey = "weekTgts";
constexpr const char* kFirstWeekKey = "firstWeek";
constexpr const char* kRevisionKey = "revision";
// Written by the first recipe build (before "hcore"); read once if present.
constexpr const char* kEarlyDayLogKey = "dayLog";
constexpr const char* kEarlyAnchorKey = "anchor";

constexpr uint8_t kCoreVersion = 1;
constexpr uint8_t kFlagFirstWeek = 1;
constexpr uint8_t kFlagAnchorFromCloud = 2;
// Written by firmware that judges every week itself (2026-12-14 on): a
// guessed start was already settled against older firmware's lights, and
// the stored lights are this firmware's own, so it is not settled again
// (settling at every boot would creep past a dark week inside the history).
constexpr uint8_t kFlagJudgedHere = 4;

struct CoreBlob {
  uint8_t version;
  uint8_t minimum;
  uint8_t flags;
  uint8_t heldBack;  // days heldStart is before anchor (0 = none); was reserved, older firmware wrote 0
  int32_t weekStart;
  int32_t anchor;
  int32_t today;
  uint32_t revision;
  DayLog::Log log;
  int8_t success[HabitCore::kWeeks];
  uint8_t weekTargets[HabitCore::kWeeks];
  uint8_t pad[2];
};
static_assert(sizeof(CoreBlob) == 100, "hcore layout changed: bump kCoreVersion");

// Older firmware's HabitTracker::WeekDate.
struct LegacyWeekStart {
  int32_t year;
  int32_t month;
  int32_t day;
};
static_assert(sizeof(LegacyWeekStart) == 12, "weekStart layout");

struct Legacy {
  HabitCore::WeeklyGrid grid;
  LegacyWeekStart weekStart;
  uint8_t minimum;
  uint8_t weekTargets[HabitCore::kWeeks];
  uint8_t firstWeek;
  uint32_t revision;
};

uint32_t legacyCrc(const Legacy& legacy) {
  uint32_t crc = crc32(reinterpret_cast<const uint8_t*>(&legacy.grid), sizeof(legacy.grid));
  crc = crc32(reinterpret_cast<const uint8_t*>(&legacy.weekStart), sizeof(legacy.weekStart), crc);
  crc = crc32(&legacy.minimum, 1, crc);
  crc = crc32(legacy.weekTargets, sizeof(legacy.weekTargets), crc);
  crc = crc32(&legacy.firstWeek, 1, crc);
  const uint8_t revision[4] = {static_cast<uint8_t>(legacy.revision), static_cast<uint8_t>(legacy.revision >> 8),
                               static_cast<uint8_t>(legacy.revision >> 16), static_cast<uint8_t>(legacy.revision >> 24)};
  crc = crc32(revision, sizeof(revision), crc);
  // Never 0: 0 marks "being written".
  return crc == 0 ? 1 : crc;
}

int32_t legacyDay(const LegacyWeekStart& date) {
  if (!DayLog::isValidCivil(date.year, date.month, date.day)) {
    return kNoDate;
  }
  return DayLog::fromCivil(date.year, date.month, date.day);
}

uint8_t clampMinimum(uint8_t value) {
  return (value < 1 || value > HabitCore::kDaysPerWeek) ? HabitCore::kDefaultMinimum : value;
}

void copyTargets(HabitCore& core, const uint8_t* targets) {
  for (uint8_t week = 0; week < HabitCore::kWeeks; ++week) {
    core.weekTargets[week] = targets[week] > HabitCore::kDaysPerWeek ? HabitCore::kDaysPerWeek : targets[week];
  }
}

void applyLegacyValues(HabitCore& core, const Legacy& legacy, bool hasTargets) {
  core.minimum = clampMinimum(legacy.minimum);
  if (hasTargets) {
    copyTargets(core, legacy.weekTargets);
  } else {
    for (uint8_t week = 0; week < HabitCore::kWeeks; ++week) {
      core.weekTargets[week] = core.newWeekTarget();
    }
  }
  core.isFirstWeek = legacy.firstWeek != 0;
}

} // namespace

uint32_t crc32(const uint8_t* data, size_t length, uint32_t crc) {
  crc = ~crc;
  for (size_t index = 0; index < length; ++index) {
    crc ^= data[index];
    for (uint8_t bit = 0; bit < 8; ++bit) {
      crc = (crc >> 1) ^ (0xEDB88320U & (0U - (crc & 1U)));
    }
  }
  return ~crc;
}

bool load(HabitKv& kv, State& out) {
  out = State{};
  HabitCore& core = out.core;

  char recipeText[BoardRecipe::kMaxJsonBytes + 1];
  const bool hasRecipe = kv.isKey(kRecipeKey);
  if (!hasRecipe || !kv.getString(kRecipeKey, recipeText, sizeof(recipeText))) {
    recipeText[0] = '\0';
  }

  CoreBlob blob;
  const bool hasCore = kv.getBlob(kCoreKey, &blob, sizeof(blob)) && blob.version == kCoreVersion;

  Legacy legacy;
  memset(&legacy, 0, sizeof(legacy));
  legacy.minimum = HabitCore::kDefaultMinimum;
  legacy.firstWeek = 1;
  const bool hasGrid = kv.getBlob(kGridKey, &legacy.grid, sizeof(legacy.grid));
  const bool hasWeekStart = kv.getBlob(kWeekStartKey, &legacy.weekStart, sizeof(legacy.weekStart));
  const int32_t legacyWeekStart = hasWeekStart ? legacyDay(legacy.weekStart) : kNoDate;
  kv.getU8(kMinimumKey, legacy.minimum);
  const bool hasTargets = kv.getBlob(kWeekTargetsKey, legacy.weekTargets, sizeof(legacy.weekTargets));
  kv.getU8(kFirstWeekKey, legacy.firstWeek);
  kv.getU32(kRevisionKey, legacy.revision);
  uint32_t mark = 0;
  const bool hasMark = kv.getU32(kMarkKey, mark);

  const bool hasLegacyDays = hasGrid && legacyWeekStart != kNoDate;
  core.recipe = HabitCore::startingRecipe(
      hasRecipe, recipeText, strlen(recipeText), hasCore || hasLegacyDays, out.recipeFallback);
  out.recipeDirty = !hasRecipe;

  if (hasCore) {
    core.minimum = clampMinimum(blob.minimum);
    core.isFirstWeek = (blob.flags & kFlagFirstWeek) != 0;
    core.anchorFromCloud = (blob.flags & kFlagAnchorFromCloud) != 0;
    core.weekStart = blob.weekStart;
    core.anchor = blob.anchor;
    core.heldStart = (blob.heldBack != 0 && blob.anchor != kNoDate) ? blob.anchor - blob.heldBack : kNoDate;
    core.today = blob.today;
    // heldBack is capped at 255 days: a longer hold must not come back later
    // than today, or today's press would be before the judging start again.
    if (core.heldStart != kNoDate && core.today != kNoDate && core.heldStart > core.today) {
      core.heldStart = core.today;
    }
    core.log = blob.log;
    memcpy(core.grid.success, blob.success, sizeof(core.grid.success));
    copyTargets(core, blob.weekTargets);
    out.revision = blob.revision;

    const bool olderFirmwareWrote =
        hasLegacyDays && hasMark && mark != 0 && mark != legacyCrc(legacy);
    if (!olderFirmwareWrote) {
      // The stored lights are not trusted: every week is judged again from
      // the day log (the log covers all 21 columns). On the first boot after
      // earlier recipe firmware, a start the board only guessed is settled
      // against the lights that firmware stored, so no week they left dark
      // turns red (it stored column 20's Monday as the start). Once.
      if ((blob.flags & kFlagJudgedHere) == 0) {
        core.settleGuessedAnchorFromStoredLights();
      }
      core.refreshGrid();
      return false;
    }
    // A rollback ran in between: its grid and goals are the newest.
    applyLegacyValues(core, legacy, hasTargets);
    if (legacy.revision > out.revision) {
      out.revision = legacy.revision;
    }
    core.weekStart = legacyWeekStart;
    core.migrateFromGrid(legacy.grid, legacyWeekStart);
    return true;
  }

  // First boot of this firmware, or a factory-fresh board.
  applyLegacyValues(core, legacy, hasTargets);
  out.revision = legacy.revision;
  DayLog::Log earlyLog;
  if (kv.getBlob(kEarlyDayLogKey, &earlyLog, sizeof(earlyLog))) {
    core.log = earlyLog;
  }
  int32_t earlyAnchor = kNoDate;
  if (kv.getI32(kEarlyAnchorKey, earlyAnchor)) {
    core.anchor = earlyAnchor;
  }
  if (legacyWeekStart == kNoDate) {
    return false;
  }
  core.weekStart = legacyWeekStart;
  if (hasGrid) {
    core.migrateFromGrid(legacy.grid, legacyWeekStart);
  } else {
    core.refreshGrid();
  }
  return true;
}

bool persist(HabitKv& kv, const HabitCore& core, uint32_t revision, bool writeRecipe) {
  bool ok = true;
  if (writeRecipe) {
    ok = kv.putString(kRecipeKey, BoardRecipe::toJson(core.recipe)) && ok;
  }

  CoreBlob blob;
  memset(&blob, 0, sizeof(blob));
  blob.version = kCoreVersion;
  blob.minimum = core.minimum;
  blob.flags = static_cast<uint8_t>((core.isFirstWeek ? kFlagFirstWeek : 0) |
                                    (core.anchorFromCloud ? kFlagAnchorFromCloud : 0) | kFlagJudgedHere);
  if (core.heldStart != kNoDate && core.anchor != kNoDate && core.heldStart < core.anchor) {
    // At most 255 days back (the day log holds 256).
    const int32_t back = core.anchor - core.heldStart;
    blob.heldBack = static_cast<uint8_t>(back > 255 ? 255 : back);
  }
  blob.weekStart = core.weekStart;
  blob.anchor = core.anchor;
  blob.today = core.today;
  blob.revision = revision;
  blob.log = core.log;
  memcpy(blob.success, core.grid.success, sizeof(blob.success));
  memcpy(blob.weekTargets, core.weekTargets, sizeof(blob.weekTargets));
  ok = kv.putBlob(kCoreKey, &blob, sizeof(blob)) && ok;

  Legacy legacy;
  memset(&legacy, 0, sizeof(legacy));
  legacy.grid = core.grid;
  if (core.weekStart != kNoDate) {
    int year = 0;
    int month = 0;
    int day = 0;
    DayLog::toCivil(core.weekStart, year, month, day);
    legacy.weekStart.year = year;
    legacy.weekStart.month = month;
    legacy.weekStart.day = day;
  }
  legacy.minimum = core.minimum;
  memcpy(legacy.weekTargets, core.weekTargets, sizeof(legacy.weekTargets));
  legacy.firstWeek = core.isFirstWeek ? 1 : 0;
  legacy.revision = revision;

  ok = kv.putU32(kMarkKey, 0) && ok;
  ok = kv.putBlob(kGridKey, &legacy.grid, sizeof(legacy.grid)) && ok;
  ok = kv.putBlob(kWeekStartKey, &legacy.weekStart, sizeof(legacy.weekStart)) && ok;
  ok = kv.putU8(kMinimumKey, legacy.minimum) && ok;
  ok = kv.putBlob(kWeekTargetsKey, legacy.weekTargets, sizeof(legacy.weekTargets)) && ok;
  ok = kv.putU8(kFirstWeekKey, legacy.firstWeek) && ok;
  ok = kv.putU32(kRevisionKey, legacy.revision) && ok;
  ok = kv.putU32(kMarkKey, legacyCrc(legacy)) && ok;
  return ok;
}

bool commit(HabitKv& kv, HabitCore& core, uint32_t& revision, const HabitCore& next, bool writeRecipe) {
  if (!persist(kv, next, revision + 1, writeRecipe)) {
    return false;
  }
  core = next;
  revision++;
  return true;
}

} // namespace HabitStore
