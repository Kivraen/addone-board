#pragma once

// Who may use the board's web app on the home network (home_page.h). Nobody
// until a browser is connected: the board's lights show a 5-digit code and the
// person types it into the page, so they must see the board. A button press
// never grants anything; it only puts the code away. The browser then holds a
// random key. Pure C++ (host-tested), one task, no heap.

#include <stddef.h>
#include <stdint.h>

namespace HomeAccess {

constexpr uint8_t kMaxBrowsers = 8;
constexpr size_t kKeyBytes = 16;
constexpr size_t kKeyChars = kKeyBytes * 2;  // lower-case hex
constexpr uint32_t kCodeShownForMs = 120000;
constexpr uint8_t kTriesPerCode = 3;
// A code that ran out or was missed makes the next one wait: 30 s, doubling to
// 30 min. After kMaxMisses in a row no code is shown until the button hold: at
// most 30 guesses in 100,000.
constexpr uint32_t kFirstWaitMs = 30000;
constexpr uint32_t kLongestWaitMs = 1800000;
constexpr uint8_t kMaxMisses = 10;

struct Keys {
  uint8_t count = 0;
  uint8_t key[kMaxBrowsers][kKeyBytes] = {};  // oldest first
};

class Port {
public:
  virtual ~Port() {}
  virtual uint32_t random() = 0;
  virtual bool save(const Keys& keys) = 0;
};

enum class Result : uint8_t { Ok = 0, Wait, Locked, NoCode, WrongCode, StorageFailed };

class Access {
public:
  explicit Access(Port& port) : port_(port) {}
  void load(const Keys& keys);

  bool allowed(const char* key, size_t length) const { return find_(key, length) >= 0; }
  // Shows a code, or keeps the one already shown (a second browser may use it).
  Result showCode(uint32_t nowMs);
  // Ok: `outKey` (kKeyChars + 1) is this browser's key and the code is gone.
  Result enter(const char* code, uint32_t nowMs, char* outKey);
  // A key for whoever holds the board's USB cable: no code needed.
  Result addBrowser(char* outKey);
  // Every browser except this one.
  bool forgetOthers(const char* key, size_t length);
  bool forgetAll();

  void tick(uint32_t nowMs);
  void dismiss(uint32_t nowMs);  // the button, while the code shows
  void unlock() { misses_ = 0; } // the button hold
  bool codeShown() const { return shown_; }
  uint32_t code() const { return code_; }
  uint32_t waitMs(uint32_t nowMs) const;
  uint8_t browsers() const { return keys_.count; }

private:
  int find_(const char* key, size_t length) const;
  void missed_(uint32_t nowMs);

  Port& port_;
  Keys keys_{};
  bool shown_ = false;
  uint32_t code_ = 0;
  uint32_t shownAtMs_ = 0;
  uint8_t triesLeft_ = 0;
  uint8_t misses_ = 0;
  uint32_t missedAtMs_ = 0;
  bool waiting_ = false;
};

} // namespace HomeAccess
