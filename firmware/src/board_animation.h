#pragma once

#include <stdint.h>

// The twelve newer animations between the owner's board and a friend's. Whole numbers only and
// nothing remembered between frames, so they stay small and also run in the host tests.
//
// A frame is 168 lights, row by row, each red, green, blue.
namespace BoardAnimation {

constexpr uint8_t kRows = 8;
constexpr uint8_t kCols = 21;
constexpr uint16_t kFrameBytes = kRows * kCols * 3;

// Reported to the cloud as "animation_caps". The app and the server use these animations only on a
// board that reports it. Raise it when a later firmware adds more.
constexpr uint8_t kCaps = 1;

enum Id : uint8_t {
  Rearrange = 0,
  PlusOne,
  Fireworks,
  Heartbeat,
  Gravity,
  SlotMachine,
  BlackHole,
  WaterDrop,
  Equalizer,
  Snake,
  ShootingStars,
  Aurora,
  kCount,
};

// The name in commands. find() answers kCount for a name it doesn't know.
const char* name(uint8_t id);
uint8_t find(const char* name);

// back is the way from the friend's board to the owner's. out must be another buffer than from and to.
void draw(uint8_t id,
          bool back,
          const uint8_t* from,
          const uint8_t* to,
          uint32_t elapsedMs,
          uint32_t durationMs,
          uint8_t* out);

}  // namespace BoardAnimation
