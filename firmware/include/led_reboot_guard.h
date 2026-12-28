#pragma once

namespace LedRebootGuard {

// A restart first stops the Wi-Fi, and that waits for ever when the Wi-Fi is
// what hangs. From here on the chip is reset after 10 seconds at the latest;
// the clock and RTC memory go on.
void limitRestart();
// Only right before a restart, from any task: limits it, the main task draws
// nothing any more, the lights go dark and their line is held. Otherwise the
// restart can cut a picture that is just being sent.
void darkenForRestart();
bool isDark();
void prepareForSoftwareReset();
void releaseAfterBoot();

} // namespace LedRebootGuard
