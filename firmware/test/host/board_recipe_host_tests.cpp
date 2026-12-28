// Host tests for board recipes: the day log, recipe validation, the two
// layouts and the habit core (Docs/plans/board-recipes-design.md, "Contract
// (v1)"). Run: firmware/test/host/run.sh
// Arguments: the fixture folder (tests/fixtures).

#include <cstdio>
#include <cstring>
#include <fstream>
#include <functional>
#include <sstream>
#include <string>
#include <vector>

#include "board_layout.h"
#include "board_recipe.h"
#include "day_log.h"
#include "habit_core.h"
#include "habit_store.h"
#include "local_setup.h"
#include <map>
#include <cstdlib>
#include "mini_json.h"

namespace {

int gChecks = 0;
int gFailures = 0;
std::string gCurrentTest;
std::string gFixtureDir;

#define CHECK(condition)                                                                       \
  do {                                                                                         \
    ++gChecks;                                                                                 \
    if (!(condition)) {                                                                        \
      ++gFailures;                                                                             \
      std::printf("  FAIL %s: %s (%s:%d)\n", gCurrentTest.c_str(), #condition, __FILE__, __LINE__); \
    }                                                                                          \
  } while (0)

#define CHECK_CASE(condition, name)                                                            \
  do {                                                                                         \
    ++gChecks;                                                                                 \
    if (!(condition)) {                                                                        \
      ++gFailures;                                                                             \
      std::printf("  FAIL %s [%s]: %s (%s:%d)\n", gCurrentTest.c_str(), (name).c_str(), #condition, __FILE__, __LINE__); \
    }                                                                                          \
  } while (0)

struct TestCase {
  const char* name;
  std::function<void()> body;
};

std::vector<TestCase>& registry() {
  static std::vector<TestCase> tests;
  return tests;
}

struct Registrar {
  Registrar(const char* name, std::function<void()> body) { registry().push_back({name, body}); }
};

#define TEST(name)                                     \
  void name();                                         \
  Registrar registrar_##name(#name, name);             \
  void name()

using BoardRecipe::Id;
using DayLog::kNoDate;

int32_t day(const char* text) {
  int32_t value = kNoDate;
  if (!DayLog::parseDate(text, value)) {
    std::printf("  bad date in test: %s\n", text);
  }
  return value;
}

std::string dateText(int32_t value) {
  char out[11];
  DayLog::formatDate(value, out);
  return out;
}

Id recipeId(const std::string& name) {
  return name == "weekly_goal" ? Id::WeeklyGoal : Id::Simple;
}

int intOf(const MiniJson::Value& value) {
  return std::atoi(value.text.c_str());
}

std::vector<MiniJson::Value> loadCases(const std::string& relative) {
  std::ifstream file(gFixtureDir + "/" + relative);
  std::stringstream buffer;
  buffer << file.rdbuf();
  const std::string text = buffer.str();
  if (text.empty()) {
    ++gFailures;
    std::printf("  FAIL cannot read fixture %s\n", relative.c_str());
    return {};
  }
  MiniJson::Parser parser(text);
  return parser.parse()["cases"].items;
}

std::vector<std::string> pictureRows(const uint8_t cells[BoardLayout::kRows][BoardLayout::kCols]) {
  std::vector<std::string> rows;
  static const char kChars[] = {'.', '#', 'S', 'F'};
  for (uint8_t row = 0; row < BoardLayout::kRows; ++row) {
    std::string line;
    for (uint8_t col = 0; col < BoardLayout::kCols; ++col) {
      line += kChars[cells[row][col] & 3];
    }
    rows.push_back(line);
  }
  return rows;
}

bool sameState(const HabitCore& a, const HabitCore& b) {
  return std::memcmp(a.log.bits, b.log.bits, sizeof(a.log.bits)) == 0 && a.log.end == b.log.end &&
         std::memcmp(&a.grid, &b.grid, sizeof(a.grid)) == 0 &&
         std::memcmp(a.weekTargets, b.weekTargets, sizeof(a.weekTargets)) == 0 && a.weekStart == b.weekStart &&
         a.anchor == b.anchor && a.minimum == b.minimum && a.isFirstWeek == b.isFirstWeek && a.recipe == b.recipe;
}

// --- Fixtures ----------------------------------------------------------------

TEST(fixture_layout_cells) {
  for (const auto& entry : loadCases("board-layout/cells.json")) {
    const std::string name = entry["name"].str();
    const auto& in = entry["input"];
    const auto& expected = entry["expected"];
    const Id id = recipeId(in["recipe"].str());
    const int32_t anchor = day(in["anchor"].str().c_str());
    const int32_t today = day(in["today"].str().c_str());
    const int32_t target = day(in["day"].str().c_str());
    uint8_t row = 99;
    uint8_t col = 99;
    const bool drawn = BoardLayout::cellForDay(id, anchor, today, target, row, col);
    CHECK_CASE(drawn == expected["drawn"].boolean, name);
    if (drawn && expected["drawn"].boolean) {
      CHECK_CASE(row == intOf(expected["row"]), name);
      CHECK_CASE(col == intOf(expected["col"]), name);
      if (target <= today && (id == Id::WeeklyGoal || target >= anchor)) {
        int32_t back = kNoDate;
        CHECK_CASE(BoardLayout::dayForCell(id, anchor, today, row, col, back) && back == target, name);
      }
    }
  }
}

TEST(fixture_week_status) {
  for (const auto& entry : loadCases("board-layout/week-status.json")) {
    const std::string name = entry["name"].str();
    const auto& in = entry["input"];
    const int8_t status = BoardLayout::weekStatus(static_cast<uint8_t>(intOf(in["done_mask"])),
                                                  static_cast<uint8_t>(intOf(in["in_era_mask"])),
                                                  static_cast<uint8_t>(intOf(in["target"])),
                                                  in["current_week"].boolean);
    CHECK_CASE(status == intOf(entry["expected"]["status"]), name);
  }
}

TEST(fixture_layout_pictures) {
  for (const auto& entry : loadCases("board-layout/pictures.json")) {
    const std::string name = entry["name"].str();
    const auto& in = entry["input"];
    const Id id = recipeId(in["recipe"].str());
    const int32_t anchor = day(in["anchor"].str().c_str());
    const int32_t today = day(in["today"].str().c_str());
    const auto& log = in["day_log"];
    DayLog::Log decoded;
    CHECK_CASE(DayLog::decodeWindow(log["bits"].str().c_str(), day(log["end"].str().c_str()),
                                    static_cast<uint16_t>(intOf(log["n"])), decoded),
               name);
    uint8_t targets[21] = {};
    if (in.has("week_targets")) {
      for (size_t index = 0; index < 21; ++index) {
        targets[index] = static_cast<uint8_t>(intOf(in["week_targets"].items[index]));
      }
    }
    int8_t status[21];
    BoardLayout::computeWeekStatus(decoded, anchor, today, targets, status);
    uint8_t cells[BoardLayout::kRows][BoardLayout::kCols];
    BoardLayout::render(id, decoded, anchor, today, status, cells);
    const std::vector<std::string> rows = pictureRows(cells);
    for (size_t row = 0; row < rows.size(); ++row) {
      CHECK_CASE(rows[row] == entry["expected"]["rows"].items[row].str(), name + " row " + std::to_string(row));
    }
  }
}

TEST(fixture_recipes) {
  for (const auto& entry : loadCases("board-recipe/recipes.json")) {
    const std::string name = entry["name"].str();
    const std::string json = entry["input"]["json"].str();
    BoardRecipe::Recipe recipe;
    const bool valid = BoardRecipe::parse(json.c_str(), json.size(), recipe);
    CHECK_CASE(valid == entry["expected"]["valid"].boolean, name);
    if (valid && entry["expected"]["valid"].boolean) {
      CHECK_CASE(std::string(BoardRecipe::idName(recipe.id)) == entry["expected"]["id"].str(), name);
    }
  }
}

TEST(fixture_day_log) {
  for (const auto& entry : loadCases("board-recipe/day-log.json")) {
    const std::string name = entry["name"].str();
    const auto& in = entry["input"];
    const int n = intOf(in["n"]);
    if (entry["expected"]["valid"].boolean) {
      const int32_t end = day(in["end"].str().c_str());
      DayLog::Log log;
      DayLog::clear(log, end);
      for (const auto& done : in["done_days"].items) {
        CHECK_CASE(DayLog::set(log, day(done.str().c_str()), true), name);
      }
      char hex[2 * 32 + 1];
      CHECK_CASE(DayLog::encodeWindow(log, end, static_cast<uint16_t>(n), hex, sizeof(hex)), name);
      CHECK_CASE(std::string(hex) == entry["expected"]["bits"].str(), name);
      DayLog::Log back;
      CHECK_CASE(DayLog::decodeWindow(hex, end, static_cast<uint16_t>(n), back), name);
      CHECK_CASE(std::memcmp(back.bits, log.bits, sizeof(log.bits)) == 0, name);
      // A name that says "N days back" means what it says.
      const size_t at = name.find(" days back");
      if (at != std::string::npos && in["done_days"].items.size() == 1) {
        const size_t start = name.rfind(' ', at - 1) == std::string::npos ? 0 : name.rfind(' ', at - 1) + 1;
        const int stated = std::atoi(name.substr(start, at - start).c_str());
        CHECK_CASE(end - day(in["done_days"].items[0].str().c_str()) == stated, name);
      }
    } else {
      int32_t end = kNoDate;
      DayLog::parseDate(in["end"].str().c_str(), end);
      DayLog::Log out;
      const bool decoded = end != kNoDate && n >= 0 && n <= 0xffff &&
                           DayLog::decodeWindow(in["bits"].str().c_str(), end, static_cast<uint16_t>(n), out);
      CHECK_CASE(!decoded, name);
    }
  }
}

// --- Day log -----------------------------------------------------------------

TEST(civil_dates_and_leap_days) {
  CHECK(DayLog::fromCivil(1970, 1, 1) == 0);
  CHECK(DayLog::fromCivil(2000, 3, 1) - DayLog::fromCivil(2000, 2, 28) == 2);  // 2000 is leap
  CHECK(DayLog::fromCivil(2100, 3, 1) - DayLog::fromCivil(2100, 2, 28) == 1);  // 2100 is not
  CHECK(DayLog::isValidCivil(2028, 2, 29));
  CHECK(!DayLog::isValidCivil(2027, 2, 29));
  CHECK(!DayLog::isValidCivil(2100, 2, 29));
  CHECK(DayLog::isValidCivil(2000, 2, 29));
  CHECK(DayLog::weekdayMonday0(day("2026-12-13")) == 6);  // a Sunday
  CHECK(DayLog::weekdayMonday0(day("2026-12-14")) == 0);
  CHECK(DayLog::mondayOf(day("2028-03-01")) == day("2028-02-28"));
  int32_t parsed = 0;
  CHECK(!DayLog::parseDate("2026-2-03", parsed));
  CHECK(!DayLog::parseDate("2026-02-30", parsed));
  CHECK(!DayLog::parseDate("2026-02-03x", parsed));
  // Every day of 2000..2199 round-trips.
  bool roundTrips = true;
  for (int32_t value = DayLog::fromCivil(2000, 1, 1); value <= DayLog::fromCivil(2199, 12, 31); ++value) {
    int y = 0;
    int m = 0;
    int d = 0;
    DayLog::toCivil(value, y, m, d);
    if (!DayLog::isValidCivil(y, m, d) || DayLog::fromCivil(y, m, d) != value || dateText(value).size() != 10) {
      roundTrips = false;
      break;
    }
  }
  CHECK(roundTrips);
  CHECK(dateText(day("2028-02-29")) == "2028-02-29");
}

TEST(day_log_wraps_after_256_days) {
  DayLog::Log log;
  const int32_t start = day("2026-01-01");
  DayLog::clear(log, start);
  CHECK(DayLog::set(log, start, true));
  CHECK(!DayLog::set(log, start + 1, true));    // after the newest day
  CHECK(DayLog::set(log, start - 255, true));    // the oldest slot
  CHECK(!DayLog::set(log, start - 256, true));   // outside
  DayLog::advance(log, start + 100);
  CHECK(DayLog::get(log, start));
  CHECK(!DayLog::get(log, start - 255));         // scrolled off
  CHECK(!DayLog::get(log, start + 50));          // came into range clear
  DayLog::advance(log, start + 255);
  CHECK(DayLog::get(log, start));                // index 255 now
  DayLog::advance(log, start + 256);
  CHECK(!DayLog::get(log, start));
  DayLog::set(log, start + 256, true);
  DayLog::advance(log, start + 256 + 400);       // a long time off: all clear
  CHECK(!DayLog::get(log, start + 256));
  bool allClear = true;
  for (uint8_t byte : log.bits) {
    allClear = allClear && byte == 0;
  }
  CHECK(allClear);
  CHECK(log.end == start + 656);
}

TEST(day_log_zone_moved_back_clears_nothing) {
  DayLog::Log log;
  const int32_t today = day("2026-06-10");
  DayLog::clear(log, today);
  DayLog::set(log, today, true);
  DayLog::set(log, today - 1, true);
  const DayLog::Log before = log;
  DayLog::advance(log, today - 1);  // the clock went back a day
  CHECK(log.end == today);
  CHECK(std::memcmp(before.bits, log.bits, sizeof(log.bits)) == 0);
  CHECK(DayLog::get(log, today));
  DayLog::advance(log, today);      // and forward again: still there
  CHECK(DayLog::get(log, today));
  CHECK(DayLog::get(log, today - 1));
  DayLog::advance(log, today + 1);
  CHECK(!DayLog::get(log, today + 1));
  CHECK(DayLog::get(log, today));
}

// --- Habit core ----------------------------------------------------------------

// The old firmware's stored "grid" blob (bool days[7][21], int8 success[21]):
// 168 bytes from a board on a Thursday, column 0 = the week of 2026-06-08.
const char* kLegacyGridHex =
    "010100000000000101010001010101000001000100010100000101010101010100010100000001000101"
    "000101000001000100000101000000010000000000010000000100010000010001010101010100010000"
    "000001010001000100000101010001010000000101000001000001000000000100010000000101010101"
    "0000010101000100010100000100000101010000010101010001010101010101010101010101010001ff";

HabitCore::WeeklyGrid legacyGrid() {
  HabitCore::WeeklyGrid grid;
  static_assert(sizeof(HabitCore::WeeklyGrid) == 168, "stored grid layout changed");
  uint8_t bytes[168];
  for (size_t index = 0; index < 168; ++index) {
    unsigned value = 0;
    std::sscanf(kLegacyGridHex + index * 2, "%2x", &value);
    bytes[index] = static_cast<uint8_t>(value);
  }
  std::memcpy(&grid, bytes, sizeof(grid));
  return grid;
}

// What the old firmware drew from its grid (board_renderer.cpp before
// recipes): days at (weekday, week), the status row from success.
std::vector<std::string> legacyPicture(const HabitCore::WeeklyGrid& grid) {
  uint8_t cells[BoardLayout::kRows][BoardLayout::kCols] = {};
  for (uint8_t week = 0; week < 21; ++week) {
    for (uint8_t d = 0; d < 7; ++d) {
      if (grid.days[d][week]) {
        cells[d][week] = BoardLayout::Day;
      }
    }
    if (grid.success[week] > 0) {
      cells[7][week] = BoardLayout::WeekSuccess;
    } else if (grid.success[week] == 0) {
      cells[7][week] = BoardLayout::WeekFail;
    }
  }
  return pictureRows(cells);
}

// The app's status row, ported line by line from lib/board.ts
// buildBoardCells (Goal) and resolveFirstWeekGrace, written apart from
// BoardLayout::weekStatus so the two can be compared. days[row][col] as the
// app's days[col][row]; column 0 is this week, todayRow its last visible day.
// '.' dark, 'G' week met, 'R' week missed.
std::string appStatusRow(const bool days[7][21], int32_t currentMonday, int todayRow, int32_t habitStart,
                         const uint8_t targets[21]) {
  std::string row;
  for (int col = 0; col < 21; ++col) {
    const bool isPastWeek = col > 0;
    const int visibleDays = isPastWeek ? 7 : todayRow + 1;
    int completed = 0;
    int visibleInEraDays = 0;
    for (int r = 0; r < 7; ++r) {
      if (r >= visibleDays) {
        continue;
      }
      const int32_t localDate = currentMonday - 7 * col + r;
      if (habitStart != kNoDate && localDate < habitStart) {
        continue;
      }
      visibleInEraDays += 1;
      if (days[r][col]) {
        completed += 1;
      }
    }
    char cell = '.';
    if (visibleInEraDays > 0) {
      const int target = targets[col];
      // resolveFirstWeekGrace: the start week is dark when the days from the
      // start to Sunday are fewer than the goal.
      const bool grace = isPastWeek && visibleInEraDays < 7 && visibleInEraDays < target;
      if (target == 0) {
        cell = '.';
      } else if (completed >= target) {
        cell = 'G';
      } else if (isPastWeek && !grace) {
        cell = 'R';
      }
    }
    row += cell;
  }
  return row;
}

// The app's status row for what the board would report (board_days,
// week_targets, its anchor as the habit start, its today).
std::string appStatusRowFor(const HabitCore& core) {
  uint8_t targets[21];
  bool days[7][21];
  for (uint8_t week = 0; week < 21; ++week) {
    targets[week] = core.weekTarget(week);
    for (uint8_t d = 0; d < 7; ++d) {
      days[d][week] = core.isDone(core.weekStart - 7 * week + d);
    }
  }
  return appStatusRow(days, core.weekStart, DayLog::weekdayMonday0(core.boardToday()), core.anchor, targets);
}

std::string boardStatusRow(const HabitCore& core) {
  uint8_t cells[BoardLayout::kRows][BoardLayout::kCols];
  core.render(cells);
  std::string row;
  for (uint8_t col = 0; col < 21; ++col) {
    row += cells[7][col] == BoardLayout::WeekSuccess ? 'G' : cells[7][col] == BoardLayout::WeekFail ? 'R' : '.';
  }
  return row;
}

std::vector<std::string> dayRows(const std::vector<std::string>& picture) {
  return std::vector<std::string>(picture.begin(), picture.begin() + 7);
}

TEST(board_defaults) {
  bool fallback = true;
  CHECK(HabitCore::startingRecipe(false, "", 0, false, fallback) == Id::Simple && !fallback);  // factory-fresh
  CHECK(HabitCore::startingRecipe(false, "", 0, true, fallback) == Id::WeeklyGoal && !fallback);  // upgraded
  CHECK(HabitCore::startingRecipe(true, BoardRecipe::kWeeklyGoalJson, std::strlen(BoardRecipe::kWeeklyGoalJson), false,
                                  fallback) == Id::WeeklyGoal &&
        !fallback);
  const char* future = "{\"v\":2,\"id\":\"monthly\"}";
  CHECK(HabitCore::startingRecipe(true, future, std::strlen(future), true, fallback) == Id::Simple && fallback);
}

TEST(old_board_upgrade_draws_the_same_picture) {
  const HabitCore::WeeklyGrid legacy = legacyGrid();
  const int32_t weekStart = day("2026-06-08");
  const int32_t thursday = day("2026-06-11");

  HabitCore core;
  bool fallback = false;
  core.recipe = HabitCore::startingRecipe(false, "", 0, true, fallback);
  core.minimum = 3;
  for (uint8_t week = 0; week < 21; ++week) {
    core.weekTargets[week] = 3;
  }
  core.isFirstWeek = false;
  core.weekStart = weekStart;
  core.migrateFromGrid(legacy, weekStart);
  core.checkWeekBoundary(thursday);
  CHECK(core.weekStart == weekStart);  // same week: no column moved

  uint8_t cells[BoardLayout::kRows][BoardLayout::kCols];
  core.render(cells);
  const std::vector<std::string> expected = legacyPicture(legacy);
  // Every day is drawn as before; the status row is judged by the app's rule.
  CHECK(dayRows(pictureRows(cells)) == dayRows(expected));
  CHECK(boardStatusRow(core) == appStatusRowFor(core));
  // This grid's oldest column holds Tuesday to Sunday but was stored dark
  // (older firmware could not leave a week that started on a Tuesday press
  // unjudged); its era starts that Tuesday and it is judged. Every other
  // light is as the old board stored it.
  CHECK(core.anchor == weekStart - 140 + 1);
  CHECK(std::memcmp(core.grid.days, legacy.days, sizeof(legacy.days)) == 0);
  CHECK(std::memcmp(core.grid.success, legacy.success, 20) == 0);
  CHECK(core.grid.success[20] == 1);
  // Every old cell kept its date.
  CHECK(core.isDone(weekStart) == legacy.days[0][0]);
  CHECK(core.isDone(weekStart - 140 + 6) == legacy.days[6][20]);
  // Days from the era start stay editable; before it the board waits for the
  // start date from the cloud.
  bool changed = false;
  CHECK(core.setDay(weekStart - 140 + 1, !legacy.days[1][20], thursday, changed) && changed);
  CHECK(!core.setDay(weekStart - 140, true, thursday, changed));

  // A second boot (log already stored) lays the same grid over: no change.
  HabitCore again = core;
  again.migrateFromGrid(core.grid, weekStart);
  CHECK(sameState(again, core));

  // Next Monday the columns move exactly as before.
  HabitCore later = core;
  later.checkWeekBoundary(day("2026-06-15"));
  for (uint8_t d = 0; d < 7; ++d) {
    CHECK(later.grid.days[d][1] == core.grid.days[d][0]);
    CHECK(!later.grid.days[d][0]);
  }
  CHECK(later.grid.success[1] == ((legacy.days[0][0] + legacy.days[1][0] + legacy.days[2][0] + legacy.days[3][0]) >= 3 ? 1 : 0));
  CHECK(boardStatusRow(later) == appStatusRowFor(later));
}

TEST(rollback_then_upgrade_keeps_old_firmware_edits) {
  const HabitCore::WeeklyGrid legacy = legacyGrid();
  const int32_t weekStart = day("2026-06-08");
  HabitCore core;
  core.recipe = Id::WeeklyGoal;
  core.isFirstWeek = false;  // an old board long past its first week
  core.minimum = 3;
  for (uint8_t week = 0; week < 21; ++week) core.weekTargets[week] = 3;
  core.weekStart = weekStart;
  core.migrateFromGrid(legacy, weekStart);
  // Old firmware ran a week later and recorded a day the log has not seen.
  HabitCore::WeeklyGrid newer{};
  for (uint8_t week = 1; week < 21; ++week) {
    for (uint8_t d = 0; d < 7; ++d) {
      newer.days[d][week] = legacy.days[d][week - 1];
    }
    newer.success[week] = legacy.success[week - 1];
  }
  newer.days[0][0] = true;
  newer.success[0] = -1;
  // At that week change older firmware judged the week that ended.
  int lastWeekDone = 0;
  for (uint8_t d = 0; d < 7; ++d) lastWeekDone += newer.days[d][1] ? 1 : 0;
  newer.success[1] = lastWeekDone >= 3 ? 1 : 0;
  core.migrateFromGrid(newer, weekStart + 7);
  CHECK(core.isDone(weekStart + 7));
  CHECK(std::memcmp(core.grid.days, newer.days, sizeof(newer.days)) == 0);
  // The lights are judged again from the days. The guessed start is
  // settled against the newer grid (never earlier): the old grid's oldest
  // column has scrolled away, and no light the newer grid shows changes.
  CHECK(core.anchor >= weekStart - 140 + 1);
  for (uint8_t week = 1; week < 21; ++week) {
    CHECK(core.grid.success[week] == newer.success[week]);
  }
  CHECK(boardStatusRow(core) == appStatusRowFor(core));
}

TEST(fresh_board_is_simple_and_scrolls_on_day_169) {
  const int32_t anchor = day("2026-03-04");
  HabitCore core;
  core.clearToDefaults(anchor);
  CHECK(core.recipe == Id::Simple);
  CHECK(core.anchor == anchor);
  core.anchorFromCloud = true;  // the era start, as the cloud sends it
  for (uint8_t week = 0; week < 21; ++week) {
    CHECK(core.weekTargets[week] == 0);
  }
  // Every other day (n odd) for 169 days, as the pictures fixture.
  for (int32_t n = 0; n <= 168; ++n) {
    core.checkWeekBoundary(anchor + n);
    if (n % 2 == 1) {
      bool done = false;
      CHECK(core.toggleToday(anchor + n, done) && done);
    }
    CHECK(core.currentWeekSuccess() == -1);  // no goal: never a weekly success
  }
  uint8_t cells[BoardLayout::kRows][BoardLayout::kCols];
  core.render(cells);
  const std::vector<std::string> rows = pictureRows(cells);
  bool found = false;
  for (const auto& entry : loadCases("board-layout/pictures.json")) {
    if (entry["name"].str().find("day 169") == std::string::npos) {
      continue;
    }
    found = true;
    for (size_t row = 0; row < 8; ++row) {
      CHECK(rows[row] == entry["expected"]["rows"].items[row].str());
    }
  }
  CHECK(found);
  // The days that scrolled off are still in the log.
  CHECK(core.isDone(anchor + 1));
}

TEST(switching_both_ways_mid_week) {
  const int32_t monday = day("2026-06-08");
  HabitCore core;
  core.recipe = Id::WeeklyGoal;
  core.initEmpty(monday - 14);
  core.minimum = 3;
  for (uint8_t week = 0; week < 21; ++week) {
    core.weekTargets[week] = 3;
  }
  bool done = false;
  bool changed = false;
  // Two weeks ago: 3 days (success); last week: 1 day (fail).
  for (int32_t offset : {0, 1, 2}) {
    core.checkWeekBoundary(monday - 14 + offset);
    core.toggleToday(monday - 14 + offset, done);
  }
  core.checkWeekBoundary(monday - 7);
  core.toggleToday(monday - 7, done);
  core.checkWeekBoundary(monday);
  core.toggleToday(monday, done);
  core.checkWeekBoundary(monday + 1);
  core.toggleToday(monday + 1, done);
  core.checkWeekBoundary(monday + 2);  // Wednesday
  CHECK(core.grid.success[2] == 1);
  CHECK(core.grid.success[1] == 0);
  CHECK(core.currentWeekSuccess() == -1);  // 2 of 3

  const DayLog::Log daysBefore = core.log;
  const int8_t pastBefore[2] = {core.grid.success[1], core.grid.success[2]};

  // Weekly goal -> Simple on Wednesday.
  CHECK(core.applyRecipe(BoardRecipe::kSimpleJson, std::strlen(BoardRecipe::kSimpleJson), monday - 14, 3, monday,
                         monday + 2) == HabitCore::RecipeResult::Applied);
  CHECK(core.recipe == Id::Simple);
  CHECK(std::memcmp(daysBefore.bits, core.log.bits, sizeof(core.log.bits)) == 0);  // days kept
  CHECK(core.weekTargets[0] == 0);
  CHECK(core.weekTargets[1] == 3);  // earlier weeks keep their goal
  CHECK(core.grid.success[1] == pastBefore[0] && core.grid.success[2] == pastBefore[1]);
  uint8_t cells[BoardLayout::kRows][BoardLayout::kCols];
  core.render(cells);
  bool noStatusRow = true;
  for (uint8_t col = 0; col < 21; ++col) {
    noStatusRow = noStatusRow && cells[7][col] != BoardLayout::WeekSuccess && cells[7][col] != BoardLayout::WeekFail;
  }
  CHECK(noStatusRow);
  // Simple: n = day - anchor; Monday 2 weeks ago is day 0 at row 0.
  uint8_t row = 0;
  uint8_t col = 0;
  CHECK(BoardLayout::cellForDay(Id::Simple, monday - 14, monday + 2, monday - 14, row, col) && cells[row][col] == BoardLayout::Day);
  // A weekly_target change in Simple only updates the remembered goal.
  core.applyWeeklyTarget(5, monday, monday + 2);
  CHECK(core.minimum == 5);
  CHECK(core.weekTargets[0] == 0);

  // Thursday: a day logged in Simple; history by date still works.
  core.checkWeekBoundary(monday + 3);
  core.toggleToday(monday + 3, done);
  CHECK(core.setDay(monday - 13, false, monday + 3, changed) && changed);
  CHECK(!core.isDone(monday - 13));
  core.setDay(monday - 13, true, monday + 3, changed);
  CHECK(core.currentWeekSuccess() == -1);

  // Simple -> Weekly goal on Friday, goal 3: the 3 days logged this week count.
  core.checkWeekBoundary(monday + 4);
  CHECK(core.applyRecipe(BoardRecipe::kWeeklyGoalJson, std::strlen(BoardRecipe::kWeeklyGoalJson), monday - 14, 3, monday,
                         monday + 4) == HabitCore::RecipeResult::Applied);
  CHECK(core.recipe == Id::WeeklyGoal);
  CHECK(core.weekTargets[0] == 3);
  CHECK(core.minimum == 3);
  CHECK(core.currentWeekSuccess() == 1);
  core.render(cells);
  CHECK(cells[7][0] == BoardLayout::WeekSuccess);
  CHECK(cells[7][1] == BoardLayout::WeekFail);
  CHECK(cells[7][2] == BoardLayout::WeekSuccess);
  CHECK(cells[0][0] == BoardLayout::Day && cells[1][0] == BoardLayout::Day && cells[3][0] == BoardLayout::Day);
}

TEST(simple_weeks_stay_dark_after_switching_to_goal) {
  const int32_t monday = day("2026-06-08");
  HabitCore core;
  core.clearToDefaults(monday - 21);  // Simple, three weeks ago
  bool done = false;
  for (int32_t n = 0; n < 24; ++n) {
    core.checkWeekBoundary(monday - 21 + n);
    core.toggleToday(monday - 21 + n, done);  // every day
  }
  for (uint8_t week = 0; week < 4; ++week) {
    CHECK(core.weekTargets[week] == 0);
    CHECK(core.grid.success[week] == -1);
  }
  CHECK(core.applyRecipe(BoardRecipe::kWeeklyGoalJson, std::strlen(BoardRecipe::kWeeklyGoalJson), monday - 21, 4, monday,
                         monday + 2) == HabitCore::RecipeResult::Applied);
  uint8_t cells[BoardLayout::kRows][BoardLayout::kCols];
  core.render(cells);
  CHECK(cells[7][0] == BoardLayout::Off);  // 3 of 4 so far
  CHECK(cells[7][1] == BoardLayout::Off);  // a Simple week: no goal, dark
  CHECK(cells[7][3] == BoardLayout::Off);
  core.checkWeekBoundary(monday + 3);
  core.toggleToday(monday + 3, done);
  CHECK(core.currentWeekSuccess() == 1);
  // The next week gets the goal.
  core.checkWeekBoundary(monday + 7);
  CHECK(core.weekTargets[0] == 4);
  CHECK(core.grid.success[1] == 1);
  CHECK(core.grid.success[2] == -1);
}

TEST(invalid_recipe_is_refused_and_days_untouched) {
  const int32_t monday = day("2026-06-08");
  HabitCore core;
  core.recipe = Id::WeeklyGoal;
  core.initEmpty(monday);
  bool done = false;
  core.toggleToday(monday, done);
  const HabitCore before = core;
  const char* unknown = "{\"v\":1,\"id\":\"monthly\",\"step\":\"day\",\"mark\":\"toggle\",\"layout\":{\"rows\":8,\"block\":8,\"align\":\"anchor\"},\"goal\":null}";
  CHECK(core.applyRecipe(unknown, std::strlen(unknown), monday, 3, monday, monday) == HabitCore::RecipeResult::Unsupported);
  CHECK(sameState(core, before));
  CHECK(core.applyRecipe("", 0, monday, 3, monday, monday) == HabitCore::RecipeResult::Unsupported);
  CHECK(sameState(core, before));
  // A good recipe with a bad anchor or target changes nothing either.
  CHECK(core.applyRecipe(BoardRecipe::kSimpleJson, std::strlen(BoardRecipe::kSimpleJson), kNoDate, 3, monday, monday) ==
        HabitCore::RecipeResult::Invalid);
  CHECK(core.applyRecipe(BoardRecipe::kSimpleJson, std::strlen(BoardRecipe::kSimpleJson), monday, 0, monday, monday) ==
        HabitCore::RecipeResult::Invalid);
  CHECK(sameState(core, before));
}

TEST(history_edits_by_date) {
  const int32_t anchor = day("2026-01-10");
  const int32_t today = day("2026-12-13");
  for (Id id : {Id::Simple, Id::WeeklyGoal}) {
    HabitCore core;
    core.recipe = id;
    core.initEmpty(anchor);
    core.anchorFromCloud = true;
    core.checkWeekBoundary(today);
    bool changed = false;
    CHECK(core.setDay(today, true, today, changed) && changed);
    CHECK(core.setDay(today - 167, true, today, changed) && changed);   // 168 days, today included
    CHECK(!core.setDay(today - 168, true, today, changed));
    CHECK(!core.setDay(today + 1, true, today, changed));
    CHECK(core.isDone(today - 167));
  }
  HabitCore young;
  young.recipe = Id::Simple;
  young.initEmpty(today - 3);
  young.anchorFromCloud = true;
  young.checkWeekBoundary(today);
  bool changed = false;
  CHECK(young.setDay(today - 3, true, today, changed));
  CHECK(!young.setDay(today - 4, true, today, changed));  // before the anchor
}

TEST(restore_keeps_goal_zero_weeks_dark) {
  const int32_t weekStart = day("2026-06-08");
  bool days[7][21] = {};
  for (uint8_t week = 0; week < 21; ++week) {
    for (uint8_t d = 0; d < 5; ++d) {
      days[d][week] = true;
    }
  }
  uint8_t targets[21];
  for (uint8_t week = 0; week < 21; ++week) {
    targets[week] = week < 3 ? 0 : 4;
  }
  HabitCore core;
  core.recipe = Id::WeeklyGoal;
  core.restore(days, targets, kNoDate, weekStart, 4, nullptr);
  CHECK(core.grid.success[0] == -1);
  CHECK(core.grid.success[2] == -1);
  CHECK(core.grid.success[3] == 1);
  CHECK(core.isDone(weekStart - 140));
  CHECK(core.weekStart == weekStart);
}

// --- Review findings (2026-12-14) ------------------------------------------

// NVS in memory, with a power cut after `cutAfter` writes (later writes are
// lost) or every write failing.
class MemKv : public HabitKv {
public:
  struct Entry {
    char type = 'b';
    std::vector<uint8_t> bytes;
  };
  std::map<std::string, Entry> entries;
  int writes = 0;
  int cutAfter = -1;
  bool failWrites = false;

  bool isKey(const char* key) override { return entries.count(key) > 0; }
  bool getBlob(const char* key, void* out, size_t length) override {
    auto found = entries.find(key);
    if (found == entries.end() || found->second.type != 'b' || found->second.bytes.size() != length) {
      return false;
    }
    std::memcpy(out, found->second.bytes.data(), length);
    return true;
  }
  bool putBlob(const char* key, const void* data, size_t length) override {
    return put_(key, 'b', data, length);
  }
  bool getU8(const char* key, uint8_t& out) override { return get_(key, 'u', &out, 1); }
  bool putU8(const char* key, uint8_t value) override { return put_(key, 'u', &value, 1); }
  bool getU32(const char* key, uint32_t& out) override { return get_(key, 'U', &out, 4); }
  bool putU32(const char* key, uint32_t value) override { return put_(key, 'U', &value, 4); }
  bool getI32(const char* key, int32_t& out) override { return get_(key, 'i', &out, 4); }
  bool putI32(const char* key, int32_t value) { return put_(key, 'i', &value, 4); }
  bool getString(const char* key, char* out, size_t capacity) override {
    auto found = entries.find(key);
    if (found == entries.end() || found->second.type != 's' || found->second.bytes.size() + 1 > capacity) {
      return false;
    }
    std::memcpy(out, found->second.bytes.data(), found->second.bytes.size());
    out[found->second.bytes.size()] = '\0';
    return true;
  }
  bool putString(const char* key, const char* value) override { return put_(key, 's', value, std::strlen(value)); }

private:
  bool get_(const char* key, char type, void* out, size_t length) {
    auto found = entries.find(key);
    if (found == entries.end() || found->second.type != type || found->second.bytes.size() != length) {
      return false;
    }
    std::memcpy(out, found->second.bytes.data(), length);
    return true;
  }
  bool put_(const char* key, char type, const void* data, size_t length) {
    if (failWrites) {
      return false;
    }
    ++writes;
    if (cutAfter >= 0 && writes > cutAfter) {
      return true;  // the board lost power: it never learns
    }
    Entry entry;
    entry.type = type;
    entry.bytes.assign(static_cast<const uint8_t*>(data), static_cast<const uint8_t*>(data) + length);
    entries[key] = entry;
    return true;
  }
};

std::vector<std::string> render(const HabitCore& core) {
  uint8_t cells[BoardLayout::kRows][BoardLayout::kCols];
  core.render(cells);
  return pictureRows(cells);
}

int countDone(const HabitCore& core) {
  int count = 0;
  for (int32_t index = 0; index < 256; ++index) {
    count += DayLog::get(core.log, core.log.end - index) ? 1 : 0;
  }
  return count;
}

// The board as HabitTracker drives it: the guard before every use, nothing
// stored while a jump is pending.
struct GuardedBoard {
  HabitCore core;
  ClockJumpGuard guard;
  HabitCore stored;
  uint32_t ms = 0;
  ClockJumpGuard::Step last = ClockJumpGuard::Step::Normal;

  void tick(int32_t now) {
    ms += 10;
    last = guard.observe(core, now, ms);
    const bool changed = core.checkWeekBoundary(now);
    if (!guard.pending() && (changed || last == ClockJumpGuard::Step::Confirmed || last == ClockJumpGuard::Step::Corrected)) {
      stored = core;
    }
  }
  bool press(int32_t now, bool& done) {
    tick(now);
    const bool ok = core.toggleToday(now, done);
    if (ok && !guard.pending()) {
      stored = core;
    }
    return ok;
  }
};

void fillWeekly(GuardedBoard& board, int32_t from, int32_t to) {
  board.core.clearToDefaults(from);
  board.core.recipe = Id::WeeklyGoal;
  board.core.minimum = 3;
  for (uint8_t week = 0; week < 21; ++week) {
    board.core.weekTargets[week] = 3;
  }
  board.stored = board.core;
  bool done = false;
  for (int32_t d = from; d <= to; ++d) {
    board.tick(d);
    if (d % 3) {
      board.press(d, done);
    }
  }
}

bool drawnToday(const HabitCore& core, int32_t today) {
  uint8_t row = 0;
  uint8_t col = 0;
  uint8_t cells[BoardLayout::kRows][BoardLayout::kCols];
  core.render(cells);
  return BoardLayout::cellForDay(core.recipe, core.anchor, core.boardToday(), today, row, col) &&
         cells[row][col] == BoardLayout::Day;
}

// The cloud refuses a day log whose end is not current_week_start + today_row.
bool snapshotConsistent(const HabitCore& core) {
  return DayLog::mondayOf(core.boardToday()) == core.weekStart;
}

TEST(review1_clock_jump_for_one_loop_keeps_days_and_the_button) {
  GuardedBoard board;
  const int32_t real = day("2026-12-14");
  fillWeekly(board, day("2026-06-01"), real);
  const int before = countDone(board.core);
  const HabitCore beforeJump = board.core;
  board.tick(day("2031-03-03"));  // a sane-looking wrong clock for one loop
  CHECK(board.guard.pending());
  CHECK(sameState(board.stored, beforeJump));  // nothing stored
  board.tick(real);                            // NTP puts it right
  CHECK(board.last == ClockJumpGuard::Step::Corrected);
  CHECK(countDone(board.core) == before);
  CHECK(sameState(board.stored, beforeJump));
  bool done = false;
  const bool was = board.core.isDone(real);
  CHECK(board.press(real, done) && done == !was);
  if (!done) {
    board.press(real, done);
  }
  CHECK(drawnToday(board.core, real));
  CHECK(snapshotConsistent(board.core));
  // A reboot with the right time works too.
  HabitCore boot = board.stored;
  boot.checkWeekBoundary(real);
  const bool bootWas = boot.isDone(real);
  CHECK(boot.toggleToday(real, done) && done == !bootWas);
}

TEST(a_date_that_would_lose_days_is_told_from_one_that_would_not) {
  GuardedBoard board;
  const int32_t real = day("2026-12-14");
  const ClockJumpGuard& guard = board.guard;
  board.core.clearToDefaults(real);
  CHECK(!guard.wouldDropDays(board.core, day("2031-03-03")));  // nothing recorded yet
  fillWeekly(board, day("2026-07-18"), real);
  CHECK(!guard.wouldDropDays(board.core, real));
  CHECK(!guard.wouldDropDays(board.core, real + 1));
  CHECK(!guard.wouldDropDays(board.core, real + ClockJumpGuard::kForwardJumpDays));
  CHECK(guard.wouldDropDays(board.core, real + ClockJumpGuard::kForwardJumpDays + 1));
  CHECK(guard.wouldDropDays(board.core, real - 40));
  CHECK(guard.wouldDropDays(board.core, real - 200));
  // The newest day alone is only asked about when it is done.
  bool done = false;
  if (!board.core.isDone(real)) board.press(real, done);
  CHECK(guard.wouldDropDays(board.core, real - 1));
  board.press(real, done);
  CHECK(!done && !guard.wouldDropDays(board.core, real - 1));
  // A wrong date that was confirmed can be put right within ten minutes.
  board.tick(day("2031-03-03"));
  CHECK(guard.pending() && !guard.wouldDropDays(board.core, real));
}

TEST(review1_confirmed_wrong_clock_then_corrected_keeps_the_button_working) {
  GuardedBoard board;
  const int32_t real = day("2026-12-14");
  fillWeekly(board, day("2026-06-01"), real);
  board.tick(day("2031-03-03"));
  board.ms += ClockJumpGuard::kConfirmMs;
  board.tick(day("2031-03-03"));
  CHECK(board.last == ClockJumpGuard::Step::Confirmed);
  CHECK(!board.guard.pending());
  CHECK(board.stored.today == day("2031-03-03"));  // stored once confirmed
  // Corrected while running: the board moves back and the button works.
  board.tick(real);
  bool done = false;
  CHECK(board.press(real, done) && done);  // the jump cleared the days: a fresh press
  CHECK(drawnToday(board.core, real));
  CHECK(board.core.weekStart == DayLog::mondayOf(real));
  CHECK(snapshotConsistent(board.core));
  // Corrected across a reboot: the same.
  HabitCore boot;
  boot = board.core;
  boot.checkWeekBoundary(day("2031-03-04"));  // confirmed jump state again
  boot.checkWeekBoundary(real + 1);
  CHECK(boot.toggleToday(real + 1, done) && done);
  CHECK(boot.weekStart == DayLog::mondayOf(real + 1));
  // The core alone (no guard) also recovers from a forward jump.
  HabitCore bare = board.stored;
  bare.checkWeekBoundary(day("2031-03-03"));
  bare.checkWeekBoundary(real);
  CHECK(bare.toggleToday(real, done));
}

TEST(review1_long_power_off_runs_on_the_new_date_and_is_kept_after_confirming) {
  GuardedBoard board;
  const int32_t last = day("2026-10-01");
  fillWeekly(board, day("2026-08-01"), last);
  const int32_t back = last + 60;  // off for two months, the clock is right
  bool done = false;
  CHECK(board.press(back, done) && done);
  CHECK(board.guard.pending());
  CHECK(drawnToday(board.core, back));
  CHECK(!board.stored.isDone(back));
  board.ms += ClockJumpGuard::kConfirmMs;
  board.tick(back);
  CHECK(board.last == ClockJumpGuard::Step::Confirmed);
  CHECK(board.stored.isDone(back));
}

TEST(review1_zone_moved_back_a_day_moves_nothing) {
  HabitCore core;
  const int32_t monday = day("2026-12-14");
  core.clearToDefaults(monday - 10);
  bool done = false;
  core.checkWeekBoundary(monday);
  core.toggleToday(monday, done);
  core.checkWeekBoundary(monday - 1);  // Sunday again
  CHECK(core.isDone(monday));
  CHECK(core.today == monday && core.weekStart == monday);
  CHECK(core.toggleToday(monday - 1, done) && done);
  CHECK(snapshotConsistent(core));
}

TEST(review2_weekly_goal_draws_days_before_the_anchor_like_board_days) {
  HabitCore core;
  core.clearToDefaults(day("2026-07-27"));
  core.recipe = Id::WeeklyGoal;
  core.minimum = 3;
  for (uint8_t week = 0; week < 21; ++week) {
    core.weekTargets[week] = 3;
  }
  core.isFirstWeek = false;
  bool done = false;
  for (int32_t d = day("2026-07-27"); d <= day("2026-12-16"); ++d) {
    core.checkWeekBoundary(d);
    if (d % 2) {
      core.toggleToday(d, done);
    }
  }
  CHECK(core.applyRecipe(BoardRecipe::kWeeklyGoalJson, std::strlen(BoardRecipe::kWeeklyGoalJson), day("2026-11-18"), 3,
                         day("2026-12-14"), day("2026-12-16")) == HabitCore::RecipeResult::Applied);
  const std::vector<std::string> rows = render(core);
  CHECK(rows == legacyPicture(core.grid));  // picture, status row and board_days agree

  // A restore with an era start looks as before too.
  bool days[7][21] = {};
  for (uint8_t week = 0; week < 21; ++week) {
    days[week % 7][week] = true;
  }
  HabitCore restored;
  restored.recipe = Id::WeeklyGoal;
  restored.restore(days, nullptr, day("2026-11-18"), day("2026-12-14"), 3, nullptr);
  restored.checkWeekBoundary(day("2026-12-16"));
  CHECK(render(restored) == legacyPicture(restored.grid));
  CHECK(restored.grid.days[6][6]);
}

TEST(review3_future_anchor_is_refused_one_day_ahead_is_today) {
  HabitCore core;
  const int32_t today = day("2026-12-14");
  core.clearToDefaults(day("2026-12-01"));
  core.checkWeekBoundary(today);
  const HabitCore before = core;
  CHECK(core.applyRecipe(BoardRecipe::kSimpleJson, std::strlen(BoardRecipe::kSimpleJson), today + 2, 3, today, today) ==
        HabitCore::RecipeResult::Invalid);
  CHECK(sameState(core, before));
  CHECK(core.applyRecipe(BoardRecipe::kSimpleJson, std::strlen(BoardRecipe::kSimpleJson), today + 1, 3, today, today) ==
        HabitCore::RecipeResult::Applied);
  CHECK(core.anchor == today);
  bool done = false;
  core.toggleToday(today, done);
  CHECK(drawnToday(core, today));
}

TEST(review4_simple_anchor_follows_today_until_the_first_press) {
  HabitCore core;
  core.clearToDefaults(day("2026-01-05"));  // offline factory reset baseline
  const int32_t today = day("2026-12-14");
  core.checkWeekBoundary(today);
  CHECK(core.anchor == today);
  bool done = false;
  core.toggleToday(today, done);
  uint8_t cells[BoardLayout::kRows][BoardLayout::kCols];
  core.render(cells);
  CHECK(cells[0][0] == BoardLayout::Day);
  core.checkWeekBoundary(today + 1);
  CHECK(core.anchor == today);  // fixed once a day is recorded
  core.toggleToday(today + 1, done);
  core.render(cells);
  CHECK(cells[1][0] == BoardLayout::Day);
  // An anchor from the cloud stays even with nothing recorded.
  HabitCore cloud;
  cloud.clearToDefaults(today - 5);
  cloud.checkWeekBoundary(today);
  CHECK(cloud.applyRecipe(BoardRecipe::kSimpleJson, std::strlen(BoardRecipe::kSimpleJson), today - 3, 3, today, today) ==
        HabitCore::RecipeResult::Applied);
  cloud.checkWeekBoundary(today + 1);
  CHECK(cloud.anchor == today - 3);
}

HabitCore weeklyBoardThroughSunday(int32_t sunday) {
  HabitCore core;
  core.clearToDefaults(sunday - 97);
  core.recipe = Id::WeeklyGoal;
  core.minimum = 3;
  for (uint8_t week = 0; week < 21; ++week) {
    core.weekTargets[week] = 3;
  }
  bool done = false;
  for (int32_t d = sunday - 97; d <= sunday; ++d) {
    core.checkWeekBoundary(d);
    core.toggleToday(d, done);
  }
  return core;
}

bool sameDays(const HabitCore& a, const HabitCore& b, int32_t from, int32_t to) {
  for (int32_t d = from; d <= to; ++d) {
    if (a.isDone(d) != b.isDone(d)) {
      return false;
    }
  }
  return true;
}

TEST(review5_power_cut_at_every_write_of_a_week_change) {
  const int32_t sunday = day("2026-12-13");
  const HabitCore a = weeklyBoardThroughSunday(sunday);
  HabitCore b = a;
  bool done = false;
  b.checkWeekBoundary(sunday + 1);
  b.toggleToday(sunday + 1, done);

  MemKv base;
  CHECK(HabitStore::persist(base, a, 7, true));
  MemKv dry = base;
  dry.writes = 0;
  HabitStore::persist(dry, b, 8, false);
  const int total = dry.writes;
  CHECK(total >= 9);
  const std::vector<std::string> pictureA = render(a);
  const std::vector<std::string> pictureB = render(b);
  for (int cut = 0; cut <= total; ++cut) {
    MemKv kv = base;
    kv.writes = 0;
    kv.cutAfter = cut;
    HabitStore::persist(kv, b, 8, false);
    kv.cutAfter = -1;
    HabitStore::State loaded;
    HabitStore::load(kv, loaded);
    const bool isA = sameDays(loaded.core, a, sunday - 160, sunday + 1) && loaded.core.weekStart == a.weekStart &&
                     std::memcmp(loaded.core.grid.success, a.grid.success, 21) == 0 && loaded.revision == 7;
    const bool isB = sameDays(loaded.core, b, sunday - 160, sunday + 1) && loaded.core.weekStart == b.weekStart &&
                     std::memcmp(loaded.core.grid.success, b.grid.success, 21) == 0 && loaded.revision == 8;
    CHECK_CASE(isA || isB, std::string("cut after write ") + std::to_string(cut));
    const std::vector<std::string> picture = render(loaded.core);
    CHECK_CASE(picture == pictureA || picture == pictureB, std::string("picture, cut after write ") + std::to_string(cut));
    // Last week's days are never lost.
    bool lastWeek = true;
    for (int32_t d = sunday - 6; d <= sunday; ++d) {
      lastWeek = lastWeek && loaded.core.isDone(d);
    }
    CHECK_CASE(lastWeek, std::string("last week, cut after write ") + std::to_string(cut));
  }
}

TEST(review5_older_firmware_in_between_is_laid_over_only_then) {
  const int32_t sunday = day("2026-12-13");
  const HabitCore a = weeklyBoardThroughSunday(sunday);
  MemKv kv;
  HabitStore::persist(kv, a, 7, true);
  HabitStore::State same;
  CHECK(!HabitStore::load(kv, same));
  CHECK(sameState(same.core, a) && same.revision == 7);

  // A rollback ran on Monday: it shifted its grid, recorded Monday, saved.
  HabitCore::WeeklyGrid older{};
  for (uint8_t week = 1; week < 21; ++week) {
    for (uint8_t d = 0; d < 7; ++d) {
      older.days[d][week] = a.grid.days[d][week - 1];
    }
    older.success[week] = a.grid.success[week - 1];
  }
  older.days[0][0] = true;
  older.success[0] = -1;
  int32_t ws[3] = {2026, 12, 14};
  kv.putBlob("grid", &older, sizeof(older));
  kv.putBlob("weekStart", ws, sizeof(ws));
  kv.putU32("revision", 9);
  HabitStore::State laid;
  CHECK(HabitStore::load(kv, laid));
  CHECK(laid.core.isDone(sunday + 1));
  CHECK(laid.core.weekStart == sunday + 1);
  CHECK(std::memcmp(&laid.core.grid, &older, sizeof(older)) == 0);
  CHECK(laid.revision == 9);
}

TEST(review5_first_boot_from_older_firmware_keys_draws_the_same_picture) {
  MemKv kv;
  const HabitCore::WeeklyGrid legacy = legacyGrid();
  int32_t ws[3] = {2026, 6, 8};
  uint8_t targets[21];
  std::memset(targets, 3, sizeof(targets));
  kv.putBlob("grid", &legacy, sizeof(legacy));
  kv.putBlob("weekStart", ws, sizeof(ws));
  kv.putU8("minimum", 3);
  kv.putBlob("weekTgts", targets, sizeof(targets));
  kv.putU8("firstWeek", 0);
  kv.putU32("revision", 41);
  HabitStore::State state;
  CHECK(HabitStore::load(kv, state));  // persist at once
  CHECK(state.core.recipe == Id::WeeklyGoal && state.recipeDirty && !state.recipeFallback);
  CHECK(state.revision == 41);
  state.core.checkWeekBoundary(day("2026-06-11"));
  CHECK(dayRows(render(state.core)) == dayRows(legacyPicture(legacy)));
  CHECK(boardStatusRow(state.core) == appStatusRowFor(state.core));
  CHECK(std::memcmp(state.core.grid.success, legacy.success, 20) == 0);
  // After the first persist the next boot reads the same state back.
  HabitStore::persist(kv, state.core, state.revision, true);
  HabitStore::State again;
  CHECK(!HabitStore::load(kv, again));
  CHECK(sameState(again.core, state.core));
  // An unreadable stored recipe: Simple, reported.
  kv.putString("recipe", "{\"v\":2}");
  HabitStore::State fallback;
  HabitStore::load(kv, fallback);
  CHECK(fallback.core.recipe == Id::Simple && fallback.recipeFallback);
}

TEST(review6_today_is_stored_so_the_picture_survives_a_reboot_without_time) {
  HabitCore core;
  core.clearToDefaults(day("2026-11-30"));
  bool done = false;
  for (int32_t d = day("2026-11-30"); d <= day("2026-12-10"); ++d) {
    core.checkWeekBoundary(d);
    core.toggleToday(d, done);
  }
  MemKv kv;
  HabitStore::persist(kv, core, 3, true);
  HabitStore::State boot;
  HabitStore::load(kv, boot);
  CHECK(boot.core.today == core.today);
  CHECK(render(boot.core) == render(core));
}

TEST(review6_restore_judges_only_days_from_the_era) {
  const int32_t weekStart = day("2026-12-14");
  bool days[7][21] = {};
  days[0][1] = true;  // Monday last week, before the era
  days[5][1] = true;  // Saturday last week
  HabitCore core;
  core.recipe = Id::WeeklyGoal;
  const int32_t era = weekStart - 7 + 2;  // Wednesday last week
  core.restore(days, nullptr, era, weekStart, 3, nullptr);
  CHECK(core.grid.success[1] == BoardLayout::weekStatus(0b0100000, 0b1111100, 3, false));
  CHECK(core.grid.success[1] == 0);  // 5 days from Wednesday could reach 3; only Saturday counts
}

TEST(review6_a_recipe_that_cannot_be_saved_is_not_applied) {
  HabitCore core;
  const int32_t today = day("2026-12-14");
  core.clearToDefaults(today);
  core.recipe = Id::WeeklyGoal;
  HabitCore next = core;
  CHECK(next.applyRecipe(BoardRecipe::kSimpleJson, std::strlen(BoardRecipe::kSimpleJson), today, 3, today, today) ==
        HabitCore::RecipeResult::Applied);
  const HabitCore before = core;
  uint32_t revision = 5;
  MemKv broken;
  broken.failWrites = true;
  CHECK(!HabitStore::commit(broken, core, revision, next, revision + 1, true));
  CHECK(sameState(core, before) && revision == 5);
  MemKv kv;
  CHECK(HabitStore::commit(kv, core, revision, next, revision + 1, true));
  CHECK(core.recipe == Id::Simple && revision == 6);
  HabitStore::State loaded;
  HabitStore::load(kv, loaded);
  CHECK(loaded.core.recipe == Id::Simple && loaded.revision == 6);
}

TEST(a_recipe_of_a_newer_firmware_outlives_a_press_on_this_one) {
  HabitCore core;
  const int32_t today = day("2026-12-14");
  core.clearToDefaults(today);
  CHECK(core.applyRecipe(BoardRecipe::kWeeklyGoalJson, std::strlen(BoardRecipe::kWeeklyGoalJson), today, 3, today,
                         today) == HabitCore::RecipeResult::Applied);
  MemKv kv;
  CHECK(HabitStore::persist(kv, core, 5, true));
  kv.putString("recipe", "{\"v\":1,\"id\":\"from_the_future\"}");
  HabitStore::State here;
  HabitStore::load(kv, here);
  CHECK(here.recipeFallback);
  CHECK(HabitStore::persist(kv, here.core, 6, false, here.recipeFallback));  // a press
  // The newer firmware is back, and knows its recipe again.
  kv.putString("recipe", BoardRecipe::kWeeklyGoalJson);
  HabitStore::State there;
  HabitStore::load(kv, there);
  CHECK(!there.recipeFallback && there.core.recipe == Id::WeeklyGoal && there.revision == 6);
}

// Differential test (from the review): the old weekly-grid firmware, ported
// with day numbers, against HabitCore on 3000 random histories.
struct OldBoard {
  bool days[7][21];
  int8_t success[21];
  int32_t lastWeekStart;
  uint8_t minimum;
  uint8_t targets[21];
  bool isFirstWeek;

  uint8_t wt(int w) const {
    const int t = w >= 21 ? minimum : targets[w];
    return static_cast<uint8_t>(t < 1 ? 1 : (t > 7 ? 7 : t));
  }
  void evalCur() {
    int c = 0;
    for (int d = 0; d < 7; ++d) c += days[d][0];
    success[0] = c >= wt(0) ? 1 : -1;
  }
  void evalWeek(int w) {
    int c = 0;
    for (int d = 0; d < 7; ++d) c += days[d][w];
    success[w] = c >= wt(w) ? 1 : 0;
  }
  int earliest(int w) const {
    for (int d = 0; d < 7; ++d)
      if (days[d][w]) return d;
    return -1;
  }
  void init(int32_t now) {
    std::memset(days, 0, sizeof days);
    for (int w = 0; w < 21; ++w) {
      success[w] = -1;
      targets[w] = 3;
    }
    lastWeekStart = DayLog::mondayOf(now);
    minimum = 3;
    isFirstWeek = true;
  }
  void shift(int k) {
    if (k > 21) k = 21;
    for (int d = 0; d < 7; ++d)
      for (int w = 20; w >= 0; --w) {
        const int src = w - k;
        days[d][w] = src >= 0 ? days[d][src] : false;
      }
    for (int w = 20; w >= 0; --w) {
      const int src = w - k;
      success[w] = src >= 0 ? success[src] : -1;
      targets[w] = src >= 0 ? targets[src] : minimum;
    }
  }
  void boundary(int32_t now) {
    const int diff = (DayLog::mondayOf(now) - lastWeekStart) / 7;
    if (diff <= 0) return;
    if (isFirstWeek) {
      const int e = earliest(0);
      const int latest = 7 - wt(0);
      if (e < 0 || e > latest) success[0] = -1;
      else evalWeek(0);
      isFirstWeek = false;
    } else {
      evalWeek(0);
    }
    shift(diff);
    for (int w = 1; w < diff && w < 21; ++w) success[w] = 0;
    lastWeekStart = DayLog::mondayOf(now);
  }
  void toggle(int32_t now) {
    boundary(now);
    const int r = DayLog::weekdayMonday0(now);
    days[r][0] = !days[r][0];
    evalCur();
  }
  bool setDay(int32_t d, bool v, int32_t now) {
    boundary(now);
    const int w = (DayLog::mondayOf(now) - DayLog::mondayOf(d)) / 7;
    if (w < 0 || w >= 21) return false;
    const int dow = DayLog::weekdayMonday0(d);
    if (w == 0 && dow > DayLog::weekdayMonday0(now)) return false;
    days[dow][w] = v;
    if (w == 0) evalCur();
    else evalWeek(w);
    return true;
  }
  void target(uint8_t m, int32_t eff, int32_t now) {
    boundary(now);
    minimum = m;
    int a = (DayLog::mondayOf(now) - eff) / 7;
    if (a < 0) a = 0;
    else if (a >= 21) a = 20;
    for (int w = 0; w <= a; ++w) targets[w] = m;
    evalCur();
    for (int w = 1; w < 21; ++w) {
      if (w > a || success[w] < 0) continue;
      evalWeek(w);
    }
  }
  void draft(const uint8_t* src, int32_t srcWs, int32_t now) {
    boundary(now);
    uint8_t next[21];
    const int32_t cm = DayLog::mondayOf(now);
    for (int w = 0; w < 21; ++w) {
      next[w] = minimum;
      const int32_t vm = cm - 7 * w;
      const int si = (srcWs - vm) / 7;
      if (si >= 0 && si < 21) next[w] = src[si];
    }
    bool changed = false;
    for (int w = 0; w < 21; ++w)
      if (targets[w] != next[w]) {
        targets[w] = next[w];
        changed = true;
      }
    if (changed) {
      evalCur();
      for (int w = 1; w < 21; ++w)
        if (success[w] >= 0) evalWeek(w);
    }
  }
  HabitCore::WeeklyGrid grid() const {
    HabitCore::WeeklyGrid g;
    std::memcpy(g.days, days, sizeof g.days);
    std::memcpy(g.success, success, sizeof g.success);
    return g;
  }
};

HabitCore migrated(const OldBoard& old) {
  HabitCore core;
  core.recipe = Id::WeeklyGoal;
  core.minimum = old.minimum;
  for (int w = 0; w < 21; ++w) core.weekTargets[w] = old.targets[w];
  core.isFirstWeek = old.isFirstWeek;
  core.weekStart = old.lastWeekStart;
  core.migrateFromGrid(old.grid(), old.lastWeekStart);
  return core;
}

// What earlier recipe firmware wrote: the same blob without the
// "judged here" flag (bit 4 of the flags byte, which it always wrote 0).
void asEarlierRecipeFirmware(MemKv& kv) {
  auto& bytes = kv.entries.at("hcore").bytes;
  bytes[2] = static_cast<uint8_t>(bytes[2] & ~4);
  bytes[3] = 0;
}

// The same old board as an earlier recipe firmware stored it: the old
// lights, the days in the log, and column 20's Monday as a start it guessed
// (commits 77db053, c9501f8). Loaded by this firmware.
HabitCore earlierRecipeFirmware(const OldBoard& old) {
  HabitCore stored = migrated(old);
  stored.anchor = old.lastWeekStart - 7 * 20;
  stored.anchorFromCloud = false;
  std::memcpy(stored.grid.success, old.success, sizeof(old.success));
  MemKv kv;
  HabitStore::persist(kv, stored, 1, true);
  asEarlierRecipeFirmware(kv);
  HabitStore::State boot;
  HabitStore::load(kv, boot);
  return boot.core;
}

// No week the old lights left dark is red on the board.
bool noDarkTurnedRed(const HabitCore::WeeklyGrid& old, const HabitCore& core) {
  for (int w = 0; w < 21; ++w) {
    if (old.success[w] < 0 && core.grid.success[w] == 0) return false;
  }
  return true;
}

// An upgrade keeps the lights older firmware stored: its era is guessed from
// the old grid (legacyEraStart), and judging from there gives the same row,
// also as weeks go on, for presses, days off and this week's goal. Two things
// may differ, and only towards dark: history edits older firmware made
// before the board's first week (lights older than a dark week are left
// out), and a board with nothing recorded (no week is judged before the
// first press). In every case the days are the same and no week the old
// board left dark is red. Half the trials come through an earlier recipe
// firmware's stored state (start guessed at column 20's Monday).
TEST(upgrade_from_old_firmware_keeps_its_lights_on_random_histories) {
  int diverging = 0;
  int exactTrials = 0;
  int editedTrials = 0;
  srand(12345);
  for (int trial = 0; trial < 3000 && diverging == 0; ++trial) {
    OldBoard old;
    int32_t now = DayLog::fromCivil(2025, 1, 1) + rand() % 400;
    old.init(now);
    bool edited = false;
    const bool mayEdit = (trial / 2) % 2 == 1;
    const int pre = rand() % 300;
    for (int i = 0; i < pre; ++i) {
      const int op = rand() % 20;
      if (op < 10) {
        now += (rand() % 20 == 0) ? 7 + rand() % 40 : 1;
        old.boundary(now);
      } else if (op < 17) {
        old.toggle(now);
      } else if (op < 19 && mayEdit) {
        // A history edit, often before the board's first press.
        edited = old.setDay(now - rand() % 147, rand() % 3 != 0, now) || edited;
      } else {
        old.target(static_cast<uint8_t>(1 + rand() % 7), DayLog::mondayOf(now), now);
      }
    }
    editedTrials += edited ? 1 : 0;
    HabitCore core = trial % 2 ? earlierRecipeFirmware(old) : migrated(old);
    core.checkWeekBoundary(now);
    bool exact = !edited;
    for (int i = 0; i < 200 && diverging == 0; ++i) {
      if (DayLog::isEmpty(core.log)) exact = false;
      const HabitCore::WeeklyGrid g = old.grid();
      const bool sameDays = std::memcmp(g.days, core.grid.days, sizeof(g.days)) == 0;
      const bool sameLights = std::memcmp(&g, &core.grid, sizeof(g)) == 0 && render(core) == legacyPicture(g);
      if (!sameDays || !noDarkTurnedRed(g, core) || (exact && !sameLights)) {
        ++diverging;
        std::string oldRow;
        for (int w = 0; w < 21; ++w) oldRow += g.success[w] > 0 ? 'G' : g.success[w] == 0 ? 'R' : '.';
        std::printf("  diverged in trial %d after %d steps (edited %d)\n    old   %s\n    board %s anchor %s now %s first %d\n",
                    trial, i, edited, oldRow.c_str(), boardStatusRow(core).c_str(), dateText(core.anchor).c_str(),
                    dateText(now).c_str(), old.isFirstWeek);
        for (int d = 0; d < 7; ++d) {
          std::string line = "          ";
          for (int w = 0; w < 21; ++w) line += g.days[d][w] ? 'D' : '.';
          std::printf("%s\n", line.c_str());
        }
      }
      if (i == 0 && exact) ++exactTrials;
      const int op = rand() % 10;
      if (op < 5) {
        now += (rand() % 20 == 0) ? 7 + rand() % 40 : 1;
        old.boundary(now);
        core.checkWeekBoundary(now);
      } else if (op < 9) {
        old.toggle(now);
        core.checkWeekBoundary(now);
        bool done = false;
        core.toggleToday(now, done);
      } else {
        const uint8_t m = static_cast<uint8_t>(1 + rand() % 7);
        old.target(m, DayLog::mondayOf(now), now);
        core.checkWeekBoundary(now);
        core.applyWeeklyTarget(m, DayLog::mondayOf(now), now);
      }
    }
  }
  CHECK(diverging == 0);
  // Both kinds of history were tried.
  std::printf("  upgrade trials: %d exact, %d with history edits\n", exactTrials, editedTrials);
  CHECK(exactTrials > 1000);
  CHECK(editedTrials > 1000);
}

// The board's status row equals the app's (lib/board.ts, ported above) after
// every change: presses, days off, history edits, past weeks' goals, this
// week's goal, the start date moved either way, Simple <-> Goal.
TEST(status_row_equals_the_apps_on_random_histories) {
  int diverging = 0;
  srand(777);
  for (int trial = 0; trial < 2000 && diverging == 0; ++trial) {
    int32_t now = DayLog::fromCivil(2025, 1, 1) + rand() % 400;
    HabitCore core;
    core.clearToDefaults(now - rand() % 30);
    core.checkWeekBoundary(now);
    const uint8_t goal = static_cast<uint8_t>(1 + rand() % 7);
    core.applyRecipe(BoardRecipe::kWeeklyGoalJson, std::strlen(BoardRecipe::kWeeklyGoalJson), now - rand() % 10, goal,
                     DayLog::mondayOf(now), now);
    for (int i = 0; i < 250 && diverging == 0; ++i) {
      const int op = rand() % 20;
      bool done = false;
      bool changed = false;
      if (op < 8) {
        now += (rand() % 25 == 0) ? 7 + rand() % 40 : 1;
        core.checkWeekBoundary(now);
      } else if (op < 13) {
        core.checkWeekBoundary(now);
        core.toggleToday(now, done);
      } else if (op < 16) {
        core.checkWeekBoundary(now);
        core.setDay(now - rand() % 150, rand() % 2, now, changed);
      } else if (op == 16) {
        uint8_t src[21];
        for (int w = 0; w < 21; ++w) src[w] = static_cast<uint8_t>(rand() % 8);
        core.checkWeekBoundary(now);
        core.applyVisibleTargets(src, DayLog::mondayOf(now) - 7 * (rand() % 2), now);
      } else if (op == 17) {
        core.checkWeekBoundary(now);
        core.applyWeeklyTarget(static_cast<uint8_t>(1 + rand() % 7), DayLog::mondayOf(now) - 7 * (rand() % 3), now);
      } else if (op == 18) {
        // The start date moved: earlier or later.
        core.checkWeekBoundary(now);
        const int32_t anchor = core.anchor + (rand() % 2 ? -1 : 1) * (1 + rand() % 40);
        core.applyRecipe(BoardRecipe::kWeeklyGoalJson, std::strlen(BoardRecipe::kWeeklyGoalJson),
                         anchor > now ? now : anchor, core.minimum, DayLog::mondayOf(now), now);
      } else {
        core.checkWeekBoundary(now);
        const char* json = core.isSimple() ? BoardRecipe::kWeeklyGoalJson : BoardRecipe::kSimpleJson;
        core.applyRecipe(json, std::strlen(json), core.anchor, core.minimum, DayLog::mondayOf(now), now);
      }
      if (!core.isSimple() && boardStatusRow(core) != appStatusRowFor(core)) {
        ++diverging;
        std::printf("  diverged in trial %d step %d op %d\n    board %s\n    app   %s\n", trial, i, op,
                    boardStatusRow(core).c_str(), appStatusRowFor(core).c_str());
      }
      // A reboot judges the same.
      if (i % 50 == 49) {
        MemKv kv;
        HabitStore::persist(kv, core, 1, true);
        HabitStore::State boot;
        HabitStore::load(kv, boot);
        if (boardStatusRow(boot.core) != boardStatusRow(core)) {
          ++diverging;
          std::printf("  reboot changed the row in trial %d\n", trial);
        }
      }
    }
  }
  CHECK(diverging == 0);
}

// --- Week judging: the app's rule, case by case (goal 3 unless stated) -------

// A Goal board whose start date (from the cloud) is `start`, pressed on
// `presses` (days from `monday`), then run to `today`. Column 0 is the week of
// `today`.
HabitCore goalBoard(int32_t start, uint8_t goal, std::initializer_list<int32_t> presses, int32_t today) {
  HabitCore core;
  core.clearToDefaults(start);
  core.applyRecipe(BoardRecipe::kWeeklyGoalJson, std::strlen(BoardRecipe::kWeeklyGoalJson), start, goal,
                   DayLog::mondayOf(start), start);
  for (int32_t d = start; d <= today; ++d) {
    core.checkWeekBoundary(d);
    for (int32_t p : presses) {
      bool done = false;
      if (p == d) core.toggleToday(d, done);
    }
  }
  return core;
}

std::string first(const std::string& row, size_t n) { return row.substr(0, n); }

TEST(start_week_reachable_is_judged_unreachable_stays_dark) {
  const int32_t mon = day("2026-11-30");
  const int32_t today = day("2026-12-16");  // Wednesday, two weeks later
  // Start Wednesday: 5 days left >= 3, reachable. Wed, Thu, Fri done: met.
  CHECK(first(boardStatusRow(goalBoard(mon + 2, 3, {mon + 2, mon + 3, mon + 4}, today)), 3) == ".RG");
  // Start Wednesday, only Wednesday done: missed.
  CHECK(first(boardStatusRow(goalBoard(mon + 2, 3, {mon + 2}, today)), 3) == ".RR");
  // Start Saturday: 2 days left < 3, never red, even with both done.
  CHECK(first(boardStatusRow(goalBoard(mon + 5, 3, {mon + 5, mon + 6}, today)), 3) == ".R.");
  CHECK(first(boardStatusRow(goalBoard(mon + 5, 3, {}, today)), 3) == ".R.");
  // Goal 2, start Saturday: exactly reachable, both done: met; one: missed.
  CHECK(first(boardStatusRow(goalBoard(mon + 5, 2, {mon + 5, mon + 6}, today)), 3) == ".RG");
  CHECK(first(boardStatusRow(goalBoard(mon + 5, 2, {mon + 5}, today)), 3) == ".RR");
  // "Reachable" counts from the start date (decided 2026-12-14): start
  // Wednesday leaves 5 days, so nothing done, or only Saturday, is missed.
  CHECK(first(boardStatusRow(goalBoard(mon + 2, 3, {}, today)), 3) == ".RR");
  CHECK(first(boardStatusRow(goalBoard(mon + 2, 3, {mon + 5}, today)), 3) == ".RR");
  // Goal 4, start Saturday: 2 days left, dark however much is done.
  CHECK(first(boardStatusRow(goalBoard(mon + 5, 4, {mon + 5, mon + 6}, today)), 3) == ".R.");
  // Goal 5, start Wednesday: exactly 5 days left, judged.
  CHECK(first(boardStatusRow(goalBoard(mon + 2, 5, {}, today)), 3) == ".RR");
  // Weeks wholly before the start are dark; days drawn before it never count.
  HabitCore core = goalBoard(mon + 2, 3, {mon + 2, mon + 3, mon + 4}, today);
  for (size_t col = 3; col < 21; ++col) CHECK(boardStatusRow(core)[col] == '.');
  CHECK(boardStatusRow(core) == appStatusRowFor(core));
}

TEST(start_on_monday_judges_the_whole_week_and_empty_weeks_are_missed) {
  const int32_t mon = day("2026-11-23");
  const int32_t today = day("2026-12-15");
  // Start Monday, nothing done: the start week and every later week are red.
  CHECK(first(boardStatusRow(goalBoard(mon, 3, {}, today)), 5) == ".RRR.");
  // The current week stays dark until met, then turns green at once.
  HabitCore core = goalBoard(mon, 3, {mon + 21, mon + 22}, today);
  CHECK(boardStatusRow(core)[0] == '.');
  core.checkWeekBoundary(today + 1);
  bool done = false;
  core.toggleToday(today + 1, done);
  CHECK(boardStatusRow(core)[0] == 'G');
  // Weeks the board was off for are missed.
  core.checkWeekBoundary(today + 29);
  CHECK(boardStatusRow(core) == appStatusRowFor(core));
  CHECK(boardStatusRow(core)[1] == 'R' && boardStatusRow(core)[2] == 'R' && boardStatusRow(core)[3] == 'R' &&
        boardStatusRow(core)[4] == 'G');
}

TEST(moving_the_start_date_rejudges_every_week) {
  const int32_t mon = day("2026-11-02");
  const int32_t today = day("2026-12-16");  // Wednesday; Nov 2 is column 6
  HabitCore core = goalBoard(mon + 28, 3, {mon + 28, mon + 29, mon + 30, mon + 35}, today);
  CHECK(first(boardStatusRow(core), 8) == ".RG.....");
  // Earlier, to a Tuesday 4 weeks before: those weeks are now judged, the
  // start week from Tuesday on (it holds a done Tuesday, so reachable).
  // As the app saves it: the new start (apply_board_recipe), then the draft
  // with goals for the newly shown weeks and the day.
  bool changed = false;
  CHECK(!core.setDay(mon + 1, true, today, changed));  // before the start: refused
  CHECK(core.applyRecipe(BoardRecipe::kWeeklyGoalJson, std::strlen(BoardRecipe::kWeeklyGoalJson), mon + 1, 3,
                         DayLog::mondayOf(today), today) == HabitCore::RecipeResult::Applied);
  uint8_t goals[21];
  std::memset(goals, 3, sizeof(goals));
  CHECK(core.applyVisibleTargets(goals, DayLog::mondayOf(today), today));
  CHECK(core.setDay(mon + 1, true, today, changed) && changed);
  CHECK(first(boardStatusRow(core), 8) == ".RGRRRR.");
  CHECK(boardStatusRow(core) == appStatusRowFor(core));
  // Monday before the new start is drawn but does not count.
  core.applyRecipe(BoardRecipe::kWeeklyGoalJson, std::strlen(BoardRecipe::kWeeklyGoalJson), mon, 3,
                   DayLog::mondayOf(today), today);
  core.setDay(mon + 2, true, today, changed);
  core.setDay(mon, true, today, changed);
  CHECK(boardStatusRow(core)[6] == 'G');
  core.applyRecipe(BoardRecipe::kWeeklyGoalJson, std::strlen(BoardRecipe::kWeeklyGoalJson), mon + 1, 3,
                   DayLog::mondayOf(today), today);
  CHECK(core.isDone(mon) && boardStatusRow(core)[6] == 'R');
  // Later: weeks now before the start go dark, the new start week is judged
  // from the new start (Thursday of the 3-weeks-ago week: 4 days left for a
  // goal of 3, nothing done, so missed).
  core.applyRecipe(BoardRecipe::kWeeklyGoalJson, std::strlen(BoardRecipe::kWeeklyGoalJson), mon + 24, 3,
                   DayLog::mondayOf(today), today);
  CHECK(first(boardStatusRow(core), 8) == ".RGR....");
  // Later still, Saturday of that week: 2 days left, dark.
  core.applyRecipe(BoardRecipe::kWeeklyGoalJson, std::strlen(BoardRecipe::kWeeklyGoalJson), mon + 26, 3,
                   DayLog::mondayOf(today), today);
  CHECK(first(boardStatusRow(core), 8) == ".RG.....");
  CHECK(boardStatusRow(core) == appStatusRowFor(core));
}

TEST(a_past_weeks_goal_change_and_a_history_edit_rejudge_it) {
  const int32_t mon = day("2026-11-30");
  const int32_t today = day("2026-12-16");
  HabitCore core = goalBoard(mon, 3, {mon, mon + 1}, today);
  CHECK(first(boardStatusRow(core), 3) == ".RR");
  uint8_t targets[21];
  std::memset(targets, 3, sizeof(targets));
  targets[2] = 2;
  CHECK(core.applyVisibleTargets(targets, DayLog::mondayOf(today), today));
  CHECK(first(boardStatusRow(core), 3) == ".RG");
  bool changed = false;
  CHECK(core.setDay(mon + 9, true, today, changed) && core.setDay(mon + 10, true, today, changed));
  CHECK(first(boardStatusRow(core), 3) == ".RG");
  CHECK(core.setDay(mon + 11, true, today, changed));
  CHECK(first(boardStatusRow(core), 3) == ".GG");
  CHECK(core.setDay(mon + 1, false, today, changed));
  CHECK(first(boardStatusRow(core), 3) == ".GR");
  CHECK(boardStatusRow(core) == appStatusRowFor(core));
}

TEST(goal_added_to_a_simple_board_judges_the_switch_week_like_any_week) {
  const int32_t mon = day("2026-11-30");
  // Simple since a Monday three weeks back, a press on Monday and Tuesday of
  // the switch week; Goal 3 arrives on Saturday (only 2 days left).
  HabitCore core;
  core.clearToDefaults(mon - 14);
  core.applyRecipe(BoardRecipe::kSimpleJson, std::strlen(BoardRecipe::kSimpleJson), mon - 14, 3, mon - 14, mon - 14);
  bool done = false;
  for (int32_t d = mon - 14; d <= mon + 5; ++d) {
    core.checkWeekBoundary(d);
    if (d == mon - 14 || d == mon || d == mon + 1) core.toggleToday(d, done);
  }
  CHECK(core.applyRecipe(BoardRecipe::kWeeklyGoalJson, std::strlen(BoardRecipe::kWeeklyGoalJson), mon - 14, 3, mon,
                         mon + 5) == HabitCore::RecipeResult::Applied);
  CHECK(first(boardStatusRow(core), 3) == "...");  // 2 of 3 so far; Simple weeks have no goal
  core.checkWeekBoundary(mon + 7);
  // The start date is weeks earlier, so the switch week is a whole week of
  // the habit: Monday and Tuesday count, 2 of 3 is missed (as in the app).
  CHECK(first(boardStatusRow(core), 4) == ".R..");
  CHECK(boardStatusRow(core) == appStatusRowFor(core));
  // Had Saturday been pressed too, the week would be met.
  core.setDay(mon + 5, true, mon + 7, done);
  CHECK(first(boardStatusRow(core), 2) == ".G");
}

TEST(reset_time_decides_the_week_of_a_late_press) {
  // The board works in logical days (the reset time is applied before the
  // core sees a date): a press at 01:30 on Monday with reset 04:00 is
  // Sunday's and completes last week.
  const int32_t mon = day("2026-12-07");
  HabitCore core = goalBoard(mon, 3, {mon + 4, mon + 5}, mon + 6);
  bool done = false;
  core.toggleToday(mon + 6, done);  // Sunday (logical), 01:30 Monday on the wall
  core.checkWeekBoundary(mon + 7);
  CHECK(first(boardStatusRow(core), 2) == ".G");
  CHECK(boardStatusRow(core) == appStatusRowFor(core));
}

// A Goal board upgraded with nothing recorded, past its first week: no
// week is judged before its first press, however long it waits and whether
// it was powered every day or switched on after weeks (no timing).
TEST(a_board_without_a_start_date_judges_nothing_before_its_first_press) {
  HabitCore::WeeklyGrid empty{};
  for (int w = 0; w < 21; ++w) empty.success[w] = -1;
  const int32_t mon = day("2026-11-30");
  const int32_t press = mon + 40;  // a Saturday, six weeks later
  std::string rows[2];
  int32_t anchors[2];
  for (int powered = 0; powered < 2; ++powered) {
    HabitCore core;
    core.recipe = Id::WeeklyGoal;
    core.minimum = 3;
    for (int w = 0; w < 21; ++w) core.weekTargets[w] = 3;
    core.isFirstWeek = false;
    core.weekStart = mon;
    core.migrateFromGrid(empty, mon);
    if (powered) {
      for (int32_t d = mon + 1; d < press; ++d) core.checkWeekBoundary(d);
    }
    core.checkWeekBoundary(press);
    CHECK(boardStatusRow(core) == std::string(21, '.'));
    bool done = false;
    core.toggleToday(press, done);
    core.checkWeekBoundary(press + 9);  // the second Monday after it
    rows[powered] = boardStatusRow(core);
    anchors[powered] = core.anchor;
  }
  CHECK(rows[0] == rows[1] && anchors[0] == anchors[1]);
  // The press week (Saturday: too late for 3) dark, the next one missed.
  CHECK(rows[0] == ".R" + std::string(19, '.'));
  CHECK(anchors[0] == press);
}

// A board is set up on the computer, built for weeks and set up again on its
// own page: the weeks before its first day are not missed ones.
TEST(a_board_that_waited_to_be_built_starts_when_it_is_saved_again) {
  const char* goal = BoardRecipe::toJson(Id::WeeklyGoal);
  const int32_t installed = day("2026-12-22");
  const int32_t built = day("2027-01-15");
  HabitCore core;
  core.clearToDefaults(installed);
  auto save = [&](int32_t today, bool isNew) {
    ClockJumpGuard guard;
    const bool hasDays = !isNew && guard.hasDays(core);
    core.checkWeekBoundary(today);
    const int32_t start = LocalSetup::startDay(core.anchor, today, hasDays);
    CHECK(core.applyRecipe(goal, std::strlen(goal), start, 3, DayLog::mondayOf(today), today) == HabitCore::RecipeResult::Applied);
    return start;
  };
  CHECK(save(installed, true) == installed);
  CHECK(save(built, false) == built);
  bool done = false;
  core.toggleToday(built, done);
  CHECK(done);
  CHECK(boardStatusRow(core) == std::string(21, '.'));
  // With a day on it, saving again keeps the start and judges the next weeks.
  CHECK(save(built + 14, false) == built);
  CHECK(boardStatusRow(core)[1] == 'R');
  // A press that was taken back is no day.
  core.toggleToday(built + 14, done);
  core.toggleToday(built + 14, done);
  CHECK(save(built + 15, false) == built);
}

// A clock chip with a dying battery: the board must not move back and drop days
// by itself. A zone change is no reason to stop either.
TEST(a_clock_days_behind_is_told_from_a_zone_change) {
  const int32_t start = day("2026-12-22");
  HabitCore core;
  ClockJumpGuard guard;
  CHECK(!guard.isBehind(core, start));  // nothing seen yet
  core.clearToDefaults(start);
  for (int32_t d = start; d <= start + 100; ++d) {
    core.checkWeekBoundary(d);
    bool done = false;
    core.toggleToday(d, done);
  }
  CHECK(!guard.isBehind(core, start + 100));
  CHECK(!guard.isBehind(core, start + 97));
  CHECK(guard.isBehind(core, start + 96));
  CHECK(guard.isBehind(core, start - 2000));
  CHECK(!guard.isBehind(core, start + 400));
  // The limit is exactly the point where the board would drop days.
  HabitCore same = core;
  same.checkWeekBoundary(start + 97);
  CHECK(same.today == start + 100);
  same.checkWeekBoundary(start + 96);
  CHECK(same.today == start + 96);
}

// Set up with a weekly goal, then a clock years behind, then the right date.
TEST(a_clock_years_behind_leaves_no_missed_weeks_after_the_right_date) {
  const char* goal = BoardRecipe::toJson(Id::WeeklyGoal);
  const int32_t installed = day("2026-12-22");
  const int32_t built = day("2027-01-15");
  for (bool boardMovedBack : {false, true}) {
    HabitCore core;
    core.clearToDefaults(installed);
    core.applyRecipe(goal, std::strlen(goal), installed, 3, DayLog::mondayOf(installed), installed);
    if (boardMovedBack) core.checkWeekBoundary(day("2021-03-04"));
    core.checkWeekBoundary(built);
    const int32_t start = LocalSetup::startDay(core.anchor, built, false);
    core.applyRecipe(goal, std::strlen(goal), start, 3, DayLog::mondayOf(built), built);
    bool done = false;
    core.toggleToday(built, done);
    CHECK(done && core.anchor == built);
    CHECK(boardStatusRow(core) == std::string(21, '.'));
  }
}

// A date far ahead that is put right within ten minutes: the days are only set
// aside meanwhile, so the start must stay.
TEST(saving_a_wrong_date_and_then_the_right_one_keeps_the_start) {
  const int32_t start = day("2026-12-22");
  HabitCore core;
  core.clearToDefaults(start);
  bool done = false;
  core.toggleToday(start, done);
  const int32_t wrong = start + 400;
  ClockJumpGuard guard;
  CHECK(guard.observe(core, wrong, 0) == ClockJumpGuard::Step::Pending);
  core.checkWeekBoundary(wrong);
  CHECK(DayLog::isEmpty(core.log));
  CHECK(guard.hasDays(core));
  CHECK(!guard.isBehind(core, start + 1));  // the kept days count, not the wrong date
  CHECK(guard.observe(core, start + 1, 1000) == ClockJumpGuard::Step::Corrected);
  CHECK(LocalSetup::startDay(core.anchor, start + 1, true) == start);
}

// --- A start the board guessed (review of 5762c89) ----------------------------

// Earlier recipe firmware stored column 20's Monday as the guessed start of
// an upgraded board. Booting this firmware keeps the lights it showed.
TEST(earlier_recipe_firmware_guess_does_not_turn_dark_weeks_red) {
  const int32_t mon = day("2026-12-14");
  HabitCore core;
  core.recipe = Id::WeeklyGoal;
  core.minimum = 3;
  for (int w = 0; w < 21; ++w) core.weekTargets[w] = 3;
  core.isFirstWeek = false;
  core.anchorFromCloud = false;
  core.weekStart = mon;
  core.today = mon + 2;
  core.anchor = mon - 7 * 20;
  DayLog::clear(core.log, mon + 2);
  for (int w = 1; w <= 4; ++w) {
    for (int d = 0; d < 3; ++d) DayLog::set(core.log, mon - 7 * w + d, true);
  }
  for (int w = 0; w < 21; ++w) core.grid.success[w] = (w >= 1 && w <= 4) ? 1 : -1;
  for (int w = 0; w < 21; ++w)
    for (int d = 0; d < 7; ++d) core.grid.days[d][w] = core.isDone(mon - 7 * w + d);
  MemKv kv;
  HabitStore::persist(kv, core, 1, true);
  asEarlierRecipeFirmware(kv);
  HabitStore::State boot;
  HabitStore::load(kv, boot);
  CHECK(boardStatusRow(boot.core) == ".GGGG" + std::string(16, '.'));
  CHECK(boot.core.anchor == mon - 28);
  // A start from the cloud is not second-guessed.
  core.anchorFromCloud = true;
  MemKv kv2;
  HabitStore::persist(kv2, core, 1, true);
  asEarlierRecipeFirmware(kv2);
  HabitStore::load(kv2, boot);
  CHECK(boot.core.anchor == mon - 7 * 20);
  CHECK(boardStatusRow(boot.core) == ".GGGG" + std::string(16, 'R'));
}

// A Simple board that never got a start from the cloud keeps its first
// press as its start across a reboot (its lights are all dark: nothing to
// settle against).
TEST(simple_board_guessed_start_survives_a_reboot) {
  const int32_t first = day("2026-11-04");
  HabitCore core;
  core.clearToDefaults(first);
  for (int32_t d = first; d <= first + 30; d += 3) {
    core.checkWeekBoundary(d);
    bool done = false;
    core.toggleToday(d, done);
  }
  CHECK(!core.anchorFromCloud && core.anchor == first);
  MemKv kv;
  HabitStore::persist(kv, core, 1, true);
  HabitStore::State boot;
  HabitStore::load(kv, boot);
  CHECK(boot.core.anchor == first);
  CHECK(render(boot.core) == render(core));
}

// Settling happens once, on the first boot after earlier firmware. Later
// boots leave a guessed start alone, so it never creeps past a dark week
// inside the history (a week without a goal here, or an unreachable start
// week), which would darken the judged weeks before it.
TEST(a_settled_guess_does_not_creep_at_later_boots) {
  const int32_t mon = day("2026-12-14");
  HabitCore core;
  core.recipe = Id::WeeklyGoal;
  core.minimum = 2;
  core.isFirstWeek = false;
  core.anchorFromCloud = false;
  core.weekStart = mon;
  core.today = mon + 2;
  core.anchor = mon - 70;
  DayLog::clear(core.log, mon + 2);
  for (int w = 1; w <= 10; ++w) {
    core.weekTargets[w] = w == 5 ? 0 : 2;  // week 5 had no goal
    if (w != 5) {
      DayLog::set(core.log, mon - 7 * w, true);
      DayLog::set(core.log, mon - 7 * w + 1, w % 3 != 0);
    }
  }
  core.weekTargets[0] = 2;
  for (int w = 11; w < 21; ++w) core.weekTargets[w] = 2;
  core.refreshGrid();
  const std::string row = boardStatusRow(core);
  CHECK(row.substr(6, 5) != ".....");  // judged weeks older than the dark week 5
  for (int boot = 0; boot < 3; ++boot) {
    MemKv kv;
    HabitStore::persist(kv, core, 1, true);
    HabitStore::State loaded;
    HabitStore::load(kv, loaded);
    core = loaded.core;
    CHECK(core.anchor == mon - 70);
    CHECK(boardStatusRow(core) == row);
  }
  // As earlier firmware's blob, the same state would be settled (once).
  MemKv kv;
  HabitStore::persist(kv, core, 1, true);
  asEarlierRecipeFirmware(kv);
  HabitStore::State loaded;
  HabitStore::load(kv, loaded);
  CHECK(loaded.core.anchor > mon - 70);
}

// The clock is corrected back to before a start the cloud sent: presses
// are never swallowed. The board runs from the corrected day (heldStart)
// until its clock reaches the start, keeps and reports the real start, and
// keeps that across a reboot. Simple and Goal.
TEST(clock_back_before_the_clouds_start_still_counts_presses) {
  const int32_t t = day("2026-12-10");
  for (int mode = 0; mode < 2; ++mode) {
    HabitCore core;
    core.clearToDefaults(t - 20);
    for (int32_t d = t - 20; d <= t; ++d) core.checkWeekBoundary(d);
    const char* json = mode ? BoardRecipe::kWeeklyGoalJson : BoardRecipe::kSimpleJson;
    CHECK(core.applyRecipe(json, std::strlen(json), t, 1, DayLog::mondayOf(t - 20), t) ==
          HabitCore::RecipeResult::Applied);
    core.checkWeekBoundary(t - 6);  // set back 6 days, into the week before
    CHECK(core.anchor == t && core.heldStart == t - 6);
    bool done = false;
    CHECK(core.toggleToday(t - 6, done) && done);
    const std::vector<std::string> picture = render(core);
    int lit = 0;
    for (const auto& line : picture)
      for (char c : line) lit += c != '.';
    if (mode) {
      CHECK(lit == 2);  // the day and its week met (goal 1)
      CHECK(boardStatusRow(core)[0] == 'G');
    } else {
      CHECK(lit == 1 && picture[0][0] != '.');  // the first press is the top-left light
    }
    // The next day the press is still there and still counts.
    core.checkWeekBoundary(t - 5);
    bool changed = false;
    CHECK(core.setDay(t - 6, true, t - 5, changed));  // editable from the held start
    CHECK(!core.setDay(t - 7, true, t - 5, changed));  // before it: before the habit
    MemKv kv;
    HabitStore::persist(kv, core, 1, true);
    HabitStore::State boot;
    HabitStore::load(kv, boot);
    CHECK(boot.core.anchor == t && boot.core.heldStart == t - 6);
    CHECK(render(boot.core) == render(core));
    // The clock reaches the start: it counts from the start again.
    core.checkWeekBoundary(t);
    CHECK(core.heldStart == kNoDate && core.judgingStart() == t);
  }
}

// A start the cloud sent while a forward clock jump was pending survives the
// guard putting the saved state back (the cloud would not send it again).
TEST(a_start_applied_during_a_pending_clock_jump_survives_the_correction) {
  const int32_t t = day("2026-12-10");
  HabitCore core;
  core.clearToDefaults(t - 10);
  for (int32_t d = t - 10; d <= t; ++d) core.checkWeekBoundary(d);
  bool done = false;
  core.toggleToday(t, done);
  ClockJumpGuard guard;
  CHECK(guard.observe(core, t, 0) == ClockJumpGuard::Step::Normal);
  CHECK(guard.observe(core, t + 60, 1000) == ClockJumpGuard::Step::Pending);
  core.checkWeekBoundary(t + 60);
  const int32_t start = t - 4;
  CHECK(core.applyRecipe(BoardRecipe::kWeeklyGoalJson, std::strlen(BoardRecipe::kWeeklyGoalJson), start, 2,
                         DayLog::mondayOf(t + 60), t + 60) == HabitCore::RecipeResult::Applied);
  guard.carryRecipe(BoardRecipe::kWeeklyGoalJson, std::strlen(BoardRecipe::kWeeklyGoalJson), start, 2,
                    DayLog::mondayOf(t + 60));
  CHECK(guard.observe(core, t + 1, 2000) == ClockJumpGuard::Step::Corrected);
  CHECK(core.anchor == start && core.anchorFromCloud && core.recipe == Id::WeeklyGoal && core.minimum == 2);
  CHECK(core.isDone(t));
  // Without carrying it, the start would be lost.
  HabitCore other;
  other.clearToDefaults(t - 10);
  for (int32_t d = t - 10; d <= t; ++d) other.checkWeekBoundary(d);
  other.toggleToday(t, done);
  ClockJumpGuard lossy;
  lossy.observe(other, t, 0);
  lossy.observe(other, t + 60, 1000);
  other.applyRecipe(BoardRecipe::kWeeklyGoalJson, std::strlen(BoardRecipe::kWeeklyGoalJson), start, 2,
                    DayLog::mondayOf(t + 60), t + 60);
  CHECK(lossy.observe(other, t + 1, 2000) == ClockJumpGuard::Step::Corrected);
  CHECK(other.anchor != start);
}

// Older firmware let a history edit judge a week before the board's first
// press (column 10 here); the weeks between were never judged. The guess
// stops at the newest dark week: those weeks stay dark, the edited week's
// light goes dark too (until the cloud's start date arrives).
TEST(old_edit_before_the_first_press_does_not_turn_the_gap_red) {
  const int32_t mon = day("2026-12-14");
  HabitCore::WeeklyGrid old{};
  for (int w = 0; w < 21; ++w) old.success[w] = -1;
  for (int w = 1; w <= 4; ++w) {
    for (int d = 0; d < 3; ++d) old.days[d][w] = true;
    old.success[w] = 1;
  }
  old.days[2][10] = true;
  old.success[10] = 0;
  HabitCore core;
  core.recipe = Id::WeeklyGoal;
  core.minimum = 3;
  for (int w = 0; w < 21; ++w) core.weekTargets[w] = 3;
  core.isFirstWeek = false;
  core.weekStart = mon;
  core.migrateFromGrid(old, mon);
  CHECK(boardStatusRow(core) == ".GGGG" + std::string(16, '.'));
  CHECK(core.isDone(mon - 70 + 2));
}

// A restore without a start date starts at the first done day, not 20 weeks
// back: no empty week before it turns red.
TEST(restore_without_a_start_date_starts_at_the_first_done_day) {
  const int32_t mon = day("2026-12-14");
  bool days[7][21] = {};
  for (int w = 1; w <= 3; ++w)
    for (int d = 0; d < 3; ++d) days[d][w] = true;
  HabitCore core;
  core.recipe = Id::WeeklyGoal;
  core.today = mon + 1;
  core.restore(days, nullptr, kNoDate, mon, 3, nullptr);
  CHECK(!core.anchorFromCloud);
  CHECK(core.anchor == mon - 21);
  CHECK(boardStatusRow(core) == ".GGG" + std::string(17, '.'));
}

// A start from the cloud is kept when the clock goes back past it (the board
// judges nothing until the clock reaches it again); a guessed one moves to
// the corrected today.
TEST(clock_set_back_keeps_a_start_from_the_cloud) {
  const int32_t start = day("2026-12-02");
  HabitCore core = goalBoard(start, 1, {start, start + 1}, start + 3);
  CHECK(core.anchorFromCloud && core.anchor == start);
  core.checkWeekBoundary(start - 30);
  CHECK(core.anchor == start);
  CHECK(boardStatusRow(core) == std::string(21, '.'));
  core.checkWeekBoundary(start + 3);
  CHECK(core.anchor == start);
  HabitCore guessed;
  guessed.recipe = Id::WeeklyGoal;
  guessed.initEmpty(start + 3);
  guessed.checkWeekBoundary(start - 30);
  CHECK(guessed.anchor == start - 30);
}

// --- Board and cloud converge ------------------------------------------------
//
// The cloud side, written apart from the board: the habit's start date and
// chosen mode (board_habit_eras), the week goals it mirrors from the board's
// snapshots (persist_visible_week_targets_for_history_era; SQL test 71 part
// 4 checks that visible_week_targets equals what the board reported), and
// the snapshot reconciliation of migration 20261216111000:
// - only for a board that reports a start (confirmed anchor_date);
// - a different mode is sent with the choice's key (no ':board:' part);
// - the same mode with another start is sent, the start clamped to the
//   board's today, unless the board already holds the real start; the key
//   names the board's start unless clamped;
// - nothing while a recipe command is queued or delivered; one command per
//   request key.
// Commands are delivered when the board is next online (deliver), not at
// once. Not modelled: command failure and the gateway's own retries, the
// recipe engine check (boards here always have one), recovery and removal
// states, time zones (the board's today is the cloud's), and the app RPCs'
// own keys beyond "a new choice". The app judges the board's days with the
// cloud's start and goals (lib/board.ts, ported above).
struct Cloud {
  int32_t start = kNoDate;
  bool wantSimple = false;
  int era = 1;
  int choice = 1;  // requested_at: a new choice (start moved, mode, reset)
  std::vector<std::pair<int32_t, uint8_t>> goals;  // Monday -> goal
  std::vector<std::string> sentKeys;
  int commands = 0;
  bool queued = false;  // a recipe command queued or delivered
  int32_t queuedAnchor = kNoDate;
  bool queuedSimple = false;
  int refusedChoice = -1;  // the choice whose command the board refused
  static int& refusals() {
    static int count = 0;
    return count;
  }

  uint8_t goalFor(int32_t monday, uint8_t fallback) const {
    for (const auto& entry : goals)
      if (entry.first == monday) return entry.second;
    return fallback;
  }
  void upload(const HabitCore& core) {
    for (uint8_t w = 0; w < 21; ++w) {
      const int32_t monday = core.weekStart - 7 * w;
      bool found = false;
      for (auto& entry : goals)
        if (entry.first == monday) {
          entry.second = core.weekTarget(w);
          found = true;
        }
      if (!found) goals.push_back({monday, core.weekTarget(w)});
    }
  }
  int32_t eraAnchorFor(const HabitCore& core) const {
    const int32_t boardToday = core.boardToday();
    return start > boardToday ? boardToday : start;
  }
  // The app's command for a new choice (update_active_habit_metadata_from_app,
  // set_active_habit_start_date_from_app): queued with the choice's key.
  void appSends(const HabitCore& core) {
    const bool clamped = start > core.boardToday();
    sentKeys.push_back(std::to_string(era) + ":" + std::to_string(start) + ":" + std::to_string(choice) + ":" +
                       (clamped ? "clamped" : ""));
    ++commands;
    queued = true;
    queuedAnchor = eraAnchorFor(core);
    queuedSimple = wantSimple;
  }
  // The reconciliation after an upload; true when it queued a command.
  bool reconcileQueue(const HabitCore& core) {
    if (queued) return false;
    const int32_t eraAnchor = eraAnchorFor(core);
    const bool clamped = start > core.boardToday();
    const bool sameMode = core.isSimple() == wantSimple;
    const bool startDiffers = core.anchor != kNoDate && core.anchor != eraAnchor && core.anchor != start;
    if (sameMode && !startDiffers) return false;
    std::string key = std::to_string(era) + ":" + std::to_string(start) + ":" + std::to_string(choice) + ":" +
                      (clamped ? "clamped" : "");
    if (sameMode && !clamped) key += ":board:" + std::to_string(core.anchor);
    if (has(sentKeys, key)) return false;
    sentKeys.push_back(key);
    ++commands;
    queued = true;
    queuedAnchor = eraAnchor;
    queuedSimple = wantSimple;
    return true;
  }
  // The board gets the waiting command (it is online).
  bool deliver(HabitCore& core, int32_t now) {
    if (!queued) return false;
    queued = false;
    const char* json = queuedSimple ? BoardRecipe::kSimpleJson : BoardRecipe::kWeeklyGoalJson;
    if (core.applyRecipe(json, std::strlen(json), queuedAnchor, core.minimum, DayLog::mondayOf(now), now) ==
        HabitCore::RecipeResult::Applied) {
      return true;
    }
    // Refused (its clock went back past the start since it was queued):
    // marked failed; by design not asked again until the owner chooses again.
    refusedChoice = choice;
    ++refusals();
    return false;
  }
  // Online at once: upload, reconcile, deliver. True when a command was
  // sent and applied.
  bool reconcile(HabitCore& core, int32_t now) {
    upload(core);
    if (!reconcileQueue(core)) return false;
    const bool applied = deliver(core, now);
    upload(core);
    return applied;
  }
  static bool has(const std::vector<std::string>& keys, const std::string& key) {
    for (const auto& entry : keys)
      if (entry == key) return true;
    return false;
  }
  std::string appRow(const HabitCore& core) const {
    uint8_t targets[21];
    bool days[7][21];
    for (uint8_t w = 0; w < 21; ++w) {
      targets[w] = goalFor(core.weekStart - 7 * w, core.minimum);
      for (uint8_t d = 0; d < 7; ++d) days[d][w] = core.isDone(core.weekStart - 7 * w + d);
    }
    return appStatusRow(days, core.weekStart, DayLog::weekdayMonday0(core.boardToday()), start, targets);
  }
};

// (a) An upgraded board guessed its start; the cloud has the real one
// (earlier here). They differ until the board's first snapshot, then the
// board takes the cloud's start and both draw the same row.
TEST(upgrade_converges_on_the_clouds_start) {
  const int32_t mon = day("2026-12-14");
  HabitCore::WeeklyGrid old{};
  for (int w = 0; w < 21; ++w) old.success[w] = -1;
  for (int w = 1; w <= 4; ++w) {
    for (int d = 0; d < 3; ++d) old.days[d][w] = true;
    old.success[w] = 1;
  }
  HabitCore core;
  core.recipe = Id::WeeklyGoal;
  core.minimum = 3;
  for (int w = 0; w < 21; ++w) core.weekTargets[w] = 3;
  core.isFirstWeek = false;
  core.weekStart = mon;
  core.migrateFromGrid(old, mon);
  core.checkWeekBoundary(mon + 2);
  Cloud cloud;
  cloud.start = mon - 7 * 8;  // claimed eight weeks ago, first press four weeks ago
  CHECK(boardStatusRow(core) == ".GGGG" + std::string(16, '.'));
  CHECK(cloud.appRow(core) == ".GGGGRRRR" + std::string(12, '.'));  // what the app shows today
  cloud.upload(core);
  CHECK(cloud.reconcile(core, mon + 2));
  CHECK(core.anchor == cloud.start && core.anchorFromCloud);
  CHECK(boardStatusRow(core) == cloud.appRow(core));
  CHECK(!cloud.reconcile(core, mon + 2));  // nothing more to send
  // A reboot keeps the real start.
  MemKv kv;
  HabitStore::persist(kv, core, 1, true);
  HabitStore::State boot;
  HabitStore::load(kv, boot);
  CHECK(boot.core.anchor == cloud.start && boardStatusRow(boot.core) == cloud.appRow(core));
}

// (b) A Goal board reset from the app: the cloud's start is the reset day,
// the board's guess follows today while nothing is pressed (all dark). The
// next snapshot after the guess moved brings the cloud's start; from then on
// both judge the empty reset week.
TEST(reset_converges_on_the_clouds_start) {
  const int32_t mon = day("2026-11-30");
  HabitCore core = goalBoard(mon - 21, 3, {}, mon);
  Cloud cloud;
  cloud.era = 2;
  cloud.start = mon;
  core.resetHistory(mon, 3);
  cloud.upload(core);
  CHECK(!cloud.reconcile(core, mon));  // same day: the guess is the start
  core.checkWeekBoundary(mon + 1);
  CHECK(core.anchor == mon + 1);
  cloud.upload(core);
  CHECK(cloud.reconcile(core, mon + 1));
  CHECK(core.anchor == mon && core.anchorFromCloud);
  for (int32_t d = mon + 2; d <= mon + 9; ++d) {
    core.checkWeekBoundary(d);
    cloud.upload(core);
    cloud.reconcile(core, d);
    CHECK(boardStatusRow(core) == cloud.appRow(core));
  }
  CHECK(first(boardStatusRow(core), 2) == ".R");
  CHECK(cloud.commands == 1);
}

// (c) The clock goes back past the start (a correction of 3+ days) and is
// put right later. The board keeps the cloud's start, so the cloud has
// nothing to send and both draw the same row all along.
TEST(clock_set_back_and_forward_stays_on_the_clouds_start) {
  const int32_t start = day("2026-12-02");
  HabitCore core = goalBoard(start, 2, {start, start + 1, start + 7}, start + 10);
  Cloud cloud;
  cloud.start = start;
  cloud.upload(core);
  CHECK(boardStatusRow(core) == cloud.appRow(core));
  for (int32_t d : {start - 5, start - 4, start - 3, start + 10, start + 11, start + 18}) {
    core.checkWeekBoundary(d);
    cloud.upload(core);
    cloud.reconcile(core, d);
    CHECK(core.anchor == start);
    CHECK(boardStatusRow(core) == cloud.appRow(core));
  }
  CHECK(cloud.commands == 0);
}

// A board whose start was clamped by earlier recipe firmware (a clock set
// back), still flagged as from the cloud, after the owner's choice was sent
// and applied once: the reconciliation's request key carries the board's
// anchor, so the real start goes out again (the choice's own key, already
// used, never would).
TEST(a_start_clamped_by_earlier_firmware_is_sent_again) {
  const int32_t start = day("2026-12-02");
  HabitCore core = goalBoard(start, 2, {start + 7, start + 8}, start + 20);
  Cloud cloud;
  cloud.start = start;
  // The app's command for this choice, applied long ago.
  cloud.sentKeys.push_back(std::to_string(cloud.era) + ":" + std::to_string(start) + ":" + std::to_string(cloud.choice) + ":");
  for (int w = 0; w < 21; ++w) core.weekTargets[w] = 2;  // a goal in the weeks before the start too
  core.anchor = start - 9;  // what the old clamp left
  core.refreshGrid();
  CHECK(boardStatusRow(core) != cloud.appRow(core));
  cloud.upload(core);
  CHECK(cloud.reconcile(core, start + 20));
  CHECK(core.anchor == start && boardStatusRow(core) == cloud.appRow(core));
}

// The same three, and moved start dates, on random histories: whenever the
// board is online and at or past the cloud's start, after its snapshot the
// board and the app draw the same row, and a guessed start never stays once
// the board has been online.
// The model's reconciliation branches, as in the SQL: a mode change keyed
// on the choice alone, nothing while a command waits, nothing for a board
// that reports no start.
TEST(cloud_model_follows_the_sql_branches) {
  const int32_t mon = day("2026-12-07");
  HabitCore core;
  core.clearToDefaults(mon);
  core.recipe = Id::WeeklyGoal;
  core.minimum = 2;
  for (int w = 0; w < 21; ++w) core.weekTargets[w] = 2;
  core.checkWeekBoundary(mon + 3);
  Cloud cloud;
  cloud.start = mon + 1;
  cloud.wantSimple = true;
  cloud.upload(core);
  CHECK(cloud.reconcileQueue(core));
  CHECK(cloud.sentKeys.back() == "1:" + std::to_string(mon + 1) + ":1:");  // no ':board:' part
  CHECK(!cloud.reconcileQueue(core));  // one waits: nothing more
  CHECK(cloud.deliver(core, mon + 3));
  CHECK(core.isSimple() && core.anchor == mon + 1);
  CHECK(!cloud.reconcileQueue(core));
  // Same mode, another start: keyed on the board's start too.
  core.anchor = mon + 2;
  CHECK(cloud.reconcileQueue(core));
  CHECK(cloud.sentKeys.back() == "1:" + std::to_string(mon + 1) + ":1::board:" + std::to_string(mon + 2));
  cloud.deliver(core, mon + 3);
  // A board that reports no start gets no start.
  core.anchor = kNoDate;
  CHECK(!cloud.reconcileQueue(core));
}

TEST(board_and_cloud_converge_on_random_histories) {
  int diverging = 0;
  int compared = 0;
  int sentByReconciliation = 0;
  srand(4242);
  for (int trial = 0; trial < 1500 && diverging == 0; ++trial) {
    int32_t now = DayLog::fromCivil(2025, 3, 1) + rand() % 300;
    HabitCore core;
    Cloud cloud;
    if (trial % 2) {
      // Upgraded from older firmware with some history.
      OldBoard old;
      old.init(now - 7 * (rand() % 15));
      int32_t t = old.lastWeekStart;
      while (t < now) {
        t += 1;
        old.boundary(t);
        if (rand() % 3 == 0) old.toggle(t);
      }
      core = migrated(old);
      cloud.start = now - rand() % 120;
    } else {
      core.clearToDefaults(now);
      core.recipe = Id::WeeklyGoal;
      core.minimum = static_cast<uint8_t>(1 + rand() % 7);
      for (int w = 0; w < 21; ++w) core.weekTargets[w] = core.minimum;
      cloud.start = now - rand() % 10;
    }
    core.checkWeekBoundary(now);
    int32_t realNow = now;
    for (int i = 0; i < 200 && diverging == 0; ++i) {
      const int op = rand() % 20;
      bool done = false;
      bool changed = false;
      if (op < 8) {
        realNow += (rand() % 25 == 0) ? 7 + rand() % 20 : 1;
        now = realNow;
      } else if (op < 13) {
        bool d = false;
        core.checkWeekBoundary(now);
        core.toggleToday(now, d);
      } else if (op < 15) {
        core.checkWeekBoundary(now);
        core.setDay(now - rand() % 60, rand() % 2, now, changed);
      } else if (op == 15) {
        // The clock goes wrong (back 3 to 40 days) until the next day step.
        now = realNow - 3 - rand() % 38;
      } else if (op == 16) {
        // The app moves the start earlier or switches the mode: a new choice,
        // queued by the app (it replaces a waiting command).
        if (rand() % 3 == 0) {
          cloud.wantSimple = !cloud.wantSimple;
        } else {
          cloud.start -= 1 + rand() % 30;
        }
        cloud.choice += 1;
        core.checkWeekBoundary(now);
        cloud.appSends(core);
      } else if (op == 17) {
        // A reset from the app: a new era starting on the cloud's today.
        core.checkWeekBoundary(now);
        core.resetHistory(now, core.minimum);
        Cloud next;
        next.start = realNow;
        next.era = cloud.era + 1;
        next.wantSimple = cloud.wantSimple;
        cloud = next;
      } else {
        core.checkWeekBoundary(now);
        core.applyWeeklyTarget(static_cast<uint8_t>(1 + rand() % 7), DayLog::mondayOf(now), now);
      }
      done = done || changed;
      core.checkWeekBoundary(now);
      if (rand() % 3 == 0) continue;  // offline this step
      // Online: the waiting command arrives, the board sends its snapshot,
      // the reconciliation may queue one, which arrives now or next time.
      cloud.deliver(core, now);
      core.checkWeekBoundary(now);
      cloud.upload(core);
      if (cloud.reconcileQueue(core)) {
        ++sentByReconciliation;
        if (rand() % 2) continue;  // arrives next time online
        cloud.deliver(core, now);
        cloud.upload(core);
      }
      if (cloud.queued) continue;
      if (cloud.refusedChoice == cloud.choice) continue;  // waits for the owner's next choice
      if (core.boardToday() < cloud.start) continue;  // the board's clock is before the habit
      ++compared;
      if (core.isSimple() != cloud.wantSimple || core.anchor != cloud.start) {
        ++diverging;
        std::printf("  not converged in trial %d step %d op %d: mode %d/%d anchor %s cloud %s\n", trial, i, op,
                    core.isSimple(), cloud.wantSimple, dateText(core.anchor).c_str(), dateText(cloud.start).c_str());
        continue;
      }
      if (core.isSimple()) continue;
      const std::string board = boardStatusRow(core);
      const std::string app = cloud.appRow(core);
      if (board != app) {
        ++diverging;
        std::printf("  diverged in trial %d step %d op %d\n    board %s anchor %s cloud %s\n    app   %s\n", trial, i,
                    op, board.c_str(), dateText(core.anchor).c_str(), dateText(cloud.start).c_str(), app.c_str());
      }
    }
  }
  std::printf("  convergence: %d rows compared, %d sent by the reconciliation, %d refused\n", compared,
              sentByReconciliation, Cloud::refusals());
  CHECK(diverging == 0);
  CHECK(compared > 50000 && sentByReconciliation > 500);
}

}  // namespace

int main(int argc, char** argv) {
  if (argc < 2) {
    std::printf("usage: %s <tests/fixtures>\n", argv[0]);
    return 2;
  }
  gFixtureDir = argv[1];
  for (const auto& test : registry()) {
    gCurrentTest = test.name;
    try {
      test.body();
    } catch (const std::exception& error) {
      ++gFailures;
      std::printf("  FAIL %s: exception %s\n", test.name, error.what());
    }
  }
  std::printf("board recipe host tests: %zu tests, %d checks, %d failures\n", registry().size(), gChecks, gFailures);
  return gFailures == 0 ? 0 : 1;
}
