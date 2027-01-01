#include "nudge.h"

#include <string.h>

#include "board_draw.h"

namespace Nudge {
namespace {
int number(const char* text, int digits) {
  int value = 0;
  for (int i = 0; i < digits; ++i) {
    if (text[i] < '0' || text[i] > '9') return -1;
    value = value * 10 + text[i] - '0';
  }
  return value;
}
}  // namespace

int64_t parseUtc(const char* text) {
  if (strlen(text) != 20 || text[4] != '-' || text[7] != '-' || text[10] != 'T' || text[13] != ':' || text[16] != ':' ||
      text[19] != 'Z') {
    return -1;
  }
  const int year = number(text, 4);
  const int month = number(text + 5, 2);
  const int day = number(text + 8, 2);
  const int hour = number(text + 11, 2);
  const int minute = number(text + 14, 2);
  const int second = number(text + 17, 2);
  if (year < 2020 || year > 2099 || month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 ||
      minute < 0 || minute > 59 || second < 0 || second > 59) {
    return -1;
  }
  // Days since 1970, with the year starting in March.
  const int y = month > 2 ? year : year - 1;
  const int m = month > 2 ? month - 3 : month + 9;
  const int64_t days = 365LL * y + y / 4 - y / 100 + y / 400 + (153 * m + 2) / 5 + day - 1 - 719468;
  return days * 86400 + hour * 3600 + minute * 60 + second;
}

bool parseColor(const char* text, uint8_t* out) {
  if (strlen(text) != 6) return false;
  for (int i = 0; i < 6; ++i) {
    const char c = text[i];
    const int value = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
    if (value < 0) return false;
    out[i / 2] = i % 2 ? (out[i / 2] << 4) | value : value;
  }
  return true;
}

bool validId(const char* text) {
  const size_t length = strlen(text);
  if (length == 0 || length > 36) return false;
  for (size_t i = 0; i < length; ++i) {
    const char c = text[i];
    if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_')) return false;
  }
  return true;
}

bool isOver(const State& state, int32_t today, bool todayDone, int64_t nowUtc) {
  if (state.phase == Off) return false;
  if (state.day != today) return true;
  return state.phase == Blinks && (todayDone || nowUtc >= parseUtc(state.until));
}

bool changes(const State& now, const State& wanted) {
  if (wanted.phase == Off || now.phase == Off) return wanted.phase != now.phase;
  if (!wanted.id[0] || strcmp(wanted.id, now.id) != 0) return true;
  return now.phase == Blinks && (wanted.count != now.count || wanted.beatMs != now.beatMs ||
                                 memcmp(wanted.colors, now.colors, sizeof(now.colors)) != 0 ||
                                 strcmp(wanted.until, now.until) != 0);
}

void draw(const State& state, uint32_t ms, uint8_t brightness, uint8_t* out) {
  memset(out, 0, 3);
  if (state.count == 0 || state.beatMs < kMinBeatMs) return;
  const int at = ms % state.beatMs;
  const int up = state.beatMs * 2 / 5;
  const int half = BoardDraw::kOne / 2;
  // Half a wave up, half a wave down. Squared, as the eye sees dim light brighter than it is.
  const int angle = at < up ? at * half / up : half + (at - up) * half / (state.beatMs - up);
  const int level = (256 - BoardDraw::wave(angle + BoardDraw::kOne / 4)) / 2;
  const uint8_t* color = state.colors[ms / state.beatMs % state.count];
  const int most = BoardDraw::high(color[0], BoardDraw::high(color[1], color[2]));
  if (most == 0) return;
  // A dark color is drawn lighter: at the lowest brightness nobody would see it blink.
  const int to = BoardDraw::high(most, kDarkest);
  // Every step of the pulse is worked out from the full color, so it can't waver between two colors.
  const uint8_t dimmed[3] = {static_cast<uint8_t>(to * level * level >> 16), 0, 0};
  uint8_t led[3];
  BoardDraw::led(dimmed, brightness, led);
  int step = led[0];
  if (step == 1 && brightness > 1) {
    for (int i = 0; i < 3; ++i) if (BoardDraw::low(color[i], most - color[i]) * 3 > most) step = 2;
  }
  const int scale = brightness + 1;
  for (int i = 0; i < 3; ++i) out[i] = ((color[i] * step + most / 2) / most * 256 + scale - 1) / scale;
}

void Pulse::set(const State& state, uint32_t nowMs) {
  uint32_t start = nowMs;
  if (look_.beatMs && (on_ || nowMs - offAtMs_ < look_.beatMs)) {
    const int32_t ran = static_cast<int32_t>(nowMs - sinceMs_);
    start = ran < 0 ? sinceMs_ : sinceMs_ + (ran / look_.beatMs + 1) * look_.beatMs;
  }
  if (state.phase != Blinks) {
    if (on_) {
      offAtMs_ = nowMs;
      pressed_ = state.phase == Stopped;
    }
    on_ = false;
    waits_ = false;
  } else if (on_) {
    next_ = state;
    nextAtMs_ = start;
    waits_ = true;
  } else {
    look_ = state;
    sinceMs_ = start;
    drawnAtMs_ = nowMs;
    shownMs_ = 0;
    on_ = true;
  }
}

void Pulse::draw(uint32_t nowMs, uint8_t brightness, uint8_t* out, bool shows) {
  memset(out, 0, 3);
  if (!on_) return;
  if (waits_ && static_cast<int32_t>(nowMs - nextAtMs_) >= 0) {
    look_ = next_;
    sinceMs_ = nextAtMs_;
    waits_ = false;
  }
  const uint32_t gap = nowMs - drawnAtMs_;
  drawnAtMs_ = nowMs;
  if (static_cast<int32_t>(nowMs - sinceMs_) < 0) return;
  if (shows && gap < 250 && shownMs_ < kSeenMs) shownMs_ += gap;
  Nudge::draw(look_, nowMs - sinceMs_, brightness, out);
}

}  // namespace Nudge
