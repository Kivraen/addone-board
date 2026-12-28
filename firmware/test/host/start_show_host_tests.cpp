// The start of a new board is also the test of its panel: what a builder should be able to see
// has to be in it. "film <file>" as arguments writes every frame, 30 a second, for a look at it.
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <sstream>
#include <string>

#include "start_show.h"

namespace {
constexpr int kRows = 8, kCols = 21, kLights = kRows * kCols;
using Frame = uint8_t[kLights * 3];

void check(bool good, const char* what) {
  if (good) return;
  std::fprintf(stderr, "start show: %s\n", what);
  std::exit(1);
}
}  // namespace

int main(int argc, char** argv) {
  using namespace StartShow;
  Frame frame;
  if (argc == 3) {
    std::ofstream film(argv[2], std::ios::binary);
    for (uint32_t t = 0; t < kLengthMs; t += 33) {
      draw(t, frame);
      film.write(reinterpret_cast<char*>(frame), sizeof frame);
    }
    return 0;
  }

  // Every light comes on bright and white, so a dead one or a missing color shows.
  int best[kLights] = {};
  for (uint32_t t = 0; t < kStarsMs; ++t) {
    draw(t, frame);
    for (int i = 0; i < kLights; ++i) {
      const uint8_t* c = frame + i * 3;
      check(c[0] == c[1] && c[1] == c[2], "a star has a color");
      if (c[0] > best[i]) best[i] = c[0];
    }
  }
  for (int light : best) check(light >= 240, "a light never comes on");

  // Then all of them shine together, equally, so a dark one stands out.
  for (uint32_t t = kStarsMs; t < kFlyMs; t += 10) {
    draw(t, frame);
    for (uint8_t value : frame) check(value >= 90 && value <= 100, "the lights don't shine together");
  }

  // The supply: never as much as half of all lights at full white.
  long most = 0;
  for (uint32_t t = 0; t < kLengthMs; t += 5) {
    draw(t, frame);
    long sum = 0;
    for (uint8_t value : frame) sum += value;
    if (sum > most) most = sum;
  }
  check(most < 168L * 765 / 2, "too much light at once");

  // The picture tells apart every wrong way to wire or mount the panel.
  draw(kLogoMs + 600, frame);
  auto lit = [&](int row, int col) {
    const uint8_t* c = frame + (row * kCols + col) * 3;
    return c[0] + c[1] + c[2] > 200;
  };
  int upsideDown = 0, mirrored = 0, sameWay = 0, turned = 0;
  for (int row = 0; row < kRows; ++row) {
    for (int col = 0; col < kCols; ++col) {
      upsideDown += lit(row, col) != lit(7 - row, col);
      mirrored += lit(row, col) != lit(row, 20 - col);
      turned += lit(row, col) != lit(7 - row, 20 - col);
      sameWay += lit(row, col) != lit(col % 2 ? 7 - row : row, col);
    }
  }
  check(upsideDown >= 4 && mirrored >= 2 && turned >= 4 && sameWay >= 4, "a wrong mapping would look right");

  // It becomes the logo of the start lights: the same places and colors, and nothing else.
  const uint8_t logo[4][5] = {{4, 9, 255, 50, 150}, {5, 10, 50, 255, 200}, {4, 11, 200, 255, 50}, {3, 12, 255, 150, 50}};
  long outside = 0;
  for (uint8_t value : frame) outside += value;
  for (auto& dot : logo) {
    for (int k = 0; k < 3; ++k) {
      const int is = frame[(dot[0] * kCols + dot[1]) * 3 + k];
      check(is <= dot[2 + k] && is >= dot[2 + k] - 2, "the logo looks different");
      outside -= is;
    }
  }
  check(outside == 0, "something is left beside the logo");

  // It ends dark, without a jump, and stays so.
  draw(kLengthMs - 1, frame);
  for (uint8_t value : frame) check(value <= 2, "it does not fade out");
  draw(kLengthMs + 1000, frame);
  for (uint8_t value : frame) check(value == 0, "it goes on after its end");

  // When it plays.
  Start fresh;
  fresh.powerOn = true;
  auto plays = [](const Start& facts) {
    Player player;
    player.start(facts);
    return player.playing();
  };
  check(plays(fresh), "a new board shows nothing");
  Start board = fresh;
  board.setUp = board.daysRead = true;
  check(plays(board), "a board without a day shows nothing");
  Start other = board;
  other.hasDays = true;
  check(!plays(other), "it plays on a board that has days");
  other = board;
  other.daysRead = false;
  check(!plays(other), "it plays although the days could not be read");
  other = board;
  other.powerOn = false;
  check(!plays(other), "it plays after a restart");
  other = board;
  other.updateOnTrial = true;
  check(!plays(other), "it plays on the trial of an update");
  other = board;
  other.heldButton = true;
  check(!plays(other), "it plays although the button was held");

  // A day, also one from the app or a backup, ends it for good.
  Player player;
  player.start(board);
  check(player.frame(1000, false, frame) && !player.frame(1010, true, frame) && !player.frame(1020, false, frame),
        "a day does not end it");

  // Which press belongs to the animation. One from the start lights waits until its first frame.
  Player early;
  early.start(board);
  check(!early.pressEnds(false), "a press from before the first frame is lost");
  check(!early.frame(1000, false, frame), "that press does not end it");
  Player seen;
  seen.start(board);
  check(seen.frame(1000, false, frame) && seen.pressEnds(false), "a press while it shows marks a day");
  check(!seen.playing() && !seen.pressEnds(false), "the second press is lost");
  Player restored;
  restored.start(board);
  check(restored.frame(1000, false, frame) && !restored.pressEnds(true) && !restored.playing(),
        "a press on a board that got its days back is lost");
  // So does a press, which is then used up; the next one counts.
  player.start(board);
  player.frame(1000, false, frame);
  check(player.stop() && !player.stop() && !player.frame(1010, false, frame), "a press does not end it once");

  // On a slow board, and when the board's clock runs over, no light is skipped and it still ends.
  for (uint32_t step : {15u, 400u}) {
    player.start(board);
    bool seen[kLights] = {};
    uint32_t now = 0xfffffff0u;
    int frames = 0;
    while (player.frame(now, false, frame)) {
      for (int i = 0; i < kLights; ++i) {
        seen[i] |= frame[i * 3] >= 150;
      }
      now += step;
      check(++frames < 2000, "it never ends");
    }
    for (bool light : seen) check(light, "a slow board skips a light");
  }

  std::printf("start show: all checks passed, most light %ld percent\n", most * 100 / (168L * 765));
}
