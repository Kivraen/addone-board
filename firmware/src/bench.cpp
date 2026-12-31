#include "bench.h"

#if defined(ADDONE_BENCH)

#include <ArduinoJson.h>
#include <FastLED.h>
#include <Preferences.h>
#include <WiFi.h>
#include <sys/time.h>

namespace Bench {

namespace {
volatile uint32_t pressStartMs = 0;
volatile uint32_t pressForMs = 0;
} // namespace

bool buttonDown() {
  if (pressForMs > 0) {
    if (millis() - pressStartMs < pressForMs) return true;
    pressForMs = 0;
  }
  return digitalRead(Config::kButtonPin) == LOW;
}

// {"bench":"press","ms":120}   the button, held that long
// {"bench":"boot_hold","ms":N} restart with the button held from the start
// {"bench":"restart"}          a software restart (not a power cut: the radio and clock chip keep power)
// {"bench":"crash"}            abort()
// {"bench":"white","ms":1}     from the next power-on, no computer needed: every light white at the
//                              highest brightness until the button is pressed; "ms":0 ends it
// {"bench":"clock_back","days":N}  the running clock that far back, not the clock chip
// {"bench":"drop"}             loses the home Wi-Fi, as when the router restarts
// {"bench":"silent"}           simulator only: joined, but nothing passes until the next join
// {"bench":"hang","ms":N}      what stands still from now on: 1 the main loop, 2 the network task,
//                              3 both
// {"bench":"lights"}           168 colours as the panel is wired, and the brightness
bool handle(const String& line) {
  if (line.indexOf("\"bench\"") < 0) return false;
  StaticJsonDocument<256> doc;
  if (deserializeJson(doc, line)) return false;
  const String what = doc["bench"] | "";
  const uint32_t ms = doc["ms"] | 0U;
  if (what == "press") {
    pressStartMs = millis();
    pressForMs = ms;
  } else if (what == "boot_hold") {
    Preferences prefs;
    prefs.begin("ao_bench", false);
    prefs.putUInt("hold", ms);
    prefs.end();
  } else if (what == "white") {
    Preferences prefs;
    prefs.begin("ao_bench", false);
    prefs.putBool("white", ms > 0);
    prefs.end();
  } else if (what == "clock_back") {
    timeval clock{};
    gettimeofday(&clock, nullptr);
    clock.tv_sec -= (doc["days"] | 0) * 86400;
    settimeofday(&clock, nullptr);
  } else if (what == "drop") {
    WiFi.disconnect(false, false);
#if defined(WiFi)  // the simulator's stand-in
  } else if (what == "silent") {
    WiFi.silent_ = true;
#endif
  } else if (what == "hang") {
    Serial.printf("BENCH {\"bench\":\"hang\",\"at\":%lu}\n", millis());
    if (ms >= 2) vTaskSuspend(xTaskGetHandle("addone_sync"));
    while (ms != 2) delay(1000);
    return true;
  } else if (what == "lights") {
    // What the LEDs get: the renderer has already worked the board's brightness in.
    Serial.printf("BENCH {\"bench\":\"lights\",\"brightness\":%u,\"rgb\":\"", FastLED.getBrightness());
    const CRGB* leds = FastLED[0].leds();
    for (int i = 0; i < FastLED[0].size(); ++i) Serial.printf("%02x%02x%02x", leds[i].r, leds[i].g, leds[i].b);
    Serial.println("\"}");
    return true;
  } else if (what != "restart" && what != "crash") {
    Serial.println("BENCH {\"error\":\"unknown\"}");
    return true;
  }
  Serial.printf("BENCH {\"bench\":\"%s\",\"at\":%lu}\n", what.c_str(), millis());
  Serial.flush();
  if (what == "restart" || what == "boot_hold") ESP.restart();
  if (what == "crash") abort();
  return true;
}

void setupDone() {
#if defined(ADDONE_BENCH_CRASH)
  Serial.println("BENCH this build crashes on purpose.");
  Serial.flush();
  abort();
#endif
  Preferences prefs;
  prefs.begin("ao_bench", true);
  const bool white = prefs.getBool("white", false);
  prefs.end();
  if (!white) return;
  // For measuring current and heat with the case closed (kSafeMaxBrightness is
  // the most any look can use).
  Serial.println("BENCH all lights white; press the button to go on.");
  while (!buttonDown()) {
    constexpr uint8_t kMost = Config::kSafeMaxBrightness;
    fill_solid(FastLED[0].leds(), FastLED[0].size(), CRGB(kMost, kMost, kMost));
    FastLED.show();
    delay(50);
  }
}

void begin() {
  Preferences prefs;
  prefs.begin("ao_bench", false);
  const uint32_t ms = prefs.getUInt("hold", 0);
  if (ms > 0) {
    prefs.remove("hold");
    pressStartMs = millis();
    pressForMs = ms;
  }
  prefs.end();
}

} // namespace Bench

#endif
