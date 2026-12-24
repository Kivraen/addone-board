#include "checkin_animation.h"

#include <string.h>

#include "board_draw.h"

namespace CheckinAnimation {
namespace {

using namespace BoardDraw;

struct Info {
  uint8_t level;
  uint8_t tenths;  // of a second
};
const Info kInfo[kCount] = {
    {AnyDay, 19}, {AnyDay, 28}, {AnyDay, 30}, {AnyDay, 26}, {AnyDay, 32}, {Goal, 46}, {Goal, 46},
    {Goal, 52}, {Goal, 50}, {Extra, 36}, {Extra, 40}, {Extra, 46}, {Extra, 46},
};

const uint8_t kFlame[5][3] = {{190, 0, 0}, {255, 50, 0}, {255, 120, 0}, {255, 180, 20}, {255, 230, 120}};
const uint8_t kRedZone[3] = {255, 20, 0};
const uint8_t kWindow[3] = {0, 150, 255};
const uint8_t kSmoke[3] = {150, 150, 170};

// One animation being drawn.
const uint8_t* a;
const uint8_t* b;
// The board's own colors: a lit day, dark, in the middle and as it is, and the light of a week's goal.
uint8_t shades[3][3];
uint8_t goal[3];
int t;
int homeRow;
int homeCol;

const uint8_t* hot() { return shades[2]; }

// The day's shades, from bright to dark and back; h is a share of a turn.
void hue(int h, uint8_t* out) {
  const int k = size((h & 1023) * 2 - kOne) * 2;
  const int half = k < kOne ? 0 : 1;
  blend(shades[half], shades[half + 1], k - half * kOne, out);
}

// Halfway to white, for what is hottest.
void glow(const uint8_t* color, uint8_t* out) { blend(color, kWhite, 512, out); }

// Like put, with any level.
void add(int row, int col, const uint8_t* color, int level) {
  if (level > 0) put(row, col, color, low(256, level));
}

void addHue(int row, int col, int h, int level) {
  uint8_t color[3];
  hue(h, color);
  add(row, col, color, level);
}

// Covers what is there.
void cover(int row, int col, const uint8_t* color, int level) {
  if (row < 0 || row >= kDrawRows || col < 0 || col >= kDrawCols) return;
  memset(canvas + offset(row, col), 0, 3);
  add(row, col, color, level);
}

bool lit(const uint8_t* color) { return color[0] + color[1] + color[2] > 24; }

// From today's light, in 16ths of a light.
int far(int row, int col) {
  const int dx = col - homeCol;
  const int dy = row - homeRow;
  return root(dx * dx * 256 + dy * dy * 339);
}

// The picture so far makes room for the next one; wait is when this light changes, up to 512.
void leave(int row, int col, int out, int wait) {
  const int q = part(out, wait, wait + 512);
  uint8_t* light = canvas + offset(row, col);
  if (q < 410) {
    for (int k = 0; k < 3; ++k) light[k] = static_cast<uint8_t>((light[k] * (410 - q)) / 410);
  } else {
    memset(light, 0, 3);
    add(row, col, b + offset(row, col), (q - 410) * 256 / 614);
  }
}

// Sparks from one place; age runs from 0 to 1024.
void burst(int row, int col, int age, const uint8_t* own, int turn) {
  const int left = kOne - age;
  const int open = kOne - ((left * left) >> 10);
  for (int k = 0; k < 16; ++k) {
    const int radius = (open * ((k & 1) ? 13 : 8)) >> 1;
    const int y = row * kOne + ((((wave(k * 64 + turn) * radius) >> 8) * 13) >> 4) + ((13 * ((age * age) >> 10)) >> 2);
    const int x = col * kOne + ((wave(k * 64 + turn + 256) * radius) >> 8);
    uint8_t color[3];
    glow(own, color);
    blend(color, own, (k & 1) ? kOne : low(kOne, age * 2), color);
    add((y + 512) >> 10, (x + 512) >> 10, color, (left * 295) >> 10);
  }
}

// Pictures of up to 16 lights a row, two bits a light from the left: 0 nothing, else one of three colors.
const uint32_t kMedal[] = {0x5005, 0x5415, 0x1554, 0x550, 0x2aa8, 0xabea, 0xabea, 0x2aa8};
const uint32_t kCup[] = {0x6aaaa9, 0x4aaaa1, 0x4aeaa1, 0x1aeaa4, 0xaaaa0, 0xff00, 0x3c00, 0x3ffc0};
const uint32_t kCrown[] = {0x300c03, 0x100401, 0x141505, 0x155555, 0x155555, 0x2aaaaa};
const uint32_t kRocket[] = {0x10, 0xa8, 0xb8, 0xa8, 0x1a9};
const uint32_t kBottle[] = {0x28, 0x28, 0x14, 0x55, 0x7d, 0x7d, 0x55};
const uint8_t kGoldDark[3] = {200, 90, 0};
const uint8_t kGold[3] = {255, 170, 0};
const uint8_t kGoldLight[3] = {255, 230, 130};
const uint8_t kRibbon[3] = {220, 20, 20};
const uint8_t kBottleGreen[3] = {0, 110, 20};

// shine is the slanted line that glints, -9 for none.
void stampRows(const uint32_t* rows, int height, int width, int top, int left, const uint8_t* one, const uint8_t* two,
               const uint8_t* three, int shine) {
  const uint8_t* colors[] = {one, two, three};
  for (int y = 0; y < height; ++y) {
    for (int x = 0; x < width; ++x) {
      const int k = (rows[y] >> (2 * (width - 1 - x))) & 3;
      if (k > 0) cover(top + y, left + x, size(x + y - shine) < 2 ? kWhite : colors[k - 1], 256);
    }
  }
}
template <int kHeight>
void stamp(const uint32_t (&rows)[kHeight], int width, int top, int left, const uint8_t* one, const uint8_t* two,
           const uint8_t* three, int shine) {
  stampRows(rows, kHeight, width, top, left, one, two, three, shine);
}

void drawCell(uint8_t id, int row, int col) {
  const uint8_t* mine = a + offset(row, col);
  const uint8_t* next = b + offset(row, col);
  const int d = far(row, col);
  switch (id) {
    case Pulse: {
      const int x = ((ease(part(t, 51, 922)) * 400) >> 10) - 16 - d;
      const int k = t < 942 ? high(0, 256 - size(x) * 11) : 0;
      add(row, col, x > 0 ? next : mine, 256 - ((k * 154) >> 8));
      add(row, col, hot(), (k * (kOne - part(t, 563, 942))) >> 10);
      break;
    }
    case Spotlight: {
      const int dark = (part(t, 0, 205) * (kOne - ease(part(t, 676, kOne)))) >> 10;
      if (d == 0) {
        add(row, col, dark > 102 ? hot() : next, 256);
        break;
      }
      const int beat = (256 - wave(part(t, 205, 676) * 2 + 256)) >> 1;
      add(row, col, t < 614 ? mine : next, 256 - ((dark * 241) >> 10));
      add(row, col, hot(), (((dark * beat) >> 10) * high(0, 154 - d * 3)) >> 8);
      break;
    }
    case Supernova: {
      const int blast = part(t, 461, 942);
      if (blast == 0) break;
      const int left = kOne - blast;
      const int edge = ((kOne - ((left * left) >> 10)) * 416 >> 10) - 16;
      if (d < edge) add(row, col, next, (edge - d) * 16 / 7);
      const int ring = high(0, 294 - size(d - edge) * 256 / 27);
      if (d < 96) {
        uint8_t color[3];
        glow(hot(), color);
        add(row, col, color, ring);
      } else {
        addHue(row, col, 143 - d, ring);
      }
      break;
    }
    case Ripple: {
      const int x = part(t, 20, 635) * 27 / 64 - 16 - d;
      const int y = part(t, 348, kOne) * 27 / 64 - 16 - d;
      uint8_t color[3];
      uint8_t flash[3];
      hue((d * 171) >> 6, color);
      glow(hot(), flash);
      if (y > 0) {
        putMix(row, col, flash, next, low(kOne, y * 21), 256);
      } else if (x > 0 && lit(mine)) {
        putMix(row, col, flash, color, low(kOne, x * 32), 256);
      } else {
        add(row, col, mine, 256);
      }
      add(row, col, color, 256 - size(x - 10) * 8);
      if (t < 993) add(row, col, color, 256 - size(y - 6) * 11);
      break;
    }
    case Fireworks: {
      const int start = 635 + 12 * col;
      const int q = part(t, start, start + 164);
      if (q > 0) {
        add(row, col, next, q >> 2);
      } else if (row == 7 && memcmp(mine, a + offset(7, homeCol), 3) == 0) {
        // The weeks that met the goal, as this one just did.
        add(row, col, mine, 128 + (wave(t * 6 + col * 163) >> 1));
      } else {
        add(row, col, mine, 256 - ((part(t, 0, 102) * 246) >> 10));
      }
      break;
    }
    case Redline: {
      const int steps = 2 + col * 5 / 18;
      const int up = 7 - row;
      if (up >= steps) {
        add(row, col, mine, 256 - (part(t, 0, 82) >> 2));
      } else {
        const int rev = t < 246   ? (ease(part(t, 41, 246)) * 614) >> 10
                        : t < 328 ? 614 - (part(t, 246, 328) >> 2)
                        : t < 573 ? 358 + ((ease(part(t, 328, 573)) * 666) >> 10)
                                  : kOne - ((t >> 4) & 1) * 72;
        const bool on = col * kOne < rev * 21;
        add(row, col, col > 15 ? kRedZone : hot(), on ? 256 : up == steps - 1 ? 77 : 13);
      }
      if (t > 799) leave(row, col, part(t, 799, kOne), (20 - col) * 25);
      break;
    }
    case OnFire: {
      // Heights in 256ths of a light.
      const int lick = (wave(t * 5 + col * 277) * 333 + wave(t * 8 + col * 130) * 230) >> 8;
      const int top = part(t, 0, 430) * 23 / 8 + lick - 384;
      const int cool = part(t, 614, kOne) * 3 + lick - 640;
      const int k = (7 - row) * 256;
      if (k < cool) {
        if (k > cool - 358) {
          add(row, col, kFlame[1], 256);
        } else {
          add(row, col, next, 256);
        }
      } else if (k > top) {
        add(row, col, mine, 256);
      } else if (t < 563 && lit(mine)) {
        add(row, col, kFlame[4], 220);
      } else {
        const int heat = (top - k) / 7 + wave(t * 10 + col * 342 + row * 163) / 6;
        add(row, col, kFlame[heat < 51 ? 0 : heat < 159 ? 1 : heat < 250 ? 2 : 3], 190);
      }
      break;
    }
    case Liftoff: {
      const int start = 737 + row * 15;
      const int seen = part(t, start, start + 143);
      if (seen > 0) {
        add(row, col, next, seen >> 2);
      } else {
        add(row, col, mine, 256 - (part(t, 0, 123) >> 2));
      }
      break;
    }
    default:
      // The shows below need a dark stage.
      add(row, col, mine, 256 - (part(t, 0, 80) >> 2));
      break;
  }
}

void drawSupernova() {
  const int pull = part(t, 0, 430);
  if (t < 461) {
    // Every day falls into today, on a bend.
    for (int row = 0; row < kDrawRows; ++row) {
      for (int col = 0; col < kDrawCols; ++col) {
        const uint8_t* color = a + offset(row, col);
        if (!lit(color)) continue;
        const int d = low(336, far(row, col));
        const int p = ease(part(pull, 51 + d * 307 / 336, 635 + d * 389 / 336));
        if (p == kOne) continue;
        const int angle = (p * 391) >> 10;
        const int sine = wave(angle);
        const int cosine = wave(angle + 256);
        const int dx = col - homeCol;
        const int dy = row - homeRow;
        uint8_t now[3];
        blend(color, hot(), p, now);
        place(homeRow * kOne + ((dx * sine + dy * cosine) * (kOne - p) >> 8),
              homeCol * kOne + ((dx * cosine - dy * sine) * (kOne - p) >> 8), now, 256);
      }
    }
  }
  const int core = 256 - size(t - 420) * 256 / 133;
  uint8_t center[3];
  glow(hot(), center);
  for (int row = 0; core > 0 && row < kDrawRows; ++row) {
    for (int col = 0; col < kDrawCols; ++col) {
      const int d = far(row, col);
      if (d < 80) add(row, col, d < 32 ? center : hot(), (core * (320 - d * 16 / 5)) >> 8);
    }
  }
}

void drawFireworks() {
  static const uint8_t kShots[6][3] = {{2, 2, 5}, {15, 2, 16}, {8, 3, 28}, {18, 3, 42}, {5, 2, 51}, {11, 2, 61}};
  for (int n = 0; n < 6; ++n) {
    const int col = kShots[n][0];
    const int row = kShots[n][1];
    const int start = kShots[n][2] * 8;
    const uint8_t* color = (n & 1) ? goal : hot();
    const int rise = part(t, start, start + 113);
    if (rise > 0 && rise < kOne) {
      const int left = kOne - rise;
      const int y = 7 - (((7 - row) * (kOne - ((left * left) >> 10)) + 512) >> 10);
      uint8_t head[3];
      glow(color, head);
      cover(y, col, head, 256);
      add(y + 1, col, color, 256);
      add(y + 2, col, color, 77);
    }
    const int age = (t - start - 113) * kOne / 307;
    if (age >= 0 && age <= kOne) burst(row, col, age, color, n * 163);
  }
}

void drawLiftoff() {
  const int go = part(t, 307, 881);
  const int smoke = part(t, 123, 635);
  for (int k = 0; smoke > 0 && smoke < kOne && k < 26; ++k) {
    const int out = (dice(k) * 11 * smoke) >> 18;
    add(7 - ((dice(k + 40) * 5 * smoke) >> 19), 10 + ((k & 1) ? out : -out), k % 3 ? kSmoke : kFlame[2], 256 - smoke / 5);
  }
  if (t >= 819) return;
  for (int k = 0; go > 256 && k < 14; ++k) add(((dice(k) * 4 + t * 5) & 1023) >> 7, (dice(k + 9) * 21) >> 8, kWhite, 115);

  const int row = high(2 - ((34 * ((go * go) >> 10)) >> 10), go > 0 && go < 635 ? 0 : -20);
  const int col = 8 + (t > 123 && t < 430 ? ((t >> 4) & 1) : 0);
  stamp(kRocket, 5, row, col, kRed, kWhite, kWindow, -9);
  for (int y = 0; t > 123 && y < 4; ++y) {
    for (int x = 1; x < 4; ++x) {
      if (dice(y * 5 + x + (t / 26) * 23) > y * 56) cover(row + 5 + y, col + x, kFlame[y == 0 ? 4 : y == 1 ? 3 : 1], 256);
    }
  }
}

// Down from above, with one small hop at the end.
int landing() {
  const int fall = part(t, 40, 300);
  const int hop = part(t, 300, 420);
  return -8 + ((fall * fall) >> 17) - ((hop * (kOne - hop)) >> 17);
}

// A glint that crosses twice.
int glint() { return t < 380 ? -9 : (t - 380) * 90 / kOne % 32; }

// Bits of paper on their way down.
void confetti(int from) {
  for (int k = 0; t > from && k < 26; ++k) {
    const int y = (t - from) * (18 + (k & 7)) / 340 - (dice(k) >> 4);
    if (y >= 0) add(y, (dice(k + 50) * kDrawCols) >> 8, (k & 1) ? goal : hot(), 230);
  }
}

void drawBullseye() {
  const int hit = part(t, 330, 560);
  const int shake = hit > 0 && hit < kOne ? (hit >> 7) & 1 : 0;
  for (int row = 0; row < kDrawRows; ++row) {
    for (int col = 9; col < kDrawCols; ++col) {
      const int dx = (col - 15 - shake) * 32;
      const int dy = (2 * row - 7) * 16;
      const int d = root(dx * dx + dy * dy);
      if (d < 136) cover(row, col, d < 32 ? kGold : (((d - 32) >> 5) & 1) ? kWhite : kRed, 200);
      if (hit > 0) add(row, col, hot(), ((256 - size(d - (hit >> 2)) * 6) * (kOne - hit)) >> 10);
    }
  }
  if (t < 60) return;
  const int tip = -1 + ((part(t, 60, 330) * 16) >> 10) + shake;
  for (int k = 0; k < 9; ++k) cover(3, tip - k, k == 0 ? kSmoke : k < 7 ? kGoldDark : hot(), 256);
  for (int k = 7; k < 10; ++k) {
    cover(2, tip - k, hot(), 256);
    cover(4, tip - k, hot(), 256);
  }
  if (hit > 0) burst(3, 15, part(t, 330, 700), hot(), 40);
}

void drawChampagne() {
  const int wobble = t > 80 && t < 300 ? (t >> 4) & 1 : 0;
  const int pop = t - 300;
  stamp(kBottle, 4, 1, 8 + wobble, kBottleGreen, kGold, kGoldLight, -9);
  if (pop < 0) {
    cover(0, 9 + wobble, kGoldDark, 256);
    cover(0, 10 + wobble, kGoldDark, 256);
    return;
  }
  cover(-(pop / 12), 10 + pop / 20, kGoldDark, 256);
  // Foam: up, over and down again on both sides.
  for (int k = 0; k < 90; ++k) {
    const int age = pop - k * 5;
    if (age < 0 || age > 220) continue;
    const int y = age * age / 2600 - age * (dice(k) + 80) / 6000;
    const int x = 9 + (k & 1) + (dice(k + 60) - 128) * age / 2300;
    add(y, x, k % 3 ? kWhite : kGold, 256 - age / 2);
  }
}

void drawShow(uint8_t id) {
  if (id == Bullseye) drawBullseye();
  if (id == Medal) {
    if (t > 330) burst(3, 3, part(t, 330, 600), hot(), 0);
    if (t > 480) burst(3, 17, part(t, 480, 750), goal, 100);
    stamp(kMedal, 8, landing(), 6, kRibbon, kGold, kGoldDark, glint());
  }
  if (id == Champion) {
    confetti(300);
    stamp(kCup, 12, 8 - ((ease(part(t, 40, 300)) * 8) >> 10), 4, kGoldDark, kGold, kGoldLight, glint());
  }
  if (id == Champagne) drawChampagne();
  if (id == Crown) {
    if (t > 420) burst(4, 10, part(t, 420, 800), hot(), 0);
    stamp(kCrown, 11, 1 + landing(), 5, kGold, kGoldDark, kRed, glint());
    for (int k = 0; k < 3; ++k) {
      if (t > 420 + k * 70) cover(5, 7 + k * 3, k == 1 ? kWhite : kWindow, 256);
    }
  }
  // The days come back from the middle out.
  for (int i = 0; t > 840 && i < kLights; ++i) {
    leave(i / kDrawCols, i % kDrawCols, part(t, 840, kOne), size(i % kDrawCols - 10) * 40);
  }
}

}  // namespace

Level levelOf(uint8_t id) { return static_cast<Level>(kInfo[id < kCount ? id : 0].level); }

uint16_t lengthMs(uint8_t id) { return kInfo[id < kCount ? id : 0].tenths * 100; }

uint8_t surprise(Level level, uint32_t day) {
  int count = 0;
  for (const Info& info : kInfo) count += info.level == level;
  int wanted = static_cast<int>(day % static_cast<uint32_t>(count));
  uint8_t id = 0;
  while (kInfo[id].level != level || wanted-- > 0) ++id;
  return id;
}

void draw(uint8_t id, const uint8_t* dayColor, const uint8_t* goalColor, int row, int col, const uint8_t* from,
          const uint8_t* to, uint32_t elapsedMs, uint8_t* out) {
  const uint32_t duration = lengthMs(id);
  if (id >= kCount || elapsedMs >= duration) {
    memcpy(out, to, kLights * 3);
    return;
  }
  t = static_cast<int>(elapsedMs * kOne / duration);
  for (int k = 0; k < 3; ++k) {
    shades[0][k] = static_cast<uint8_t>((dayColor[k] * 72) >> 8);
    shades[1][k] = static_cast<uint8_t>((dayColor[k] * 164) >> 8);
    shades[2][k] = dayColor[k];
  }
  // A board can have its week's light off, or no weeks at all.
  memcpy(goal, lit(goalColor) ? goalColor : dayColor, 3);
  a = from;
  b = to;
  homeRow = row;
  homeCol = col;
  canvas = out;
  flipped = false;
  memset(out, 0, kLights * 3);

  for (int i = 0; i < kLights; ++i) drawCell(id, i / kDrawCols, i % kDrawCols);
  if (id == Supernova) drawSupernova();
  if (id == Fireworks) drawFireworks();
  if (id == Liftoff) drawLiftoff();
  if (id == Bullseye || (id >= Medal && id <= Champagne) || id == Crown) drawShow(id);
}

}  // namespace CheckinAnimation
