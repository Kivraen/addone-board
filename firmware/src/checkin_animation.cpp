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
    {Goal, 52}, {Goal, 50}, {Extra, 36}, {Extra, 40}, {Extra, 46}, {Extra, 46}, {AnyDay, 30},
    {Goal, 46}, {Goal, 54}, {Extra, 44}, {Extra, 52}, {AnyDay, 46},
};
// Not for "automatic": what is no longer drawn, and the counter, which has its own days.
constexpr uint32_t kNotAutomatic = 1UL << EarlierRipple | 1UL << EarlierRedline | 1UL << EarlierOnFire | 1UL << DayCounter;

const uint8_t kFlame[5][3] = {{190, 0, 0}, {255, 50, 0}, {255, 120, 0}, {255, 180, 20}, {255, 230, 120}};
const uint8_t kWindow[3] = {0, 150, 255};
const uint8_t kSmoke[3] = {150, 150, 170};
const uint8_t kBlue[3] = {0, 110, 255};
const uint8_t kYellow[3] = {255, 190, 0};
const uint8_t kSteel[3] = {120, 140, 170};
const uint8_t kSkin[3] = {255, 150, 90};
const uint8_t kParty[5][3] = {{255, 30, 130}, {0, 220, 255}, {255, 190, 0}, {130, 40, 255}, {40, 255, 60}};
const uint8_t kBall[2][3] = {{170, 190, 230}, {60, 75, 120}};
const uint8_t kStreaks[2][3] = {{50, 130, 255}, {170, 90, 255}};

// One animation being drawn.
const uint8_t* a;
const uint8_t* b;
// The board's own colors: a lit day, dark, in the middle and as it is, and the light of a week's goal.
uint8_t shades[3][3];
uint8_t goal[3];
int t;
int homeRow;
int homeCol;
// The days done so far, today among them, and how far a scene has come up over the days, to 1024.
int count;
int come;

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
  if (level > 0) put(row, col, color, low(256, (level * come) >> 10));
}

void addHue(int row, int col, int h, int level) {
  uint8_t color[3];
  hue(h, color);
  add(row, col, color, level);
}

