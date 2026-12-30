// The rules after a check-in: which animation, how long the art stays, what a piece may look like.
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <initializer_list>

#include "after_checkin.h"
#include "board_art.h"
#include "board_draw.h"
#include "nudge.h"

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
  for (int32_t day = 0; day < 60; ++day) {
    CHECK(CheckinAnimation::levelOf(animationFor(settings, CheckinAnimation::Goal, day)) == CheckinAnimation::Goal);
  }
  settings.press[0] = CheckinAnimation::Ripple + 1;
  settings.press[1] = kNoAnimation;
  CHECK(animationFor(settings, CheckinAnimation::AnyDay, 5) == CheckinAnimation::Ripple);
  CHECK(animationFor(settings, CheckinAnimation::Goal, 5) == kNoAnimation);
  // One for everything plays at every level.
  settings.press[0] = settings.press[1] = settings.press[2] = CheckinAnimation::Liftoff + 1;
  for (int level = 0; level <= CheckinAnimation::Extra; ++level) {
    CHECK(animationFor(settings, static_cast<CheckinAnimation::Level>(level), 5) == CheckinAnimation::Liftoff);
  }
  CHECK(validPress(0) && validPress(255) && validPress(CheckinAnimation::kCount) && !validPress(CheckinAnimation::kCount + 1) && !validPress(-1));
  CHECK(validPieceName("night-cat_2") && !validPieceName("") && !validPieceName("Cat") && !validPieceName("a/b"));
  CHECK(!validPieceName("123456789012345678901234567890123"));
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
  CHECK(player.phase(start + 2719, since) == Phase::Art && player.phase(start + 2720, since) == Phase::Over);
  // A press just after it does not take today back.
  CHECK(!player.cheerJustEnded(start));
  player.clear(start + 2720);
  CHECK(player.cheerJustEnded(start + 4219) && !player.cheerJustEnded(start + 4220));
  // The same when today's art comes back after it; the end of the art itself asks for nothing.
  CHECK(player.start(kNoAnimation, Piece, 2720, 1, true, false, 100000, true));
  CHECK(player.start(kNoAnimation, Piece, 60000, 1, false, false, 102720));
  CHECK(player.cheerJustEnded(104219) && !player.cheerJustEnded(104220));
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
  piece[4] = 128;
  CHECK(BoardArt::runMs(piece) == 0);
  piece[4] = piece[8] = piece[53] = 0;
  piece[5] = 1;  // the first color is always off
  CHECK(!BoardArt::valid(piece, length));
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
    // White needs the most.
    for (uint32_t ms = 0; ms <= length; ms += 20) {
      CheckinAnimation::draw(id, BoardDraw::kWhite, BoardDraw::kWhite, 2, 0, from, to, ms, out);
      uint32_t power = 0;
      for (uint8_t value : out) power += value;
      if (power > most) most = power;
    }
    CheckinAnimation::draw(id, BoardDraw::kWhite, BoardDraw::kGreen, 2, 0, from, to, length, out);
    CHECK(memcmp(out, to, sizeof(out)) == 0);
    const uint32_t percent = most * 100 / (504 * 255);
    if (percent > 50) std::fprintf(stderr, "animation %d: %u%% of full white\n", id, percent);
    CHECK(percent <= 50);
  }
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
    Nudge::draw(state, 0, before);
    CHECK(before[0] <= 2 && before[1] <= 2 && before[2] <= 2);
    Nudge::draw(state, beat * 2 / 5, out);
    CHECK(out[0] >= 250 && out[1] <= 0x32);
    Nudge::draw(state, beat + beat * 2 / 5, out);
    CHECK(out[1] >= 250 && out[0] == 0);
    // Soft: no jump in a hundredth of a second, not even where the color changes.
    for (int ms = 10; ms <= beat * 2; ms += 10) {
      Nudge::draw(state, ms, out);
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
    pulse.draw(start + ms, out);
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
  for (uint32_t ms = 1000; ms <= 2000; ms += 10) look.draw(ms, out);
  CHECK(!look.seen());
  look.draw(30000, out);
  CHECK(!look.seen());
  for (uint32_t ms = 30000; ms <= 30600; ms += 10) look.draw(ms, out);
  CHECK(look.seen());
  CHECK(!look.justEnded(30600));
  look.set(off, 40000);
  CHECK(look.justEnded(40999) && !look.justEnded(41000));
  look.draw(40010, out);
  CHECK(out[0] == 0);
  look.set(state, 50000);
  CHECK(!look.seen());
  look.set(off, 50100);
  CHECK(!look.justEnded(50200));  // nobody saw that one
}

int main() {
  nudges();
  levels();
  choices();
  phases();
  howLong();
  pieces();
  drawing();
  std::puts("after check-in: ok");
  return 0;
}
