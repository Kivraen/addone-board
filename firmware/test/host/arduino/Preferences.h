#pragma once

// Preferences on a flash store in memory. Like ESP-IDF NVS, one key is
// written whole or not at all, and writing the value a key already has is no
// write. The store can lose power at the n-th write, or refuse writes.

#include <stdint.h>
#include <string.h>

#include <map>
#include <string>
#include <vector>

#include "Arduino.h"

struct PowerCut {};

struct FakeFlash {
  struct Entry {
    char type;
    std::vector<uint8_t> bytes;
    bool operator==(const Entry& other) const { return type == other.type && bytes == other.bytes; }
  };
  using Data = std::map<std::string, std::map<std::string, Entry>>;

  Data data;
  int writes = 0;     // that changed something, or tried to
  int cutAt = -1;     // the power goes off just before this write (from 0)
  int failFrom = -1;  // this write and the next failCount - 1 are refused
  int failCount = 0;

  static FakeFlash& get() {
    static FakeFlash flash;
    return flash;
  }
  void arm(int cut, int from, int count) {
    writes = 0;
    cutAt = cut;
    failFrom = from;
    failCount = count;
  }
  bool allowWrite() {
    const int at = writes++;
    if (at == cutAt) {
      throw PowerCut{};
    }
    return failFrom < 0 || at < failFrom || at >= failFrom + failCount;
  }
};

class Preferences {
public:
  ~Preferences() { end(); }
  bool begin(const char* name, bool readOnly = false) {
    if (open_ || (readOnly && flash_.data.count(name) == 0)) {
      return false;
    }
    if (!readOnly && flash_.data.count(name) == 0) {
      if (!flash_.allowWrite()) {
        return false;
      }
      flash_.data[name];
    }
    name_ = name;
    open_ = true;
    readOnly_ = readOnly;
    return true;
  }
  void end() { open_ = false; }
  bool isKey(const char* key) { return find_(key) != nullptr; }
  bool clear() {
    if (!open_ || readOnly_ || !flash_.allowWrite()) {
      return false;
    }
    flash_.data[name_].clear();
    return true;
  }
  bool remove(const char* key) {
    if (readOnly_ || !find_(key) || !flash_.allowWrite()) {
      return false;
    }
    flash_.data[name_].erase(key);
    return true;
  }

  size_t putUChar(const char* key, uint8_t value) { return put_(key, 'u', &value, 1); }
  size_t putBool(const char* key, bool value) { return putUChar(key, value ? 1 : 0); }
  size_t putULong(const char* key, uint32_t value) { return put_(key, 'U', &value, 4); }
  size_t putInt(const char* key, int32_t value) { return put_(key, 'i', &value, 4); }
  size_t putBytes(const char* key, const void* value, size_t length) { return put_(key, 'b', value, length); }
  size_t putString(const char* key, const char* value) { return put_(key, 's', value, strlen(value)); }
  size_t putString(const char* key, const String& value) { return putString(key, value.c_str()); }

  uint8_t getUChar(const char* key, uint8_t fallback = 0) { return get_(key, 'u', fallback); }
  bool getBool(const char* key, bool fallback = false) { return getUChar(key, fallback ? 1 : 0) == 1; }
  uint32_t getULong(const char* key, uint32_t fallback = 0) { return get_(key, 'U', fallback); }
  int32_t getInt(const char* key, int32_t fallback = 0) { return get_(key, 'i', fallback); }
  size_t getBytesLength(const char* key) {
    const FakeFlash::Entry* entry = find_(key);
    return entry && entry->type == 'b' ? entry->bytes.size() : 0;
  }
  size_t getBytes(const char* key, void* out, size_t capacity) {
    const size_t length = getBytesLength(key);
    if (length == 0 || length > capacity) {
      return 0;
    }
    memcpy(out, find_(key)->bytes.data(), length);
    return length;
  }
  String getString(const char* key, const char* fallback = "") {
    const FakeFlash::Entry* entry = find_(key);
    return entry && entry->type == 's' ? String(std::string(entry->bytes.begin(), entry->bytes.end()).c_str())
                                       : String(fallback);
  }

private:
  const FakeFlash::Entry* find_(const char* key) const {
    if (!open_) {
      return nullptr;
    }
    const auto& keys = flash_.data.at(name_);
    const auto found = keys.find(key);
    return found == keys.end() ? nullptr : &found->second;
  }
  size_t put_(const char* key, char type, const void* value, size_t length) {
    if (!open_ || readOnly_) {
      return 0;
    }
    const uint8_t* bytes = static_cast<const uint8_t*>(value);
    const FakeFlash::Entry entry{type, std::vector<uint8_t>(bytes, bytes + length)};
    const FakeFlash::Entry* before = find_(key);
    if (before && *before == entry) {
      return length;
    }
    if (!flash_.allowWrite()) {
      return 0;
    }
    flash_.data[name_][key] = entry;
    return length;
  }
  template <typename T>
  T get_(const char* key, char type, T fallback) const {
    const FakeFlash::Entry* entry = find_(key);
    if (!entry || entry->type != type || entry->bytes.size() != sizeof(T)) {
      return fallback;
    }
    T value;
    memcpy(&value, entry->bytes.data(), sizeof(T));
    return value;
  }

  FakeFlash& flash_ = FakeFlash::get();
  std::string name_;
  bool open_ = false;
  bool readOnly_ = false;
};
