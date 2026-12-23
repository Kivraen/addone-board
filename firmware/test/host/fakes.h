#pragma once

// A fake `nvs` namespace and platform for the identity host tests.

#include <chrono>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "identity_core.h"

namespace Fakes {

using IdentityCore::ReadStatus;

class FakeStore : public IdentityCore::Store {
public:
  enum class Kind { Blob, U8, Str };
  struct Entry {
    Kind kind = Kind::Blob;
    std::vector<uint8_t> bytes;
  };

  enum class BlobWrite {
    Normal,
    PowerCut,  // the board loses power before the commit: nothing is stored
    Corrupt,   // stored bytes differ from what was written
    Fail,      // set or commit reports an error, nothing stored
  };

  std::map<std::string, Entry> entries;
  std::map<std::string, ReadStatus> forcedRead;  // overrides a key's read result
  BlobWrite blobWriteMode = BlobWrite::Normal;
  bool failSmallWrites = false;
  std::vector<std::string> writeLog;  // every write or erase, in order
  int blobWrites = 0;

  ReadStatus readBlob(const char* key, uint8_t* out, size_t capacity, size_t& outLength) override {
    std::lock_guard<std::mutex> lock(mutex_);
    outLength = 0;
    auto forced = forcedRead.find(key);
    if (forced != forcedRead.end()) {
      return forced->second;
    }
    auto found = entries.find(key);
    if (found == entries.end() || found->second.kind != Kind::Blob) {
      return ReadStatus::NotFound;
    }
    if (found->second.bytes.size() > capacity) {
      return ReadStatus::WrongSize;
    }
    std::copy(found->second.bytes.begin(), found->second.bytes.end(), out);
    outLength = found->second.bytes.size();
    return ReadStatus::Ok;
  }

  ReadStatus readU8(const char* key, uint8_t& out) override {
    std::lock_guard<std::mutex> lock(mutex_);
    auto forced = forcedRead.find(key);
    if (forced != forcedRead.end()) {
      return forced->second;
    }
    auto found = entries.find(key);
    if (found == entries.end() || found->second.kind != Kind::U8) {
      return ReadStatus::NotFound;
    }
    out = found->second.bytes[0];
    return ReadStatus::Ok;
  }

  ReadStatus readString(const char* key, char* out, size_t capacity) override {
    std::lock_guard<std::mutex> lock(mutex_);
    auto forced = forcedRead.find(key);
    if (forced != forcedRead.end()) {
      return forced->second;
    }
    auto found = entries.find(key);
    if (found == entries.end() || found->second.kind != Kind::Str) {
      return ReadStatus::NotFound;
    }
    if (found->second.bytes.size() + 1 > capacity) {
      return ReadStatus::WrongSize;
    }
    std::copy(found->second.bytes.begin(), found->second.bytes.end(), out);
    out[found->second.bytes.size()] = '\0';
    return ReadStatus::Ok;
  }

  bool writeBlob(const char* key, const uint8_t* data, size_t length) override {
    {
      std::lock_guard<std::mutex> lock(mutex_);
      writeLog.push_back(std::string("blob:") + key);
      ++blobWrites;
    }
    // Widen the window for the two-thread test.
    std::this_thread::sleep_for(std::chrono::milliseconds(5));
    std::lock_guard<std::mutex> lock(mutex_);
    switch (blobWriteMode) {
      case BlobWrite::PowerCut:
      case BlobWrite::Fail:
        return false;
      case BlobWrite::Corrupt: {
        Entry entry;
        entry.kind = Kind::Blob;
        entry.bytes.assign(data, data + length);
        entry.bytes[10] ^= 0x5A;
        entries[key] = entry;
        return true;
      }
      case BlobWrite::Normal:
        break;
    }
    Entry entry;
    entry.kind = Kind::Blob;
    entry.bytes.assign(data, data + length);
    entries[key] = entry;
    return true;
  }

  bool writeU8(const char* key, uint8_t value) override {
    std::lock_guard<std::mutex> lock(mutex_);
    writeLog.push_back(std::string("u8:") + key);
    if (failSmallWrites) {
      return false;
    }
    Entry entry;
    entry.kind = Kind::U8;
    entry.bytes.push_back(value);
    entries[key] = entry;
    return true;
  }

  bool writeString(const char* key, const char* value) override {
    std::lock_guard<std::mutex> lock(mutex_);
    writeLog.push_back(std::string("str:") + key);
    if (failSmallWrites) {
      return false;
    }
    Entry entry;
    entry.kind = Kind::Str;
    entry.bytes.assign(value, value + strlen(value));
    entries[key] = entry;
    return true;
  }

  bool eraseKey(const char* key) override {
    std::lock_guard<std::mutex> lock(mutex_);
    writeLog.push_back(std::string("erase:") + key);
    if (failSmallWrites) {
      return false;
    }
    entries.erase(key);
    return true;
  }

  void putBlob(const std::string& key, const std::vector<uint8_t>& bytes) {
    Entry entry;
    entry.kind = Kind::Blob;
    entry.bytes = bytes;
    entries[key] = entry;
  }

  void putU8(const std::string& key, uint8_t value) {
    Entry entry;
    entry.kind = Kind::U8;
    entry.bytes.push_back(value);
    entries[key] = entry;
  }

  void putString(const std::string& key, const std::string& value) {
    Entry entry;
    entry.kind = Kind::Str;
    entry.bytes.assign(value.begin(), value.end());
    entries[key] = entry;
  }

private:
  std::mutex mutex_;
};

class FakePlatform : public IdentityCore::Platform {
public:
  bool radio = true;
  uint32_t seed = 1;
  bool zeroRandom = false;
  int randomCalls = 0;

  bool radioOn() override { return radio; }

  void fillRandom(uint8_t* out, size_t length) override {
    ++randomCalls;
    for (size_t index = 0; index < length; ++index) {
      if (zeroRandom) {
        out[index] = 0;
        continue;
      }
      seed = seed * 1103515245u + 12345u;
      out[index] = static_cast<uint8_t>(seed >> 16);
    }
  }

  uint32_t microsNow() override { return 123456u; }
  void lock() override { mutex_.lock(); }
  void unlock() override { mutex_.unlock(); }

private:
  std::mutex mutex_;
};

} // namespace Fakes
