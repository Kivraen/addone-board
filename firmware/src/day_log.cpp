#include "day_log.h"

#include <string.h>

namespace DayLog {
namespace {
bool bitAt(const uint8_t* bits, uint16_t index) {
  return (bits[index / 8] & static_cast<uint8_t>(1U << (index % 8))) != 0;
}

void putBit(uint8_t* bits, uint16_t index, bool value) {
  const uint8_t mask = static_cast<uint8_t>(1U << (index % 8));
  if (value) {
    bits[index / 8] |= mask;
  } else {
    bits[index / 8] &= static_cast<uint8_t>(~mask);
  }
}

int hexValue(char c) {
  if (c >= '0' && c <= '9') {
    return c - '0';
  }
  if (c >= 'a' && c <= 'f') {
    return c - 'a' + 10;
  }
  return -1;
}

const char kHex[] = "0123456789abcdef";
} // namespace

int32_t floorDiv(int32_t value, int32_t divisor) {
  int32_t quotient = value / divisor;
  if ((value % divisor != 0) && ((value < 0) != (divisor < 0))) {
    --quotient;
  }
  return quotient;
}

bool isValidCivil(int year, int month, int day) {
  if (year < 2000 || year > 2199 || month < 1 || month > 12 || day < 1) {
    return false;
  }
  static const uint8_t kMonthDays[12] = {31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
  const bool leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
  const int limit = (month == 2 && leap) ? 29 : kMonthDays[month - 1];
  return day <= limit;
}

int32_t fromCivil(int year, int month, int day) {
  // Howard Hinnant's days_from_civil.
  const int32_t y = static_cast<int32_t>(year) - (month <= 2 ? 1 : 0);
  const int32_t era = (y >= 0 ? y : y - 399) / 400;
  const int32_t yoe = y - era * 400;
  const int32_t doy = (153 * (month + (month > 2 ? -3 : 9)) + 2) / 5 + day - 1;
  const int32_t doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  return era * 146097 + doe - 719468;
}

void toCivil(int32_t days, int& year, int& month, int& day) {
  const int32_t z = days + 719468;
  const int32_t era = (z >= 0 ? z : z - 146096) / 146097;
  const int32_t doe = z - era * 146097;
  const int32_t yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
  const int32_t doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
  const int32_t mp = (5 * doy + 2) / 153;
  day = static_cast<int>(doy - (153 * mp + 2) / 5 + 1);
  month = static_cast<int>(mp < 10 ? mp + 3 : mp - 9);
  year = static_cast<int>(yoe + era * 400 + (month <= 2 ? 1 : 0));
}

bool parseDate(const char* text, int32_t& outDay) {
  if (!text) {
    return false;
  }
  for (uint8_t index = 0; index < 10; ++index) {
    const char c = text[index];
    if (index == 4 || index == 7) {
      if (c != '-') {
        return false;
      }
    } else if (c < '0' || c > '9') {
      return false;
    }
  }
  if (text[10] != '\0') {
    return false;
  }
  const int year = (text[0] - '0') * 1000 + (text[1] - '0') * 100 + (text[2] - '0') * 10 + (text[3] - '0');
  const int month = (text[5] - '0') * 10 + (text[6] - '0');
  const int day = (text[8] - '0') * 10 + (text[9] - '0');
  if (!isValidCivil(year, month, day)) {
    return false;
  }
  outDay = fromCivil(year, month, day);
  return true;
}

void formatDate(int32_t dayNumber, char* out) {
  int year = 0;
  int month = 0;
  int day = 0;
  toCivil(dayNumber, year, month, day);
  if (year < 0) {
    year = 0;
  }
  out[0] = static_cast<char>('0' + (year / 1000) % 10);
  out[1] = static_cast<char>('0' + (year / 100) % 10);
  out[2] = static_cast<char>('0' + (year / 10) % 10);
  out[3] = static_cast<char>('0' + year % 10);
  out[4] = '-';
  out[5] = static_cast<char>('0' + month / 10);
  out[6] = static_cast<char>('0' + month % 10);
  out[7] = '-';
  out[8] = static_cast<char>('0' + day / 10);
  out[9] = static_cast<char>('0' + day % 10);
  out[10] = '\0';
}

uint8_t weekdayMonday0(int32_t day) {
  // 1970-01-01 was a Thursday (3 counting Monday as 0).
  int32_t value = (day + 3) % 7;
  if (value < 0) {
    value += 7;
  }
  return static_cast<uint8_t>(value);
}

int32_t mondayOf(int32_t day) {
  return day - weekdayMonday0(day);
}

void clear(Log& log, int32_t end) {
  memset(log.bits, 0, sizeof(log.bits));
  log.end = end;
}

void advance(Log& log, int32_t today) {
  if (log.end == kNoDate) {
    clear(log, today);
    return;
  }
  if (today <= log.end) {
    return;
  }
  const int32_t delta = today - log.end;
  if (delta >= static_cast<int32_t>(kDays)) {
    clear(log, today);
    return;
  }
  for (int32_t index = kDays - 1; index >= 0; --index) {
    const int32_t source = index - delta;
    putBit(log.bits, static_cast<uint16_t>(index), source >= 0 && bitAt(log.bits, static_cast<uint16_t>(source)));
  }
  log.end = today;
}

void rewind(Log& log, int32_t today) {
  if (log.end == kNoDate || today >= log.end) {
    return;
  }
  const int32_t delta = log.end - today;
  if (delta >= static_cast<int32_t>(kDays)) {
    clear(log, today);
    return;
  }
  for (int32_t index = 0; index < static_cast<int32_t>(kDays); ++index) {
    const int32_t source = index + delta;
    putBit(log.bits, static_cast<uint16_t>(index),
           source < static_cast<int32_t>(kDays) && bitAt(log.bits, static_cast<uint16_t>(source)));
  }
  log.end = today;
}

bool isEmpty(const Log& log) {
  for (uint8_t byte : log.bits) {
    if (byte != 0) {
      return false;
    }
  }
  return true;
}

bool contains(const Log& log, int32_t day) {
  if (log.end == kNoDate || day > log.end) {
    return false;
  }
  return log.end - day < static_cast<int32_t>(kDays);
}

bool get(const Log& log, int32_t day) {
  return contains(log, day) && bitAt(log.bits, static_cast<uint16_t>(log.end - day));
}

bool set(Log& log, int32_t day, bool done) {
  if (!contains(log, day)) {
    return false;
  }
  putBit(log.bits, static_cast<uint16_t>(log.end - day), done);
  return true;
}

bool encodeWindow(const Log& log, int32_t end, uint16_t n, char* outHex, size_t outSize) {
  const uint16_t byteCount = static_cast<uint16_t>((n + 7) / 8);
  if (!outHex || n == 0 || n > kDays || outSize < static_cast<size_t>(byteCount) * 2 + 1) {
    return false;
  }
  for (uint16_t byteIndex = 0; byteIndex < byteCount; ++byteIndex) {
    uint8_t value = 0;
    for (uint8_t bit = 0; bit < 8; ++bit) {
      const uint16_t index = static_cast<uint16_t>(byteIndex * 8 + bit);
      if (index < n && get(log, end - index)) {
        value |= static_cast<uint8_t>(1U << bit);
      }
    }
    outHex[byteIndex * 2] = kHex[value >> 4];
    outHex[byteIndex * 2 + 1] = kHex[value & 0x0f];
  }
  outHex[byteCount * 2] = '\0';
  return true;
}

bool decodeWindow(const char* hex, int32_t end, uint16_t n, Log& out) {
  if (!hex || n == 0 || n > kDays || end == kNoDate) {
    return false;
  }
  const uint16_t byteCount = static_cast<uint16_t>((n + 7) / 8);
  if (strlen(hex) != static_cast<size_t>(byteCount) * 2) {
    return false;
  }
  Log parsed;
  clear(parsed, end);
  for (uint16_t byteIndex = 0; byteIndex < byteCount; ++byteIndex) {
    const int high = hexValue(hex[byteIndex * 2]);
    const int low = hexValue(hex[byteIndex * 2 + 1]);
    if (high < 0 || low < 0) {
      return false;
    }
    const uint8_t value = static_cast<uint8_t>((high << 4) | low);
    for (uint8_t bit = 0; bit < 8; ++bit) {
      if ((value & (1U << bit)) == 0) {
        continue;
      }
      const uint16_t index = static_cast<uint16_t>(byteIndex * 8 + bit);
      if (index >= n) {
        return false;
      }
      putBit(parsed.bits, index, true);
    }
  }
  out = parsed;
  return true;
}

} // namespace DayLog
