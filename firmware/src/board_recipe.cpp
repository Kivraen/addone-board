#include "board_recipe.h"

#include <string.h>

namespace BoardRecipe {

const char kSimpleJson[] =
    "{\"v\":1,\"id\":\"simple\",\"step\":\"day\",\"mark\":\"toggle\","
    "\"layout\":{\"rows\":8,\"block\":8,\"align\":\"anchor\"},\"goal\":null}";
const char kWeeklyGoalJson[] =
    "{\"v\":1,\"id\":\"weekly_goal\",\"step\":\"day\",\"mark\":\"toggle\","
    "\"layout\":{\"rows\":7,\"block\":7,\"align\":\"monday\"},\"goal\":{\"per\":\"week\"}}";
const Recipe kSimple = {1, Id::Simple, 8, 8, false, false};
const Recipe kWeeklyGoal = {1, Id::WeeklyGoal, 7, 7, true, true};

const char* toJson(Id id) {
  return id == Id::WeeklyGoal ? kWeeklyGoalJson : kSimpleJson;
}

const char* idName(Id id) {
  return id == Id::WeeklyGoal ? "weekly_goal" : "simple";
}

namespace {
constexpr size_t kTokenBytes = 16;

struct Cursor {
  const char* at;
  const char* end;
};

void skipWs(Cursor& c) {
  while (c.at < c.end && (*c.at == ' ' || *c.at == '\t' || *c.at == '\n' || *c.at == '\r')) {
    ++c.at;
  }
}

bool take(Cursor& c, char expected) {
  skipWs(c);
  if (c.at >= c.end || *c.at != expected) {
    return false;
  }
  ++c.at;
  return true;
}

bool peekIs(Cursor& c, char expected) {
  skipWs(c);
  return c.at < c.end && *c.at == expected;
}

// Plain printable ASCII only: no escapes (no recipe value needs one).
bool readString(Cursor& c, char* out) {
  if (!take(c, '"')) {
    return false;
  }
  size_t length = 0;
  while (c.at < c.end && *c.at != '"') {
    const char ch = *c.at;
    if (ch < 0x20 || ch > 0x7e || ch == '\\' || length + 1 >= kTokenBytes) {
      return false;
    }
    out[length++] = ch;
    ++c.at;
  }
  if (c.at >= c.end) {
    return false;
  }
  ++c.at;
  out[length] = '\0';
  return true;
}

bool readInt(Cursor& c, int& out) {
  skipWs(c);
  bool negative = false;
  if (c.at < c.end && *c.at == '-') {
    negative = true;
    ++c.at;
  }
  const char* start = c.at;
  int value = 0;
  while (c.at < c.end && *c.at >= '0' && *c.at <= '9') {
    if (c.at - start >= 3) {
      return false;
    }
    value = value * 10 + (*c.at - '0');
    ++c.at;
  }
  const size_t digits = static_cast<size_t>(c.at - start);
  if (digits == 0 || (digits > 1 && *start == '0')) {
    return false;
  }
  if (c.at < c.end && (*c.at == '.' || *c.at == 'e' || *c.at == 'E')) {
    return false;
  }
  out = negative ? -value : value;
  return true;
}

bool readNull(Cursor& c) {
  skipWs(c);
  if (c.end - c.at < 4 || memcmp(c.at, "null", 4) != 0) {
    return false;
  }
  c.at += 4;
  return true;
}

// Reads `"key":` and returns the bit of the key in `names`, or 0.
uint8_t readKey(Cursor& c, const char* const* names, uint8_t count, uint8_t& seen) {
  char key[kTokenBytes];
  if (!readString(c, key) || !take(c, ':')) {
    return 0;
  }
  for (uint8_t index = 0; index < count; ++index) {
    if (strcmp(key, names[index]) == 0) {
      const uint8_t bit = static_cast<uint8_t>(1U << index);
      if (seen & bit) {
        return 0;
      }
      seen |= bit;
      return bit;
    }
  }
  return 0;
}

// After a member: ',' (more follow, returns true with more = true) or '}'.
bool nextMember(Cursor& c, bool& more) {
  if (peekIs(c, ',')) {
    ++c.at;
    more = true;
    return true;
  }
  more = false;
  return take(c, '}');
}

struct Fields {
  int version;
  char id[kTokenBytes];
  char step[kTokenBytes];
  char mark[kTokenBytes];
  int rows;
  int block;
  char align[kTokenBytes];
  bool hasGoal;
  char per[kTokenBytes];
};

bool parseLayout(Cursor& c, Fields& f) {
  static const char* const kNames[] = {"rows", "block", "align"};
  if (!take(c, '{')) {
    return false;
  }
  uint8_t seen = 0;
  bool more = true;
  while (more) {
    const uint8_t bit = readKey(c, kNames, 3, seen);
    bool ok = false;
    if (bit == 1) {
      ok = readInt(c, f.rows);
    } else if (bit == 2) {
      ok = readInt(c, f.block);
    } else if (bit == 4) {
      ok = readString(c, f.align);
    }
    if (!ok || !nextMember(c, more)) {
      return false;
    }
  }
  return seen == 7;
}

bool parseGoal(Cursor& c, Fields& f) {
  if (peekIs(c, 'n')) {
    f.hasGoal = false;
    return readNull(c);
  }
  static const char* const kNames[] = {"per"};
  if (!take(c, '{')) {
    return false;
  }
  uint8_t seen = 0;
  if (readKey(c, kNames, 1, seen) != 1 || !readString(c, f.per) || !take(c, '}')) {
    return false;
  }
  f.hasGoal = true;
  return true;
}

bool parseFields(Cursor& c, Fields& f) {
  static const char* const kNames[] = {"v", "id", "step", "mark", "layout", "goal"};
  if (!take(c, '{')) {
    return false;
  }
  uint8_t seen = 0;
  bool more = true;
  while (more) {
    const uint8_t bit = readKey(c, kNames, 6, seen);
    bool ok = false;
    switch (bit) {
      case 1:
        ok = readInt(c, f.version);
        break;
      case 2:
        ok = readString(c, f.id);
        break;
      case 4:
        ok = readString(c, f.step);
        break;
      case 8:
        ok = readString(c, f.mark);
        break;
      case 16:
        ok = parseLayout(c, f);
        break;
      case 32:
        ok = parseGoal(c, f);
        break;
      default:
        ok = false;
        break;
    }
    if (!ok || !nextMember(c, more)) {
      return false;
    }
  }
  skipWs(c);
  return seen == 63 && c.at == c.end;
}
} // namespace

bool parse(const char* json, size_t length, Recipe& out) {
  if (!json || length == 0 || length > kMaxJsonBytes || memchr(json, '\0', length) != nullptr) {
    return false;
  }
  Fields f;
  memset(&f, 0, sizeof(f));
  Cursor c = {json, json + length};
  if (!parseFields(c, f)) {
    return false;
  }
  if (f.version != 1 || strcmp(f.step, "day") != 0 || strcmp(f.mark, "toggle") != 0) {
    return false;
  }
  if (strcmp(f.id, "simple") == 0 && f.rows == 8 && f.block == 8 && strcmp(f.align, "anchor") == 0 && !f.hasGoal) {
    out = kSimple;
    return true;
  }
  if (strcmp(f.id, "weekly_goal") == 0 && f.rows == 7 && f.block == 7 && strcmp(f.align, "monday") == 0 &&
      f.hasGoal && strcmp(f.per, "week") == 0) {
    out = kWeeklyGoal;
    return true;
  }
  return false;
}

} // namespace BoardRecipe
