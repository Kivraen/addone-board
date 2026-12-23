#pragma once

// How the habit state is kept in NVS ("ao_habit"), without Arduino. The
// board's own state is one blob ("hcore") written first, so a power cut
// never leaves its days and columns out of step. The keys older firmware
// reads ("grid", "weekStart", "minimum", "weekTgts", "firstWeek",
// "revision") follow, so a rollback keeps its days, bracketed by a marker
// ("gridMark": 0 while they are being written, then their CRC). On boot a
// marker that is neither 0 nor the CRC of what is stored means older
// firmware wrote them since: only then is the grid laid over the log.

#include <stddef.h>
#include <stdint.h>

#include "habit_core.h"

class HabitKv {
public:
  virtual ~HabitKv() {}
  virtual bool isKey(const char* key) = 0;
  // True only when the key holds exactly `length` bytes.
  virtual bool getBlob(const char* key, void* out, size_t length) = 0;
  virtual bool putBlob(const char* key, const void* data, size_t length) = 0;
  virtual bool getU8(const char* key, uint8_t& out) = 0;
  virtual bool putU8(const char* key, uint8_t value) = 0;
  virtual bool getU32(const char* key, uint32_t& out) = 0;
  virtual bool putU32(const char* key, uint32_t value) = 0;
  virtual bool getI32(const char* key, int32_t& out) = 0;
  // False when missing or longer than capacity - 1.
  virtual bool getString(const char* key, char* out, size_t capacity) = 0;
  virtual bool putString(const char* key, const char* value) = 0;
};

namespace HabitStore {

struct State {
  HabitCore core;
  uint32_t revision = 0;
  // The stored recipe could not be read (Simple is used, never overwritten).
  bool recipeFallback = false;
  // No recipe stored yet: write it with the next persist.
  bool recipeDirty = false;
};

// Returns true when the state should be persisted at once (first boot of
// this firmware, or older firmware ran in between).
bool load(HabitKv& kv, State& out);
// writeRecipe: also store the recipe (before everything else).
bool persist(HabitKv& kv, const HabitCore& core, uint32_t revision, bool writeRecipe);

// Stores `next` with revision + 1 and only then makes it the board's state
// (core = next, revision + 1). On a failed write nothing changes in RAM.
bool commit(HabitKv& kv, HabitCore& core, uint32_t& revision, const HabitCore& next, bool writeRecipe);

uint32_t crc32(const uint8_t* data, size_t length, uint32_t crc = 0);

} // namespace HabitStore
