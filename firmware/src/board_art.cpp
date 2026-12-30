#include "board_art.h"

#include <string.h>

#include "board_draw.h"

namespace BoardArt {
namespace {

using namespace BoardDraw;

// Three lights wide, five high; 15 bits, the first light is the highest.
const uint16_t kDigits[10] = {0x7b6f, 0x2c97, 0x73e7, 0x72cf, 0x5bc9, 0x79cf, 0x79ef, 0x7292, 0x7bef, 0x7bcf};

constexpr uint32_t kFirstRestMs = 2000;
constexpr uint8_t kStars = 64;
constexpr uint8_t kStory = 128;
constexpr int kDayMinutes = 1440;

bool digitLit(int digit, int row, int col) { return (kDigits[digit] >> (14 - row * 3 - col)) & 1; }

void begin(uint8_t* out) {
  canvas = out;
  flipped = false;
  memset(out, 0, kLights * 3);
}

}  // namespace

bool valid(const uint8_t* piece, size_t length) {
  if (length < kHeadBytes || piece[0] != 1 || piece[1] == 0 || piece[1] > kMaxPictures ||
      length != kHeadBytes + piece[1] * kPictureBytes) {
    return false;
  }
  const int ms = piece[2] | (piece[3] << 8);
  return ms >= 40 && ms <= 2000 && (piece[5] | piece[6] | piece[7]) == 0;
}

int32_t storyShare(const uint8_t* piece, uint32_t elapsedMs, int minute, int left) {
  const int from = piece[2] | (piece[3] << 8);
  if (from < kDayMinutes) {
    if (left < kDayMinutes - minute) return kWhole;  // past midnight on a board that starts its day later
    return minute < from ? 0 : (minute - from) * kWhole / (kDayMinutes - from);
  }
  const int32_t seconds = elapsedMs < 86400000UL ? elapsedMs / 1000 : 86400;
  return seconds * kWhole / (seconds + left * 60 + 1);
}

uint32_t runMs(const uint8_t* piece) {
  return (piece[4] & kStory) ? 0 : (piece[2] | (piece[3] << 8)) * piece[1];
}

uint32_t firstRestMs(const uint8_t* piece) {
  const uint32_t rest = ((piece[4] >> 1) & 31) * 2000;
  return rest < kFirstRestMs ? rest : kFirstRestMs;
}

void draw(const uint8_t* piece, uint32_t elapsedMs, int32_t share, uint8_t* out) {
  const uint32_t ms = piece[2] | (piece[3] << 8);
  // It rests on its first picture, then moves once through all of them. The first rest is short.
  const uint32_t rest = ((piece[4] >> 1) & 31) * 2000;
  const uint32_t at = (elapsedMs + (rest > kFirstRestMs ? rest - kFirstRestMs : 0)) % (rest + ms * piece[1]);
  const uint32_t moving = at < rest ? 0 : at - rest;
  uint32_t picture = moving / ms;
  int p = (piece[4] & 1) ? static_cast<int>((moving % ms) * kOne / ms) : 0;
  if (piece[4] & kStory) {
    // Each picture stands for half of its time, then fades to the next.
    const int32_t way = share * (piece[1] - 1);
    picture = way >> 14;
    p = high(0, ((way & 16383) >> 3) - kOne);
  }
  const uint8_t* now = piece + kHeadBytes + picture * kPictureBytes;
  const uint8_t* next = piece + kHeadBytes + ((picture + 1) % piece[1]) * kPictureBytes;
  for (int i = 0; i < kLights; ++i) {
    const int shift = (i & 1) ? 0 : 4;
    const int a = (now[i >> 1] >> shift) & 15;
    const int b = (next[i >> 1] >> shift) & 15;
    uint8_t star[3];
    if (piece[4] & kStars) {
      // The last color is a star: each one glows and dims in its own time, 16 to 32 seconds.
      const int turn = static_cast<int>(elapsedMs / (16 + (dice(i + kLights) >> 4)));
      const int level = 160 + ((wave(dice(i) * 4 + turn) * 96) >> 8);
      for (int k = 0; k < 3; ++k) star[k] = (piece[50 + k] * level) >> 8;
    }
    const bool shines = piece[4] & kStars;
    blend(shines && a == 15 ? star : piece + 5 + a * 3, shines && b == 15 ? star : piece + 5 + b * 3, p, out + i * 3);
  }
}

void drawClock(int hour, int minute, const uint8_t* color, uint8_t* out) {
  begin(out);
  // In the middle with one digit for the hour, too.
  const int left = hour < 10 ? 0 : 2;
  const int digits[4] = {hour / 10, hour % 10, minute / 10, minute % 10};
  for (int i = 0; i < 4; ++i) {
    if (i == 0 && digits[0] == 0) continue;
    for (int k = 0; k < 15; ++k) {
      if (digitLit(digits[i], k / 3, k % 3)) put(1 + k / 3, left + i * 4 + (i > 1 ? 2 : 0) + k % 3, color, 256);
    }
  }
  put(2, left + 8, color, 96);
  put(4, left + 8, color, 96);
}

void drawNumber(int number, uint32_t ms, const uint8_t* color, uint8_t* out) {
  begin(out);
  number = low(999, high(0, number));
  const int count = number > 99 ? 3 : number > 9 ? 2 : 1;
  const int left = (kDrawCols + 1 - count * 7) / 2;
  const int shine = static_cast<int>((ms / 160) % 250);
  for (int i = count - 1; i >= 0; --i, number /= 10) {
    for (int row = 0; row < 7; ++row) {
      for (int col = 0; col < 6; ++col) {
        // Twice as wide, and the second and fourth line twice as high.
        if (!digitLit(number % 10, (row * 5 + 3) / 7, col >> 1)) continue;
        const int x = left + i * 7 + col;
        // A soft shade crosses now and then.
        put(row, x, color, 256 - high(0, 144 - size(shine - x - row) * 58));
      }
    }
  }
}

void dissolve(const uint8_t* from, const uint8_t* to, int p, uint8_t* out) {
  begin(out);
  for (int i = 0; i < kLights; ++i) {
    if (memcmp(from + i * 3, to + i * 3, 3) == 0) {
      memcpy(out + i * 3, to + i * 3, 3);
      continue;
    }
    const int wait = dice(i) * 12 / 5;
    const int q = part(p, wait, wait + 410);
    put(i / kDrawCols, i % kDrawCols, (q < 512 ? from : to) + i * 3, q < 512 ? 256 - q / 2 : (q - 512) / 2);
  }
}

}  // namespace BoardArt
