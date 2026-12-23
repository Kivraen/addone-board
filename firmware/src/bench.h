#pragma once

// The bench build only (env addone-esp32dev-bench): a computer presses the
// button, restarts or crashes the board and reads the lights over USB, so the
// real-board checks can run without hands (tools/bench-setup/CHECKLIST.md).
// Every other build gets the plain pin and nothing else.

#include <Arduino.h>

#include "config.h"

#if defined(ADDONE_BENCH) && !defined(ADDONE_CONFIG_PROFILE_PUBLIC)
#error "The bench build extends the public one, so both run the same code."
#endif

namespace Bench {

#if defined(ADDONE_BENCH)
bool buttonDown();
// True when `line` was a bench command (and has been answered).
bool handle(const String& line);
void begin();      // first in setup(): a hold asked for before the restart
void setupDone();  // last in setup(): the build that crashes on purpose
#else
inline bool buttonDown() { return digitalRead(Config::kButtonPin) == LOW; }
inline bool handle(const String&) { return false; }
inline void begin() {}
inline void setupDone() {}
#endif

} // namespace Bench