// Covers what is there.
void cover(int row, int col, const uint8_t* color, int level) {
  if (row < 0 || row >= kDrawRows || col < 0 || col >= kDrawCols) return;
  if (come == kOne) memset(canvas + offset(row, col), 0, 3);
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

// One wave dims the days. How they come back: together, right behind it from today on, or one by one like stars.
void drawRipple(int row, int col, int d) {
  static const uint8_t kDark[3] = {0, 0, 0};
  const uint8_t* mine = a + offset(row, col);
  const uint8_t* next = b + offset(row, col);
  const int way = dice(count) % 3;
  const int x = part(t, 20, 520) * 27 / 64 - 16 - d;
  uint8_t color[3];
  hue((d * 171) >> 6, color);
  if (x > 0 && lit(mine)) {
    const int start = way == 0 ? 640 : way == 1 ? 130 + d * 25 / 17 : 480 + dice(row * kDrawCols + col);
    uint8_t flash[3];
    uint8_t dim[3];
    glow(hot(), flash);
    blend(kDark, color, 700, dim);
    blend(flash, dim, low(kOne, x * 26), dim);
    putMix(row, col, dim, next, ease(part(t, start, start + 260)), 256);
  } else {
    add(row, col, t < 560 ? mine : next, 256);
  }
  if (t < 560) {
    blend(color, hot(), 500, color);
    add(row, col, color, 256 - size(x - 10) * 8);
  }
}

// Every day waits in the dark until a spark from today reaches it, and flares up in the week's color.
void drawFuse(int row, int col) {
  const int since = t - 250 - size(col - homeCol) * 22 - dice(row * kDrawCols + col) * 5 / 8;
  if (since < 0) {
    add(row, col, a + offset(row, col), 256 - ((part(t, 0, 110) * 215) >> 10));
    return;
  }
  const uint8_t* next = b + offset(row, col);
  const int calm = low(256, since * 3);
  add(row, col, next, calm);
  if (lit(next)) add(row, col, goal, 256 - calm);
}

// The days, and behind the stars the days again.
void drawArrival(int row, int col) {
  const int q = part(t, 700, kOne);
  if (q == 0) {
    add(row, col, a + offset(row, col), 256 - (part(t, 0, 200) >> 2));
    return;
  }
  static const uint8_t kFar[3] = {60, 120, 255};
  const int dx = col - 10;
  const int dy = row * 2 - 7;
  const int d = root(dx * dx * 256 + dy * dy * 64);
  const int edge = (q * 260) >> 10;
  add(row, col, b + offset(row, col), (edge - d) * 5);
  uint8_t color[3];
  blend(kWhite, kFar, low(kOne, d * 5), color);
  add(row, col, color, 256 - size(d - edge) * 7);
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
    case Ripple:
      drawRipple(row, col, d);
      break;
    case Fuse:
      drawFuse(row, col);
      break;
    case LightSpeed:
      drawArrival(row, col);
      break;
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

// A light between places, in 1024ths.
void spot(int y, int x, const uint8_t* color, int level) {
  const int down = y & 1023;
  const int right = x & 1023;
  for (int k = 0; k < 4; ++k) {
    add((y >> 10) + (k >> 1), (x >> 10) + (k & 1), color,
        (level * ((((k & 2) ? down : kOne - down) * ((k & 1) ? right : kOne - right)) >> 10)) >> 10);
  }
}

// From today to a light, in an arc.
void thrown(int age, int row, int col, int height, const uint8_t* color, int level) {
  spot(homeRow * kOne + (row - homeRow) * age - ((height * age * (kOne - age)) >> 8), homeCol * kOne + (col - homeCol) * age, color, level);
}

void drawFuseSparks() {
  // Today burns brighter and brighter, then throws its sparks over the whole board.
  if (t < 620) {
    uint8_t color[3];
    glow(hot(), color);
    cover(homeRow, homeCol, color, 256);
    const int out = part(t, 40, 150);
    for (int k = 0; k < 4; ++k) {
      spot(homeRow * kOne + ((wave(k * 256) * out) >> 8), homeCol * kOne + ((wave(k * 256 + 256) * out) >> 8), kYellow,
           t < 150 ? 170 : 60 + dice((t >> 3) + k * 40));
    }
  }
  for (int k = 0; k < 44; ++k) {
    const int col = (k * 8 + 5) % kDrawCols;
    const int start = 130 + k * 9;
    const int age = part(t, start, start + 90 + size(col - homeCol) * 9);
    if (age == 0 || age == kOne) continue;
    for (int tail = 0; tail < 3; ++tail) {
      thrown(high(0, age - tail * 45), dice(k + 60) & 7, col, 1 + k % 3, tail ? goal : k % 3 ? kYellow : kWhite, 256 >> tail);
    }
  }
  // Three of them are rockets.
  for (int k = 0; k < 3; ++k) {
    const int start = 210 + k * 120;
    const int row = 3 - (k & 1);
    const int col = 4 + k * 6;
    const int age = part(t, start, start + 150);
    for (int tail = 0; age > 0 && age < kOne && tail < 4; ++tail) {
      thrown(high(0, age - tail * 50), row, col, 1, tail ? hot() : kWhite, 256 >> tail);
    }
    if (age == kOne) burst(row, col, part(t, start + 150, start + 410), goal, k * 90);
  }
}

// The mirror ball comes down and its lights walk over the board.
void drawDisco() {
  const int y = -6 * kOne + 6 * ease(part(t, 30, 190)) - 7 * part(t, 800, 900);
  const int on = low(part(t, 170, 260), kOne - part(t, 780, 850));
  for (int k = 0; k < 15; ++k) {
    const int angle = k * 151 + (k % 3 == 1 ? -t * 2 : t * 2);
    const int near = (wave(angle + 256) + 256) >> 1;
    if (near < 40) continue;
    const int level = (low(256, near * 2) * on) >> 10;
    const int row = kOne + (k % 5) * 1536 + wave(t * 3 + k * 200);
    const int x = 10 * kOne + wave(angle) * 46;
    spot(row, x, kParty[k % 5], level);
    spot(row + 700, x + 500, kParty[k % 5], (level * 180) >> 8);
    spot(row, x + kOne, kParty[k % 5], (level * 180) >> 8);
  }
  const int top = (y + 512) >> 10;
  for (int row = 0; row < top; ++row) cover(row, 10, kSteel, 140);
  for (int k = 0; k < 25; ++k) {
    const int row = k / 5;
    const int col = k % 5;
    if (row % 4 == 0 && col % 4 == 0) continue;
    const int glint = dice(row * 7 + (col + t / 22) % 5 + t / 44 * 3);
    cover(top + row, 8 + col, glint > 200 ? kWhite : kBall[glint > 110 ? 0 : 1], 256);
  }
}

// The stars stretch into lines.
void drawStars() {
  if (t > 720) return;
  const int speed = part(t, 80, 700);
  const int fast = (speed * speed) >> 10;
  for (int k = 0; k < 30; ++k) {
    const int angle = (k * 377) & 1023;
    const int way = (dice(k) * 4 + t + ((fast * speed) >> 10) * 5) & 1023;
    const int front = 1200 + ((way * way) >> 10) * 11;
    const int length = 1 + ((fast * (2 + (way >> 7))) >> 10);
    for (int j = 0; j < length; ++j) {
      const int at = front - j * 850;
      if (at < 1100) continue;
      add((4096 + ((wave(angle) * at) >> 8)) >> 10, (10 * kOne + 512 + ((wave(angle + 256) * at) >> 8)) >> 10,
          j == 0 ? kWhite : kStreaks[k % 3 ? 0 : 1], ((low(256, 90 + (way >> 1)) - j * 22) * part(t, 60, 180)) >> 10);
    }
  }
}

// More on the bar than last time.
void drawLifter() {
  come = part(t, 40, 130);
  const int drop = part(t, 760, 830);
  // The row of the bar: on the floor, on the chest, overhead, and down again with one small hop.
  const int y = drop > 0 ? 2 + ((3 * drop * drop) >> 20) - (t > 830 && t < 870 ? 1 : 0)
                         : 5 - ((ease(part(t, 300, 400)) + 512) >> 10) - ((ease(part(t, 470, 580)) * 2 + 512) >> 10);
  const bool stands = y < 4 || drop > 0;
  const int head = stands ? (y == 3 && drop == 0 ? 2 : 3) : y - 2;
  cover(head, 10, kSkin, 256);
  for (int row = head + 1; row < 6; ++row) cover(row, 10, hot(), 256);
  for (int col = 9; col < 12; ++col) cover(6, col, kBlue, 256);
  cover(7, stands ? 9 : 8, kBlue, 256);
  cover(7, stands ? 11 : 12, kBlue, 256);
  for (int side = -1; side < 2; side += 2) {
    if (y < 3) {
      cover(3, 10 + 2 * side, kSkin, 230);
      cover(4, 10 + side, kSkin, 230);
    } else {
      for (int row = head + 1; row < high(head + 2, low(y, 5)); ++row) cover(row, 10 + side, kSkin, 230);
    }
  }
  for (int col = 1; col < 20; ++col) cover(y, col, size(col - 10) == 1 ? kSkin : kSteel, 256);
  // The plates slide on, the heaviest first.
  const int load = part(t, 60, 260);
  const uint8_t* const plates[4] = {kRed, kBlue, kYellow, goal};
  for (int k = 0; k < 4; ++k) {
    const int slide = ease(part(load, k * 220, k * 220 + 300));
    if (slide == 0) continue;
    const int at = 5 - k - (((kOne - slide) * 7) >> 10);
    const int half = k < 2 ? 2 : 1;
    for (int row = y - half; row <= y + half; ++row) {
      cover(row, at, plates[k], 256);
      cover(row, 20 - at, plates[k], 256);
    }
  }
  if (y < 3 && t > 590) burst(1, 4, part(t, 590, 760), goal, 0);
  if (y < 3 && t > 620) burst(1, 16, part(t, 620, 790), hot(), 80);
  come = kOne;
  // The lifter and the bar go together.
  for (int i = 0; t > 850 && i < kLights; ++i) leave(i / kDrawCols, i % kDrawCols, part(t, 850, kOne), 0);
}

// The number of all the days spins and stops; at a full hundred it goes up in fireworks.
void drawDayCounter() {
  int list[kMaxDigits];
  int wide = 0;
  int left = 0;
  const int length = digits(count, list, wide, left);
  const int stop = length < 4 ? 100 : 60;
  const int pop = length < 4 ? 50 : 30;
  const int last = 300 + (length - 1) * stop;
  const bool isRound = count > 0 && count % 100 == 0;
  const int all = part(t, last, last + 90);
  const int shine = (t - last - 60) * 3 / 20 - 4;
  for (int k = 0; k < length; ++k) {
    const int over = 690 + k * pop;
    const int p = part(t, 40, 300 + k * stop);
    const int roll = (9 + k * 6) * 9 * (((kOne - p) * (kOne - p)) >> 10);
    const int x = left + k * (wide + 1);
    for (int row = 0; row < kDrawRows; ++row) {
      const int cell = (row * kOne + roll) >> 10;
      if (cell % 9 > 6) continue;
      const int shown = (list[k] - cell / 9 % 10 + 10) % 10;
      for (int col = 0; col < wide; ++col) {
        if (!digitAt(shown, wide, cell % 9, col)) continue;
        uint8_t color[3];
        blend(hot(), goal, all, color);
        blend(color, kWhite, all < kOne ? 0 : high(0, kOne - size(shine - x - col - row) * 400), color);
        cover(row, x + col, color, 120 + ((p * 10) >> 7) - (isRound ? (part(t, over, over + 40) * 25) >> 7 : 0));
      }
    }
  }
  for (int k = 0; isRound && k < length; ++k) {
    const int start = 690 + k * pop;
    if (t > start) burst(3, left + k * (wide + 1) + (wide >> 1), part(t, start, start + 240), (k & 1) ? hot() : goal, k * 40);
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
  if (id >= Disco) come = part(t, 40, 130);
  if (id == Disco) drawDisco();
  if (id == DayCounter) drawDayCounter();
  come = kOne;
  // The days come back from the middle out.
  for (int i = 0; t > 840 && i < kLights; ++i) {
    leave(i / kDrawCols, i % kDrawCols, part(t, 840, kOne), size(i % kDrawCols - 10) * 40);
  }
}

}  // namespace

Level levelOf(uint8_t id) { return static_cast<Level>(kInfo[id < kCount ? id : 0].level); }

uint16_t lengthMs(uint8_t id) { return kInfo[id < kCount ? id : 0].tenths * 100; }

uint8_t standIn(uint8_t id) {
  if (id == EarlierRipple) return Ripple;
  return id == EarlierRedline || id == EarlierOnFire ? static_cast<uint8_t>(kCount) : id;
}

uint8_t surprise(Level level, int32_t day, uint32_t days) {
  if (days > 0 && days % 50 == 0) return DayCounter;
  uint8_t ids[kCount];
  int count = 0;
  for (uint8_t id = 0; id < kCount; ++id) {
    if (kInfo[id].level == level && !(kNotAutomatic >> id & 1)) ids[count++] = id;
  }
  // Each once in a round, in a new order every time, and the last one of a round doesn't start the next.
  uint8_t order[kCount];
  int before = 0;
  for (int round = day / count - 1; round <= day / count; ++round) {
    before = order[count - 1];
    memcpy(order, ids, sizeof(order));
    for (int i = count - 1; i > 0; --i) {
      const int j = (dice(round * 8 + i) * (i + 1)) >> 8;
      const uint8_t held = order[i];
      order[i] = order[j];
      order[j] = held;
    }
  }
  int at = day % count;
  if (order[0] == before && at < 2) at = 1 - at;
  return order[at];
}

void draw(uint8_t id, const uint8_t* dayColor, const uint8_t* goalColor, int row, int col, const uint8_t* from,
          const uint8_t* to, uint32_t elapsedMs, uint32_t days, uint8_t* out) {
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
  // A board can have its week's light off, or so dark that a show in it is lost: gold beside white days, white beside others.
  const bool seen = high(high(goalColor[0], goalColor[1]), goalColor[2]) >= 64;
  const bool whiteDays = low(low(dayColor[0], dayColor[1]), dayColor[2]) >= 128;
  memcpy(goal, seen ? goalColor : whiteDays ? kGold : kWhite, 3);
  a = from;
  b = to;
  homeRow = row;
  homeCol = col;
  count = days < 99999 ? days : 99999;
  come = kOne;
  canvas = out;
  flipped = false;
  memset(out, 0, kLights * 3);

  for (int i = 0; i < kLights; ++i) drawCell(id, i / kDrawCols, i % kDrawCols);
  if (id == Supernova) drawSupernova();
  if (id == Fireworks) drawFireworks();
  if (id == Liftoff) drawLiftoff();
  if (id == Fuse) drawFuseSparks();
  if (id == LightSpeed) drawStars();
  if (id == PersonalBest) drawLifter();
  if (id == Bullseye || (id >= Medal && id <= Champagne) || id == Crown || id == Disco || id == DayCounter) drawShow(id);
}

}  // namespace CheckinAnimation
