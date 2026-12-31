// Prints one number per frame of every press animation and of the art. run.sh compares them with
// tests/fixtures/board-art.txt, and tests/board-art.test.mjs compares the app's own drawing with the
// same file, so the app and the board can't drift apart.
#include <cstdio>
#include <cstring>
#include <initializer_list>

#include "../../src/board_art.h"
#include "../../src/board_draw.h"
#include "../../src/checkin_animation.h"

namespace {
uint8_t from[504], to[504], out[504];

uint32_t sum(const uint8_t* bytes) {
  uint32_t hash = 2166136261u;
  for (int i = 0; i < 504; ++i) hash = (hash ^ bytes[i]) * 16777619u;
  return hash;
}
}  // namespace

int main() {
  // Every third to second day lit, the week lights green or red; afterwards a picture with every color.
  for (int i = 0; i < 168; ++i) {
    const bool lit = BoardDraw::dice(i) > 110;
    const uint8_t* color = i < 147 ? BoardDraw::kWhite : lit ? BoardDraw::kGreen : BoardDraw::kRed;
    for (int k = 0; k < 3; ++k) {
      from[i * 3 + k] = i < 147 && !lit ? 0 : color[k];
      to[i * 3 + k] = BoardDraw::dice(i * 3 + k + 500);
    }
  }
  const int today[3][2] = {{2, 0}, {7, 13}, {0, 20}};
  // White with green weeks, blue with white ones, orange with its weeks' light off.
  const uint8_t colors[4][2][3] = {{{255, 255, 255}, {77, 255, 0}}, {{63, 188, 255}, {255, 255, 255}}, {{255, 122, 26}, {0, 0, 0}},
                                   {{255, 255, 255}, {0, 0, 0}}};
  const uint32_t days[3] = {5, 100, 1000};  // each way of the ripple, and numbers of each kind
  for (int id = 0; id < CheckinAnimation::kCount; ++id) {
    if (CheckinAnimation::standIn(id) != id) continue;  // no longer drawn here; the app has its own list of these
    for (int board = 0; board < 4; ++board) {
      printf("animation %d %d", id, board);
      for (int k = 0; k < 3; ++k) {
        const auto& home = today[k];
        for (uint32_t ms = 0; ms <= CheckinAnimation::lengthMs(id); ms += CheckinAnimation::lengthMs(id) / 23) {
          CheckinAnimation::draw(id, colors[board][0], colors[board][1], home[0], home[1], from, to, ms, days[k], out);
          printf(" %08x", sum(out));
        }
      }
      printf("\n");
    }
  }
  for (int level = 0; level < 3; ++level) {
    printf("surprise %d", level);
    for (int day = 0; day < 60; ++day) printf(" %d", CheckinAnimation::surprise(static_cast<CheckinAnimation::Level>(level), 20800 + day, day));
    printf("\n");
  }
  static uint8_t piece[53 + 3 * 84] = {1, 3, 170, 0, 3};  // fades, and rests 2 seconds
  for (int i = 8; i < static_cast<int>(sizeof(piece)); ++i) piece[i] = BoardDraw::dice(i);
  printf("piece %d", BoardArt::valid(piece, sizeof(piece)));
  for (uint32_t ms = 0; ms < 6000; ms += 97) {
    BoardArt::draw(piece, ms, 0, out);
    printf(" %08x", sum(out));
  }
  piece[4] = 1 + 64;
  printf("\nstars");
  for (uint32_t ms = 0; ms < 40000; ms += 977) {
    BoardArt::draw(piece, ms, 0, out);
    printf(" %08x", sum(out));
  }
  piece[4] = 1 + 64 + 128;
  printf("\nstory");
  for (int32_t share = 0; share <= BoardArt::kWhole; share += 512) {
    BoardArt::draw(piece, share * 9, share, out);
    printf(" %08x", sum(out));
  }
  printf("\nshare");
  for (const int from : {300, 2000}) {
    piece[2] = from & 255;
    piece[3] = from >> 8;
    for (int i = 0; i < 48; ++i) {
      // A day that starts at midnight, then one that starts at three.
      const int minute = i * 61 % 1440;
      printf(" %d", BoardArt::storyShare(piece, i * 1700000u, minute, 1440 - minute));
      printf(" %d", BoardArt::storyShare(piece, i * 1700000u, minute, 1440 - (minute + 1260) % 1440));
    }
  }
  printf("\nclock");
  for (int i = 0; i < 40; ++i) {
    BoardArt::drawClock(i * 7 % 24, i * 13 % 60, colors[i % 3][0], out);
    printf(" %08x", sum(out));
  }
  printf("\nnumber");
  for (int i = 0; i < 40; ++i) {
    BoardArt::drawNumber(i * i * i, i * 211, colors[i % 3][0], out);
    printf(" %08x", sum(out));
  }
  printf("\ndissolve");
  for (int p = 0; p <= 1024; p += 64) {
    BoardArt::dissolve(from, to, p, out);
    printf(" %08x", sum(out));
  }
  // The same days again but for the first line: they stay as they are.
  memcpy(to + 63, from + 63, 504 - 63);
  printf("\nsteady");
  for (int p = 0; p <= 1024; p += 64) {
    BoardArt::dissolve(from, to, p, out);
    printf(" %08x", sum(out));
  }
  printf("\n");
  return 0;
}
