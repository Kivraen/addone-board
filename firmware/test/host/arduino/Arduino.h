#pragma once

// Just enough of Arduino to build the board's storage code on a computer
// (storage_host_tests.cpp). The clock stands still until a test moves it.

#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <time.h>

#include <algorithm>
#include <string>

using std::max;
using std::min;

#define constrain(value, low, high) ((value) < (low) ? (low) : ((value) > (high) ? (high) : (value)))

class String {
public:
  String(const char* text = "") : text_(text ? text : "") {}
  explicit String(int value) : text_(std::to_string(value)) {}
  explicit String(unsigned value) : text_(std::to_string(value)) {}
  const char* c_str() const { return text_.c_str(); }
  size_t length() const { return text_.size(); }
  bool isEmpty() const { return text_.empty(); }
  String& operator+=(const String& other) { text_ += other.text_; return *this; }
  String& operator+=(const char* other) { text_ += other; return *this; }
  bool operator==(const char* other) const { return text_ == other; }

private:
  std::string text_;
};

namespace FakeArduino {
inline uint32_t& clockMs() {
  static uint32_t ms = 0;
  return ms;
}
struct SerialPort {
  void println(const char*) {}
  template <typename... Args>
  void printf(const char*, Args...) {}
};
} // namespace FakeArduino

inline unsigned long millis() { return FakeArduino::clockMs(); }
inline long map(long value, long inLow, long inHigh, long outLow, long outHigh) {
  return (value - inLow) * (outHigh - outLow) / (inHigh - inLow) + outLow;
}
static FakeArduino::SerialPort Serial __attribute__((unused));
