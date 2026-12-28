#pragma once

#include <stdint.h>

// The start of a new board, after the start lights: every light comes on like a star, all 168 shine
// together for a moment, then they fly into the logo in its usual size and colors. It shows a builder
// that every light works. Whole numbers only and no Arduino: it also runs in the host tests.
namespace StartShow {

constexpr uint32_t kStarsMs = 1700;   // the last star is on
constexpr uint32_t kFlyMs = 2200;     // all shine; from here they fly
constexpr uint32_t kLogoMs = 3500;    // the last one has arrived
constexpr uint32_t kFadeMs = 5100;
constexpr uint32_t kLengthMs = 5900;

// out: 168 lights, row by row, each red, green, blue.
void draw(uint32_t elapsedMs, uint8_t* out);

// What the board knows about itself when it starts.
struct Start {
  bool powerOn = false;       // the plug, not a restart by software or after a fault
  bool updateOnTrial = false;
  bool heldButton = false;    // the start is for setup, a reset or the factory test
  bool setUp = false;
  bool daysRead = false;      // the stored days could be read
  bool hasDays = false;
};

// Until the first day is marked, once after each power-on. It only takes the place of the resting
// picture: the button, Wi-Fi and setup go on underneath, and any other picture wins.
class Player {
public:
  void start(const Start& facts) {
    playing_ = facts.powerOn && !facts.updateOnTrial && !facts.heldButton && !facts.hasDays &&
               (facts.daysRead || !facts.setUp);
    elapsedMs_ = 0;
    started_ = false;
  }

  bool playing() const { return playing_; }

  // For good, until the next power-on. True when somebody could see it.
  bool stop() {
    const bool was = playing_ && started_;
    playing_ = false;
    return was;
  }

  // A press ends the animation and marks no day, but only one made while it shows. A press from
  // before its first frame, or on a board that has got days since, is a press for today.
  bool pressEnds(bool hasDays) { return stop() && !hasDays; }

  // The frame to show now; false when the board shows its own picture. A slow moment makes the show
  // longer, so that no light is skipped.
  bool frame(uint32_t nowMs, bool hasDays, uint8_t* out) {
    if (hasDays) playing_ = false;
    if (!playing_) return false;
    const uint32_t passed = started_ ? nowMs - lastMs_ : 0;
    started_ = true;
    lastMs_ = nowMs;
    elapsedMs_ += passed < kLongestStepMs ? passed : kLongestStepMs;
    if (elapsedMs_ >= kLengthMs) {
      playing_ = false;
      return false;
    }
    draw(elapsedMs_, out);
    return true;
  }

private:
  static constexpr uint32_t kLongestStepMs = 50;
  uint32_t elapsedMs_ = 0;
  uint32_t lastMs_ = 0;
  bool started_ = false;
  bool playing_ = false;
};

}  // namespace StartShow
