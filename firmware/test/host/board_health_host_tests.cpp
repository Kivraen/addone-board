// Host tests for when a board helps itself (src/board_health.h): which new
// version stays, and when the board restarts. Each line of the table in
// firmware/DEVELOPING.md, "When the board restarts by itself", is a case here.
// Run: firmware/test/host/run.sh. Argument: the firmware folder.

#include <cstdio>
#include <string>
#include <vector>

#include "board_health.h"
#include "cloud_poll.h"
#include "cloud_timing.h"
#include "source_text.h"

// A board nobody uses asks the server only so often: that is not a silent Wi-Fi.
static_assert(BoardHealth::kSilentMs > CloudPoll::kIdlePollMaxS * 1000UL + CloudPoll::kIdleJitterMs +
                                           2 * CloudTiming::kHttpsCallLimitMs,
              "a quiet board would leave a good Wi-Fi");

namespace {

using BoardHealth::Trial;

int gChecks = 0;
int gFailures = 0;

#define CHECK(condition)                                                              \
  do {                                                                                \
    ++gChecks;                                                                        \
    if (!(condition)) {                                                               \
      ++gFailures;                                                                    \
      std::printf("  FAIL %s (%s:%d)\n", #condition, __FILE__, __LINE__);             \
    }                                                                                 \
  } while (0)

constexpr uint32_t kSecond = 1000;
constexpr uint32_t kMinute = 60 * kSecond;
constexpr uint32_t kHour = 60 * kMinute;
constexpr uint32_t kDay = 24 * kHour;
constexpr uint32_t kWindowMs = 45 * kSecond;  // Config::kOtaConfirmWindowMs

// The board after an update, second by second, as OtaClient does it.
// `reaches(now, rejoins)`: a report gets through then; `rejoins`: how often the
// board has joined its Wi-Fi again.
struct Outcome {
  Trial trial;
  uint32_t atMs;
  uint32_t rejoins;
};

template <typename Reaches>
Outcome tryVersion(Reaches reaches, bool loopRuns = true, bool wifi = true) {
  CloudPoll::Timer retry(5000);
  BoardHealth::SilentWifi silent;
  bool accepted = false;
  uint32_t rejoins = 0;
  uint32_t heardAt = 0;
  silent.rejoin(false, true, true, 0, 0, 0);
  for (uint32_t now = 0; now <= 2 * kHour; now += kSecond) {
    if (wifi && !accepted && retry.due(now)) {
      accepted = reaches(now, rejoins);
      if (accepted) heardAt = now; else retry.failed(now, 0);
    }
    if (silent.rejoin(wifi, true, true, now, now - heardAt, 9)) ++rejoins;
    const Trial trial = BoardHealth::trial(now, kWindowMs, loopRuns, accepted);
    // Before it goes back the board asks once more.
    if (trial == Trial::GoBack) return {wifi && reaches(now, rejoins) ? Trial::Keep : trial, now, rejoins};
    if (trial == Trial::Keep) return {trial, now, rejoins};
  }
  return {Trial::Wait, 2 * kHour, rejoins};
}

void testVersionThatReachesTheServerStays() {
  const Outcome good = tryVersion([](uint32_t, uint32_t) { return true; });
  CHECK(good.trial == Trial::Keep && good.atMs == kWindowMs && good.rejoins == 0);
  // The server is away for a while: kept as soon as a report got through.
  for (uint32_t back = 0; back <= 30 * kMinute; back += 7 * kSecond) {
    const Outcome late = tryVersion([&](uint32_t now, uint32_t) { return now >= back; });
    CHECK(late.trial == Trial::Keep);
    CHECK(late.atMs <= back + 5 * kMinute || late.atMs == BoardHealth::kReachServerMs);
  }
  // Joined to the Wi-Fi, but nothing gets through until the board joins again
  // (seen on a real board after its update, 2026-12-27).
  const Outcome healed = tryVersion([](uint32_t, uint32_t rejoins) { return rejoins > 0; });
  CHECK(healed.trial == Trial::Keep && healed.rejoins >= 1);
  CHECK(healed.atMs <= 10 * kMinute);
}

void testVersionThatReachesNothingGoesBack() {
  // The version's fault, or a home that lost its internet or Wi-Fi: the board
  // can't tell, and the old version did reach the server.
  for (const bool wifi : {true, false}) {
    const Outcome outcome = tryVersion([](uint32_t, uint32_t) { return false; }, true, wifi);
    CHECK(outcome.trial == Trial::GoBack);
    CHECK(outcome.atMs == BoardHealth::kReachServerMs);
    CHECK((outcome.rejoins >= 5) == wifi);
  }
}

void testHungLoopIsNotKept() {
  // Neither kept nor given back here: the restart of a stuck loop does that.
  CHECK(tryVersion([](uint32_t, uint32_t) { return true; }, false).trial == Trial::Wait);
  CHECK(!BoardHealth::loopIsStuck(2 * kMinute, 0));
  CHECK(BoardHealth::loopIsStuck(BoardHealth::kLoopStuckMs, 0));
}

// A board over many days. Returns how often it restarted because of the server.
struct Home {
  bool hasAccount = true;
  bool hasClockChip = true;
};
template <typename ServerAt>
int restartsIn(int days, const Home& home, ServerAt serverAt) {
  int restarts = 0;
  uint32_t bootedAt = 0;  // in minutes since the start
  uint32_t reachedAt = 0;
  bool tried = false;
  for (uint32_t minute = 0; minute < static_cast<uint32_t>(days) * 24 * 60; ++minute) {
    const uint32_t nowMs = (minute - bootedAt) * kMinute;  // wraps after 49 days, as on the board
    if (serverAt(minute)) {
      reachedAt = nowMs;
      tried = false;
    }
    if (BoardHealth::restartForServer(nowMs, reachedAt, home.hasAccount, home.hasClockChip,
                                      static_cast<int>(minute / 60 % 24), tried)) {
      ++restarts;
      tried = true;
      bootedAt = minute;
      reachedAt = 0;
    }
  }
  return restarts;
}

void testRestartForServer() {
  const auto never = [](uint32_t) { return false; };
  const auto always = [](uint32_t) { return true; };
  // A year without internet: one restart, not one each night.
  CHECK(restartsIn(365, {}, never) == 1);
  CHECK(restartsIn(365, {}, always) == 0);
  // No account, or no clock chip: never.
  CHECK(restartsIn(365, {false, true}, never) == 0);
  CHECK(restartsIn(365, {true, false}, never) == 0);
  // Off for less than a day, every day: never.
  CHECK(restartsIn(100, {}, [](uint32_t minute) { return minute / 60 % 24 == 12; }) == 0);
  // Two long outages: one restart for each.
  CHECK(restartsIn(60, {}, [](uint32_t minute) { return minute / 1440 % 30 == 0; }) == 2);

  // Only at night, only after a full day.
  for (int hour = 0; hour < 24; ++hour) {
    CHECK(BoardHealth::restartForServer(2 * kDay, 0, true, true, hour, false) == (hour == BoardHealth::kQuietHour));
  }
  CHECK(!BoardHealth::restartForServer(kDay - 1, 0, true, true, BoardHealth::kQuietHour, false));
}

void testStuckTasks() {
  // The longest honest waits: joining an account, every waiting answer over a
  // server that lets each call run out, an update over a poor line.
  CHECK(!BoardHealth::loopIsStuck(2 * kMinute, 0));
  CHECK(!BoardHealth::networkIsStuck(24 * CloudTiming::kHttpsCallLimitMs, 0, false));
  CHECK(BoardHealth::networkIsStuck(kHour, 0, false));
  CHECK(!BoardHealth::networkIsStuck(5 * kHour, 0, true));
  CHECK(BoardHealth::networkIsStuck(6 * kHour, 0, true));
  // Across the wrap of millis() after 49 days.
  CHECK(!BoardHealth::loopIsStuck(500, UINT32_MAX - 500));
  CHECK(!BoardHealth::networkIsStuck(500, UINT32_MAX - 500, false));
  CHECK(BoardHealth::loopIsStuck(BoardHealth::kLoopStuckMs, UINT32_MAX));
}

// Wi-Fi over many days, minute by minute from `start`. `heard(minute)`: the
// server answers then. Returns the minutes at which the board joined again.
template <typename Joined, typename Heard>
std::vector<uint32_t> rejoinsIn(uint32_t days, bool hasAccount, uint32_t startMs, Joined joined, Heard heard, uint8_t failed = 0) {
  BoardHealth::SilentWifi wifi;
  std::vector<uint32_t> at;
  uint32_t heardAtMs = startMs;
  wifi.rejoin(false, hasAccount, false, startMs, 0, 0);
  for (uint32_t minute = 0; minute < days * 24 * 60; ++minute) {
    const uint32_t nowMs = startMs + minute * kMinute;  // wraps after 49 days, as on the board
    if (joined(minute, at.empty() ? UINT32_MAX : at.back()) && heard(minute, at)) heardAtMs = nowMs;
    if (wifi.rejoin(joined(minute, at.empty() ? UINT32_MAX : at.back()), hasAccount, false, nowMs, nowMs - heardAtMs, failed)) {
      at.push_back(minute);
    }
  }
  return at;
}

void testSilentWifi() {
  const auto on = [](uint32_t, uint32_t) { return true; };
  const uint32_t starts[] = {0, UINT32_MAX - 30 * kDay, UINT32_MAX - 7 * kMinute, 0x7fffffff - 3 * kHour};
  for (const uint32_t start : starts) {
    // A server that answers once an hour or more often is no silence; for a
    // board without an account that is the time server.
    for (uint32_t every = 1; every <= 17; ++every) {  // 16: the slowest poll a server can ask for, and its spread
      CHECK(rejoinsIn(120, true, start, on, [every](uint32_t minute, const std::vector<uint32_t>&) {
              return minute % every == 0;
            }).empty());
    }
    CHECK(rejoinsIn(120, false, start, on, [](uint32_t minute, const std::vector<uint32_t>&) { return minute % 61 == 0; }).empty());
    // The router stops passing traffic at minute 5000 until the board joins again.
    const auto stopped = rejoinsIn(120, true, start, on, [](uint32_t minute, const std::vector<uint32_t>& at) {
      return minute < 5000 || !at.empty();
    });
    CHECK(stopped.size() == 1 && stopped[0] >= 5018 && stopped[0] <= 5021);
    // No internet at all for 120 days: after the first time once an hour.
    const auto never = rejoinsIn(120, true, start, on, [](uint32_t, const std::vector<uint32_t>&) { return false; });
    CHECK(never.size() > 2 && never[0] == 20 && never[1] == 80);
    CHECK(never.size() <= 120 * 24);
    // The same while its calls fail: after 5 minutes, 20 more, then once an hour.
    const auto failing = rejoinsIn(120, true, start, on, [](uint32_t, const std::vector<uint32_t>&) { return false; }, BoardHealth::kFailingCalls);
    CHECK(failing.size() > 3 && failing[0] == 5 && failing[1] == 25 && failing[2] == 85 && failing[3] == 145);
    const auto once = rejoinsIn(120, true, start, on, [](uint32_t, const std::vector<uint32_t>&) { return false; }, BoardHealth::kFailingCalls - 1);
    CHECK(once == never);  // one or two lost calls are no reason
    // Two outages with an answer in between: each has its early try.
    const auto twice = rejoinsIn(1, true, start, on, [](uint32_t minute, const std::vector<uint32_t>&) { return minute == 10; }, 200);
    CHECK(twice.size() > 1 && twice[0] == 5 && twice[1] == 15);
    // Without an account the calls mean nothing.
    CHECK(rejoinsIn(1, false, start, on, [](uint32_t, const std::vector<uint32_t>&) { return false; }, 200)[0] == 180);
    // Without Wi-Fi there is nothing to leave; the reconnect policy works then.
    CHECK(rejoinsIn(120, true, start, [](uint32_t, uint32_t) { return false; }, [](uint32_t, const std::vector<uint32_t>&) {
            return false;
          }).empty());
    // Wi-Fi back after a long time off: twenty minutes to reach the server.
    const auto back = rejoinsIn(60, true, start, [](uint32_t minute, uint32_t) { return minute > 30000; },
                                [](uint32_t, const std::vector<uint32_t>&) { return false; });
    CHECK(!back.empty() && back[0] == 30020);
  }
}

void testKey() {
  using BoardHealth::isSignedToken;
  static_assert(isSignedToken("eyJhbGciOi"), "today's key goes in both headers");
  CHECK(!isSignedToken("sb_publishable_abc"));
  CHECK(!isSignedToken(""));
}

// The board uses the rules above.
void testSources(const std::string& firmwareDir) {
  const std::string app = readFile(firmwareDir + "/src/firmware_app.cpp");
  const std::string cloud = readFile(firmwareDir + "/src/cloud_client.cpp");
  const std::string ota = readFile(firmwareDir + "/src/ota_client.cpp");
  const std::string config = readFile(firmwareDir + "/include/config.h");
  CHECK(!app.empty() && !cloud.empty() && !ota.empty());
  CHECK(config.find("kOtaConfirmWindowMs = 45000") != std::string::npos);

  const std::string rpc = functionBody(cloud, "bool CloudClient::postRpc_(");
  const size_t onlyOld = rpc.find("if (BoardHealth::isSignedToken(CloudConfig::kSupabaseAnonKey)) {");
  const size_t bearer = rpc.find("\"Authorization\"");
  CHECK(onlyOld != std::string::npos && onlyOld < bearer && bearer - onlyOld < 120);
  CHECK(rpc.find("addHeader(\"apikey\", CloudConfig::kSupabaseAnonKey)") < onlyOld);

  // Each call has its time from the start, also on the kept connection, and
  // half an answer is not an answer.
  CHECK(rpc.find("client.startCall();") < rpc.find("client.connected()"));
  CHECK(rpc.find("getString()") == std::string::npos);
  CHECK(rpc.find("http.writeToStream(&body) < 0") != std::string::npos);

  const std::string confirm = functionBody(ota, "bool OtaClient::handlePendingConfirmation_(");
  const size_t trial = confirm.find("BoardHealth::trial(");
  CHECK(trial != std::string::npos && trial < confirm.find("esp_ota_mark_app_valid_cancel_rollback()"));

  // A slow download really waits, so the idle task's watchdog stays quiet.
  const std::string download = functionBody(ota, "bool OtaClient::downloadAndStageRelease_(");
  const size_t stalled = download.find("if (bytesRead == 0) {");
  CHECK(stalled != std::string::npos);
  CHECK(download.substr(stalled, download.find("continue;", stalled) - stalled).find("vTaskDelay(1);") !=
        std::string::npos);

  // Both tasks are watched from the timer task, in every state and also on a
  // board without an account, and a restart that hangs is cut off.
  const std::string sync = functionBody(app, "void FirmwareApp::syncTask_(");
  CHECK(sync.find("syncRanAtMs_ = millis();") < sync.find("if (standalone_)"));
  const std::string watch = functionBody(app, "void FirmwareApp::watchTasks_(");
  CHECK(watch.find("BoardHealth::loopIsStuck(") != std::string::npos);
  CHECK(watch.find("BoardHealth::networkIsStuck(") != std::string::npos);
  CHECK(watch.find("state_") == std::string::npos);
  // A home without internet is no silence when no account is there to reach.
  const std::string silent = functionBody(app, "bool FirmwareApp::wifiIsSilent_(");
  const size_t none = silent.find("heardForMs = 0;");
  CHECK(silent.find("silentWifi_.rejoin(connected, !standalone_, otaClient_.isPendingBootVerification(), nowMs, heardForMs,") !=
        std::string::npos);
  CHECK(silent.find("standalone_ && answeredAt == 0 && timeService_.hasValidTime()") < none);
  CHECK(none < silent.find("silentWifi_.rejoin("));
  const std::string restart = functionBody(app, "void FirmwareApp::restartItself_(");
  CHECK(restart.find("LedRebootGuard::limitRestart();") < restart.find("Serial."));
  CHECK(restart.find("LedRebootGuard::limitRestart();") < restart.find("ESP.restart();"));
  // Going back and starting an installed version: limited and dark first.
  const std::string guard = readFile(firmwareDir + "/src/led_reboot_guard.cpp");
  const std::string darken = functionBody(guard, "void darkenForRestart(");
  CHECK(functionBody(guard, "void limitRestart(").find("rtc_wdt_enable();") != std::string::npos);
  CHECK(darken.find("limitRestart();") < darken.find("dark = true;"));
  CHECK(darken.find("dark = true;") < darken.find("FastLED.clear(true);"));
  CHECK(darken.find("FastLED.clear(true);") < darken.find("prepareForSoftwareReset();"));
  const std::string goBack = functionBody(ota, "void OtaClient::failPendingBoot_(");
  CHECK(functionBody(ota, "bool OtaClient::handlePendingConfirmation_(").find("pendingConfirmAccepted_ = true;") != std::string::npos);
  CHECK(goBack.find("LedRebootGuard::darkenForRestart();") < goBack.find("esp_ota_mark_app_invalid_rollback_and_reboot()"));
  const std::string install = functionBody(ota, "bool OtaClient::startAuthorizedInstall_(");
  CHECK(install.find("LedRebootGuard::darkenForRestart();") < install.find("ESP.restart();"));
  // A slow start does not count as a loop that stands still.
  const std::string begin = functionBody(app, "void FirmwareApp::begin(");
  const size_t counts = begin.find("syncRanAtMs_ = loopRanAtMs_ = millis();");
  CHECK(counts != std::string::npos && counts < begin.find("esp_timer_start_periodic("));
  CHECK(counts < begin.find("xTaskCreatePinnedToCore(syncTaskEntry_"));
  CHECK(functionBody(app, "void FirmwareApp::tickTracking_(").find("restartForServer_();") != std::string::npos);
  const std::string stuck = functionBody(app, "void FirmwareApp::restartForServer_(");
  const size_t onTrial = stuck.find("!otaClient_.isPendingBootVerification()");
  CHECK(stuck.find("BoardHealth::restartForServer(") < onTrial);
  CHECK(onTrial < stuck.find("restartItself_("));
  // The flash is asked once; a look that failed is no answer.
  const std::string trialNow = functionBody(ota, "bool OtaClient::isRunningPendingVerify_(");
  CHECK(trialNow.find("if (onTrial_ != OnTrial::NotAsked)") < trialNow.find("esp_ota_get_running_partition()"));
  CHECK(trialNow.find("!= ESP_OK") < trialNow.find("onTrial_ = otaState == ESP_OTA_IMG_PENDING_VERIFY"));
  // Kept means the trial is over, before anything else is asked.
  CHECK(confirm.find("esp_ota_mark_app_valid_cancel_rollback()") < confirm.find("onTrial_ = OnTrial::No;"));
  CHECK(confirm.find("onTrial_ = OnTrial::No;") < confirm.find("persistConfirmedReleaseId_("));
  // The mark is set before the restart it stands for.
  CHECK(stuck.find("restartedForServer = kRestartedForServer;") < stuck.find("restartItself_(\"no server"));

  // The live connection broke: the board's state goes out once more, before
  // this pass sends what is due.
  const size_t broke = sync.find("if (wasLive && !realtimeConnected) {");
  CHECK(broke != std::string::npos);
  CHECK(sync.find("runtimeSnapshotDirty_ = true;", broke) < sync.find("sendDueSnapshot_();", broke));

  // Holding the button opens setup whatever waits for the server.
  CHECK(app.find("recoveryRequestedAtRuntime_ && !hasPendingAcks_()") == std::string::npos);
  CHECK(count(app, "!pendingOtaBoot && wantsWifiRecovery_()") == 3);
  CHECK(functionBody(app, "bool FirmwareApp::wantsWifiRecovery_(")
            .find("pendingSetupGrant_ == SetupGrant::Hold || !hasPendingAcks_()") != std::string::npos);

  // With an account too, a clock behind the days waits for the time servers.
  CHECK(functionBody(app, "bool FirmwareApp::hasAuthoritativeTime_(")
            .find("(!standalone_ && timeService_.fromServer()) ||") != std::string::npos);
}

}  // namespace

int main(int argc, char** argv) {
  if (argc != 2) {
    std::printf("usage: board_health_host_tests <firmware dir>\n");
    return 2;
  }
  testVersionThatReachesTheServerStays();
  testVersionThatReachesNothingGoesBack();
  testHungLoopIsNotKept();
  testRestartForServer();
  testStuckTasks();
  testSilentWifi();
  testKey();
  testSources(argv[1]);
  std::printf("board health host tests: %d checks, %d failures\n", gChecks, gFailures);
  return gFailures == 0 ? 0 : 1;
}
