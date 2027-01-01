#include "board_art.h"

#include <string.h>

#include "board_draw.h"

namespace BoardArt {
namespace {

using namespace BoardDraw;


constexpr uint32_t kFirstRestMs = 2000;
constexpr uint8_t kStars = 64;
constexpr uint8_t kStory = 128;
constexpr int kDayMinutes = 1440;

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

uint32_t movesFromMs(const uint8_t* piece) { return firstRestMs(piece) + runMs(piece) / piece[1]; }

uint32_t movingMs(const uint8_t* piece) {
  const auto same = [piece](int a, int b) {
    return memcmp(piece + kHeadBytes + a * kPictureBytes, piece + kHeadBytes + b * kPictureBytes, kPictureBytes) == 0;
  };
  // Back over the rest at the end, then over the one before it, in which only the day still shines.
  int last = piece[1] - 1;
  for (int rests = 0; rests < 2 && last > 0; ++rests) {
    while (last > 0 && same(last - 1, last)) --last;
    --last;
  }
  return last > 1 ? runMs(piece) / piece[1] * (last - 1) : runMs(piece);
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
  int list[kMaxDigits];
  int wide = 0;
  int left = 0;
  const int count = digits(number, list, wide, left);
  const int shine = static_cast<int>((ms / 160) % 250);
  for (int i = 0; i < count; ++i) {
    for (int row = 0; row < 7; ++row) {
      for (int col = 0; col < wide; ++col) {
        if (!digitAt(list[i], wide, row, col)) continue;
        const int x = left + i * (wide + 1) + col;
        // A soft shade crosses now and then.
        put(row, x, color, 256 - high(0, 144 - size(shine - x - row) * 58));
      }
    }
  }
}

void dissolve(const uint8_t* from, const uint8_t* to, int p, uint8_t* out) {
  for (int i = 0; i < kLights * 3; i += 3) {
    const int level = turn(from + i, to + i, i / 3, p, out + i);
    for (int k = i; k < i + 3; ++k) out[k] = static_cast<uint8_t>((out[k] * level) >> 8);
  }
}

}  // namespace BoardArt
