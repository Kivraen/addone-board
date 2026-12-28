#include "led_reboot_guard.h"

#include <Arduino.h>
#include <FastLED.h>
#include <driver/gpio.h>
#include <soc/rtc_wdt.h>

#include "config.h"

namespace {
volatile bool dark = false;
// A restart that hangs is cut off after this long.
constexpr unsigned int kRestartWithinMs = 10000;

gpio_num_t ledGpio() {
  return static_cast<gpio_num_t>(Config::kLedPin);
}
} // namespace

namespace LedRebootGuard {

void limitRestart() {
  rtc_wdt_protect_off();
  rtc_wdt_disable();
  rtc_wdt_set_length_of_reset_signal(RTC_WDT_SYS_RESET_SIG, RTC_WDT_LENGTH_3_2us);
  rtc_wdt_set_stage(RTC_WDT_STAGE0, RTC_WDT_STAGE_ACTION_RESET_SYSTEM);
  rtc_wdt_set_time(RTC_WDT_STAGE0, kRestartWithinMs);
  rtc_wdt_enable();
  rtc_wdt_protect_on();
}

void darkenForRestart() {
  limitRestart();
  dark = true;
  // A picture the main task began before that takes about 5 ms to send.
  delay(30);
  FastLED.clear(true);
  delay(10);
  prepareForSoftwareReset();
  delay(150);
}

bool isDark() { return dark; }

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
