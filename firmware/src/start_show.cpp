#include "start_show.h"

#include <string.h>

#include "board_draw.h"

namespace StartShow {
namespace {

using namespace BoardDraw;

// The logo as the start lights show it (kStartupCheckPixels in board_renderer.cpp).
struct Dot {
  uint8_t row;
  uint8_t col;
  uint8_t color[3];
};
const Dot kLogo[4] = {
    {4, 9, {255, 50, 150}},
    {5, 10, {50, 255, 200}},
    {4, 11, {200, 255, 50}},
    {3, 12, {255, 150, 50}},
};
const uint8_t kStar[3] = {255, 255, 255};

constexpr int kFlashMs = 420;
constexpr int kLastStarMs = 1280;
constexpr int kLatestLeaveMs = 420;
constexpr int kStill = 96;  // of 256: a star after its flash; at the usual brightness 4 of 255 are left
constexpr int kLand = 200;  // the logo turns from white to its colors

int scatter(int light, int seed) { return dice(light * 7 + seed); }

const Dot& nearest(int row, int col) {
  int best = 0;
  int least = 1 << 30;
  for (int k = 0; k < 4; ++k) {
    const int down = row - kLogo[k].row;
    const int across = col - kLogo[k].col;
    // Rows count more, so that the top and the bottom don't all go to one light.
    const int far = down * down * 3 + across * across;
    if (far < least) {
      least = far;
      best = k;
    }
  }
  return kLogo[best];
}

void drawStar(int light, int t) {
  const int row = light / kDrawCols;
  const int col = light % kDrawCols;
  const int since = t - scatter(light, 3) * kLastStarMs / 255;
  if (since < 0) return;
  const int left = kOne - part(since, 0, kFlashMs);
  const int flash = ((left * left) >> 10) * (256 - kStill) >> 10;

  const int leaves = static_cast<int>(kFlyMs) + scatter(light, 11) * kLatestLeaveMs / 255;
  const int gone = part(t, leaves, static_cast<int>(kLogoMs));
  if (gone >= kOne) return;
  const int way = ((gone * gone) >> 10) * (3 * kOne - 2 * gone) >> 10;
  const Dot& goal = nearest(row, col);
  place(row * kOne + (goal.row - row) * way, col * kOne + (goal.col - col) * way, kStar,
        low(256, kStill + flash + (way >> 3)));
}

void drawLogo(int t) {
  const int in = part(t, static_cast<int>(kLogoMs) - 450, static_cast<int>(kLogoMs) - 100);
  if (in <= 0) return;
  const int colored = ease(part(t, static_cast<int>(kLogoMs), static_cast<int>(kLogoMs) + kLand));
  const int left = kOne - ease(part(t, static_cast<int>(kFadeMs), static_cast<int>(kLengthMs)));
  for (const Dot& dot : kLogo) {
    putMix(dot.row, dot.col, kStar, dot.color, colored, ((in * left) >> 10) >> 2);
  }
}

}  // namespace

void draw(uint32_t elapsedMs, uint8_t* out) {
  memset(out, 0, kLights * 3);
  if (elapsedMs >= kLengthMs) return;
  canvas = out;
  flipped = false;
  const int t = static_cast<int>(elapsedMs);
  if (t < static_cast<int>(kLogoMs)) {
    for (int light = 0; light < kLights; ++light) drawStar(light, t);
  }
  drawLogo(t);
}

}  // namespace StartShow
