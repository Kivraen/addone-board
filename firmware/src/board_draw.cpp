#include "board_draw.h"

namespace BoardDraw {
namespace {
// Three lights wide, five high; 15 bits, the first light is the highest.
const uint16_t kDigits[10] = {0x7b6f, 0x2c97, 0x73e7, 0x72cf, 0x5bc9, 0x79cf, 0x79ef, 0x7292, 0x7bef, 0x7bcf};
}  // namespace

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

void led(const uint8_t* color, uint8_t brightness, uint8_t* out, int level) {
  const int most = high(color[0], high(color[1], color[2]));
  int step = (most * level >> 8) * (brightness + 1) >> 8;
  if (step == 1 && brightness > 1) {
    // One step is all or nothing for each channel: off by more than a third is another color. From
    // level 15 on so faint a color is itself too rough to tell, and two steps are no jump there.
    bool two = brightness >= 15;
    for (int i = 0; i < 3; ++i) two |= low(color[i], most - color[i]) * 3 > most;
    if (two) step = 2;
  }
  for (int i = 0; i < 3; ++i) out[i] = step ? (color[i] * step + most / 2) / most : 0;
}

int turn(const uint8_t* from, const uint8_t* to, int light, int p, uint8_t* out) {
  const int wait = dice(light) * 12 / 5;
  const int q = part(p, wait, wait + 410);
  int apart = 0;
  for (int k = 0; k < 3; ++k) apart = high(apart, size(from[k] - to[k]));
  // How much of its way leads through the dark: nothing for a star that is a little brighter now.
  const int dark = high(0, low(256, (apart - 96) * 4));
  for (int k = 0; k < 3; ++k) {
    const int straight = from[k] + (((to[k] - from[k]) * q) >> 10);
    out[k] = static_cast<uint8_t>((straight * (256 - dark) + (q < 512 ? from : to)[k] * dark) >> 8);
  }
  return 256 - (((256 - size(q - 512) / 2) * dark) >> 8);
}

int digits(int number, int* list, int& wide, int& left) {
  number = low(99999, high(0, number));
  int count = 1;
  for (int rest = number; rest > 9; rest /= 10) ++count;
  for (int i = count - 1; i >= 0; --i, number /= 10) list[i] = number % 10;
  wide = count < 4 ? 6 : count == 4 ? 4 : 3;
  left = (kDrawCols + 1 - count * (wide + 1)) / 2;
  return count;
}

bool digitLit(int digit, int row, int col) { return (kDigits[digit] >> (14 - row * 3 - col)) & 1; }

// A row of the drawing is one or two lights high, a column too.
bool digitAt(int digit, int wide, int row, int col) {
  return digitLit(digit, (row * 5 + 3) / 7, wide == 6 ? col >> 1 : wide == 4 ? (col + 1) >> 1 : col);
}

}  // namespace BoardDraw
