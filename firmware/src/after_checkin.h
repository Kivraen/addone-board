#pragma once

#include <stdint.h>
#include <string.h>

#include "checkin_animation.h"

// What happens on the board after a check-in: an animation, then art for a while, then the habit
// again. The rules are here, without Arduino, so the host tests can check them; firmware_art.cpp
// does the drawing, the storage and the messages.
namespace AfterCheckin {

// Reported to the cloud as "art_caps": the app and the server send "apply_board_art" only to a board
// that reports it. From 2 on the board knows "nudge" (nudge.h).
constexpr uint8_t kCaps = 2;

constexpr uint8_t kMaxMinutes = 60;
constexpr uint32_t kTryMs = 10000;
// A try-out shows a story's hours in this time.
constexpr uint32_t kTryStoryMs = 8000;
// After a check-in the days stay for a moment, today lit, before they turn into the art.
constexpr uint32_t kLookMs = 2500;
constexpr uint32_t kTurnMs = 1800;
constexpr uint32_t kBackMs = 1100;
// So long after a cheer a press was still meant for it: it must not take today back.
constexpr uint32_t kCheerPressMs = 1500;
constexpr int32_t kNever = -2147483647 - 1;
constexpr uint8_t kUntilNextDay = 0;      // in minutes: a new day ends the art, or a press
constexpr uint32_t kDayMs = 100000000UL;  // longer than any day

enum Show : uint8_t { Nothing = 0, Clock, Number, Piece, kShows };

constexpr uint8_t kSurprise = 0;  // or an animation's number + 1
constexpr uint8_t kNoAnimation = 255;

struct Settings {
  uint8_t show = Nothing;
  uint8_t minutes = kUntilNextDay;
  // One per level: any day, goal met, a day more.
  uint8_t press[3] = {kSurprise, kSurprise, kSurprise};
  bool hour12 = false;
  char piece[33] = "";  // the name of the piece the board keeps
};

inline uint32_t artMs(const Settings& settings) {
  return settings.minutes == kUntilNextDay ? kDayMs : settings.minutes * 60000UL;
}

inline bool validPress(int value) {
  return value == kSurprise || value == kNoAnimation || (value > 0 && value <= CheckinAnimation::kCount);
}

inline bool validPieceName(const char* name) {
  const size_t length = strlen(name);
  if (length == 0 || length > 32) return false;
  for (size_t i = 0; i < length; ++i) {
    const char c = name[i];
    if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_')) return false;
  }
  return true;
}

// success is 1 when the week's goal is met, before and after the check-in.
inline CheckinAnimation::Level levelFor(bool simple, int8_t before, int8_t success) {
  if (simple || success != 1) return CheckinAnimation::AnyDay;
  return before == 1 ? CheckinAnimation::Extra : CheckinAnimation::Goal;
}

// The animation to play, or kNoAnimation.
inline uint8_t animationFor(const Settings& settings, CheckinAnimation::Level level, int32_t today) {
  const uint8_t wanted = settings.press[level];
  if (wanted == kNoAnimation) return kNoAnimation;
  if (wanted == kSurprise) {
    return CheckinAnimation::surprise(level, static_cast<uint32_t>(today));
  }
  return wanted - 1;
}

enum class Phase : uint8_t { Over = 0, Animation, Look, Turn, Art, Back };

class Player {
public:
  void clear(uint32_t nowMs) {
    noteEnd_(nowMs);
    active_ = false;
  }
  bool active() const { return active_; }
  uint8_t animation() const { return animation_; }
  uint8_t show() const { return artMs_ ? show_ : static_cast<uint8_t>(Nothing); }
  uint32_t artMs() const { return artMs_; }
  int32_t day() const { return day_; }
  bool trial() const { return trial_; }
  // Plays its piece through once, without the rest at its start, and is over then.
  bool once() const { return once_; }
  bool cheerJustEnded(uint32_t nowMs) const { return cheerEnded_ && nowMs - cheerEndedAtMs_ < kCheerPressMs; }
  uint32_t playedMs(uint32_t nowMs) const { return nowMs - startedAtMs_; }

  // artMs 0: only the animation. checkIn: today was just done, so the art waits for a look at the days.
  // False when there is nothing to play.
  bool start(uint8_t animation, uint8_t show, uint32_t artMs, int32_t day, bool trial, bool checkIn, uint32_t nowMs,
             bool once = false) {
    noteEnd_(nowMs);
    animation_ = animation;
    animationMs_ = animation == kNoAnimation ? 0 : CheckinAnimation::lengthMs(animation);
    show_ = show;
    artMs_ = show == Nothing ? 0 : artMs;
    day_ = day;
    trial_ = trial;
    checkIn_ = checkIn;
    once_ = once;
    startedAtMs_ = nowMs;
    active_ = animationMs_ + artMs_ > 0;
    return active_;
  }

  // sinceMs: how long the phase has run.
  Phase phase(uint32_t nowMs, uint32_t& sinceMs) const {
    sinceMs = nowMs - startedAtMs_;
    if (!active_) return Phase::Over;
    if (sinceMs < animationMs_) return Phase::Animation;
    sinceMs -= animationMs_;
    if (artMs_ == 0) return Phase::Over;
    if (checkIn_) {
      if (sinceMs < kLookMs) return Phase::Look;
      sinceMs -= kLookMs;
      if (sinceMs < kTurnMs) return Phase::Turn;
      sinceMs -= kTurnMs;
    }
    if (sinceMs < artMs_) return Phase::Art;
    if (!once_ && sinceMs - artMs_ < kBackMs) return Phase::Back;
    return Phase::Over;
  }

private:
  void noteEnd_(uint32_t nowMs) {
    if (!active_ || !once_) return;
    cheerEnded_ = true;
    cheerEndedAtMs_ = nowMs;
  }

  bool active_ = false;
  bool trial_ = false;
  bool checkIn_ = false;
  bool once_ = false;
  bool cheerEnded_ = false;
  uint8_t animation_ = kNoAnimation;
  uint8_t show_ = Nothing;
  uint32_t animationMs_ = 0;
  uint32_t artMs_ = 0;
  uint32_t startedAtMs_ = 0;
  uint32_t cheerEndedAtMs_ = 0;
  int32_t day_ = kNever;
};

}  // namespace AfterCheckin
