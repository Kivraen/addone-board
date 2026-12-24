// The rules after a check-in: which animation, how long the art stays, what a piece may look like.
#include <cstdio>
#include <cstdlib>
#include <cstring>

#include "after_checkin.h"
#include "board_art.h"
#include "board_draw.h"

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
  CHECK(player.start(CheckinAnimation::Pulse, Nothing, 60000, 1, false, true, 0));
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

int main() {
  levels();
  choices();
  phases();
  howLong();
  pieces();
  drawing();
  std::puts("after check-in: ok");
  return 0;
}
