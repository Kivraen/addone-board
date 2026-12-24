#include "board_draw.h"

namespace BoardDraw {

const uint8_t kWhite[3] = {255, 255, 255};
const uint8_t kGreen[3] = {77, 255, 0};
const uint8_t kRed[3] = {255, 45, 0};

uint8_t* canvas;
bool flipped;

int low(int a, int b) { return a < b ? a : b; }
int high(int a, int b) { return a > b ? a : b; }
int size(int value) { return value < 0 ? -value : value; }

int part(int t, int a, int b) { return high(0, low(kOne, (t - a) * kOne / (b - a))); }

int ease(int p) { return (((p * p) >> 10) * (3 * kOne - 2 * p)) >> 10; }

int wave(int angle) {
  const int half = angle & 511;
  const int value = (half * (512 - half)) >> 8;
  return (angle & 512) ? -value : value;
}

int dice(int n) {
  uint32_t x = static_cast<uint32_t>(n + 1) * 0x9e3779b1UL;
  x = (x ^ (x >> 15)) * 0x85ebca6bUL;
  return static_cast<int>(x >> 24);
}

int root(int value) {
  int result = 0;
  for (int bit = 256; bit > 0; bit >>= 1) {
    if ((result + bit) * (result + bit) <= value) result += bit;
  }
  return result;
}

int offset(int row, int col) { return (row * kDrawCols + (flipped ? kDrawCols - 1 - col : col)) * 3; }

void put(int row, int col, const uint8_t* color, int level) {
  if (row < 0 || row >= kDrawRows || col < 0 || col >= kDrawCols) return;
  uint8_t* light = canvas + offset(row, col);
  for (int k = 0; k < 3; ++k) light[k] = static_cast<uint8_t>(high(light[k], (color[k] * level) >> 8));
}

void place(int row, int col, const uint8_t* color, int level) {
  put((row + 512) >> 10, (col + 512) >> 10, color, level);
}

void blend(const uint8_t* x, const uint8_t* y, int p, uint8_t* out) {
  for (int k = 0; k < 3; ++k) out[k] = static_cast<uint8_t>(x[k] + (((y[k] - x[k]) * p) >> 10));
}

void putMix(int row, int col, const uint8_t* x, const uint8_t* y, int p, int level) {
  uint8_t color[3];
  blend(x, y, p, color);
  put(row, col, color, level);
}

}  // namespace BoardDraw
