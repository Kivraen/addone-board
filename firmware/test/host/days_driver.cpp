// A board that days_life.py talks to: one command on each line, one answer.
// The model of what must come out is in the Python file.

#include "days_board.h"

#include <iostream>
#include <sstream>

#include "time_zone_table.h"

namespace {
DaysBoard board;

void state() {
  uint8_t cells[BoardLayout::kRows][BoardLayout::kCols];
  board.core.render(cells);
  std::string days, lights;
  for (int back = 0; back < DayLog::kDays; ++back) days += DayLog::get(board.core.log, board.core.log.end - back) ? '1' : '0';
  for (const auto& row : cells) {
    for (uint8_t cell : row) lights += static_cast<char>('0' + cell);
  }
  std::cout << board.hasAuthoritativeTime() << ' ' << board.today() << ' ' << board.core.boardToday() << ' '
            << board.core.log.end << ' ' << days << ' ' << lights << '\n';
}
}  // namespace

int main() {
  std::ios::sync_with_stdio(false);
  std::string line, command;
  while (std::getline(std::cin, line)) {
    std::istringstream in(line);
    in >> command;
    FakeBoard::World& world = FakeBoard::world();
    if (command == "at") {  // the real time, before anything else
      in >> world.realMs;
      world.realMs *= 1000;
    } else if (command == "on") {
      uint32_t upMs = 5000;
      in >> upMs;
      board.powerOn(upMs);
    } else if (command == "off") {
      board.on = false;
    } else if (command == "pass") {
      int64_t seconds = 0, step = 300;
      in >> seconds >> step;
      board.pass(seconds, step);
    } else if (command == "press") {
      std::cout << board.tick(true) << '\n';
    } else if (command == "zone") {
      std::string zone;
      int reset = 0;
      in >> zone >> reset;
      board.useZone(zone, reset);
    } else if (command == "recipe") {
      std::string id;
      int32_t start = 0;
      int target = 3;
      in >> id >> start >> target;
      const BoardRecipe::Id recipe = id == "simple" ? BoardRecipe::Id::Simple : BoardRecipe::Id::WeeklyGoal;
      std::cout << board.useRecipe(BoardRecipe::toJson(recipe), start, target) << '\n';
    } else if (command == "wifi") {
      in >> board.wifi;
    } else if (command == "alone") {
      in >> board.standalone;
    } else if (command == "ppm") {
      in >> world.ppm;
    } else if (command == "chip") {  // seconds ahead, lost its power
      in >> world.chip.aheadS >> world.chip.lostPower;
    } else if (command == "bus") {  // so many transfers work, then so many fail; a bit that arrives wrong
      in >> world.chip.good >> world.chip.refuse >> world.chip.flipBit;
    } else if (command == "wrong") {  // the next answer of a time server is off by so much; 0: it is not
      int64_t off = 0;
      in >> off;
      board.wrongAnswers.clear();
      if (off != 0) board.wrongAnswers.push_back(off);
    } else if (command == "state") {
      state();
    } else if (command == "zones") {
      for (const char* entry = TimeZoneTable::kNames; *entry; entry += strlen(entry) + 1) std::cout << entry + 1 << ' ';
      std::cout << '\n';
    } else if (command == "days") {  // zone, reset, moments: the habit day of each
      std::string zone;
      int reset = 0;
      in >> zone >> reset;
      TimeZone::Rule rule;
      if (!TimeZone::find(zone.c_str(), rule)) return 1;
      for (int64_t utc = 0; in >> utc;) std::cout << TimeZone::habitDayAt(rule, utc, static_cast<uint16_t>(reset)).day << ' ';
      std::cout << '\n';
    } else if (command == "offsets") {  // zone, first moment, step, count
      std::string zone;
      int64_t utc = 0, step = 0, count = 0;
      in >> zone >> utc >> step >> count;
      TimeZone::Rule rule;
      if (!TimeZone::find(zone.c_str(), rule)) return 1;
      for (; count > 0; --count, utc += step) std::cout << TimeZone::offsetAt(rule, utc) << ' ';
      std::cout << '\n';
    } else {
      return 1;
    }
    std::cout.flush();
  }
  return 0;
}
