// Host tests for what the board keeps in flash: the real habit_tracker.cpp,
// device_settings.cpp and habit_store.cpp on a flash store in memory
// (arduino/Preferences.h) that loses power at the n-th write, or refuses
// writes. Run: firmware/test/host/run.sh. Arguments: the firmware folder, then
// "long" for a random part of 20 seconds instead of a fraction of one.

#include <cstdio>
#include <cstring>
#include <functional>
#include <memory>
#include <random>
#include <string>
#include <vector>

#include <Preferences.h>

#include "device_settings.h"
#include "habit_tracker.h"
#include "source_text.h"

namespace {

int gChecks = 0;
int gFailures = 0;
int gCuts = 0;
int gRefusals = 0;
bool gLong = false;

void check(bool ok, const std::string& what) {
  ++gChecks;
  if (!ok && ++gFailures <= 40) {
    std::printf("  FAIL %s\n", what.c_str());
  }
}

int32_t day(const char* text) {
  int32_t value = DayLog::kNoDate;
  DayLog::parseDate(text, value);
  return value;
}

String dateText(int32_t value) {
  char out[11];
  DayLog::formatDate(value, out);
  return String(out);
}

tm noon(int32_t value) {
  tm out{};
  DayLog::toCivil(value, out.tm_year, out.tm_mon, out.tm_mday);
  out.tm_year -= 1900;
  out.tm_mon -= 1;
  out.tm_hour = 12;
  return out;
}

HabitTracker::WeekDate weekOf(int32_t value) { return HabitTracker::weekDateOf(DayLog::mondayOf(value)); }

const FakeFlash::Data& flash() { return FakeFlash::get().data; }

// One power-on. The members are what FirmwareApp keeps, started as it does.
struct Board {
  DeviceSettingsStore settings;
  HabitTracker tracker;
  void begin() {
    settings.begin(true);
    tracker.begin();
    tracker.setMinimum(settings.current().weeklyTarget);
  }
};

std::string lightsOf(const HabitTracker& tracker) {
  uint8_t cells[BoardLayout::kRows][BoardLayout::kCols];
  tracker.core().render(cells);
  std::string out;
  for (const auto& row : cells) {
    out += '\n';
    for (uint8_t cell : row) out += static_cast<char>('0' + cell);
  }
  return out;
}

// What the lights show and the app is told, the revision apart.
std::string habitOf(const HabitTracker& tracker) {
  std::string out = BoardRecipe::toJson(tracker.core().recipe);
  out += tracker.buildDayLogJson().c_str();
  out += lightsOf(tracker);
  out += "\ngoals ";
  for (uint8_t week = 0; week < Config::kWeeks; ++week) out += static_cast<char>('0' + tracker.weekTarget(week));
  out += "\ngoal " + std::to_string(tracker.minimum()) + " start " + std::to_string(tracker.core().anchor) + " week " +
         std::to_string(tracker.core().weekStart);
  return out;
}

std::string settingsOf(const DeviceSettingsState& s) {
  return std::string(s.name) + "|" + s.timezone + "|" + s.dayResetTime + "|" + s.palettePreset + "|" + s.paletteCustomJson +
         "|" + std::to_string(s.brightness) + "|" + std::to_string(s.weeklyTarget) + "|" + std::to_string(s.ambientAuto) +
         std::to_string(s.rewardEnabled) + std::to_string(static_cast<int>(s.rewardTrigger)) +
         std::to_string(static_cast<int>(s.rewardType));
}

std::string stateOf(const Board& board) {
  return habitOf(board.tracker) + "\nrevision " + std::to_string(board.tracker.runtimeRevision());
}

// The board after a power cut: what it holds once it knows the time again.
std::string afterRestart(int32_t today) {
  FakeFlash::get().arm(-1, -1, 0);
  Board board;
  board.begin();
  board.tracker.checkWeekBoundary(noon(today));
  return stateOf(board);
}

const int32_t kToday = day("2026-12-17");  // a Thursday

// A board used every other day since summer, stored, with its flash.
FakeFlash::Data usedBoard(bool simple, int32_t lastDay) {
  FakeFlash::get().data.clear();
  FakeFlash::get().arm(-1, -1, 0);
  Board board;
  board.begin();
  DeviceSettingsSyncPayload settings;
  settings.hasName = settings.hasTimezone = settings.hasWeeklyTarget = true;
  settings.name = "Reading";
  settings.timezone = "Europe/Riga";
  settings.weeklyTarget = 3;
  String failure;
  check(board.settings.applySync(settings, failure), "settings of the used board");
  const int32_t first = day("2026-07-20");
  board.tracker.clearToDefaults(noon(first));
  check(board.tracker.applyBoardRecipe(simple ? BoardRecipe::kSimpleJson : BoardRecipe::kWeeklyGoalJson, dateText(first), 3,
                                       dateText(first), noon(first), failure),
        "recipe of the used board");
  for (int32_t d = first; d <= lastDay; ++d) {
    board.tracker.checkWeekBoundary(noon(d));
    bool done = false;
    if (d % 2) board.tracker.queueLocalToggleToday(noon(d), done);
  }
  return flash();
}

struct Operation {
  const char* name;
  int32_t lastDay;  // the board last ran on this day
  // True: the board says it is done (a command is answered with "applied").
  std::function<bool(Board&)> run;
  bool isCommand;
  // FirmwareApp keeps the goal in the settings too: stored before the days, or
  // after them (0: neither).
  uint8_t goalBefore;
  uint8_t goalAfter;
};

bool storeGoal(Board& board, uint8_t goal) {
  DeviceSettingsSyncPayload settings;
  settings.hasWeeklyTarget = true;
  settings.weeklyTarget = goal;
  String failure;
  return goal == 0 || board.settings.applySync(settings, failure);
}

bool runWhole(const Operation& operation, Board& board) {
  return storeGoal(board, operation.goalBefore) && operation.run(board) && storeGoal(board, operation.goalAfter);
}

std::vector<Operation> operations() {
  std::vector<Operation> list;
  list.push_back({"press", kToday, [](Board& b) { bool done = false; return b.tracker.queueLocalToggleToday(noon(kToday), done); }, false, 0, 0});
  list.push_back({"undo", kToday, [](Board& b) {
    bool done = false;
    b.tracker.queueLocalToggleToday(noon(kToday), done);
    return b.tracker.queueLocalToggleToday(noon(kToday), done);
  }, false, 0, 0});
  list.push_back({"first press of a new day", kToday - 1, [](Board& b) { bool done = false; return b.tracker.queueLocalToggleToday(noon(kToday), done); }, false, 0, 0});
  list.push_back({"new week", day("2026-12-13"), [](Board& b) { b.tracker.checkWeekBoundary(noon(kToday)); return true; }, false, 0, 0});
  list.push_back({"three weeks later", kToday - 20, [](Board& b) { b.tracker.checkWeekBoundary(noon(kToday)); return true; }, false, 0, 0});
  list.push_back({"day set in the app", kToday, [](Board& b) {
    String failure;
    return b.tracker.applyCloudState(dateText(kToday), !b.tracker.isDoneOn(noon(kToday)), noon(kToday), b.tracker.runtimeRevision(), failure);
  }, true, 0, 0});
  list.push_back({"history edit", kToday, [](Board& b) {
    String failure;
    HabitTracker::HistoryDraftUpdate updates[3];
    for (int index = 0; index < 3; ++index) {
      updates[index].localDate = dateText(kToday - 3 - 9 * index);
      updates[index].isDone = !b.tracker.core().isDone(kToday - 3 - 9 * index);
    }
    const HabitTracker::WeekDate week = weekOf(kToday);
    return b.tracker.applyHistoryDraft(updates, 3, "[5,5,4,4,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3]", &week, noon(kToday),
                                       b.tracker.runtimeRevision(), failure);
  }, true, 0, 0});
  list.push_back({"weekly goal", kToday, [](Board& b) {
    String failure;
    return b.tracker.applyWeeklyTargetChange(6, weekOf(kToday), noon(kToday), failure);
  }, true, 6, 0});
  list.push_back({"history reset", kToday, [](Board& b) {
    String failure;
    return b.tracker.resetHistory(noon(kToday), 4, b.tracker.runtimeRevision(), failure);
  }, true, 4, 0});
  list.push_back({"restore", kToday, [](Board& b) {
    std::string days = "[";
    for (int week = 0; week < 21; ++week) days += std::string(week ? "," : "") + "[true,false,false,true,false,false,false]";
    String failure;
    return b.tracker.restoreFromSnapshot(String((days + "]").c_str()), "[3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3]", "2026-08-03",
                                         weekOf(kToday), 3, b.tracker.runtimeRevision() + 40, nullptr, failure);
  }, true, 3, 0});
  list.push_back({"to Simple", kToday, [](Board& b) {
    String failure;
    return b.tracker.applyBoardRecipe(BoardRecipe::kSimpleJson, "2026-09-01", 2, dateText(DayLog::mondayOf(kToday)), noon(kToday), failure);
  }, true, 0, 2});
  list.push_back({"to Weekly goal", kToday, [](Board& b) {
    String failure;
    return b.tracker.applyBoardRecipe(BoardRecipe::kWeeklyGoalJson, "2026-09-01", 5, dateText(DayLog::mondayOf(kToday)), noon(kToday), failure);
  }, true, 0, 5});
  return list;
}

std::string daysOf(const std::string& state) { return state.substr(state.find("{\"end\""), 80); }

void powerCutAtEveryWrite() {
  int between = 0;
  for (int simple = 0; simple < 2; ++simple) {
    for (const Operation& operation : operations()) {
      const std::string name = std::string(operation.name) + (simple ? ", Simple" : ", Weekly goal");
      const FakeFlash::Data before = usedBoard(simple == 1, operation.lastDay);
      const std::string oldState = afterRestart(kToday);
      FakeFlash::get().data = before;
      Board whole;
      whole.begin();
      FakeFlash::get().arm(-1, -1, 0);
      check(runWhole(operation, whole), name + ": works");
      const int total = FakeFlash::get().writes;
      const std::string newState = stateOf(whole);
      check(afterRestart(kToday) == newState, name + ": stored is what is shown");
      check(total >= 5, name + ": writes");
      std::string middle = newState;
      if (name.compare(0, 4, "undo") == 0) {  // two changes, one after the other
        FakeFlash::get().data = before;
        Board half;
        half.begin();
        bool done = false;
        half.tracker.queueLocalToggleToday(noon(kToday), done);
        middle = stateOf(half);
      }
      for (int cut = 0; cut < total; ++cut) {
        ++gCuts;
        const std::string where = name + ", cut at write " + std::to_string(cut) + " of " + std::to_string(total);
        FakeFlash::get().data = before;
        Board board;
        board.begin();
        FakeFlash::get().arm(cut, -1, 0);
        bool finished = true;
        try {
          runWhole(operation, board);
        } catch (const PowerCut&) {
          finished = false;
        }
        check(!finished, where + ": cut");
        const std::string state = afterRestart(kToday);
        if (state == oldState || state == newState || state == middle) {
          continue;
        }
        // Between the settings and the days: whole days, only the goal is
        // ahead or behind, and the command, still unanswered, comes again.
        ++between;
        check(operation.goalBefore + operation.goalAfter != 0, where + ": the old state or the new one");
        check(daysOf(state) == daysOf(oldState) || daysOf(state) == daysOf(newState), where + ": the days");
        Board again;
        again.begin();
        again.tracker.checkWeekBoundary(noon(kToday));
        check(runWhole(operation, again), where + ": comes again");
        check(habitOf(again.tracker) == habitOf(whole.tracker) && afterRestart(kToday) == stateOf(again), where + ": completed");
      }
    }
  }
  std::printf("  power cuts between the goal in the settings and the days: %d\n", between);
}

// What is stored, read by a board that starts now.
std::string stored() {
  const FakeFlash::Data keep = flash();
  Board board;
  board.tracker.begin();
  FakeFlash::get().data = keep;
  return stateOf(board);
}

// Writes that fail while the power stays on: from every write on, for one
// write, a few, or all of them for a while.
void refusedWrites() {
  for (int simple = 0; simple < 2; ++simple) {
    for (const Operation& operation : operations()) {
      const FakeFlash::Data before = usedBoard(simple == 1, operation.lastDay);
      Board whole;
      whole.begin();
      FakeFlash::get().arm(-1, -1, 0);
      operation.run(whole);
      const int total = FakeFlash::get().writes;
      const std::string wanted = stateOf(whole);
      for (int from = 0; from < total; ++from) {
        for (int count : {1, 3, 1000000}) {
          ++gRefusals;
          FakeFlash::get().data = before;
          Board board;
          board.begin();
          const std::string oldState = stateOf(board);
          FakeFlash::get().arm(-1, from, count);
          const bool applied = operation.run(board);
          const std::string shown = stateOf(board);
          const std::string where = std::string(operation.name) + ", " + std::to_string(count) + " writes refused from " +
                                    std::to_string(from);
          if (operation.isCommand) {
            check(shown == (applied ? wanted : oldState), where + ": all of it or nothing");
            check(!applied || stored() == shown, where + ": applied means stored");
          } else {
            check(applied, where + ": the board goes on");
            check(shown == wanted, where + ": the light shows the press");
          }
          check(board.tracker.notStored() || !applied || stored() == shown, where + ": nothing is reported that is not stored");
          // The fault ends; the board stores by itself, without another press.
          FakeFlash::get().arm(-1, -1, 0);
          bool sendsSnapshot = false;
          for (int tick = 0; tick < 100 && board.tracker.notStored(); ++tick) {
            FakeArduino::clockMs() += 100;
            sendsSnapshot = board.tracker.checkWeekBoundary(noon(kToday)) || sendsSnapshot;
          }
          check(!board.tracker.notStored(), where + ": stored within ten seconds");
          check(stateOf(board) == shown, where + ": the same after storing");
          check(stored() == shown, where + ": stored in the end");
        }
      }
    }
  }
}

// Flash that never works again: the board shows the press, reports nothing and
// tries less and less often.
void flashThatStaysBroken() {
  usedBoard(false, kToday);
  Board board;
  board.begin();
  FakeFlash::get().arm(-1, 0, 1 << 30);
  bool done = false;
  const bool was = board.tracker.isDoneOn(noon(kToday));
  check(board.tracker.queueLocalToggleToday(noon(kToday), done) && done == !was, "broken flash: the press shows");
  check(board.tracker.notStored(), "broken flash: not reported");
  for (uint32_t second = 0; second < 30UL * 24UL * 3600UL; ++second) {
    FakeArduino::clockMs() += 1000;
    board.tracker.checkWeekBoundary(noon(kToday));
  }
  // Two writes a try, the last ones 68 minutes apart.
  check(FakeFlash::get().writes > 1200 && FakeFlash::get().writes < 1400,
        "broken flash: " + std::to_string(FakeFlash::get().writes) + " writes in 30 days");
}

// A clock jump not yet confirmed stores nothing, also after a failed write.
void failedWriteDuringAClockJump() {
  usedBoard(false, kToday);
  Board board;
  board.begin();
  FakeFlash::get().arm(-1, 0, 1);
  bool done = false;
  board.tracker.queueLocalToggleToday(noon(kToday), done);
  FakeFlash::get().arm(-1, -1, 0);
  for (int tick = 0; tick < 100; ++tick) {
    FakeArduino::clockMs() += 1000;
    check(tick == 0 || !board.tracker.checkWeekBoundary(noon(kToday + 90)), "clock jump: nothing new to report");
    if (tick == 0) board.tracker.checkWeekBoundary(noon(kToday + 90));
  }
  check(FakeFlash::get().writes == 0 && board.tracker.notStored(), "clock jump: nothing is stored");
  board.tracker.checkWeekBoundary(noon(kToday));
  check(!board.tracker.notStored() && board.tracker.isDoneOn(noon(kToday)) == done && stored() == stateOf(board),
        "clock jump: the press is stored once the clock is right");
}

void newSettings(DeviceSettingsSyncPayload& next) {
  next.hasName = next.hasTimezone = next.hasBrightness = next.hasWeeklyTarget = next.hasPalettePreset = true;
  next.hasDayResetTime = next.hasAmbientAuto = next.hasRewardEnabled = next.hasPaletteCustom = true;
  next.name = "Running";
  next.timezone = "America/New_York";
  next.brightness = 20;
  next.weeklyTarget = 5;
  next.palettePreset = "amber";
  next.dayResetTime = "03:00";
  next.ambientAuto = false;
  next.rewardEnabled = true;
  next.paletteCustomJson = "{\"dayOn\":\"#112233\"}";
}

void settingsAreAppliedOnlyWhenStored() {
  const FakeFlash::Data before = usedBoard(false, kToday);
  Board whole;
  whole.begin();
  const std::string oldSettings = settingsOf(whole.settings.current());
  DeviceSettingsSyncPayload next;
  newSettings(next);
  String failure;
  FakeFlash::get().arm(-1, -1, 0);
  check(whole.settings.applySync(next, failure), "settings: applied");
  const int total = FakeFlash::get().writes;
  check(total == 9, "settings: only what changed is written, " + std::to_string(total));
  const std::string wanted = settingsOf(whole.settings.current());
  check(whole.settings.applySync(next, failure) && FakeFlash::get().writes == total, "settings: the same again writes nothing");
  for (int from = 0; from < total; ++from) {
    for (int count : {1, 1000}) {
      ++gRefusals;
      const std::string where = "settings, " + std::to_string(count) + " writes refused from " + std::to_string(from);
      FakeFlash::get().data = before;
      Board board;
      board.begin();
      FakeFlash::get().arm(-1, from, count);
      check(!board.settings.applySync(next, failure), where + ": not answered with applied");
      check(settingsOf(board.settings.current()) == oldSettings, where + ": nothing changed");
      if (count == 1) {
        Board restarted;
        restarted.begin();
        check(settingsOf(restarted.settings.current()) == oldSettings, where + ": nor after a restart");
      }
      FakeFlash::get().arm(-1, -1, 0);
      check(board.settings.applySync(next, failure) && settingsOf(board.settings.current()) == wanted, where + ": works later");
    }
  }
  // A name kept empty is not a failed write.
  FakeFlash::get().data = before;
  FakeFlash::get().data["ao_settings"]["name"].bytes.clear();
  Board unnamed;
  unnamed.begin();
  check(storeGoal(unnamed, 6) && unnamed.settings.current().weeklyTarget == 6, "settings: a board without a name takes them");
  // One bad value refuses all of them, on the board too.
  FakeFlash::get().data = before;
  Board board;
  board.begin();
  next.palettePreset = "no such palette";
  check(!board.settings.applySync(next, failure) && settingsOf(board.settings.current()) == oldSettings,
        "settings: a refused command changes nothing");
}

// The recipe never changes without its start and goals.
void recipeCutAtEveryWrite() {
  for (int simple = 0; simple < 2; ++simple) {
    const FakeFlash::Data before = usedBoard(simple == 1, kToday);
    const std::string oldState = afterRestart(kToday);
    std::string newState;
    for (int cut = -1, total = 0; cut < total; ++cut) {  // first without a cut
      ++gCuts;
      FakeFlash::get().data = before;
      Board board;
      board.begin();
      FakeFlash::get().arm(cut, -1, 0);
      try {
        String failure;
        board.tracker.applyBoardRecipe(simple ? BoardRecipe::kWeeklyGoalJson : BoardRecipe::kSimpleJson, "2026-09-01", 3,
                                       dateText(DayLog::mondayOf(kToday)), noon(kToday), failure);
      } catch (const PowerCut&) {
      }
      if (cut < 0) total = FakeFlash::get().writes;
      const std::string state = afterRestart(kToday);
      if (cut < 0) newState = state;
      check(state == oldState || state == newState,
            std::string(simple ? "to Weekly goal" : "to Simple") + ", cut at write " + std::to_string(cut) + ": a mix");
    }
    check(newState != oldState, "recipe: changed");
  }
}

// The keys of firmware 1.0.x, as an upgrade finds them, and the first starts
// of this firmware cut at every write.
void upgradeCutAtEveryWrite() {
  const FakeFlash::Data used = usedBoard(false, kToday);
  FakeFlash::Data old = used;
  for (const char* key : {"hcore", "gridMark", "recipe"}) old["ao_habit"].erase(key);
  FakeFlash::get().data = old;
  Board whole;
  FakeFlash::get().arm(-1, -1, 0);
  whole.begin();
  whole.tracker.checkWeekBoundary(noon(kToday));
  const int total = FakeFlash::get().writes;
  const std::string wanted = stateOf(whole);
  check(total >= 4, "upgrade: writes " + std::to_string(total));
  bool everyDay = true;
  for (int32_t d = DayLog::mondayOf(kToday) - 140; d <= kToday; ++d) {
    everyDay = everyDay && whole.tracker.core().isDone(d) == (d >= day("2026-07-20") && d % 2 != 0);
  }
  check(everyDay, "upgrade: every day of the old grid");
  for (int first = 0; first < total; ++first) {
    for (int second = -1; second < total; ++second) {
      ++gCuts;
      FakeFlash::get().data = old;
      for (int cut : {first, second}) {
        FakeFlash::get().arm(cut, -1, 0);
        try {
          Board board;
          board.begin();
          board.tracker.checkWeekBoundary(noon(kToday));
        } catch (const PowerCut&) {
        }
      }
      check(afterRestart(kToday) == wanted, "upgrade cut at write " + std::to_string(first) + ", then " + std::to_string(second));
    }
  }
}

// Back to firmware 1.0.x, days counted there, and this firmware again: a cut or
// a refused write while it takes them over loses none of them.
void daysOfOlderFirmwareAfterAWayBack() {
  const int32_t back = kToday - 8;
  FakeFlash::Data both = usedBoard(false, back);
  const FakeFlash::Data later = usedBoard(false, kToday);
  for (const char* key : {"grid", "weekStart", "minimum", "weekTgts", "firstWeek", "revision"}) {
    both["ao_habit"][key] = later.at("ao_habit").at(key);
  }
  FakeFlash::get().data = both;
  Board whole;
  FakeFlash::get().arm(-1, -1, 0);
  whole.begin();
  whole.tracker.checkWeekBoundary(noon(kToday));
  const int total = FakeFlash::get().writes;
  const std::string wanted = habitOf(whole.tracker);
  check(total >= 3, "way back: writes " + std::to_string(total));
  for (int32_t d = back; d <= kToday; ++d) {
    check(whole.tracker.core().isDone(d) == (d % 2 != 0), "way back: day " + std::to_string(d - back));
  }
  const auto start = [&](int cut, int refused) {
    FakeFlash::get().arm(cut, refused, 1);
    try {
      Board board;
      board.begin();
      board.tracker.checkWeekBoundary(noon(kToday));
    } catch (const PowerCut&) {
    }
  };
  const auto habitAfterwards = [&] {
    FakeFlash::get().arm(-1, -1, 0);
    Board board;
    board.begin();
    board.tracker.checkWeekBoundary(noon(kToday));
    return habitOf(board.tracker);
  };
  for (int first = 0; first < total; ++first) {
    ++gRefusals;
    FakeFlash::get().data = both;
    start(-1, first);
    check(habitAfterwards() == wanted, "way back, write " + std::to_string(first) + " refused");
    for (int second = -1; second < total; ++second) {
      ++gCuts;
      FakeFlash::get().data = both;
      start(first, -1);
      start(second, -1);
      check(habitAfterwards() == wanted, "way back, cut at write " + std::to_string(first) + ", then " + std::to_string(second));
    }
  }
}

// A reset that says the days are cleared has cleared them, also on a board with
// days of older firmware, and a second try works.
void resetWhenTheFlashRefuses() {
  for (int olderDays = 0; olderDays < 2; ++olderDays) {
    FakeFlash::Data before = usedBoard(false, kToday - 8);
    if (olderDays) {
      const FakeFlash::Data later = usedBoard(false, kToday);
      for (const char* key : {"grid", "weekStart", "revision"}) before["ao_habit"][key] = later.at("ao_habit").at(key);
    }
    const auto daysLeft = [] {
      const FakeFlash::Data keep = flash();
      Board board;
      board.begin();
      FakeFlash::get().data = keep;
      int count = board.settings.current().weeklyTarget != DeviceSettingsState{}.weeklyTarget ||
                  std::string(board.settings.current().name) != DeviceSettingsState{}.name;
      for (int32_t d = kToday - 200; d <= kToday; ++d) count += board.tracker.core().isDone(d);
      return count;
    };
    const auto clear = [](Board& board) {
      const bool settings = board.settings.clearToDefaults();
      return board.tracker.clearToDefaults(noon(kToday)) && settings;
    };
    int failed = 0;
    for (int refused = -1, total = 0; refused < total; ++refused) {  // first without
      ++gRefusals;
      FakeFlash::get().data = before;
      Board board;
      // The state a running board has: what older firmware left is not yet stored.
      if (olderDays) FakeFlash::get().arm(-1, 0, 1000);
      board.begin();
      FakeFlash::get().arm(-1, refused, 1);
      const bool cleared = clear(board);
      if (refused < 0) total = FakeFlash::get().writes;
      FakeFlash::get().arm(-1, -1, 0);
      const std::string where = std::string(olderDays ? "reset over older firmware's days" : "reset") + ", write " +
                                std::to_string(refused) + " refused";
      failed += !cleared;
      check(!cleared || daysLeft() == 0, where + ": cleared means cleared");
      check(clear(board) && daysLeft() == 0, where + ": the second try clears");
    }
    check(failed >= 3, "reset: refused writes are noticed, " + std::to_string(failed));
  }
}

// Older firmware reads "grid": after a cut in the middle of its keys, the next
// start of this firmware completes them.
void olderFirmwareFindsWholeKeys() {
  const FakeFlash::Data before = usedBoard(false, kToday);
  for (int cut = 0; cut < 8; ++cut) {
    ++gCuts;
    FakeFlash::get().data = before;
    Board board;
    board.begin();
    FakeFlash::get().arm(cut, -1, 0);
    bool done = false;
    try {
      board.tracker.queueLocalToggleToday(noon(kToday), done);
    } catch (const PowerCut&) {
    }
    FakeFlash::get().arm(-1, -1, 0);
    Board next;
    next.begin();
    const auto& keys = flash().at("ao_habit");
    const auto& grid = keys.at("grid").bytes;
    const auto& revision = keys.at("revision").bytes;
    const uint32_t wanted = next.tracker.runtimeRevision();
    check(std::memcmp(grid.data(), &next.tracker.grid(), grid.size()) == 0 && std::memcmp(revision.data(), &wanted, 4) == 0,
          "older firmware's keys after a cut at write " + std::to_string(cut));
  }
}

// NVS checks every value and drops a damaged one: any one key can be missing.
void anyOneKeyDamaged() {
  for (int simple = 0; simple < 2; ++simple) {
    const FakeFlash::Data before = usedBoard(simple == 1, kToday);
    const std::vector<std::string> keys = {"hcore", "gridMark", "recipe", "grid", "weekStart", "minimum", "weekTgts", "firstWeek", "revision"};
    Board whole;
    whole.begin();
    for (const std::string& key : keys) {
      FakeFlash::get().data = before;
      check(FakeFlash::get().data["ao_habit"].erase(key) == 1, "damaged: " + key + " is stored");
      Board board;
      board.begin();
      board.tracker.checkWeekBoundary(noon(kToday));
      const std::string where = std::string(simple ? "Simple" : "Weekly goal") + " without " + key;
      bool everyDay = true;
      for (int32_t d = DayLog::mondayOf(kToday) - 140; d <= kToday; ++d) {
        everyDay = everyDay && board.tracker.core().isDone(d) == whole.tracker.core().isDone(d);
      }
      check(everyDay, where + ": every day is there");
      check(board.tracker.runtimeRevision() == whole.tracker.runtimeRevision(), where + ": revision");
      if (key != "hcore") {
        check(stateOf(board) == stateOf(whole), where + ": the same picture");
      } else {
        // Older days and the start come from the second copy: 147 days, and the
        // first of them. The lights are on, and the cloud can send the start.
        const int32_t start = board.tracker.core().anchor;
        check(start >= day("2026-07-20") && start <= day("2026-07-27"), where + ": start " + std::string(dateText(start).c_str()));
        bool done = false;
        const std::string lights = lightsOf(board.tracker);
        board.tracker.queueLocalToggleToday(noon(kToday), done);
        check(lightsOf(board.tracker) != lights, where + ": a press shows");
      }
    }
  }
}

int differentDays(const HabitCore& a, const HabitCore& b, int32_t today) {
  int count = 0;
  for (int32_t d = today - 200; d <= today; ++d) count += a.isDone(d) != b.isDone(d);
  return count;
}

// Years of use at random: presses, commands, new days, power cuts and refused
// writes. A restart brings back every change but those not yet stored, and the
// board never said "applied" to one of these or reported it.
void randomUse(uint32_t seed, int steps) {
  std::mt19937 random(seed);
  const auto below = [&random](uint32_t limit) { return static_cast<int32_t>(random() % limit); };
  usedBoard(below(2) == 1, kToday);
  int32_t today = kToday;
  std::unique_ptr<Board> board(new Board);
  board->begin();
  HabitCore sure = board->tracker.core();  // stored
  int unsure = 0;                          // changes since
  for (int step = 0; step < steps; ++step) {
    FakeFlash& store = FakeFlash::get();
    store.arm(-1, -1, 0);
    const int32_t fault = below(4);
    if (fault == 0) store.arm(below(12), -1, 0);
    if (fault == 1) store.arm(-1, below(12), 1 + below(20));
    const std::string where = "random use, seed " + std::to_string(seed) + ", step " + std::to_string(step);
    HabitTracker& tracker = board->tracker;
    FakeArduino::clockMs() += static_cast<uint32_t>(below(20000));
    try {
      String failure;
      const int32_t which = below(8);
      if (below(3) == 0) today += 1 + below(3);
      tracker.checkWeekBoundary(noon(today));
      const std::string before = habitOf(tracker);
      bool applied = true;
      if (which < 4) {
        bool done = false;
        ++unsure;
        applied = tracker.queueLocalToggleToday(noon(today), done);
        check(applied && tracker.isDoneOn(noon(today)) == done, where + ": a press shows");
      } else if (which == 4) {
        HabitTracker::HistoryDraftUpdate update;
        const int32_t edited = today - below(100);
        update.localDate = dateText(edited);
        update.isDone = !tracker.core().isDone(edited);
        ++unsure;
        applied = tracker.applyHistoryDraft(&update, 1, "", nullptr, noon(today), tracker.runtimeRevision(), failure);
      } else if (which == 5) {
        ++unsure;
        applied = tracker.applyCloudState(dateText(today), below(2) == 1, noon(today), tracker.runtimeRevision(), failure);
      } else if (which == 6) {
        applied = tracker.applyWeeklyTargetChange(static_cast<uint8_t>(1 + below(7)), weekOf(today), noon(today), failure);
      } else {
        tracker.bumpRevisionForSettings();
      }
      if (!applied) {
        check(habitOf(tracker) == before, where + ": a refused command changes nothing");
      }
      if (!tracker.notStored()) {
        check(stored() == stateOf(*board), where + ": stored is what is shown and reported");
        sure = tracker.core();
        unsure = 0;
      }
    } catch (const PowerCut&) {
      ++gCuts;
      store.arm(-1, -1, 0);
      board.reset(new Board);
      board->begin();
      board->tracker.checkWeekBoundary(noon(today));
      check(!board->tracker.notStored() && stored() == stateOf(*board), where + ": starts with what is stored");
      check(differentDays(board->tracker.core(), sure, today) <= unsure, where + ": only what was not stored is gone");
      sure = board->tracker.core();
      unsure = 0;
    }
  }
}

// firmware_app.cpp and cloud_client.cpp do not build here, so their source is
// read.
void commandsAnswerForTheStore(const std::string& firmwareDir) {
  const std::string app = readFile(firmwareDir + "/src/firmware_app.cpp");
  const size_t from = app.find("if (command.kind == \"apply_board_recipe\")");
  const size_t to = app.find("if (command.kind == \"apply_board_art\")");
  check(from != std::string::npos && to != std::string::npos && from < to, "the recipe command is found");
  if (from == std::string::npos || to == std::string::npos) return;
  const std::string recipe = app.substr(from, to - from);
  check(count(recipe, "applied = deviceSettings_.applySync(remembered, failureReason);") == 1,
        "a goal number that was not stored: the recipe command fails");
  check(recipe.find("markRuntimeSnapshotDirty_()") < recipe.find("deviceSettings_.applySync("),
        "and the board still reports the days it stored");

  const std::string token =
      functionBody(readFile(firmwareDir + "/src/cloud_client.cpp"), "bool CloudClient::ensureDeviceAuthToken_()");
  check(count(token, "generateDeviceAuthToken()") == 1 &&
            count(token, "if (!prefs.putString(kDeviceAuthTokenKey, deviceAuthToken_))") == 1 &&
            count(token, "prefs.putString(") == 1,
        "a new key that was not stored is not used");
  check(token.find("if (!prefs.begin(") != std::string::npos, "nor is one made while the storage is closed");
}

}  // namespace

int main(int argc, char** argv) {
  if (argc < 2) {
    std::fprintf(stderr, "usage: storage_host_tests <firmware dir> [long]\n");
    return 2;
  }
  gLong = argc > 2 && std::strcmp(argv[2], "long") == 0;
  commandsAnswerForTheStore(argv[1]);
  powerCutAtEveryWrite();
  recipeCutAtEveryWrite();
  refusedWrites();
  flashThatStaysBroken();
  failedWriteDuringAClockJump();
  settingsAreAppliedOnlyWhenStored();
  upgradeCutAtEveryWrite();
  daysOfOlderFirmwareAfterAWayBack();
  resetWhenTheFlashRefuses();
  olderFirmwareFindsWholeKeys();
  anyOneKeyDamaged();
  for (uint32_t seed = 1; seed <= (gLong ? 2000U : 20U); ++seed) randomUse(seed, 400);
  std::printf("storage: %d checks, %d power cuts, %d refused writes, %d failures\n", gChecks, gCuts, gRefusals, gFailures);
  return gFailures == 0 ? 0 : 1;
}
