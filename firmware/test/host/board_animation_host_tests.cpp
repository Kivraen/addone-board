// Host tests for the friend animations: what a board must be able to rely on for any two pictures.
#include "board_animation.h"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <initializer_list>

namespace {

using Frame = uint8_t[BoardAnimation::kFrameBytes];

int failures = 0;

void check(bool ok, const char* animation, const char* what) {
  if (ok) return;
  ++failures;
  std::printf("FAIL %s: %s\n", animation, what);
}

void fill(Frame& frame, int litOfTen, unsigned seed) {
  static const uint8_t kColors[3][3] = {{255, 255, 255}, {77, 255, 0}, {255, 45, 0}};
  std::srand(seed);
  std::memset(frame, 0, sizeof(frame));
  for (int light = 0; light < BoardAnimation::kFrameBytes / 3; ++light) {
    if (std::rand() % 10 < litOfTen) std::memcpy(frame + light * 3, kColors[light / 21 == 7 ? 1 + std::rand() % 2 : 0], 3);
  }
}

long power(const Frame& frame) {
  long sum = 0;
  for (uint8_t value : frame) sum += value;
  return sum;
}

}  // namespace

int main() {
  Frame empty, some, many, before, out, again;
  fill(empty, 0, 1);
  fill(some, 3, 2);
  fill(many, 6, 3);
  const Frame* const pictures[] = {&empty, &some, &many};

  // The panel's power is what counts: an animation may take at most this much of a panel that is
  // completely white, or a little more than the brighter of the two pictures it moves between.
  const long kAllWhite = 504L * 255;
  const long kMostPower = kAllWhite * 45 / 100;
  const long kLittleMore = kAllWhite * 4 / 100;

  for (uint8_t id = 0; id < BoardAnimation::kCount; ++id) {
    const char* name = BoardAnimation::name(id);
    check(BoardAnimation::find(name) == id, name, "is not found by its name");
    long strongest = 0;
    bool tooStrong = false;

    for (const Frame* from : pictures) {
      for (const Frame* to : pictures) {
        const long brighter = power(*from) > power(*to) ? power(*from) : power(*to);
        const long most = brighter + kLittleMore > kMostPower ? brighter + kLittleMore : kMostPower;
        for (bool back : {false, true}) {
          for (uint32_t duration : {500U, 1000U, 2000U, 4600U, 12200U}) {
            for (uint32_t ms = 0; ms <= duration; ms += 16) {
              BoardAnimation::draw(id, back, *from, *to, ms, duration, out);
              const long now = power(out);
              if (now > strongest) strongest = now;
              if (now > most) tooStrong = true;
            }
            BoardAnimation::draw(id, back, *from, *to, duration, duration, out);
            check(std::memcmp(out, *to, sizeof(out)) == 0, name, "does not end on the next picture");
          }

          // Nothing is remembered: a frame is the same whatever was drawn before it.
          std::memset(again, 0xAA, sizeof(again));
          BoardAnimation::draw(id, back, *from, *to, 700, 2000, before);
          BoardAnimation::draw((id + 1) % BoardAnimation::kCount, !back, *to, *from, 300, 2000, out);
          BoardAnimation::draw(id, back, *from, *to, 700, 2000, again);
          check(std::memcmp(before, again, sizeof(again)) == 0, name, "depends on an earlier frame");
        }
      }
    }
    std::printf("  %-15s strongest frame %ld%% of all white\n", name, strongest * 100 / kAllWhite);
    check(!tooStrong, name, "lights too much of the panel at once");
  }

  check(BoardAnimation::find("column_wipe") == BoardAnimation::kCount, "find", "takes an older animation for a new one");
  check(BoardAnimation::find("") == BoardAnimation::kCount, "find", "takes an empty name");
  BoardAnimation::draw(BoardAnimation::kCount, false, some, many, 10, 2000, out);
  check(std::memcmp(out, many, sizeof(out)) == 0, "draw", "an unknown number does not show the next picture");

  if (failures) return 1;
  std::printf("board animation host tests passed\n");
  return 0;
}
