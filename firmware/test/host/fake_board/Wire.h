#pragma once

// The I2C bus with one DS3231 on it (address 0x68), registers 0x00 to 0x12.

#include "Arduino.h"

class TwoWire {
public:
  bool begin(int = 0, int = 0) { return true; }
  void setClock(uint32_t) {}
  void beginTransmission(uint8_t address) {
    address_ = address;
    sent_ = 0;
  }
  size_t write(uint8_t value) {
    if (sent_ < sizeof(out_)) out_[sent_++] = value;
    return 1;
  }
  size_t write(const uint8_t* data, size_t length) {
    for (size_t i = 0; i < length; ++i) write(data[i]);
    return length;
  }
  uint8_t endTransmission(bool stop = true) {
    if (!stop) return 0;  // as on the ESP32: joined to the read that follows
    if (!answers_()) return 2;
    if (sent_ > 0) store_();
    return 0;
  }
  size_t requestFrom(uint8_t address, size_t length, bool = true) {
    address_ = address;
    have_ = at_ = 0;
    if (!answers_()) return 0;
    if (sent_ > 0) pointer_ = out_[0];
    sent_ = 0;
    uint8_t all[19];
    registers_(all);
    for (size_t i = 0; i < length && i < sizeof(in_); ++i) in_[have_++] = all[(pointer_ + i) % sizeof(all)];
    int& flip = FakeBoard::world().chip.flipBit;
    if (flip >= 0 && static_cast<size_t>(flip / 8) < have_) {
      in_[flip / 8] ^= static_cast<uint8_t>(1u << (flip % 8));
      flip = -1;
    }
    return have_;
  }
  int available() { return static_cast<int>(have_ - at_); }
  int read() { return at_ < have_ ? in_[at_++] : -1; }
  size_t readBytes(uint8_t* out, size_t length) {
    size_t count = 0;
    while (count < length && at_ < have_) out[count++] = in_[at_++];
    return count;
  }

private:
  bool answers_() {
    FakeBoard::Chip& chip = FakeBoard::world().chip;
    if (chip.refuse != 0 && chip.good > 0) {
      --chip.good;
    } else if (chip.refuse != 0) {
      if (chip.refuse > 0) --chip.refuse;
      sent_ = 0;
      return false;
    }
    return chip.present && address_ == 0x68;
  }
  static uint8_t bcd(int value) { return static_cast<uint8_t>(value / 10 * 16 + value % 10); }
  static int plain(uint8_t value) { return value / 16 * 10 + value % 16; }
  int64_t chipUtc_() const { return FakeBoard::world().realMs / 1000 + FakeBoard::world().chip.aheadS; }
  void registers_(uint8_t* all) const {
    memset(all, 0, 19);
    const int64_t utc = chipUtc_();
    const int32_t date = static_cast<int32_t>(utc / 86400);
    const int second = static_cast<int>(utc % 86400);
    int year = 0, month = 0, day = 0;
    DayLog::toCivil(date, year, month, day);
    all[0] = bcd(second % 60);
    all[1] = bcd(second / 60 % 60);
    all[2] = bcd(second / 3600);
    all[3] = static_cast<uint8_t>(DayLog::weekdayMonday0(date) + 1);
    all[4] = bcd(day);
    all[5] = bcd(month);
    all[6] = bcd(year % 100);
    all[14] = 0x1c;
    all[15] = static_cast<uint8_t>(0x08 | (FakeBoard::world().chip.lostPower ? 0x80 : 0));
  }
  void store_() {
    pointer_ = out_[0];
    if (sent_ < 2) return;
    FakeBoard::Chip& chip = FakeBoard::world().chip;
    ++chip.writes;
    uint8_t all[19];
    registers_(all);
    for (size_t i = 1; i < sent_; ++i) all[(pointer_ + i - 1) % sizeof(all)] = out_[i];
    if (pointer_ == 0 && sent_ > 7) {
      const int32_t date = DayLog::fromCivil(2000 + plain(all[6]), plain(all[5] & 0x7f), plain(all[4]));
      const int64_t utc = static_cast<int64_t>(date) * 86400 + plain(all[2]) * 3600 + plain(all[1]) * 60 + plain(all[0]);
      chip.aheadS = utc - FakeBoard::world().realMs / 1000;
    }
    chip.lostPower = (all[15] & 0x80) != 0;
  }

  uint8_t address_ = 0;
  uint8_t pointer_ = 0;
  uint8_t out_[32];
  size_t sent_ = 0;
  uint8_t in_[32];
  size_t have_ = 0;
  size_t at_ = 0;
};

inline TwoWire Wire;
