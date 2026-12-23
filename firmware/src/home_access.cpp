#include "home_access.h"

#include <stdio.h>
#include <string.h>

namespace HomeAccess {

void Access::load(const Keys& keys) {
  keys_ = keys;
  if (keys_.count > kMaxBrowsers) keys_ = Keys();
}

int Access::find_(const char* key, size_t length) const {
  if (!key || length != kKeyChars) return -1;
  uint8_t given[kKeyBytes];
  for (size_t i = 0; i < kKeyBytes; ++i) {
    uint8_t value = 0;
    for (size_t j = 0; j < 2; ++j) {
      const char c = key[i * 2 + j];
      if (c >= '0' && c <= '9') value = static_cast<uint8_t>(value * 16 + (c - '0'));
      else if (c >= 'a' && c <= 'f') value = static_cast<uint8_t>(value * 16 + (c - 'a' + 10));
      else return -1;
    }
    given[i] = value;
  }
  int found = -1;
  for (uint8_t slot = 0; slot < keys_.count; ++slot) {  // every slot, every byte
    uint8_t difference = 0;
    for (size_t i = 0; i < kKeyBytes; ++i) difference |= static_cast<uint8_t>(given[i] ^ keys_.key[slot][i]);
    if (difference == 0) found = slot;
  }
  return found;
}

void Access::missed_(uint32_t nowMs) {
  shown_ = false;
  code_ = 0;
  if (misses_ < kMaxMisses) ++misses_;
  missedAtMs_ = nowMs;
  waiting_ = true;
}

uint32_t Access::waitMs(uint32_t nowMs) const {
  if (!waiting_ || misses_ == 0) return 0;
  uint32_t wait = kFirstWaitMs;
  for (uint8_t i = 1; i < misses_ && wait < kLongestWaitMs; ++i) wait *= 2;
  if (wait > kLongestWaitMs) wait = kLongestWaitMs;
  const uint32_t passed = nowMs - missedAtMs_;
  return passed >= wait ? 0 : wait - passed;
}

void Access::tick(uint32_t nowMs) {
  if (shown_ && nowMs - shownAtMs_ >= kCodeShownForMs) missed_(nowMs);
  if (waiting_ && waitMs(nowMs) == 0) waiting_ = false;  // before millis() wraps round
}

void Access::dismiss(uint32_t nowMs) {
  if (shown_) missed_(nowMs);
}

Result Access::showCode(uint32_t nowMs) {
  tick(nowMs);
  if (shown_) return Result::Ok;
  if (misses_ >= kMaxMisses) return Result::Locked;
  if (waitMs(nowMs) > 0) return Result::Wait;
  code_ = port_.random() % 100000U;
  shownAtMs_ = nowMs;
  triesLeft_ = kTriesPerCode;
  shown_ = true;
  return Result::Ok;
}

Result Access::enter(const char* code, uint32_t nowMs, char* outKey) {
  outKey[0] = '\0';
  tick(nowMs);
  if (!shown_) return Result::NoCode;
  char wanted[8];
  snprintf(wanted, sizeof(wanted), "%05u", static_cast<unsigned>(code_));
  if (strcmp(code, wanted) != 0) {
    if (--triesLeft_ > 0) return Result::WrongCode;
    missed_(nowMs);
    return Result::NoCode;
  }
  const Result added = addBrowser(outKey);
  if (added != Result::Ok) return added;
  shown_ = false;
  code_ = 0;
  misses_ = 0;
  waiting_ = false;
  return Result::Ok;
}

Result Access::addBrowser(char* outKey) {
  outKey[0] = '\0';
  Keys next = keys_;
  if (next.count == kMaxBrowsers) {  // the oldest makes room
    memmove(next.key[0], next.key[1], sizeof(next.key) - kKeyBytes);
    --next.count;
  }
  uint8_t* key = next.key[next.count++];
  for (size_t i = 0; i < kKeyBytes; i += 4) {
    const uint32_t word = port_.random();
    memcpy(key + i, &word, 4);
  }
  if (!port_.save(next)) return Result::StorageFailed;
  keys_ = next;
  for (size_t i = 0; i < kKeyBytes; ++i) snprintf(outKey + i * 2, 3, "%02x", key[i]);
  return Result::Ok;
}

bool Access::forgetOthers(const char* key, size_t length) {
  const int slot = find_(key, length);
  if (slot < 0) return false;
  Keys next;
  next.count = 1;
  memcpy(next.key[0], keys_.key[slot], kKeyBytes);
  if (!port_.save(next)) return false;
  keys_ = next;
  return true;
}

bool Access::forgetAll() {
  if (!port_.save(Keys())) return false;
  keys_ = Keys();
  shown_ = false;
  return true;
}

} // namespace HomeAccess
