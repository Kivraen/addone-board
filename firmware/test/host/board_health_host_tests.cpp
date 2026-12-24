// Host tests for when a board helps itself (src/board_health.h): which new
// version stays, and when the board restarts. Each line of the table in
// firmware/DEVELOPING.md, "When the board restarts by itself", is a case here.
// Run: firmware/test/host/run.sh. Argument: the firmware folder.

#include <cstdio>
#include <string>

#include "board_health.h"
#include "cloud_poll.h"
#include "source_text.h"

namespace {

using BoardHealth::Report;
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

// What a call to the server meets.
struct Net {
  bool wifi = true;
  bool secureConnection = true;  // the TLS connection to the server comes about
  int http = 200;                // the answer on it; 0: none in time
  bool keyRefused = false;       // the answer says: unknown key
  bool plainDoor = true;         // the server's port 80 answers as itself
};

const Net kGood{};
const Net kNoWifi{false, false, 0, false, false};
const Net kNoInternet{true, false, 0, false, false};
const Net kLoginPage{true, false, 0, false, false};    // port 80 answers, but sends to itself
const Net kServerSilent{true, true, 0, false, true};   // its front answers, the rest does not
const Net kServerError{true, true, 503, false, true};
const Net kNoRight{true, true, 401, false, true};      // 42501: a right missing in the database
const Net kKeyRefused{true, true, 401, true, true};
const Net kBrokenTls{true, false, 0, false, true};     // this version cannot talk to the server

Report call(const Net& net) {
  const bool accepted = net.secureConnection && net.http >= 200 && net.http < 300;
  return BoardHealth::judge(accepted, !net.secureConnection, net.keyRefused, [&] { return net.plainDoor; });
}

struct Outcome {
  Trial trial;
  uint32_t atMs;
};

// The board after an update, second by second, as OtaClient does it.
template <typename NetAt>
Outcome tryVersion(NetAt netAt, bool loopRuns = true) {
  CloudPoll::Timer retry(5000);
  Report report = Report::None;
  for (uint32_t now = 0; now <= 2 * kHour; now += kSecond) {
    const Net net = netAt(now);
    if (net.wifi && report != Report::Accepted && retry.due(now)) {
      report = call(net);
      if (report != Report::Accepted) retry.failed(now, 0);
    }
    const Trial trial = BoardHealth::trial(now, kWindowMs, loopRuns, net.wifi, report);
    if (trial == Trial::Keep) return {trial, now};
    if (trial == Trial::GoBack) return {call(net) == Report::OurFault ? trial : Trial::Keep, now};
  }
  return {Trial::Wait, 2 * kHour};
}

Outcome tryVersion(const Net& always) {
  return tryVersion([&](uint32_t) { return always; });
}

void testGoodVersionStays() {
  // None of these is the new version's fault: kept, and as soon as before.
  for (const Net& net : {kGood, kNoWifi, kNoInternet, kLoginPage, kServerSilent, kServerError, kNoRight}) {
    const Outcome outcome = tryVersion(net);
    CHECK(outcome.trial == Trial::Keep);
    CHECK(outcome.atMs == kWindowMs);
  }
  // The same, starting or ending at any moment, with a good server otherwise.
  for (const Net& bad : {kNoWifi, kNoInternet, kLoginPage, kServerSilent, kServerError, kNoRight}) {
    for (uint32_t at = 0; at <= 20 * kMinute; at += 7 * kSecond) {
      CHECK(tryVersion([&](uint32_t now) { return now < at ? bad : kGood; }).trial == Trial::Keep);
      CHECK(tryVersion([&](uint32_t now) { return now < at ? kGood : bad; }).trial == Trial::Keep);
    }
  }
  // Wi-Fi that comes and goes.
  CHECK(tryVersion([](uint32_t now) { return now / 10000 % 2 ? kGood : kNoWifi; }).trial == Trial::Keep);
}

void testBrokenVersionGoesBack() {
  for (const Net& net : {kKeyRefused, kBrokenTls}) {
    const Outcome outcome = tryVersion(net);
    CHECK(outcome.trial == Trial::GoBack);
    CHECK(outcome.atMs == BoardHealth::kProofMs);
    // It ends before the quarter of an hour is over: the version stays.
    for (const Net& after : {kGood, kNoWifi, kNoInternet, kServerError}) {
      CHECK(tryVersion([&](uint32_t now) { return now < 14 * kMinute ? net : after; }).trial == Trial::Keep);
    }
  }
}

void testHungLoopIsNotKept() {
  // Neither kept nor given back here: the restart of a stuck loop does that.
  CHECK(tryVersion([](uint32_t) { return kGood; }, false).trial == Trial::Wait);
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
  // The longest honest waits: joining an account, an update over a poor line.
  CHECK(!BoardHealth::loopIsStuck(2 * kMinute, 0));
  CHECK(!BoardHealth::networkIsStuck(2 * kHour, 0));
  CHECK(BoardHealth::networkIsStuck(6 * kHour, 0));
  // Across the wrap of millis() after 49 days.
  CHECK(!BoardHealth::loopIsStuck(500, UINT32_MAX - 500));
  CHECK(!BoardHealth::networkIsStuck(500, UINT32_MAX - 500));
  CHECK(BoardHealth::loopIsStuck(BoardHealth::kLoopStuckMs, UINT32_MAX));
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

  const std::string confirm = functionBody(ota, "bool OtaClient::handlePendingConfirmation_(");
  const size_t trial = confirm.find("BoardHealth::trial(");
  CHECK(trial != std::string::npos && trial < confirm.find("esp_ota_mark_app_valid_cancel_rollback()"));

  // A slow download really waits, so the idle task's watchdog stays quiet.
  const std::string download = functionBody(ota, "bool OtaClient::downloadAndStageRelease_(");
  const size_t stalled = download.find("if (bytesRead == 0) {");
  CHECK(stalled != std::string::npos);
  CHECK(download.substr(stalled, download.find("continue;", stalled) - stalled).find("vTaskDelay(1);") !=
        std::string::npos);

  // Each task watches the other one, also on a board without an account.
  const std::string sync = functionBody(app, "void FirmwareApp::syncTask_(");
  CHECK(sync.find("syncRanAtMs_ = millis();") < sync.find("if (standalone_)"));
  CHECK(sync.find("BoardHealth::loopIsStuck(") < sync.find("if (standalone_)"));
  // A slow start does not count as a loop that stands still.
  const std::string begin = functionBody(app, "void FirmwareApp::begin(");
  const size_t counts = begin.find("loopRanAtMs_ = millis();");
  CHECK(counts != std::string::npos && counts < begin.find("xTaskCreatePinnedToCore(syncTaskEntry_"));
  CHECK(functionBody(app, "void FirmwareApp::tickTracking_(").find("restartIfStuck_();") != std::string::npos);
  const std::string stuck = functionBody(app, "void FirmwareApp::restartIfStuck_(");
  CHECK(stuck.find("!otaClient_.isPendingBootVerification()") < stuck.find("BoardHealth::restartForServer("));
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
  testGoodVersionStays();
  testBrokenVersionGoesBack();
  testHungLoopIsNotKept();
  testRestartForServer();
  testStuckTasks();
  testKey();
  testSources(argv[1]);
  std::printf("board health host tests: %d checks, %d failures\n", gChecks, gFailures);
  return gFailures == 0 ? 0 : 1;
}
