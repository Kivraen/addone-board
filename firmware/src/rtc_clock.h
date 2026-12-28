#pragma once

#include <Arduino.h>

// The clock chip, a DS3231.
class RtcClock {
public:
  bool begin();
  bool isPresent() const { return present_; }
  bool lostPower() const { return lostPower_; }
  // False: the chip does not answer or holds no time.
  bool readUtc(time_t& outUtc) const;
  // True: read back, the chip holds this time.
  bool setUtc(time_t utc);

private:
  bool present_ = false;
  bool lostPower_ = false;
};
