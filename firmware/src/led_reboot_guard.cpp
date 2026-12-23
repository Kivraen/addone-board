#include "led_reboot_guard.h"

#include <Arduino.h>
#include <driver/gpio.h>

#include "config.h"

namespace {
gpio_num_t ledGpio() {
  return static_cast<gpio_num_t>(Config::kLedPin);
}
} // namespace

namespace LedRebootGuard {

void prepareForSoftwareReset() {
  const gpio_num_t gpio = ledGpio();
  pinMode(Config::kLedPin, OUTPUT);
  digitalWrite(Config::kLedPin, LOW);
  gpio_hold_en(gpio);
}

void releaseAfterBoot() {
  const gpio_num_t gpio = ledGpio();

  // Reassert the intended low level before releasing a held pad so the line
  // does not briefly jump to the reset default as control returns to firmware.
  pinMode(Config::kLedPin, OUTPUT);
  digitalWrite(Config::kLedPin, LOW);
  gpio_hold_dis(gpio);
  pinMode(Config::kLedPin, OUTPUT);
  digitalWrite(Config::kLedPin, LOW);
}

} // namespace LedRebootGuard
