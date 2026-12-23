// Host tests for the sync task's timing rule (src/cloud_timing.h): a button
// press's runtime snapshot is never held for minutes behind one stalled
// network call. Run: firmware/test/host/run.sh
// Argument: the firmware folder (reads the sources that must apply the rule).

#include <cstdio>
#include <fstream>
#include <sstream>
#include <string>

#include "cloud_poll.h"
#include "cloud_timing.h"

namespace {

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

std::string readFile(const std::string& path) {
  std::ifstream in(path);
  std::stringstream buffer;
  buffer << in.rdbuf();
  return buffer.str();
}

size_t count(const std::string& text, const std::string& needle) {
  size_t found = 0;
  for (size_t at = text.find(needle); at != std::string::npos; at = text.find(needle, at + needle.size())) {
    ++found;
  }
  return found;
}

// The text of the function whose definition starts with `signature`, up to the
// next definition at column 0.
std::string functionBody(const std::string& source, const std::string& signature) {
  const size_t start = source.find(signature);
  if (start == std::string::npos) {
    return "";
  }
  const size_t end = source.find("\n}\n", start);
  return source.substr(start, end == std::string::npos ? std::string::npos : end - start);
}

// Rule 1: the values. The framework default handshake timeout (120 s) is what
// held presses for two minutes; one failing call now blocks for well under a
// minute, and a press's upload starts within that plus one retry tick.
void testBudgets() {
  static_assert(CloudTiming::kTlsHandshakeTimeoutS * 1000UL < 120000UL, "below the framework default");
  CHECK(CloudTiming::kTlsHandshakeTimeoutS >= 10);  // a real one takes 4 to more than 5 s
  CHECK(CloudTiming::kTlsHandshakeTimeoutS <= 15);
  CHECK(CloudTiming::kTcpConnectTimeoutMs >= 1000 && CloudTiming::kTcpConnectTimeoutMs <= 10000);
  CHECK(CloudTiming::kTcpConnectTimeoutMs % 1000 == 0);  // WiFiClientSecure::setTimeout takes whole seconds
  CHECK(CloudTiming::kHttpReadTimeoutMs <= 10000);
  CHECK(CloudTiming::kRuntimeSnapshotRetryMs <= 250);
  CHECK(CloudTiming::worstCaseHttpsCallMs() <= 30000);
  // The watchdog must outlast a handshake that computes without a pause.
  CHECK(CloudTiming::kTaskWatchdogS >= 2 * CloudTiming::kTlsHandshakeTimeoutS);
  CHECK(CloudTiming::worstCasePressToUploadStartMs() <= 30500);
}

// Rule 2: every TLS client the sync task uses sets the timeouts, and no call
// sets its own literal timeout that could drift from the rule.
void testSourcesApplyTheRule(const std::string& firmwareDir) {
  const std::string cloud = readFile(firmwareDir + "/src/cloud_client.cpp");
  const std::string realtime = readFile(firmwareDir + "/src/realtime_client.cpp");
  const std::string ota = readFile(firmwareDir + "/src/ota_client.cpp");
  CHECK(!cloud.empty() && !realtime.empty() && !ota.empty());

  const std::string start = functionBody(readFile(firmwareDir + "/src/main.cpp"), "void setup()");
  const size_t watchdog = start.find("esp_task_wdt_init(CloudTiming::kTaskWatchdogS, true)");
  CHECK(watchdog != std::string::npos && watchdog < start.find("gApp.begin()"));

  const std::string httpsSetup = functionBody(cloud, "bool CloudClient::configureSecureHttpClient_(");
  CHECK(httpsSetup.find("setHandshakeTimeout(CloudTiming::kTlsHandshakeTimeoutS)") != std::string::npos);
  const std::string rpc = functionBody(cloud, "bool CloudClient::postRpc_(");
  CHECK(rpc.find("configureSecureHttpClient_(connection->client)") != std::string::npos);
  CHECK(rpc.find("http.setConnectTimeout(CloudTiming::kTcpConnectTimeoutMs)") != std::string::npos);
  CHECK(rpc.find("http.setTimeout(CloudTiming::kHttpReadTimeoutMs)") != std::string::npos);
  // A kept connection never stays open next to an update or the live link.
  CHECK(rpc.find("dropConnection();") != std::string::npos);
  // Every HTTPClient in cloud_client.cpp goes through postRpc_.
  CHECK(count(cloud, "HTTPClient http;") == 1);

  const std::string mqttSetup = functionBody(realtime, "bool RealtimeClient::configureSecureClient_(");
  CHECK(mqttSetup.find("setHandshakeTimeout(CloudTiming::kTlsHandshakeTimeoutS)") != std::string::npos);
  CHECK(mqttSetup.find("setTimeout(CloudTiming::kTcpConnectTimeoutMs / 1000UL)") != std::string::npos);

  const std::string otaSetup = functionBody(ota, "bool OtaClient::configureArtifactClient_(");
  CHECK(otaSetup.find("setHandshakeTimeout(CloudTiming::kTlsHandshakeTimeoutS)") != std::string::npos);
}

// Rule 3: on the sync task a dirty snapshot is tried every retry tick, before
// the command poll and the heartbeat, so a press goes out on the next pass.
void testSnapshotGoesFirst(const std::string& firmwareDir) {
  const std::string app = readFile(firmwareDir + "/src/firmware_app.cpp");
  const std::string header = readFile(firmwareDir + "/src/firmware_app.h");
  CHECK(header.find("snapshotUpload_{CloudTiming::kRuntimeSnapshotRetryMs}") != std::string::npos);
  const std::string sync = functionBody(app, "void FirmwareApp::syncTask_(");
  const size_t flush = sync.rfind("sendDueSnapshot_();");
  const size_t beforeAnswer = sync.find("sendDueSnapshot_();");
  const size_t answer = sync.find("flushPendingCommandAcks_()");
  CHECK(answer != std::string::npos && beforeAnswer < answer && answer < flush);
  const size_t poll = sync.find("pollCommands_();");
  const size_t heartbeat = sync.find("cloudClient_.heartbeat()");
  CHECK(flush != std::string::npos);
  CHECK(poll != std::string::npos && flush < poll);
  CHECK(heartbeat != std::string::npos && flush < heartbeat);

  // A local press marks the snapshot dirty in the same step that changes the
  // board (no settle delay before the upload).
  const size_t toggle = app.find("habitTracker_.queueLocalToggleToday(logicalNow, isDone)");
  CHECK(toggle != std::string::npos);
  const size_t dirty = app.find("markRuntimeSnapshotDirty_();", toggle);
  const size_t print = app.find("Local toggle for", toggle);
  CHECK(dirty != std::string::npos && print != std::string::npos && dirty < print);
}

// Rule 4: how often the server is called (src/cloud_poll.h).
void testPolling() {
  using namespace CloudPoll;
  CHECK(idleWaitMs(0) == 50000);
  CHECK(idleWaitMs(1) == 5000);
  CHECK(idleWaitMs(120) == 120000);
  CHECK(idleWaitMs(86400) == 900000);

  Timer poll(kActivePollMs);
  CHECK(poll.due(0));
  poll.waitFor(1000, idleWaitMs(0), kIdleJitterMs, 5000);  // the longest jitter
  CHECK(!poll.due(1000 + 54999));
  CHECK(poll.due(1000 + 55000));
  CHECK(!poll.due(1000 + 4999, kActivePollMs));
  CHECK(poll.due(1000 + 5000, kActivePollMs));

  // Failures: 5, 10, 20 ... 300 s, never sooner because someone uses the board.
  poll.failed(0, 0);
  CHECK(!poll.due(4999, 0) && poll.due(5000));
  poll.failed(0, 0);
  CHECK(!poll.due(9999, 0) && poll.due(10000));
  for (int i = 0; i < 1000; ++i) {
    poll.failed(0, 0);
  }
  CHECK(!poll.due(299999, 0) && poll.due(300000));
  // The random part takes off at most half.
  uint32_t random = 1;
  for (int i = 0; i < 1000; ++i) {
    random = random * 1664525U + 1013904223U;
    poll.failed(0, random);
    CHECK(!poll.due(149999) && poll.due(300000));
  }
  poll.restart();
  CHECK(poll.due(0));
  poll.failed(0, 0);
  CHECK(poll.due(5000));

  // Across the millis() wrap.
  poll.waitFor(UINT32_MAX - 999, 5000, 0, 0);
  CHECK(!poll.due(3999));
  CHECK(poll.due(4000));
}

void testWaitsForTime() {
  using CloudPoll::waitsForTime;
  CHECK(waitsForTime("apply_device_settings", false, 0));
  CHECK(waitsForTime("set_day_state", false, 59999));
  CHECK(!waitsForTime("apply_device_settings", false, 60000));
  CHECK(!waitsForTime("apply_device_settings", true, 0));
  // Nothing holds these back.
  CHECK(!waitsForTime("factory_reset", false, 0));
  CHECK(!waitsForTime("enter_wifi_recovery", false, 0));
}

// Found on the test board, 2026-12-23: beside the broker's connection a cloud
// call had no memory left, so 2.0.0 took the update request and never fetched it.
void testRoomForTls() {
  using CloudTiming::roomForTls;
  CHECK(roomForTls(120000, 60000));
  CHECK(!roomForTls(120000, 16000));  // free, but in small pieces
  CHECK(!roomForTls(40000, 30000));
}

}  // namespace

int main(int argc, char** argv) {
  if (argc != 2) {
    std::printf("usage: cloud_timing_host_tests <firmware dir>\n");
    return 2;
  }
  const std::string firmwareDir = argv[1];
  testBudgets();
  testSourcesApplyTheRule(firmwareDir);
  testSnapshotGoesFirst(firmwareDir);
  testPolling();
  testRoomForTls();
  testWaitsForTime();
  std::printf("cloud timing host tests: %d checks, %d failures\n", gChecks, gFailures);
  return gFailures == 0 ? 0 : 1;
}
