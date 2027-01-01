#pragma once

#include <stdint.h>
#include <string.h>

#include "checkin_animation.h"
#include "day_log.h"

// What happens on the board after a check-in: an animation, then art for a while, then the habit
// again. The rules are here, without Arduino, so the host tests can check them; firmware_art.cpp
// does the drawing, the storage and the messages.
namespace AfterCheckin {

// Reported to the cloud as "art_caps": the app and the server send "apply_board_art" only to a board
// that reports it. From 2 on the board knows "nudge" (nudge.h), from 3 on the animations after the first
// 13, their random order, and "older".
constexpr uint8_t kCaps = 3;

constexpr uint8_t kMaxMinutes = 60;
constexpr uint32_t kTryMs = 10000;
// A try-out shows a story's hours in this time.
constexpr uint32_t kTryStoryMs = 8000;
// After a check-in the days stay for a moment, today lit, before they turn into the art.
constexpr uint32_t kLookMs = 2500;
constexpr uint32_t kTurnMs = 1800;
constexpr uint32_t kBackMs = 1100;
// How long the board takes from any picture to the next (BoardRenderer::glide): when it changes by itself,
// and after a press, which wants an answer.
constexpr uint32_t kGlideMs = 1000;
constexpr uint32_t kPressGlideMs = 450;
// A cheer waits in its first picture until the board has changed to it.
constexpr uint32_t kCheerWaitMs = 700;
// So long after a cheer a press was still meant for it: it must not take today back.
constexpr uint32_t kCheerPressMs = kGlideMs + 1500;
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

// The animation to play, or kNoAnimation. days: how many are done, with today.
inline uint8_t animationFor(const Settings& settings, CheckinAnimation::Level level, int32_t today, uint32_t days) {
  const uint8_t wanted = settings.press[level];
  if (wanted == kNoAnimation) return kNoAnimation;
  uint8_t id = CheckinAnimation::kCount;
  if (wanted != kSurprise) id = CheckinAnimation::standIn(wanted - 1);
  return id < CheckinAnimation::kCount ? id : CheckinAnimation::surprise(level, today, days);
}

// The log holds 256 days. How many were done before that, so that the number of all days has no end.
struct Older {
  int32_t before = DayLog::kNoDate;  // days from here on are counted in the log
  uint32_t days = 0;
};

// Counts days into Older while the log still has them, and only those too old to be changed. True when
// it has to be stored, about every ten weeks. Not while the clock is in doubt.
inline bool keepUp(Older& older, const DayLog::Log& log) {
  if (log.end == DayLog::kNoDate) return false;
  const int32_t oldest = log.end - (DayLog::kDays - 1);
  if (older.before == DayLog::kNoDate) {
    // The first time, or a new habit. An empty log alone is neither: it can be a long pause.
    older.before = oldest;
    older.days = 0;
  } else if (older.before >= oldest + 16) {
    return false;
  }
  const int32_t next = log.end - DayLog::kWindowDays;
  for (int32_t day = older.before < oldest ? oldest : older.before; day < next; ++day) older.days += DayLog::get(log, day);
  older.before = next;
  return true;
}

inline uint32_t allDays(const Older& older, const DayLog::Log& log) {
  uint32_t days = older.days;
  for (int32_t i = 0; i < DayLog::kDays; ++i) days += log.end - i >= older.before && DayLog::get(log, log.end - i);
  return days;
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
    startedAtMs_ = nowMs + (once ? kCheerWaitMs : 0);
    active_ = animationMs_ + artMs_ > 0;
    return active_;
  }

  // sinceMs: how long the phase has run.
  Phase phase(uint32_t nowMs, uint32_t& sinceMs) const {
    sinceMs = nowMs - startedAtMs_;
    if (static_cast<int32_t>(sinceMs) < 0 && once_) sinceMs = 0;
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
