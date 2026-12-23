#include "board_animation.h"

#include <string.h>

// Time and shares run from 0 to 1024, a full turn is 1024, brightness runs from 0 to 256.
namespace BoardAnimation {
namespace {

constexpr int kOne = 1024;
constexpr int kLights = kRows * kCols;
constexpr int kMiddle = 94;  // Row 4, column 10.

const char* const kNames[kCount] = {
    "rearrange",  "plus_one",  "fireworks", "heartbeat", "gravity",        "slot_machine",
    "black_hole", "water_drop", "equalizer", "snake",     "shooting_stars", "aurora",
};

const uint8_t kWhite[3] = {255, 255, 255};
const uint8_t kGreen[3] = {77, 255, 0};
const uint8_t kRed[3] = {255, 45, 0};
const uint8_t kWater[3] = {40, 190, 255};
const uint8_t kStar[3] = {90, 190, 255};
const uint8_t kLeaf[3] = {30, 255, 110};
const uint8_t kViolet[3] = {120, 40, 255};

// "+1", one number per row; the lowest bit is column 3.
const uint16_t kPlusOne[kRows] = {0x0000, 0x0c08, 0x0e08, 0x0c3e, 0x0c08, 0x0c08, 0x1e00, 0x0000};

struct Shot {
  int16_t start;
  uint8_t col;
  uint8_t row;
};
const Shot kShots[3] = {{205, 5, 2}, {369, 15, 3}, {532, 10, 2}};

// The frame being drawn. The board draws one at a time.
uint8_t* canvas;
bool flipped;

int low(int a, int b) { return a < b ? a : b; }
int high(int a, int b) { return a > b ? a : b; }
int size(int value) { return value < 0 ? -value : value; }

// How far t is between a and b.
int part(int t, int a, int b) { return high(0, low(kOne, (t - a) * kOne / (b - a))); }

int ease(int p) { return (((p * p) >> 10) * (3 * kOne - 2 * p)) >> 10; }

// Close to a sine, from -256 to 256.
int wave(int angle) {
  const int half = angle & 511;
  const int value = (half * (512 - half)) >> 8;
  return (angle & 512) ? -value : value;
}

// Always the same "random" number for n, 0 to 255.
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

int offset(int row, int col) { return (row * kCols + (flipped ? kCols - 1 - col : col)) * 3; }

// Adds a light; where two meet, the brighter one shows.
void put(int row, int col, const uint8_t* color, int level) {
  if (row < 0 || row >= kRows || col < 0 || col >= kCols) return;
  uint8_t* light = canvas + offset(row, col);
  for (int k = 0; k < 3; ++k) light[k] = static_cast<uint8_t>(high(light[k], (color[k] * level) >> 8));
}

// The same for a place between lights, in 1024ths.
void place(int row, int col, const uint8_t* color, int level) {
  put((row + 512) >> 10, (col + 512) >> 10, color, level);
}

void putMix(int row, int col, const uint8_t* x, const uint8_t* y, int p, int level) {
  uint8_t color[3];
  for (int k = 0; k < 3; ++k) color[k] = static_cast<uint8_t>(x[k] + (((y[k] - x[k]) * p) >> 10));
  put(row, col, color, level);
}

// The lit lights, column by column.
int listLights(const uint8_t* frame, uint8_t* list) {
  int count = 0;
  for (int col = 0; col < kCols; ++col) {
    for (int row = 0; row < kRows; ++row) {
      const uint8_t* color = frame + offset(row, col);
      if (color[0] + color[1] + color[2] > 24) list[count++] = static_cast<uint8_t>(row * kCols + col);
    }
  }
  return count;
}

// Every light of one picture travels to a light of the next.
void travel(const uint8_t* x, const uint8_t* y, int p) {
  uint8_t starts[kLights];
  uint8_t ends[kLights];
  const int startCount = listLights(x, starts);
  const int endCount = listLights(y, ends);
  const int count = high(startCount, endCount);
  for (int i = 0; i < count; ++i) {
    // With nothing lit on one side, all lights come from or go to the middle.
    const int s = startCount ? starts[i * startCount / count] : kMiddle;
    const int e = endCount ? ends[i * endCount / count] : kMiddle;
    const int startRow = s / kCols;
    const int startCol = s % kCols;
    const int endRow = e / kCols;
    const int endCol = e % kCols;
    const int wait = (dice(i) * 358) >> 8;
    for (int ghost = 1; ghost >= 0; --ghost) {
      const int q = ease(part(p - ghost * 51, wait, wait + 666));
      if (ghost && (q == 0 || q == kOne)) continue;
      const int bend = (wave(q >> 1) * (dice(i + 200) - 128) * 5) >> 6;
      putMix((startRow * kOne + (endRow - startRow) * q + bend + 512) >> 10,
             (startCol * kOne + (endCol - startCol) * q + 512) >> 10,
             x + offset(startRow, startCol), y + offset(endRow, endCol), q, ghost ? 56 : 256);
    }
  }
}

// A picture that turns into the middle.
void spin(const uint8_t* frame, int q, int turn) {
  uint8_t list[kLights];
  const int count = listLights(frame, list);
  for (int i = 0; i < count; ++i) {
    const int row = list[i] / kCols;
    const int col = list[i] % kCols;
    const int x = (col - 10) * 16;
    const int y = (2 * row - 7) * 12;
    const int wait = (root(x * x + y * y) * 7) >> 2;
    const int p = ease(part(q, wait, wait + 666));
    if (p == kOne) continue;
    for (int ghost = 1; ghost >= 0; --ghost) {
      if (ghost && p == 0) continue;
      const int g = high(0, p - ghost * 72);
      const int angle = turn * ((((g * g) >> 10) * 587) >> 10);
      const int sine = wave(angle);
      const int cosine = wave(angle + 256);
      const int dx = ((x * cosine - y * sine) >> 8) * (kOne - g);
      const int dy = ((x * sine + y * cosine) >> 8) * (kOne - g);
      place(3584 + dy / 24, 10240 + (dx >> 4), frame + offset(row, col), ghost ? 64 : 256);
    }
  }
}

// Whether a light is inside a heart of this size, in 256ths of a light.
bool inHeart(int row, int col, int heart) {
  if (heart < 52) return false;
  const int x = (col - 10) * 65536 / heart;
  const int y = (845 - 256 * row) * 256 / heart;
  if (size(x) > 512 || size(y) > 512) return false;
  const int xx = (x * x * 159) >> 16;
  const int yy = (y * y) >> 8;
  const int m = (xx + yy - 159) >> 2;
  return m * m * m <= ((xx * 3) >> 1) * ((yy * y) >> 8) * 4;
}

int beat(int t, int middle) { return high(0, 256 - size(t - middle) * 4); }

void drawGravity(const uint8_t* a, const uint8_t* b, int t) {
  uint8_t list[kLights];
  int count = listLights(a, list);
  for (int i = 0; i < count; ++i) {
    const int row = list[i] / kCols;
    const int col = list[i] % kCols;
    const int start = ((dice(col) * 287) >> 8) + 20 * (7 - row);
    const int p = part(t, start, start + 348);
    if (p < kOne) place(row * kOne + ((9 * p * p) >> 10), col * kOne, a + offset(row, col), 256);
  }
  count = listLights(b, list);
  for (int i = 0; i < count; ++i) {
    const int row = list[i] / kCols;
    const int col = list[i] % kCols;
    const int start = 389 + ((dice(col + 30) * 205) >> 8) + 22 * (7 - row);
    const int p = part(t, start, start + 266);
    if (p == 0) continue;
    const int y = (row + 1) * ((p * p) >> 10) - kOne;
    place(y, col * kOne, b + offset(row, col), 256);
    if (p < kOne) place(y - kOne, col * kOne, b + offset(row, col), 64);
  }
}

void drawPlusOne(const uint8_t* a, const uint8_t* b, int t) {
  uint8_t mark[kFrameBytes];
  memset(mark, 0, sizeof(mark));
  for (int row = 0; row < kRows; ++row) {
    for (int bit = 0; bit < 15; ++bit) {
      if ((kPlusOne[row] >> bit) & 1) memcpy(mark + offset(row, bit + 3), bit < 8 ? kGreen : kWhite, 3);
    }
  }
  if (t < 512) {
    travel(a, mark, part(t, 0, 389));
  } else {
    travel(mark, b, part(t, 635, kOne));
  }
}

void drawBlackHole(const uint8_t* a, const uint8_t* b, int t) {
  if (t < 512) {
    spin(a, t * 2, 1);
  } else {
    spin(b, (kOne - t) * 2, -1);
  }
  const int core = 256 - size(t - 512) * 256 / 164;
  if (core > 0) {
    put(3, 9, kWhite, core);
    put(3, 10, kWhite, core);
    put(4, 10, kWhite, core);
    put(4, 11, kWhite, core);
  }
}

void drawSparks(int t) {
  const uint8_t* const colors[3] = {kGreen, kWhite, kRed};
  for (int shot = 0; shot < 3; ++shot) {
    const int start = kShots[shot].start;
    const int col = kShots[shot].col * kOne;
    const int row = kShots[shot].row;
    const int rise = part(t, start - 184, start);
    if (rise > 0 && rise < kOne) {
      const int left = kOne - rise;
      const int y = 7 * kOne - (7 - row) * (kOne - ((left * left) >> 10));
      place(y, col, kWhite, 256);
      place(y + kOne, col, kRed, 128);
      place(y + 2 * kOne, col, kRed, 46);
    }
    const int age = t - start;
    if (age < 0 || age > 369) continue;
    const int fade = kOne - age * kOne / 369;
    const int radius = (15 * (kOne - ((fade * fade) >> 10))) >> 1;
    const int y = row * kOne + ((36 * age * age) >> 10);
    for (int k = 0; k < 14; ++k) {
      const int dy = (wave(k * 73) * radius) >> 8;
      const int dx = (wave(k * 73 + 256) * radius) >> 8;
      place(y + ((dy * 3) >> 2), col + dx, colors[(shot + (k & 1)) % 3], fade >> 2);
      place(y + ((dy * 7) >> 4), col + ((dx * 5) >> 3), colors[shot], (fade * 90) >> 10);
    }
  }
}

}  // namespace

const char* name(uint8_t id) { return id < kCount ? kNames[id] : ""; }

uint8_t find(const char* wanted) {
  uint8_t id = 0;
  while (id < kCount && strcmp(kNames[id], wanted) != 0) ++id;
  return id;
}

void draw(uint8_t id,
          bool back,
          const uint8_t* from,
          const uint8_t* to,
          uint32_t elapsedMs,
          uint32_t durationMs,
          uint8_t* out) {
  if (elapsedMs >= durationMs || id >= kCount) {
    memcpy(out, to, kFrameBytes);
    return;
  }

  int t = static_cast<int>(static_cast<uint64_t>(elapsedMs) * kOne / durationMs);
  const int ms = static_cast<int>(elapsedMs);
  const uint8_t* a = from;
  const uint8_t* b = to;
  // Some leave the way they came, played backwards; the others come back from the other side.
  const bool rewinds = id == Rearrange || id == PlusOne || id == Heartbeat || id == Gravity || id == BlackHole;
  flipped = back && !rewinds;
  if (back && rewinds) {
    a = to;
    b = from;
    t = kOne - t;
  }
  canvas = out;
  memset(out, 0, kFrameBytes);

  switch (id) {
    case Rearrange:
      travel(a, b, t);
      return;
    case PlusOne:
      drawPlusOne(a, b, t);
      return;
    case Gravity:
      drawGravity(a, b, t);
      return;
    case BlackHole:
      drawBlackHole(a, b, t);
      return;
    default:
      break;
  }

  const int beats = beat(t, 184) + ((beat(t, 276) * 205) >> 8) + beat(t, 461) + ((beat(t, 553) * 205) >> 8);
  const int open = part(t, 614, kOne);
  const int heart =
      (((691 + ((beats * 3) >> 2)) * ease(part(t, 0, 123))) >> 10) + ((((open * open) >> 10) * 6656) >> 10);

  for (int row = 0; row < kRows; ++row) {
    for (int col = 0; col < kCols; ++col) {
      const uint8_t* mine = a + offset(row, col);
      const uint8_t* theirs = b + offset(row, col);
      switch (id) {
        case Fireworks: {
          int seen = kOne;
          for (const Shot& shot : kShots) {
            const int dx = shot.col - col;
            const int dy = shot.row - row;
            seen = low(seen, shot.start + 61 + ((root(dx * dx * 256 + dy * dy * 361) * 5) >> 1));
          }
          if (t > high(seen, 307 + 20 * row)) {
            put(row, col, theirs, part(t, seen, seen + 123) >> 2);
          } else {
            put(row, col, mine, 256 - ((part(t, 0, 123) * 3) >> 4));
          }
          break;
        }
        case Heartbeat:
          if (!inHeart(row, col, heart)) {
            put(row, col, mine, 256 - ((part(t, 0, 143) * 205) >> 10));
          } else if (open == 0) {
            put(row, col, kRed, low(256, 141 + ((beats * 115) >> 8)));
          } else if (inHeart(row, col, heart - 410 - ((open * 384) >> 10))) {
            put(row, col, theirs, 256);
          } else {
            put(row, col, kRed, 230);
          }
          break;
        case SlotMachine: {
          const int turns = 3 + (col >> 2);
          const int left = kOne - part(t, 15 * col, 430 + 29 * col);
          const int y = row - ((turns * 8 * (kOne - ((left * left) >> 10)) + 512) >> 10);
          const int reel = y >> 3;
          const int roll = dice(col * 9 + (y & 7) * 31 - reel * 71);
          if (reel == 0) {
            put(row, col, a + offset(y, col), 256);
          } else if (reel == -turns) {
            put(row, col, b + offset(y & 7, col), 256);
          } else if (roll < 51) {
            put(row, col, kWhite, 154);
          } else if (roll < 82) {
            put(row, col, kGreen, 179);
          } else if (roll < 92) {
            put(row, col, kRed, 179);
          }
          break;
        }
        case WaterDrop: {
          const int dx = col - 10;
          const int dy = row - 4;
          const int gap = ((part(t, 164, 922) * 272) >> 10) - root(dx * dx * 256 + dy * dy * 324);
          if (t < 164 || gap < 0) {
            put(row, col, mine, 256);
            break;
          }
          const int still = high(0, 176 - gap);
          const int ring =
              (((wave(gap * 13 + 256) * (still * still / 121)) >> 8) * (kOne - part(t, 819, kOne))) >> 10;
          put(row, col, theirs, 256 + ((low(0, ring) * 205) >> 8));
          if (ring > 0) put(row, col, kWater, (ring * 218) >> 8);
          break;
        }
        case Equalizer: {
          const int up = ease(part(t, 0, 225));
          const int down = ease(part(t, 717, kOne));
          const int music = (size(wave(((ms * 217) >> 8) + col * 90)) * 141 +
                             size(wave(((ms * 346) >> 8) + col * 277)) * 115) >> 8;
          const int height = (((((256 + 6 * music) * up) >> 10) * (kOne - down)) >> 10) + 128;
          const int level = kRows - row;
          if (level <= height >> 8) {
            put(row, col, level >= 7 ? kRed : level >= 5 ? kWhite : kGreen, level >= 7 ? 205 : 128);
          } else if (t < 512) {
            put(row, col, mine, (kOne - up) >> 2);
          } else {
            put(row, col, theirs, down >> 2);
          }
          break;
        }
        case Snake: {
          const int behind = ((t * 182) >> 10) - (row * kCols + ((row & 1) ? kCols - 1 - col : col));
          if (behind < 0) {
            put(row, col, mine, 256);
          } else if (behind == 0) {
            put(row, col, kWhite, 256);
          } else if (behind < 14) {
            put(row, col, kGreen, 256 - behind * 15);
          } else {
            put(row, col, theirs, 256);
          }
          break;
        }
        case ShootingStars: {
          const int start = (dice((col + row) * 3) * 563) >> 8;
          const int behind = ((part(t, start, start + 410) * 7) >> 1) - 256 - row * 256;
          if (behind < 0) {
            put(row, col, mine, 256);
          } else {
            const int tail = high(0, 256 - behind / 5);
            put(row, col, theirs, 256 - tail);
            putMix(row, col, kStar, kWhite, tail * 4, (tail * tail) >> 8);
          }
          break;
        }
        default: {  // Aurora
          const int glow = wave(t >> 1);
          const int edge = part(((t * 435) >> 8) - 358, col * 49 - 256, col * 49 + 256);
          const int curtain = 614 + ((wave(col * 68 + ((ms * 140) >> 8)) * 3) >> 1) +
                              ((wave(col * 147 - ((ms * 100) >> 8)) * 9) >> 3);
          const int below = row * 256 - curtain;
          const int near = high(0, 256 + (below < 0 ? below >> 1 : -(below / 5)));
          const int shine =
              (((near * near) >> 8) * (141 + ((wave(col * 212 + ((ms * 200) >> 8)) * 115) >> 8))) >> 8;
          putMix(row, col, mine, theirs, edge, 256 - ((glow * 3) >> 2));
          putMix(row, col, kLeaf, kViolet, high(0, low(kOne, below * 4 / 5 + 154)), (((shine * glow) >> 8) * 205) >> 8);
          break;
        }
      }
    }
  }

  if (id == Fireworks) drawSparks(t);
}

}  // namespace BoardAnimation
