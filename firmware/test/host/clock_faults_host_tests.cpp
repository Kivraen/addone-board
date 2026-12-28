// Host tests for a clock chip, an I2C bus or a time server that gets it wrong:
// the days on the board stay, and a press counts for the day it really is.
// The board is days_board.h; the zone is UTC, so the real day is a division.
// Run: firmware/test/host/run.sh. Argument: the firmware folder.

#include "days_board.h"

#include <set>

#include "source_text.h"
#include "uptime.h"

namespace {

int gChecks = 0;
int gFailures = 0;

void check(bool ok, const std::string& what) {
  ++gChecks;
  if (!ok) {
    ++gFailures;
    std::printf("  FAIL %s\n", what.c_str());
  }
}

constexpr int64_t kDay = 86400;
constexpr int64_t kNoon = 1800014400;  // 2027-01-15 12:00 UTC, a Friday

FakeBoard::World& world() { return FakeBoard::world(); }
int32_t realDay() { return static_cast<int32_t>(world().realMs / 1000 / kDay); }

// A board whose owner did the habit on two days out of three for 150 days.
struct Home {
  DaysBoard board;
  std::set<int32_t> done;

  explicit Home(bool wifi, bool standalone = false) {
    world() = FakeBoard::World();
    world().realMs = (kNoon - 150 * kDay) * 1000;
    board.standalone = standalone;
    board.useZone("UTC", 0);
    board.powerOn();
    board.useRecipe(BoardRecipe::toJson(BoardRecipe::Id::Simple), realDay(), 3);
    for (int day = 0; day < 150; ++day) {
      if (day % 3) press();
      board.pass(kDay, 6 * 3600);
    }
    board.wifi = wifi;
    board.pass(60, 1);
  }
  bool press() {
    if (!board.tick(true)) return false;
    done.insert(realDay());
    return true;
  }
  void restart(int64_t offS = 60) {
    board.on = false;
    FakeBoard::pass(offS * 1000);
    board.powerOn();
    board.pass(1, 1);
  }
  int wrongDays() const {
    int wrong = 0;
    for (int back = 0; back < 168; ++back) wrong += board.core.isDone(realDay() - back) != (done.count(realDay() - back) > 0);
    return wrong;
  }
  bool right() const { return board.hasAuthoritativeTime() && board.today() == realDay() && board.core.today == realDay() && wrongDays() == 0; }
  std::string told() const {
    return " (board day " + std::to_string(board.today() - realDay()) + ", newest " +
           std::to_string(board.core.today - realDay()) + " off, " + std::to_string(wrongDays()) + " days wrong)";
  }
};

// The I2C bus fails now and then: one reading must never move a day.
void aBadReadingAtStart() {
  for (int good = 0; good < 8; ++good) {
    for (int refused = 1; refused <= 3; ++refused) {
      Home home(false);
      world().chip.good = good;
      world().chip.refuse = refused;
      home.restart();
      check(home.right(), std::to_string(refused) + " transfers fail after " + std::to_string(good) + home.told());
      home.press();
      home.board.pass(3 * kDay);
      check(home.right(), "and three days on" + home.told());
    }
  }
  for (int bit = 0; bit < 128; ++bit) {
    Home home(false);
    world().chip.flipBit = bit;
    home.restart();
    check(home.right(), "bit " + std::to_string(bit) + " arrives wrong at the start" + home.told());
  }
  Home home(false);
  for (int bit = 0; bit < 128; ++bit) {
    world().chip.flipBit = bit;
    home.board.pass(301, 1);
    check(home.right(), "bit " + std::to_string(bit) + " arrives wrong while it runs" + home.told());
  }
}

void aChipThatStops() {
  Home home(true);
  world().chip.refuse = -1;
  for (int day = 0; day < 40; ++day) {
    home.press();
    home.board.pass(kDay);
  }
  check(home.right(), "a chip that stopped answering changes nothing online" + home.told());
  world().chip.refuse = 0;
  world().chip.lostPower = true;
  home.board.pass(2 * 3600);
  check(!world().chip.lostPower && world().chip.aheadS == 0, "a chip that lost its time gets it back");
}

void aChipThatMissesItsNewTime() {
  for (int refused = 1; refused <= 6; ++refused) {
    Home home(false, true);
    world().chip.refuse = refused;
    const bool kept = home.board.clock.setUtc(static_cast<time_t>(world().realMs / 1000 + 5 * 60));
    home.board.pass(3 * 3600);
    check(kept && home.board.clock.currentUtc() - world().realMs / 1000 == 5 * 60,
          "the time a person gives holds, " + std::to_string(refused) + " failed transfers");
    check(world().chip.aheadS == 5 * 60, "on the chip too");
  }
  Home home(false, true);
  world().chip.refuse = -1;
  home.board.clock.setUtc(static_cast<time_t>(world().realMs / 1000 + 5 * 60));
  world().chip.refuse = 0;
  home.board.pass(5, 1);
  check(home.board.clock.currentUtc() - world().realMs / 1000 == 5 * 60, "a chip that takes nothing does not undo it");
}

// One wrong answer of a time server: at the start, and in the middle of a day.
void aWrongTimeServer() {
  for (int64_t off : {-4000 * kDay, -400 * kDay, -200 * kDay, -30 * kDay, -10 * kDay, -4 * kDay, -3 * kDay, -kDay,
                      -kDay / 2, kDay / 2, kDay, 3 * kDay, 4 * kDay, 10 * kDay, 29 * kDay, 31 * kDay, 200 * kDay,
                      300 * kDay, 3000 * kDay, 7000 * kDay}) {
    for (bool atStart : {false, true}) {
      Home home(!atStart);
      const std::string what = "one answer " + std::to_string(off / 3600) + " hours off" + (atStart ? " at the start" : "");
      home.board.wrongAnswers = {off};
      if (atStart) home.board.wifi = true;
      bool always = true;
      for (int minute = 0; minute < 3 * 60; ++minute) {
        home.board.pass(60, 1);
        always = always && home.right();
      }
      check(home.board.wrongAnswers.empty(), "the wrong answer came");
      check(always, what + " never shows" + home.told());
      home.press();
      home.board.pass(2 * kDay);
      check(home.right(), what + " leaves no trace" + home.told());
      home.board.wifi = false;
      home.restart();
      check(home.right(), what + " is not on the chip either" + home.told());
    }
  }
}

// The other way round: the chip is wrong and every server says so.
void aWrongChip() {
  for (int64_t off : {-400 * kDay, -30 * kDay, -3 * kDay, -kDay, -7200 * int64_t{1}, int64_t{7200}, kDay, 3 * kDay, 20 * kDay}) {
    Home home(false);
    world().chip.aheadS = off;
    home.board.wifi = true;
    home.restart();
    home.board.pass(60, 1);
    const std::string what = "a chip " + std::to_string(off / 3600) + " hours off";
    check(home.board.hasAuthoritativeTime() && home.board.today() == realDay() && world().chip.aheadS == 0,
          what + " is put right within a minute" + home.told());
    check(home.wrongDays() == 0, what + " costs no day" + home.told());
    home.press();
    home.board.pass(4 * kDay);
    check(home.right(), what + " leaves no trace" + home.told());
  }
}

void aBoardWithoutTime() {
  Home home(false);
  world().chip.lostPower = true;
  home.restart();
  check(!home.board.hasAuthoritativeTime() && !home.press(), "without a time no press counts");
  home.board.wifi = true;
  home.board.wrongAnswers = {-3000 * kDay * 3};  // before 2020: a server that lost its own time
  home.board.pass(60, 1);
  check(home.right(), "an impossible answer is asked again at once" + home.told());
}

void theTimeClientIsLeftAlone() {
  Home home(true);
  home.board.pass(30 * kDay);
  check(world().sntpStarts == 1, "it asks by itself: started " + std::to_string(world().sntpStarts) + " times in a month");
  check(world().sntpEveryMs == 3600000, "every hour");
  const char* first = world().server[0];
  home.board.wrongAnswers = {10 * kDay};
  home.board.pass(2 * 3600);
  check(world().sntpStarts == 2 && world().server[0] != first, "after an odd answer another server is asked");
  check(home.right(), "and the board goes on" + home.told());
}

// Months without a restart: millis() starts over every 49.7 days.
void monthsOn(uint32_t upMs) {
  Home home(true);
  home.board.on = false;
  home.board.powerOn(upMs);
  world().ppm = 30;
  bool always = true;
  for (int day = 0; day < 120; ++day) {
    home.board.wifi = day % 9 < 5;
    if (day % 4) home.press();
    home.board.pass(kDay);
    always = always && home.right() && world().clockMs - world().realMs < 4000 && world().realMs - world().clockMs < 4000;
  }
  check(always, "120 days without a restart from uptime " + std::to_string(upMs) + home.told());
}

void uptimeStartsOver(const std::string& firmwareDir) {
  const uint32_t lasts = 15000;
  for (uint32_t since : {0u, 5000u, 0x7ffffff0u, 0xffffe000u, 0xffffffffu}) {
    const uint32_t until = since + lasts;
    check(Uptime::stillWaits(since, until, lasts) && Uptime::stillWaits(until - 1, until, lasts), "it waits");
    check(!Uptime::stillWaits(until, until, lasts), "and ends");
    int waits = 0;  // the rest of the 49.7 days, in steps of a minute and a bit
    for (uint64_t later = lasts; later < 0x100000000ull - lasts; later += 61001) {
      waits += Uptime::stillWaits(static_cast<uint32_t>(since + later), until, lasts);
    }
    check(waits == 0, "for good: " + std::to_string(waits));
  }
  check(!Uptime::stillWaits(5000, 0, lasts), "nothing set, nothing waits");

  // Nothing on the board asks whether millis() is before or after a moment.
  for (const char* name : {"firmware_app.cpp", "firmware_art.cpp", "firmware_home.cpp", "ap_server.cpp", "button_input.cpp",
                           "cloud_client.cpp", "ota_client.cpp", "realtime_client.cpp", "time_service.cpp"}) {
    const std::string source = readFile(firmwareDir + "/src/" + name);
    check(!source.empty(), std::string(name) + " is read");
    for (const char* compared : {"> millis()", ">= millis()", "< millis()", "<= millis()"}) {
      check(count(source, compared) == 0, std::string(name) + " compares " + compared);
    }
    size_t at = 0;
    while ((at = source.find("millis() ", at)) != std::string::npos) {
      at += 9;
      // "millis() - since < limit" is right, "millis() < until" is not.
      check(source[at] != '<' && source[at] != '>', std::string(name) + " compares millis() with a moment");
    }
  }
}

}  // namespace

int main(int argc, char** argv) {
  if (argc < 2) {
    std::printf("usage: %s <firmware folder>\n", argv[0]);
    return 2;
  }
  aBadReadingAtStart();
  aChipThatStops();
  aChipThatMissesItsNewTime();
  aWrongTimeServer();
  aWrongChip();
  aBoardWithoutTime();
  theTimeClientIsLeftAlone();
  for (uint32_t upMs : {5000u, 0x7fff0000u, 0xffff0000u}) monthsOn(upMs);
  uptimeStartsOver(argv[1]);
  std::printf("clock faults host tests: %d checks, %d failures\n", gChecks, gFailures);
  return gFailures == 0 ? 0 : 1;
}
