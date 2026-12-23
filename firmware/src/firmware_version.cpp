#include "firmware_version.h"

#include <string.h>

namespace FirmwareVersion {
namespace {

struct Parsed {
  unsigned long major = 0;
  unsigned long minor = 0;
  unsigned long patch = 0;
  char label[24] = {0};
  bool hasLabel = false;
  unsigned long labelNumber = 0;
};

bool isDigit(char c) {
  return c >= '0' && c <= '9';
}

bool isAlnum(char c) {
  return isDigit(c) || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
}

bool readNumber(const char*& cursor, unsigned long& out) {
  if (!isDigit(*cursor)) {
    return false;
  }
  unsigned long value = 0;
  int digits = 0;
  while (isDigit(*cursor)) {
    if (++digits > 9) {
      return false;
    }
    value = value * 10 + static_cast<unsigned long>(*cursor - '0');
    ++cursor;
  }
  out = value;
  return true;
}

// ^([0-9]+)\.([0-9]+)\.([0-9]+)(?:-([0-9A-Za-z]+)(?:\.([0-9]+))?)?$
bool parse(const char* text, Parsed& out) {
  if (!text) {
    return false;
  }
  // The server trims surrounding whitespace before matching.
  while (*text == ' ' || *text == '\t' || *text == '\n' || *text == '\r') {
    ++text;
  }
  const char* cursor = text;
  if (!readNumber(cursor, out.major) || *cursor++ != '.' ||
      !readNumber(cursor, out.minor) || *cursor++ != '.' ||
      !readNumber(cursor, out.patch)) {
    return false;
  }
  if (*cursor == '-') {
    ++cursor;
    size_t length = 0;
    while (isAlnum(*cursor)) {
      if (length + 1 >= sizeof(out.label)) {
        return false;
      }
      out.label[length++] = *cursor++;
    }
    if (length == 0) {
      return false;
    }
    out.label[length] = '\0';
    out.hasLabel = true;
    if (*cursor == '.') {
      ++cursor;
      if (!readNumber(cursor, out.labelNumber)) {
        return false;
      }
    }
  }
  while (*cursor == ' ' || *cursor == '\t' || *cursor == '\n' || *cursor == '\r') {
    ++cursor;
  }
  return *cursor == '\0';
}

int compareNumbers(unsigned long left, unsigned long right) {
  return left == right ? 0 : (left > right ? 1 : -1);
}

} // namespace

bool compare(const char* left, const char* right, int& outComparison) {
  Parsed a;
  Parsed b;
  if (!parse(left, a) || !parse(right, b)) {
    return false;
  }
  int result = compareNumbers(a.major, b.major);
  if (result == 0) {
    result = compareNumbers(a.minor, b.minor);
  }
  if (result == 0) {
    result = compareNumbers(a.patch, b.patch);
  }
  if (result == 0) {
    if (!a.hasLabel && !b.hasLabel) {
      result = 0;
    } else if (!a.hasLabel) {
      result = 1;
    } else if (!b.hasLabel) {
      result = -1;
    } else {
      const int labelOrder = strcmp(a.label, b.label);
      result = labelOrder == 0 ? compareNumbers(a.labelNumber, b.labelNumber) : (labelOrder > 0 ? 1 : -1);
    }
  }
  outComparison = result;
  return true;
}

bool isBelowFloor(const char* version, const char* floor) {
  if (!floor || floor[0] == '\0') {
    return false;
  }
  int comparison = 0;
  if (!compare(version, floor, comparison)) {
    return true;
  }
  return comparison < 0;
}

bool isOwnBuild(const char* version) {
  Parsed parsed;
  return parse(version, parsed) && parsed.hasLabel && strcmp(parsed.label, "mine") == 0;
}

} // namespace FirmwareVersion
