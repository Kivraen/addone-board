#pragma once

#include <Arduino.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>

class ButtonInput {
public:
  ~ButtonInput();
  void begin();
  static unsigned long bootHoldDurationMs();
  bool consumeLongHold();
  bool consumeShortPress();
  // A short press is waiting; it stays in the queue.
  bool hasShortPress();
  // Every release before the long hold, with the debounced DOWN and UP edge
  // times (millis(), the edges that survived debouncing), oldest first. The
  // pairing confirm press needs these, never the time the press is consumed
  // (Docs/plans/r5-browser-setup-design.md 3.2, wiring). Classify with
  // PairingHttp::classifyRelease: a release of 1.5 s to 5 s is no press.
  // Independent of consumeShortPress(); the oldest entry is dropped when the
  // queue is full.
  bool consumeTimedRelease(uint32_t& downMs, uint32_t& upMs);
  void clearTimedReleases();
  // Short presses still waiting are dropped, in the same moment as this: a release in between can't
  // slip through. The press held right now (if any) counts for nothing: its release is no
  // short press and no timed release, and it never becomes a long hold. A
  // press that starts later counts as usual. A press still inside the
  // debounce window (raw down, not yet stable) is ignored too. For leaving setup: a press that
  // began in setup never toggles the habit in tracking (review 6, N4).
  void ignoreHeldPress();
  void loop();

private:
  static void pollTaskEntry_(void* context);
  void pollTask_();

  TaskHandle_t pollTaskHandle_ = nullptr;
  portMUX_TYPE pressMux_ = portMUX_INITIALIZER_UNLOCKED;
  volatile bool pendingLongHold_ = false;
  volatile uint8_t pendingPressCount_ = 0;
  static constexpr uint8_t kTimedReleaseSlots = 4;
  uint32_t timedDownMs_[kTimedReleaseSlots]{};
  uint32_t timedUpMs_[kTimedReleaseSlots]{};
  uint8_t timedHead_ = 0;   // oldest
  uint8_t timedCount_ = 0;
  unsigned long pressDownEdgeMs_ = 0;
  // Under pressMux_: a stable press is in progress / it is to be ignored.
  bool pressInProgress_ = false;
  bool ignorePress_ = false;
  // ignoreHeldPress() while the raw input was already down but not yet past
  // the debounce: the press whose raw edge came before this time is ignored.
  bool ignoreArmed_ = false;
  unsigned long ignoreBeforeMs_ = 0;
  bool longHoldReported_ = false;
  volatile bool lastRawPressed_ = false;  // read by ignoreHeldPress() on the loop task
  bool stablePressed_ = false;
  unsigned long lastRawChangeAtMs_ = 0;
  unsigned long pressStartedAtMs_ = 0;
};
