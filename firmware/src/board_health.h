#pragma once

#include <stdint.h>

// When a board helps itself: keeps or gives back a new version, and restarts
// when a part of it stands still. The rule: a home without internet, a server
// that is down and a clock that is missing are never the board's fault.
// The cases are listed in firmware/DEVELOPING.md, "When the board restarts by
// itself". Pure (no Arduino), tested by test/host/board_health_host_tests.cpp.
namespace BoardHealth {

// --- A new version on trial -------------------------------------------------

// What the last try to reach the server said about this version.
enum class Report : uint8_t {
  None,        // not tried yet
  Accepted,    // the server took it
  Unclear,     // no internet, a login page of a network, a server in trouble
  OurFault,    // the server is there and answers, but not to this version
};

// `noConnection`: no secure connection came about. A connection without an
// answer in time is a slow server.
// `keyRefused`: the server's front door does not know our key.
// `serverIsThere`: asked only without a connection; the plain-text door of the
// same server answered as only that server does.
template <typename ServerIsThere>
Report judge(bool accepted, bool noConnection, bool keyRefused, ServerIsThere serverIsThere) {
  if (accepted) return Report::Accepted;
  if (keyRefused) return Report::OurFault;
  return noConnection && serverIsThere() ? Report::OurFault : Report::Unclear;
}

enum class Trial : uint8_t { Wait, Keep, GoBack };

// So long the server must be there and refuse before the old version comes back.
constexpr uint32_t kProofMs = 15UL * 60UL * 1000UL;

inline Trial trial(uint32_t ranForMs, uint32_t confirmWindowMs, bool loopRuns, bool onWifi, Report report) {
  if (!loopRuns || ranForMs < confirmWindowMs) return Trial::Wait;
  if (report != Report::OurFault) return Trial::Keep;
  if (ranForMs < kProofMs) return Trial::Wait;
  return onWifi ? Trial::GoBack : Trial::Keep;
}

// --- Restarts ---------------------------------------------------------------

// The main loop never waits this long; the longest step, joining an account,
// takes under two minutes, a firmware file from a phone a little longer.
constexpr uint32_t kLoopStuckMs = 15UL * 60UL * 1000UL;
// The network task may: a firmware download over a poor line.
constexpr uint32_t kNetworkStuckMs = 6UL * 60UL * 60UL * 1000UL;
constexpr uint32_t kNoServerMs = 24UL * 60UL * 60UL * 1000UL;
constexpr int kQuietHour = 4;

inline bool loopIsStuck(uint32_t nowMs, uint32_t loopRanAtMs) { return nowMs - loopRanAtMs >= kLoopStuckMs; }
inline bool networkIsStuck(uint32_t nowMs, uint32_t networkRanAtMs) { return nowMs - networkRanAtMs >= kNetworkStuckMs; }

// A day without the server: one restart in the night, in case the board's own
// network part is stuck. One for each outage (`triedAlready` is kept over the
// restart), so a home without internet does not get a board that restarts
// every night. Without a clock chip the restart would lose the time.
inline bool restartForServer(uint32_t nowMs, uint32_t serverReachedAtMs, bool hasAccount, bool hasClockChip,
                             int localHour, bool triedAlready) {
  return hasAccount && hasClockChip && !triedAlready && localHour == kQuietHour &&
         nowMs - serverReachedAtMs >= kNoServerMs;
}

// --- The server's key -------------------------------------------------------

// Supabase's old keys are signed tokens and go in both headers. The new ones
// (sb_publishable_…) are not, and as a Bearer token they are refused.
constexpr bool isSignedToken(const char* key) { return key[0] == 'e' && key[1] == 'y' && key[2] == 'J'; }

} // namespace BoardHealth
