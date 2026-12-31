#pragma once

#include <stdint.h>

// When a board helps itself: keeps or gives back a new version, and restarts
// when a part of it stands still. The rule: a home without internet, a server
// that is down and a clock that is missing are never the board's fault.
// The cases are listed in firmware/DEVELOPING.md, "When the board restarts by
// itself". Pure (no Arduino), tested by test/host/board_health_host_tests.cpp.
namespace BoardHealth {

// --- A new version on trial -------------------------------------------------

enum class Trial : uint8_t { Wait, Keep, GoBack };

// So long a new version has to reach the server. It came from there: the old
// version reached the server minutes before, on the same Wi-Fi, and a version
// that can't would never get another update. A home that lost its internet just
// then also gets the old version back, and the update again another day.
constexpr uint32_t kReachServerMs = 30UL * 60UL * 1000UL;

// `accepted`: the server took a report from this version.
inline Trial trial(uint32_t ranForMs, uint32_t confirmWindowMs, bool loopRuns, bool accepted) {
  if (!loopRuns || ranForMs < confirmWindowMs) return Trial::Wait;
  if (accepted) return Trial::Keep;
  return ranForMs < kReachServerMs ? Trial::Wait : Trial::GoBack;
}

// --- Restarts ---------------------------------------------------------------

// The main loop never waits this long; the longest step, joining an account,
// takes under two minutes, a firmware file from a phone a little longer.
constexpr uint32_t kLoopStuckMs = 15UL * 60UL * 1000UL;
// Every call of the network task has its time limit, and a round of them takes
// minutes at most. A firmware download over a poor line may take hours.
constexpr uint32_t kNetworkStuckMs = 60UL * 60UL * 1000UL;
constexpr uint32_t kDownloadStuckMs = 6UL * 60UL * 60UL * 1000UL;
constexpr uint32_t kNoServerMs = 24UL * 60UL * 60UL * 1000UL;
constexpr int kQuietHour = 4;

inline bool loopIsStuck(uint32_t nowMs, uint32_t loopRanAtMs) { return nowMs - loopRanAtMs >= kLoopStuckMs; }
inline bool networkIsStuck(uint32_t nowMs, uint32_t networkRanAtMs, bool downloading) {
  return nowMs - networkRanAtMs >= (downloading ? kDownloadStuckMs : kNetworkStuckMs);
}

// A day without the server: one restart in the night, in case the board's own
// network part is stuck. One for each outage (`triedAlready` is kept over the
// restart), so a home without internet does not get a board that restarts
// every night. Without a clock chip the restart would lose the time.
inline bool restartForServer(uint32_t nowMs, uint32_t serverReachedAtMs, bool hasAccount, bool hasClockChip,
                             int localHour, bool triedAlready) {
  return hasAccount && hasClockChip && !triedAlready && localHour == kQuietHour &&
         nowMs - serverReachedAtMs >= kNoServerMs;
}

// --- Wi-Fi that carries nothing ---------------------------------------------

// Some routers keep a board joined and stop passing its traffic. Joining again
// is what a person would do by unplugging it, and costs a few seconds. In a
// home whose internet is gone it changes nothing, so after the first time it
// is rare.
constexpr uint32_t kSilentMs = 20UL * 60UL * 1000UL;
// Sooner when the board asked and got nothing: a quiet board asks so rarely that
// no answer in this time says nothing by itself. A live connection counts as an
// answer, so by then its tries failed as well.
constexpr uint32_t kFailingMs = 5UL * 60UL * 1000UL;
constexpr uint8_t kFailingCalls = 3;
constexpr uint32_t kSilentAgainMs = 60UL * 60UL * 1000UL;
// While a new version is on trial, every time: it has half an hour to reach the
// server, and joining again is what helped when the first join after an update
// carried nothing (2026-12-27, a real board).
constexpr uint32_t kSilentTrialMs = 4UL * 60UL * 1000UL;
// Without an account only the time servers answer, once an hour.
constexpr uint32_t kSilentLocalMs = 3UL * 60UL * 60UL * 1000UL;

class SilentWifi {
public:
  // `heardForMs`: how long ago the last answer came. True: leave the
  // network; the reconnect policy joins it again. `failedCalls`: how many calls
  // in a row got no answer.
  bool rejoin(bool connected, bool hasAccount, bool onTrial, uint32_t nowMs, uint32_t heardForMs, uint8_t failedCalls) {
    if (!connected) {
      quietSinceMs_ = nowMs;
      return false;
    }
    if (heardForMs < nowMs - quietSinceMs_) {
      quietSinceMs_ = nowMs - heardForMs;
      triedAlready_ = triedEarly_ = false;
    }
    const bool early = hasAccount && !onTrial && !triedAlready_ && !triedEarly_ && failedCalls >= kFailingCalls;
    const uint32_t wait = !hasAccount ? kSilentLocalMs : onTrial ? kSilentTrialMs : triedAlready_ ? kSilentAgainMs
                          : early     ? kFailingMs     : kSilentMs;
    if (nowMs - quietSinceMs_ < wait) return false;
    quietSinceMs_ = nowMs;
    (early ? triedEarly_ : triedAlready_) = true;
    return true;
  }

private:
  uint32_t quietSinceMs_ = 0;
  bool triedAlready_ = false;
  bool triedEarly_ = false;
};

// --- The server's key -------------------------------------------------------

// Supabase's old keys are signed tokens and go in both headers. The new ones
// (sb_publishable_…) are not, and as a Bearer token they are refused.
constexpr bool isSignedToken(const char* key) { return key[0] == 'e' && key[1] == 'y' && key[2] == 'J'; }

} // namespace BoardHealth
