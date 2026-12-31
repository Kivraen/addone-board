#pragma once

#include <stdint.h>

// What the board plays at the moment today is done. Like board_animation: whole numbers only and
// nothing remembered between frames, so it also runs in the host tests and as a preview in the app.
//
// The numbers are part of the contract with the app (Docs/AddOne_Device_Cloud_Contract.md,
// "apply_board_art"): add new ones at the end, never move one.
namespace CheckinAnimation {

enum Id : uint8_t {
  Pulse = 0,
  Spotlight,
  Supernova,
  EarlierRipple,  // firmware up to 2.3.0 drew it; see standIn
  Bullseye,
  Fireworks,
  Medal,
  Champion,
  Champagne,
  EarlierRedline,
  EarlierOnFire,
  Liftoff,
  Crown,
  Ripple,
  Fuse,
  Disco,
  LightSpeed,
  PersonalBest,
  DayCounter,
  kCount,
};

// The bigger the moment, the bigger the show.
enum Level : uint8_t {
  AnyDay = 0,
  Goal,   // this check-in meets the week's goal
  Extra,  // a day more than the goal
};

Level levelOf(uint8_t id);
uint16_t lengthMs(uint8_t id);
// What plays for one that is no longer drawn; kCount: automatic. Any other plays as it is.
uint8_t standIn(uint8_t id);
// One of this level's animations at random, never the same two days in a row. days is how many are
// done, with today: every 50th has the counter.
uint8_t surprise(Level level, int32_t day, uint32_t days);

// from is the board with today's light, to is what shows afterwards. row and col are today's light.
// out must be another buffer than from and to. What plays with the board's lights has the board's own
// colors: dayColor is a lit day, goalColor the light of a week that met its goal. A rocket, a cup or
// fire has its own.
void draw(uint8_t id, const uint8_t* dayColor, const uint8_t* goalColor, int row, int col, const uint8_t* from,
          const uint8_t* to, uint32_t elapsedMs, uint32_t days, uint8_t* out);

}  // namespace CheckinAnimation
