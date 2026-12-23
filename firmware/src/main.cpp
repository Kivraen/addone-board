#include <Arduino.h>

#include "bench.h"
#include "config.h"
#include "firmware_app.h"
#include "led_reboot_guard.h"

namespace {
FirmwareApp gApp;
}

void setup() {
  // GPIO5 is the panel data line and also an ESP32 strapping pin. Release any
  // previously-held soft-reset guard only after reaffirming a low level so OTA
  // reboots do not flash the board before the renderer is ready again.
  LedRebootGuard::releaseAfterBoot();
  // A 1 KB setup command must survive the main loop being busy for seconds
  // (hotspot scan, claim calls): the default 256-byte buffer would drop bytes.
  // Takes effect only before begin() (design 2.3).
  Serial.setRxBufferSize(2048);
  Serial.begin(115200);
  delay(200);
  Bench::begin();
  gApp.begin();
  Bench::setupDone();
}

void loop() {
  gApp.loop();
  delay(Config::kMainLoopDelayMs);
}
