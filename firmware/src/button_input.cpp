#include "button_input.h"

#include "bench.h"
#include "config.h"

ButtonInput::~ButtonInput() {
  if (pollTaskHandle_) {
    vTaskDelete(pollTaskHandle_);
    pollTaskHandle_ = nullptr;
  }
}

void ButtonInput::begin() {
  pinMode(Config::kButtonPin, INPUT_PULLUP);
  taskENTER_CRITICAL(&pressMux_);
  pendingLongHold_ = false;
  pendingPressCount_ = 0;
  timedHead_ = 0;
  timedCount_ = 0;
  ignorePress_ = false;
  ignoreArmed_ = false;
  taskEXIT_CRITICAL(&pressMux_);
  const bool pressed = Bench::buttonDown();
  taskENTER_CRITICAL(&pressMux_);
  pressInProgress_ = pressed;
  taskEXIT_CRITICAL(&pressMux_);
  longHoldReported_ = false;
  lastRawPressed_ = pressed;
  stablePressed_ = pressed;
  lastRawChangeAtMs_ = millis();
  pressStartedAtMs_ = pressed ? millis() : 0;
  pressDownEdgeMs_ = pressStartedAtMs_;

  if (!pollTaskHandle_) {
    xTaskCreatePinnedToCore(pollTaskEntry_, "addone_btn", 3072, this, 2, &pollTaskHandle_, 1);
  }
}

bool ButtonInput::consumeLongHold() {
  taskENTER_CRITICAL(&pressMux_);
  const bool hasPending = pendingLongHold_;
  pendingLongHold_ = false;
  taskEXIT_CRITICAL(&pressMux_);
  return hasPending;
}

bool ButtonInput::hasShortPress() {
  taskENTER_CRITICAL(&pressMux_);
  const bool waiting = pendingPressCount_ > 0;
  taskEXIT_CRITICAL(&pressMux_);
  return waiting;
}

bool ButtonInput::consumeShortPress() {
  taskENTER_CRITICAL(&pressMux_);
  const bool hasPending = pendingPressCount_ > 0;
  if (hasPending) {
    pendingPressCount_--;
  }
  taskEXIT_CRITICAL(&pressMux_);
  return hasPending;
}

bool ButtonInput::consumeTimedRelease(uint32_t& downMs, uint32_t& upMs) {
  taskENTER_CRITICAL(&pressMux_);
  const bool hasPending = timedCount_ > 0;
  if (hasPending) {
    downMs = timedDownMs_[timedHead_];
    upMs = timedUpMs_[timedHead_];
    timedHead_ = static_cast<uint8_t>((timedHead_ + 1) % kTimedReleaseSlots);
    timedCount_--;
  }
  taskEXIT_CRITICAL(&pressMux_);
  return hasPending;
}

void ButtonInput::clearTimedReleases() {
  taskENTER_CRITICAL(&pressMux_);
  timedHead_ = 0;
  timedCount_ = 0;
  taskEXIT_CRITICAL(&pressMux_);
}

void ButtonInput::ignoreHeldPress() {
  taskENTER_CRITICAL(&pressMux_);
  pendingPressCount_ = 0;
  if (pressInProgress_) {
    ignorePress_ = true;
  } else if (lastRawPressed_) {
    ignoreArmed_ = true;  // a press already down but still debouncing
    ignoreBeforeMs_ = millis();
  }
  taskEXIT_CRITICAL(&pressMux_);
}

void ButtonInput::loop() {
  // Input capture runs in a dedicated task so network work in the main loop cannot block button presses.
}

void ButtonInput::pollTaskEntry_(void* context) {
  if (!context) {
    vTaskDelete(nullptr);
    return;
  }

  static_cast<ButtonInput*>(context)->pollTask_();
}

void ButtonInput::pollTask_() {
  for (;;) {
    const unsigned long nowMs = millis();
    const bool rawPressed = Bench::buttonDown();

    if (rawPressed != lastRawPressed_) {
      lastRawPressed_ = rawPressed;
      lastRawChangeAtMs_ = nowMs;
    }

    if (rawPressed != stablePressed_ && nowMs - lastRawChangeAtMs_ >= Config::kButtonDebounceMs) {
      stablePressed_ = rawPressed;
      if (stablePressed_) {
        pressStartedAtMs_ = nowMs;
        pressDownEdgeMs_ = lastRawChangeAtMs_;  // the edge that held through the debounce
        longHoldReported_ = false;
        taskENTER_CRITICAL(&pressMux_);
        pressInProgress_ = true;
        // Ignored only if its raw edge came before an ignoreHeldPress() that
        // ran while it was debouncing; a later press counts as usual.
        ignorePress_ = ignoreArmed_ && static_cast<long>(ignoreBeforeMs_ - pressDownEdgeMs_) >= 0;
        ignoreArmed_ = false;
        taskEXIT_CRITICAL(&pressMux_);
      } else if (pressStartedAtMs_ != 0) {
        const unsigned long pressDurationMs = nowMs - pressStartedAtMs_;
        pressStartedAtMs_ = 0;
        taskENTER_CRITICAL(&pressMux_);
        const bool ignored = ignorePress_;
        pressInProgress_ = false;
        ignorePress_ = false;
        // Counted before the lock opens: a press is always either in progress or counted.
        if (!ignored && !longHoldReported_ && pressDurationMs >= Config::kButtonDebounceMs) {
          if (pendingPressCount_ < 255) {
            pendingPressCount_++;
          }
          // The debounced edges, for the pairing confirm press.
          uint8_t slot = static_cast<uint8_t>((timedHead_ + timedCount_) % kTimedReleaseSlots);
          if (timedCount_ == kTimedReleaseSlots) {
            timedHead_ = static_cast<uint8_t>((timedHead_ + 1) % kTimedReleaseSlots);
            slot = static_cast<uint8_t>((timedHead_ + timedCount_ - 1) % kTimedReleaseSlots);
          } else {
            timedCount_++;
          }
          timedDownMs_[slot] = static_cast<uint32_t>(pressDownEdgeMs_);
          timedUpMs_[slot] = static_cast<uint32_t>(lastRawChangeAtMs_);
        }
        taskEXIT_CRITICAL(&pressMux_);
        longHoldReported_ = false;
      }
    }

    if (stablePressed_ && pressStartedAtMs_ != 0 && !longHoldReported_ && nowMs - pressStartedAtMs_ >= Config::kRecoveryHoldMs) {
      longHoldReported_ = true;
      taskENTER_CRITICAL(&pressMux_);
      if (!ignorePress_) {
        pendingLongHold_ = true;
      }
      taskEXIT_CRITICAL(&pressMux_);
    }

    if (!stablePressed_ && pressStartedAtMs_ == 0) {
      longHoldReported_ = false;
    }

    vTaskDelay(pdMS_TO_TICKS(5));
  }
}

unsigned long ButtonInput::bootHoldDurationMs() {
  pinMode(Config::kButtonPin, INPUT_PULLUP);
  if (!Bench::buttonDown()) {
    return 0;
  }

  const unsigned long startedAt = millis();
  while (millis() - startedAt < Config::kFactoryResetHoldMs) {
    if (!Bench::buttonDown()) {
      return millis() - startedAt;
    }
    delay(10);
  }

  return Config::kFactoryResetHoldMs;
}
