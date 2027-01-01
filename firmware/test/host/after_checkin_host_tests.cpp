// The rules after a check-in: which animation, how long the art stays, what a piece may look like.
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <initializer_list>

#include "after_checkin.h"
#include "board_art.h"
#include "board_draw.h"
#include "nudge.h"
#include "source_text.h"

#define CHECK(what)                                                  \
  do {                                                               \
    if (!(what)) {                                                   \
      std::fprintf(stderr, "line %d: %s\n", __LINE__, #what);        \
      std::exit(1);                                                  \
    }                                                                \
  } while (0)

using namespace AfterCheckin;

static void levels() {
  CHECK(levelFor(false, 0, 0) == CheckinAnimation::AnyDay);
  CHECK(levelFor(false, 0, 1) == CheckinAnimation::Goal);
  CHECK(levelFor(false, 1, 1) == CheckinAnimation::Extra);
  CHECK(levelFor(true, 0, 1) == CheckinAnimation::AnyDay);
}

static void choices() {
  Settings settings;
  for (int level = 0; level <= CheckinAnimation::Extra; ++level) {
    const CheckinAnimation::Level moment = static_cast<CheckinAnimation::Level>(level);
    uint8_t last = kNoAnimation;
    int seen[CheckinAnimation::kCount] = {};
    for (int32_t day = 20000; day < 20600; ++day) {
      const uint8_t id = animationFor(settings, moment, day, 7);
      CHECK(CheckinAnimation::levelOf(id) == moment && id != last && id != CheckinAnimation::DayCounter);
      CHECK(CheckinAnimation::standIn(id) == id);
      ++seen[id];
      last = id;
    }
    for (int id = 0; id < CheckinAnimation::kCount; ++id) CHECK(seen[id] == 0 || (seen[id] >= 98 && seen[id] <= 152));
    CHECK(animationFor(settings, moment, 20001, 50) == CheckinAnimation::DayCounter);
    CHECK(animationFor(settings, moment, 20001, 12350) == CheckinAnimation::DayCounter);
    CHECK(animationFor(settings, moment, 20001, 0) != CheckinAnimation::DayCounter);
  }
  settings.press[0] = CheckinAnimation::Bullseye + 1;
  settings.press[1] = kNoAnimation;
  CHECK(animationFor(settings, CheckinAnimation::AnyDay, 5, 50) == CheckinAnimation::Bullseye);
  CHECK(animationFor(settings, CheckinAnimation::Goal, 5, 50) == kNoAnimation);
  // Chosen before this firmware: the new drawing of the same, or automatic.
  settings.press[0] = CheckinAnimation::EarlierRipple + 1;
  CHECK(animationFor(settings, CheckinAnimation::AnyDay, 5, 1) == CheckinAnimation::Ripple);
  for (uint8_t gone : {CheckinAnimation::EarlierRedline, CheckinAnimation::EarlierOnFire}) {
    settings.press[0] = gone + 1;
    CHECK(CheckinAnimation::levelOf(animationFor(settings, CheckinAnimation::AnyDay, 5, 1)) == CheckinAnimation::AnyDay);
  }
  // One for everything plays at every level.
  settings.press[0] = settings.press[1] = settings.press[2] = CheckinAnimation::Liftoff + 1;
  for (int level = 0; level <= CheckinAnimation::Extra; ++level) {
    CHECK(animationFor(settings, static_cast<CheckinAnimation::Level>(level), 5, 1) == CheckinAnimation::Liftoff);
  }
  CHECK(validPress(0) && validPress(255) && validPress(CheckinAnimation::kCount) && !validPress(CheckinAnimation::kCount + 1) && !validPress(-1));
  CHECK(validPieceName("night-cat_2") && !validPieceName("") && !validPieceName("Cat") && !validPieceName("a/b"));
  CHECK(!validPieceName("123456789012345678901234567890123"));
}

// The number of all days has no end, although the log has: also with pauses, changes and a restart.
static void allTheDays() {
  DayLog::Log log;
  DayLog::clear(log, 20000);
  Older older;
  CHECK(keepUp(older, log) && older.days == 0 && !keepUp(older, log));
  uint32_t done = 0;
  int stored = 0;
  int32_t today = 20000;
  for (int step = 0; step < 3000; ++step) {
    today += step % 97 == 0 ? 60 : 1;
    DayLog::advance(log, today);
    stored += keepUp(older, log);
    if (step % 5 != 0) {
      CHECK(DayLog::set(log, today, true));
      ++done;
    }
    if (step % 50 == 7 && DayLog::get(log, today - 1)) {
      DayLog::set(log, today - 1, false);
      --done;
    }
    CHECK(allDays(older, log) == done);
  }
  CHECK(done > 2300 && stored < 80);
  // What the server knows of the days before.
  older.before = today - 200;
  older.days = 5000;
  uint32_t since = 0;
  for (int32_t day = today - 200; day <= today; ++day) since += DayLog::get(log, day);
  CHECK(allDays(older, log) == 5000 + since);
  // A pause longer than the log keeps the number, a new habit starts from zero.
  for (int week = 0; week < 60; ++week) {
    today += 7;
    DayLog::advance(log, today);
    keepUp(older, log);
  }
  CHECK(DayLog::isEmpty(log) && allDays(older, log) == 5000 + since);
  CHECK(DayLog::set(log, today, true) && allDays(older, log) == 5001 + since);
  DayLog::clear(log, today);
  older = Older();
  CHECK(keepUp(older, log) && allDays(older, log) == 0);
}

static void phases() {
  Player player;
  uint32_t since = 0;
  CHECK(!player.start(kNoAnimation, Clock, 0, 1, false, true, 0));
  // Also when the board's clock of milliseconds starts again at zero.
  const uint32_t start = 0xffffff00u;
  CHECK(player.start(CheckinAnimation::Pulse, Piece, 60000, 1, false, false, start));
  CHECK(player.phase(start, since) == Phase::Animation);
  CHECK(player.phase(start + 1899, since) == Phase::Animation && since == 1899);
  CHECK(player.phase(start + 1900, since) == Phase::Art && since == 0);
  CHECK(player.phase(start + 61899, since) == Phase::Art);
  CHECK(player.phase(start + 61900, since) == Phase::Back);
  CHECK(player.phase(start + 61900 + kBackMs, since) == Phase::Over);
  // After a check-in: a look at the days, then they turn into the art, which keeps its whole time.
  CHECK(player.start(CheckinAnimation::Pulse, Piece, 60000, 1, false, true, start));
  CHECK(player.phase(start + 1900, since) == Phase::Look && since == 0);
  CHECK(player.phase(start + 1900 + kLookMs, since) == Phase::Turn && since == 0);
  CHECK(player.phase(start + 1900 + kLookMs + kTurnMs, since) == Phase::Art && since == 0);
  CHECK(player.phase(start + 1900 + kLookMs + kTurnMs + 60000, since) == Phase::Back && since == 60000);
  CHECK(player.start(kNoAnimation, Piece, 60000, 1, false, true, 0));
  CHECK(player.phase(0, since) == Phase::Look);
  // Once: over with its last picture.
  CHECK(player.start(kNoAnimation, Piece, 2720, 1, true, false, start, true) && player.once());
  // Its first picture stays until the board has changed to it.
  CHECK(player.phase(start, since) == Phase::Art && since == 0);
  CHECK(player.phase(start + kCheerWaitMs, since) == Phase::Art && since == 0);
  CHECK(player.phase(start + kCheerWaitMs + 2719, since) == Phase::Art && since == 2719);
  CHECK(player.phase(start + kCheerWaitMs + 2720, since) == Phase::Over);
  // A press just after it does not take today back.
  CHECK(!player.cheerJustEnded(start));
  player.clear(start + 2720);
  CHECK(player.cheerJustEnded(start + 2719 + kCheerPressMs) && !player.cheerJustEnded(start + 2720 + kCheerPressMs));
  // The same when today's art comes back after it; the end of the art itself asks for nothing.
  CHECK(player.start(kNoAnimation, Piece, 2720, 1, true, false, 100000, true));
  CHECK(player.start(kNoAnimation, Piece, 60000, 1, false, false, 102720));
  CHECK(player.cheerJustEnded(102719 + kCheerPressMs) && !player.cheerJustEnded(102720 + kCheerPressMs));
  player.clear(110000);
  CHECK(!player.cheerJustEnded(110001));
  CHECK(player.start(CheckinAnimation::Pulse, Nothing, 60000, 1, false, true, 0) && !player.once());
  CHECK(player.phase(1900, since) == Phase::Over);
}

static void howLong() {
  Settings settings;
  CHECK(settings.show == Nothing && settings.minutes == kUntilNextDay);
  CHECK(artMs(settings) > 25u * 3600000u);  // also on the day the clocks go back
  settings.minutes = kMaxMinutes;
  CHECK(artMs(settings) == 3600000u);
}

// One light from one picture to the next: out in its old color, on in the new one, nothing between.
static void turned(const uint8_t* from, const uint8_t* to, int light, int p, uint8_t* out) {
  const int level = BoardDraw::turn(from, to, light, p, out);
  for (int k = 0; k < 3; ++k) out[k] = out[k] * level >> 8;
}

static void lightsTurn() {
  const uint8_t orange[3] = {255, 150, 50}, blue[3] = {0, 40, 200};
  uint8_t out[3];
  for (int light = 0; light < 168; ++light) {
    turned(orange, blue, light, 0, out);
    CHECK(memcmp(out, orange, 3) == 0);
    turned(orange, blue, light, 1024, out);
    CHECK(memcmp(out, blue, 3) == 0);
    int before = 255;
    bool isNew = false;
    for (int p = 0; p <= 1024; p += 8) {
      turned(orange, orange, light, p, out);
      CHECK(memcmp(out, orange, 3) == 0);  // the same in both: it stays
      turned(orange, blue, light, p, out);
      if (out[2] > out[0]) isNew = true;
      CHECK(isNew ? out[0] == 0 : out[0] <= before);  // never both colors, never back
      before = out[0];
    }
    CHECK(isNew);
    // A star that got brighter doesn't go out for it.
    const uint8_t dim[3] = {160, 160, 160}, full[3] = {255, 255, 255};
    for (int p = 0; p <= 1024; p += 8) {
      turned(dim, full, light, p, out);
      CHECK(out[0] >= 160 && out[0] == out[1] && out[1] == out[2]);
    }
    CHECK(out[0] == 255);
    // Stopped on the way it goes on from there, in place.
    uint8_t half[3];
    turned(orange, blue, light, 400, half);
    uint8_t again[3] = {half[0], half[1], half[2]};
    turned(again, blue, light, 0, again);
    CHECK(memcmp(again, half, 3) == 0);
  }
  // At every brightness each channel only goes down on the way out: no wavering between two colors.
  const uint8_t dark[3] = {0, 0, 0};
  for (int number = 0; number < 200; ++number) {
    const uint8_t color[3] = {static_cast<uint8_t>(BoardDraw::dice(number * 3)), static_cast<uint8_t>(BoardDraw::dice(number * 3 + 1)),
                              static_cast<uint8_t>(BoardDraw::dice(number * 3 + 2))};
    if (BoardDraw::high(color[0], BoardDraw::high(color[1], color[2])) < 170) continue;
    for (int brightness = 2; brightness <= 40; ++brightness) {
      uint8_t last[3] = {255, 255, 255};
      for (int p = 0; p <= 1024; p += 4) {
        const int level = BoardDraw::turn(color, dark, 5, p, out);
        BoardDraw::led(out, brightness, out, level);
        CHECK(out[0] <= last[0] && out[1] <= last[1] && out[2] <= last[2]);
        memcpy(last, out, 3);
      }
      CHECK((last[0] | last[1] | last[2]) == 0);
    }
  }
}

static void pieces() {
  uint8_t piece[BoardArt::kMaxBytes] = {1, 2, 100, 0, 0};
  const size_t length = 53 + 2 * 84;
  CHECK(BoardArt::valid(piece, length));
  CHECK(!BoardArt::valid(piece, length - 1) && !BoardArt::valid(piece, 0));
  piece[1] = 33;
  CHECK(!BoardArt::valid(piece, sizeof(piece)));
  piece[1] = 2;
  piece[2] = 39;
  CHECK(!BoardArt::valid(piece, length));
  piece[2] = 100;
  CHECK(BoardArt::runMs(piece) == 200 && BoardArt::firstRestMs(piece) == 0);
  for (const uint8_t rests : {1, 5}) {
    // Started after its first rest, a piece shows its first picture, then its second.
    piece[4] = rests << 1;
    piece[8] = 200;                                 // color 1
    piece[53] = 0x10;                               // the first light, in the first picture only
    uint8_t out[504];
    CHECK(BoardArt::firstRestMs(piece) == 2000);
    BoardArt::draw(piece, 2000 + 99, 0, out);
    CHECK(out[0] == 200);
    BoardArt::draw(piece, 2000 + 100, 0, out);
    CHECK(out[0] == 0);
  }
  CHECK(BoardArt::movesFromMs(piece) == 2100 && BoardArt::movingMs(piece) == 200);
  // A cheer: the days, three pictures that move, the days with today in color, the days.
  uint8_t cheer[53 + 8 * 84] = {1, 8, 100, 0, 9};
  for (const int picture : {1, 2, 3}) cheer[53 + picture * 84] = picture;
  for (const int picture : {4, 5}) cheer[53 + picture * 84] = 4;
  CHECK(BoardArt::valid(cheer, sizeof(cheer)));
  CHECK(BoardArt::movesFromMs(cheer) == 2100 && BoardArt::movingMs(cheer) == 200);
  for (int picture = 0; picture < 8; ++picture) cheer[53 + picture * 84] = 0;  // nothing moves
  CHECK(BoardArt::movingMs(cheer) == 800);
  piece[4] = 128;
  CHECK(BoardArt::runMs(piece) == 0);
  piece[4] = piece[8] = piece[53] = 0;
  piece[5] = 1;  // the first color is always off
  CHECK(!BoardArt::valid(piece, length));
}

// How far a light is from its color, in percent of its strongest channel.
static int offBy(const uint8_t* color, const uint8_t* led) {
  const int most = BoardDraw::high(color[0], BoardDraw::high(color[1], color[2]));
  const int step = BoardDraw::high(led[0], BoardDraw::high(led[1], led[2]));
  int off = 0;
  for (int i = 0; i < 3 && step; ++i) off = BoardDraw::high(off, abs(led[i] * most - color[i] * step) * 100 / (most * step));
  return off;
}

// The animation starts on the habit, ends exactly on what follows, and never asks for too much power.
static void drawing() {
  uint8_t from[504], to[504], out[504];
  for (int i = 0; i < 168; ++i) {
    const uint8_t* color = i >= 147 ? BoardDraw::kGreen : BoardDraw::kWhite;
    memcpy(from + i * 3, i % 2 ? color : BoardDraw::kRed, 3);
    if (i % 3) memset(from + i * 3, 0, 3);
  }
  memcpy(to, from, sizeof(to));
  for (int id = 0; id < CheckinAnimation::kCount; ++id) {
    const uint32_t length = CheckinAnimation::lengthMs(id);
    uint32_t most = 0;
    // White needs the most, and 8 of the numbers.
    for (uint32_t days : {100u, 800u, 888u, 8800u, 88888u}) for (uint32_t ms = 0; ms <= length; ms += 20) {
      CheckinAnimation::draw(id, BoardDraw::kWhite, BoardDraw::kWhite, 2, 0, from, to, ms, days, out);
      for (int i = 0; i < 504 && days == 100; i += 3) for (int brightness : {2, 3, 5, 11, 40}) {
        uint8_t led[3];
        BoardDraw::led(out + i, brightness, led);
        CHECK(offBy(out + i, led) <= 33);
      }
      uint32_t power = 0;
      for (uint8_t value : out) power += value;
      if (power > most) most = power;
    }
    CheckinAnimation::draw(id, BoardDraw::kWhite, BoardDraw::kGreen, 2, 0, from, to, length, 100, out);
    CHECK(memcmp(out, to, sizeof(out)) == 0);
    const uint32_t percent = most * 100 / (504 * 255);
    if (percent > 50) std::fprintf(stderr, "animation %d: %u%% of full white\n", id, percent);
    CHECK(percent <= 50);
  }
}

// While the board changes its picture, a press must not undo or miss a day that the lights don't show yet.
// The rules sit in the app itself, which no host test runs, so this reads them there.
static void pressesDuringChanges(const std::string& firmwareDir) {
  const std::string app = readFile(firmwareDir + "/src/firmware_app.cpp");
  const std::string tracking = functionBody(app, "void FirmwareApp::tickTracking_()");
  const size_t still = tracking.find("const bool artStillShows = daysComeBack_;");
  const size_t hurry = tracking.find("boardRenderer_.hurry();");
  CHECK(still != std::string::npos && hurry != std::string::npos && still < hurry);
  CHECK(count(tracking, "(artStillShows || artPlayer_.cheerJustEnded(millis())) && habitTracker_.isDoneOn(logicalNow)") == 1);
  CHECK(count(tracking, "!boardRenderer_.gliding());") == 1);  // the nudge counts as seen only then
  CHECK(count(app, "command.isDone != wasDone && !plays") == 1);
  CHECK(count(app, "boardRenderer_.gliding() ? PairingWiring::Visual::Waiting : visual") == 1);
}

static void nudges() {
  CHECK(Nudge::parseUtc("1970-01-01T00:00:00Z") == -1);  // no board is that old
  CHECK(Nudge::parseUtc("2026-12-29T08:00:00Z") == 1798531200);
  CHECK(Nudge::parseUtc("2028-02-29T23:59:59Z") == 1835481599);
  for (const char* bad : {"", "2026-12-29", "2026-12-29T08:00:00.000Z", "2026-12-29T08:00:00+00:00", "2026-13-29T08:00:00Z",
                          "2026-12-29 08:00:00Z", "2026-12-2xT08:00:00Z"}) {
    CHECK(Nudge::parseUtc(bad) == -1);
  }
  Nudge::State state;
  CHECK(!Nudge::isOver(state, 5, true, 0));
  state.phase = Nudge::Blinks;
  state.day = 5;
  strcpy(state.until, "2026-12-29T08:00:00Z");
  CHECK(!Nudge::isOver(state, 5, false, 1798531199));
  CHECK(Nudge::isOver(state, 5, false, 1798531200));
  CHECK(Nudge::isOver(state, 5, true, 1798531199));
  CHECK(Nudge::isOver(state, 6, false, 1798531199));
  // The press that stopped it is remembered all day, also once the day is recorded.
  state.phase = Nudge::Stopped;
  CHECK(!Nudge::isOver(state, 5, true, 1798531200) && Nudge::isOver(state, 6, false, 1798531199));

  CHECK(Nudge::validId("a-B_9") && !Nudge::validId("") && !Nudge::validId("a b"));
  CHECK(Nudge::parseColor("ff3296", state.colors[0]) && state.colors[0][0] == 255 && state.colors[0][1] == 0x32 &&
        state.colors[0][2] == 0x96);
  CHECK(Nudge::parseColor("00FF00", state.colors[1]) && !Nudge::parseColor("0ff", state.colors[2]) &&
        !Nudge::parseColor("00gg00", state.colors[2]));
  state.count = 2;
  for (int beat : {500, 600, 2800, 10000}) {
    state.beatMs = beat;
    uint8_t out[3], before[3];
    Nudge::draw(state, 0, 255, before);
    CHECK(before[0] <= 2 && before[1] <= 2 && before[2] <= 2);
    Nudge::draw(state, beat * 2 / 5, 255, out);
    CHECK(out[0] >= 250 && out[1] <= 0x32);
    Nudge::draw(state, beat + beat * 2 / 5, 255, out);
    CHECK(out[1] >= 250 && out[0] == 0);
    // Soft: no jump in a hundredth of a second, not even where the color changes.
    for (int ms = 10; ms <= beat * 2; ms += 10) {
      Nudge::draw(state, ms, 255, out);
      for (int i = 0; i < 3; ++i) CHECK(abs(out[i] - before[i]) <= 28);
      memcpy(before, out, 3);
    }
  }

  // The same nudge again: other colors, pace or end while it blinks, nothing after the press.
  Nudge::State has;
  has.phase = Nudge::Blinks;
  has.count = 2;
  has.beatMs = 1500;
  has.colors[0][0] = has.colors[1][1] = 255;
  strcpy(has.until, "2026-12-29T08:00:00Z");
  strcpy(has.id, "n1");
  Nudge::State sent = has;
  const Nudge::State none;
  CHECK(!Nudge::changes(has, sent) && Nudge::changes(none, sent) && Nudge::changes(has, none) && !Nudge::changes(none, none));
  sent.count = 1;
  memset(sent.colors[1], 0, 3);
  CHECK(Nudge::changes(has, sent));
  sent = has;
  sent.colors[1][2] = 9;
  CHECK(Nudge::changes(has, sent));
  sent = has;
  sent.beatMs = 3000;
  CHECK(Nudge::changes(has, sent));
  sent = has;
  strcpy(sent.until, "2026-12-29T09:00:00Z");
  CHECK(Nudge::changes(has, sent));
  has.phase = Nudge::Stopped;
  CHECK(!Nudge::changes(has, sent) && Nudge::changes(has, none));
  strcpy(sent.id, "n2");
  CHECK(Nudge::changes(has, sent));
  sent.id[0] = 0;
  CHECK(Nudge::changes(has, sent));

  // Nudges, ends and new ones in a hurry, at the fastest pace: never three peaks within a second.
  state.phase = Nudge::Blinks;
  state.count = 1;
  state.beatMs = 500;
  Nudge::State off;
  Nudge::Pulse pulse;
  const uint32_t start = 4294967295u - 5000;  // and over the end of the counter
  uint32_t peaks[400];
  int count = 0, last = 0;
  bool rising = false;
  for (uint32_t ms = 0; ms < 20000; ms += 10) {
    if (ms % 170 == 0) pulse.set(ms % 340 == 0 ? state : ms % 1020 == 170 ? off : state, start + ms);
    uint8_t out[3];
    pulse.draw(start + ms, 255, out);
    if (out[0] > last) rising = true;
    if (out[0] < last && rising && last > 60) peaks[count++] = ms;
    if (out[0] < last) rising = false;
    last = out[0];
    if (count > 2) CHECK(peaks[count - 1] - peaks[count - 3] >= 900);
  }
  CHECK(count > 10);

  // Seen only after a while in sight; the time under a flash doesn't count.
  Nudge::Pulse look;
  uint8_t out[3];
  look.set(state, 1000);
  for (uint32_t ms = 1000; ms <= 2000; ms += 10) look.draw(ms, 255, out);
  CHECK(!look.seen());
  look.draw(30000, 255, out);
  CHECK(!look.seen());
  for (uint32_t ms = 30000; ms <= 30600; ms += 10) look.draw(ms, 255, out);
  CHECK(look.seen());
  CHECK(!look.justEnded(30600));
  look.set(off, 40000);
  CHECK(look.justEnded(40999) && !look.justEnded(41000));
  // Nor does the time in which the board still changes to it: a press then is the check-in.
  Nudge::Pulse hidden;
  hidden.set(state, 1000);
  for (uint32_t ms = 1000; ms <= 4000; ms += 10) hidden.draw(ms, 255, out, false);
  CHECK(!hidden.seen());
  for (uint32_t ms = 4010; ms <= 5600; ms += 10) hidden.draw(ms, 255, out);
  CHECK(hidden.seen());
  // Stopped by a press, over a moment later: the next press is a check-in.
  Nudge::State stopped = state;
  stopped.phase = Nudge::Stopped;
  Nudge::Pulse hand;
  hand.set(state, 1000);
  for (uint32_t ms = 1000; ms <= 4000; ms += 10) hand.draw(ms, 255, out);
  hand.set(stopped, 4000);
  hand.set(off, 4100);
  CHECK(hand.seen() && !hand.justEnded(4200));
  look.draw(40010, 255, out);
  CHECK(out[0] == 0);
  look.set(state, 50000);
  CHECK(!look.seen());
  look.set(off, 50100);
  CHECK(!look.justEnded(50200));  // nobody saw that one
}

// Every color at every brightness the board has (2 to 40). On Dec 31, 2026 an orange nudge blinked red
// and yellow at the lowest setting, because each channel was rounded down by itself.
static void colorsAtAnyBrightness() {
  uint8_t out[3];
  const uint8_t orange[3] = {255, 150, 50}, black[3] = {0, 0, 0};
  for (int brightness = 0; brightness <= 255; ++brightness) {
    BoardDraw::led(black, brightness, out);
    CHECK(!out[0] && !out[1] && !out[2]);
    BoardDraw::led(BoardDraw::kWhite, brightness, out);
    CHECK(out[0] == brightness && out[1] == brightness && out[2] == brightness);
  }
  BoardDraw::led(orange, 0, out);
  CHECK(!out[0] && !out[1] && !out[2]);
  for (int r = 0; r < 256; r += 5) for (int g = 0; g < 256; g += 5) for (int b = 0; b < 256; b += 5) {
    const uint8_t color[3] = {static_cast<uint8_t>(r), static_cast<uint8_t>(g), static_cast<uint8_t>(b)};
    const int most = BoardDraw::high(r, BoardDraw::high(g, b));
    for (int brightness = 2; brightness <= 40; ++brightness) {
      const int before = most * (brightness + 1) >> 8;
      BoardDraw::led(color, brightness, out);
      const int step = BoardDraw::high(out[0], BoardDraw::high(out[1], out[2]));
      // Lit exactly where it was, never above the setting, and brighter by one step at most.
      CHECK((step == 0) == (before == 0) && step >= before && step <= brightness && (step == before || (before == 1 && step == 2)));
      CHECK(offBy(color, out) <= (step == 1 ? 33 : step == 2 ? 25 : 17));
      for (int i = 0; i < 3; ++i) CHECK(color[i] || !out[i]);
    }
  }
  // A fade up and down goes through steps of one color, without a step back.
  const uint8_t fades[][3] = {{255, 150, 50}, {200, 255, 50}, {255, 50, 150}, {50, 255, 200}, {50, 200, 255}, {255, 45, 0},
                              {77, 255, 0},   {130, 1, 209},  {125, 255, 0},  {63, 188, 255}, {234, 249, 255}, {30, 60, 20},
                              {255, 64, 0},   {255, 170, 0},  {255, 255, 255}};
  for (const auto& color : fades) for (int brightness = 2; brightness <= 40; ++brightness) {
    Nudge::State one;
    one.phase = Nudge::Blinks;
    one.count = 1;
    one.beatMs = 2800;
    memcpy(one.colors[0], color, 3);
    int last = 0, most = 0, lit = 0;
    uint8_t steps[41][3] = {};
    for (int ms = 0; ms < 2800; ms += 5) {
      uint8_t drawn[3];
      Nudge::draw(one, ms, brightness, drawn);
      BoardDraw::led(drawn, brightness, out);
      const int step = BoardDraw::high(out[0], BoardDraw::high(out[1], out[2]));
      CHECK(ms <= 1120 ? step >= last : step <= last);
      // The same step is always the same color, and that is the friend's.
      if (step && !BoardDraw::high(steps[step][0], BoardDraw::high(steps[step][1], steps[step][2]))) memcpy(steps[step], out, 3);
      CHECK(!step || !memcmp(steps[step], out, 3));
      CHECK(offBy(color, out) <= (step == 1 ? 33 : step == 2 ? 25 : 17));
      if (brightness == 2 && !memcmp(color, orange, 3)) CHECK(step == 0 || (out[0] == 2 && out[1] == 1 && out[2] == 0));
      last = step;
      most = BoardDraw::high(most, step);
      if (step) lit += 5;
    }
    CHECK(most > 0 && last == 0 && lit >= 400 && lit <= 2700);
  }
  // The colors of a palette stay apart.
  const uint8_t palettes[][3][3] = {{{255, 255, 255}, {77, 255, 0}, {255, 45, 0}}, {{63, 188, 255}, {255, 255, 255}, {0, 0, 0}},
                                    {{234, 249, 255}, {56, 214, 255}, {130, 1, 209}}, {{125, 255, 0}, {125, 255, 0}, {255, 0, 0}}};
  for (const auto& palette : palettes) for (int brightness = 2; brightness <= 40; ++brightness) {
    uint8_t led[3][3];
    for (int i = 0; i < 3; ++i) BoardDraw::led(palette[i], brightness, led[i]);
    for (int i = 0; i < 3; ++i) for (int j = 0; j < i; ++j) {
      CHECK(!memcmp(palette[i], palette[j], 3) || memcmp(led[i], led[j], 3));
    }
  }
}

int main(int argc, char** argv) {
  colorsAtAnyBrightness();
  nudges();
  pressesDuringChanges(argc > 1 ? argv[1] : ".");
  levels();
  choices();
  allTheDays();
  phases();
  howLong();
  lightsTurn();
  pieces();
  drawing();
  std::puts("after check-in: ok");
  return 0;
}
