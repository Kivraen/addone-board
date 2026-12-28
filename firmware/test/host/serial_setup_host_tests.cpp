// Host tests for the USB setup commands on the serial channel (R5 S2).
// Run: firmware/test/host/run.sh

#include <cstdio>
#include <cstring>
#include <fstream>
#include <functional>
#include <set>
#include <sstream>
#include <string>
#include <vector>

#include "mini_json.h"
#include "provisioning_codec.h"
#include "serial_setup.h"

namespace {

int gChecks = 0;
int gFailures = 0;
std::string gCurrentTest;

#define CHECK(condition)                                                                       \
  do {                                                                                         \
    ++gChecks;                                                                                 \
    if (!(condition)) {                                                                        \
      ++gFailures;                                                                             \
      std::printf("  FAIL %s: %s (%s:%d)\n", gCurrentTest.c_str(), #condition, __FILE__, __LINE__); \
    }                                                                                          \
  } while (0)

struct TestCase {
  const char* name;
  std::function<void()> body;
};

std::vector<TestCase>& registry() {
  static std::vector<TestCase> tests;
  return tests;
}

struct Registrar {
  Registrar(const char* name, std::function<void()> body) { registry().push_back({name, body}); }
};

#define TEST(name)                                     \
  void name();                                         \
  Registrar registrar_##name(#name, name);             \
  void name()

using SerialSetup::Dispatcher;

// --- Fakes ---------------------------------------------------------------------

struct FakeNetwork {
  std::string ssid;
  int rssi;
  bool secure;
  const char* authMode;
};

struct FakeBoard : SerialSetup::Board, SerialSetup::Scanner, SerialSetup::Output, SerialSetup::Clock {
  // Board
  int prepared = 0;
  int reads = 0;
  std::vector<std::string> calls;  // order of prepareForInfo / readInfo
  std::string uid = "AK_7Q2M9X4K3T8V6P1R5W0Z";
  std::string failure;
  bool standalone = false;
  bool weeklyGoal = true;
  void prepareForInfo() override {
    ++prepared;
    calls.push_back("prepare");
  }
  void readInfo(SerialSetup::BoardInfo& out) override {
    ++reads;
    calls.push_back("read");
    out.hardwareUid = uid.c_str();
    out.identityState = "ready";
    out.identityScheme = "addone-hmac-v1";
    out.identityEnv = "prod";
    out.registered = true;
    out.firmwareVersion = "2.0.0-beta.24";
    out.identityMinFirmwareVersion = "2.0.0-beta.24";
    out.hardwareProfile = "addone-v1";
    out.state = "setup_recovery";
    out.provisioningState = "ready";
    out.pendingClaim = false;
    out.readyForTracking = false;
    out.hasOperatingToken = false;
    out.wifiConnected = false;
    out.timeSet = standalone;
    out.standalone = standalone;
    out.local.habitName = "Read \"10\" pages";
    out.local.timezone = "Europe/Paris";
    out.local.dayReset = "03:30:00";
    out.local.weeklyGoal = weeklyGoal;
    out.local.weeklyTarget = 4;
    out.lastFailureReason = failure.c_str();
  }

  // Scanner
  int starts = 0;
  int releases = 0;
  bool startOk = true;
  int pollResult = SerialSetup::Scanner::kRunning;
  std::vector<FakeNetwork> networks;
  bool start() override {
    ++starts;
    return startOk;
  }
  int polls = 0;
  int poll() override {
    ++polls;
    return pollResult;
  }
  bool entry(int index, SerialSetup::ScanEntry& out) override {
    if (index < 0 || index >= static_cast<int>(networks.size())) return false;
    const FakeNetwork& n = networks[index];
    if (n.ssid.size() > ProvisioningCodec::kSsidMaxBytes) return false;
    std::memcpy(out.ssid, n.ssid.c_str(), n.ssid.size() + 1);
    out.rssi = n.rssi;
    out.secure = n.secure;
    out.authMode = n.authMode;
    return true;
  }
  void release() override { ++releases; }
  int abandons = 0;
  void abandon() override { ++abandons; }
  SerialSetup::ScanConditions scanConditions;
  int conditionReads = 0;
  void conditions(SerialSetup::ScanConditions& out) override {
    ++conditionReads;
    out = scanConditions;
  }

  // Output: every call is one answer.
  std::vector<std::string> writes;
  void writeLine(const char* data, size_t length) override { writes.push_back(std::string(data, length)); }

  // Clock
  uint32_t now = 1000;
  uint32_t nowMs() override { return now; }
};

struct FakeProvisioner : SerialSetup::Provisioner {
  std::vector<ProvisioningCodec::ProvisionRequest> requests;
  SerialSetup::ProvisionReply reply;
  bool cancelAvailable = true;
  bool cancelResult = true;
  int cancels = 0;
  FakeProvisioner() {
    reply.accepted = true;
    reply.nextStep = "connect_to_cloud";
    reply.message = "Provisioning accepted.";
  }
  SerialSetup::ProvisionReply provision(const ProvisioningCodec::ProvisionRequest& request) override {
    requests.push_back(request);
    return reply;
  }
  bool cancel(bool& available) override {
    ++cancels;
    available = cancelAvailable;
    return cancelResult;
  }
};

struct FakeLocalSetup : LocalSetup::Port {
  std::vector<LocalSetup::Request> requests;
  LocalSetup::Reply answer;
  void setUpLocally(const LocalSetup::Request& request, LocalSetup::Reply& reply) override {
    requests.push_back(request);
    reply = answer;
  }
};

struct Rig {
  explicit Rig(bool scanEnabled = true) : dispatcher(board, board, board, board, scanEnabled) {}
  FakeBoard board;
  Dispatcher dispatcher;
  std::vector<std::string> qaLines;

  void feed(const std::string& bytes) {
    for (char ch : bytes) {
      if (dispatcher.push(static_cast<uint8_t>(ch)) == Dispatcher::Route::Qa) {
        qaLines.push_back(dispatcher.qaLine());
      }
    }
  }
};

// The host side's encoder (lib/setup/serial-protocol.ts encodeCommand):
// P + ,"tx":{"len":N,"crc32":"xxxxxxxx"}}
std::string withCheck(const std::string& object) {
  const std::string covered = object.substr(0, object.size() - 1);
  const uint32_t crc = ProvisioningCodec::crc32(reinterpret_cast<const uint8_t*>(covered.data()), covered.size());
  char tail[64];
  std::snprintf(tail, sizeof(tail), ",\"tx\":{\"len\":%zu,\"crc32\":\"%08x\"}}", covered.size(), crc);
  return covered + tail;
}

std::string crcHex(const std::string& line) {
  char hex[16];
  std::snprintf(hex, sizeof(hex), "%08x",
                ProvisioningCodec::crc32(reinterpret_cast<const uint8_t*>(line.data()), line.size()));
  return hex;
}

// An answer is exactly "\n" + one JSON object + "\n".
bool isOneLine(const std::string& write) {
  if (write.size() < 3 || write.front() != '\n' || write.back() != '\n') return false;
  return write.find('\n', 1) == write.size() - 1;
}

MiniJson::Value answer(const std::string& write) {
  return MiniJson::Parser(write.substr(1, write.size() - 2)).parse();
}

std::string fromHex(const std::string& hex) {
  std::string out;
  for (size_t i = 0; i + 1 < hex.size(); i += 2) out += static_cast<char>(std::stoi(hex.substr(i, 2), nullptr, 16));
  return out;
}

std::string gVectorPath = "test/vectors/setup_serial_v1.json";

MiniJson::Value loadVectors() {
  std::ifstream file(gVectorPath, std::ios::binary);
  std::stringstream text;
  text << file.rdbuf();
  return MiniJson::Parser(text.str()).parse();
}

const MiniJson::Value* vectorFor(const MiniJson::Value& vectors, const std::string& cmd) {
  for (const MiniJson::Value& item : vectors["commands"].items) {
    if (item["cmd"].str() == cmd) return &item;
  }
  return nullptr;
}

// --- Tests ---------------------------------------------------------------------

TEST(setup_info_from_the_shared_vector_is_answered_with_its_echo) {
  const MiniJson::Value vectors = loadVectors();
  const MiniJson::Value* item = vectorFor(vectors, "setup_info");
  CHECK(item != nullptr);
  if (!item) return;
  Rig rig;
  rig.feed(fromHex((*item)["line_hex"].str()) + "\n");
  CHECK(rig.board.writes.size() == 1);
  CHECK(rig.qaLines.empty());
  if (rig.board.writes.size() != 1) return;
  CHECK(isOneLine(rig.board.writes[0]));
  const MiniJson::Value a = answer(rig.board.writes[0]);
  CHECK(a["type"].str() == "setup_response");
  CHECK(a["id"].str() == (*item)["id"].str());
  CHECK(a["cmd"].str() == "setup_info");
  CHECK(a["ok"].boolean);
  CHECK(a["rx"]["len"].u64() == (*item)["rx_len"].u64());
  CHECK(a["rx"]["crc32"].str() == (*item)["rx_crc32"].str());
  CHECK(a["result"]["hardware_uid"].str() == rig.board.uid);
  CHECK(a["result"]["identity_scheme"].str() == "addone-hmac-v1");
  CHECK(a["result"]["firmware_version"].str() == "2.0.0-beta.24");
  CHECK(a["result"]["state"].str() == "setup_recovery");
  CHECK(a["result"]["protocol"].u64() == 1);
}

TEST(setup_info_reports_exactly_the_design_fields) {
  Rig rig;
  rig.feed(withCheck("{\"cmd\":\"setup_info\",\"id\":\"i-1\"}") + "\n");
  CHECK(rig.board.writes.size() == 1);
  if (rig.board.writes.size() != 1) return;
  const MiniJson::Value result = answer(rig.board.writes[0])["result"];
  // Design 2.3, setup_info. Nothing else: no field can carry a secret.
  const std::set<std::string> expected = {
      "hardware_uid",      "identity_state",     "identity_scheme",        "identity_env",
      "registered",        "firmware_version",   "identity_min_firmware_version", "hardware_profile",
      "state",             "provisioning_state", "pending_claim",          "ready_for_tracking",
      "has_operating_token", "wifi_connected",   "last_failure_reason",    "protocol",
      "time_set",          "rtc_present",        "standalone",             "local",
  };
  std::set<std::string> actual;
  for (const auto& field : result.fields) actual.insert(field.first);
  CHECK(actual == expected);
  CHECK(result["last_failure_reason"].type == MiniJson::Value::Type::Null);
  CHECK(result["registered"].type == MiniJson::Value::Type::Bool);
}

TEST(setup_info_prepares_the_radio_and_identity_before_reading) {
  Rig rig;
  rig.feed(withCheck("{\"cmd\":\"setup_info\",\"id\":\"i-1\"}") + "\n");
  CHECK(rig.board.calls.size() == 2);
  if (rig.board.calls.size() == 2) {
    CHECK(rig.board.calls[0] == "prepare");
    CHECK(rig.board.calls[1] == "read");
  }
}

TEST(a_damaged_line_is_refused_and_nothing_is_applied) {
  Rig rig;
  std::string line = withCheck("{\"cmd\":\"setup_info\",\"id\":\"d-1\"}");
  line[line.find("d-1") + 2] = '7';  // one byte changed in transit
  rig.feed(line + "\n");
  CHECK(rig.board.prepared == 0);
  CHECK(rig.board.reads == 0);
  CHECK(rig.board.writes.size() == 1);
  if (rig.board.writes.size() != 1) return;
  CHECK(isOneLine(rig.board.writes[0]));
  const MiniJson::Value a = answer(rig.board.writes[0]);
  CHECK(!a["ok"].boolean);
  CHECK(a["error"].str() == "check_mismatch");
  CHECK(a["rx"]["len"].u64() == line.size());
  CHECK(a["rx"]["crc32"].str() == crcHex(line));
  CHECK(!a.has("result"));
}

TEST(a_line_without_its_check_is_refused) {
  Rig rig;
  rig.feed("{\"cmd\":\"setup_info\",\"id\":\"m-1\"}\n");
  CHECK(rig.board.reads == 0);
  CHECK(rig.board.writes.size() == 1);
  if (rig.board.writes.size() != 1) return;
  const MiniJson::Value a = answer(rig.board.writes[0]);
  CHECK(a["error"].str() == "check_missing");
  CHECK(a["id"].str() == "m-1");
}

TEST(a_setup_command_corrupted_into_another_name_is_still_refused) {
  Rig rig;
  std::string line = withCheck("{\"cmd\":\"setup_info\",\"id\":\"c-1\"}");
  line[8] = 'q';  // "qetup_info": not setup_*, but the setup check fails
  rig.feed(line + "\n");
  CHECK(rig.qaLines.empty());
  CHECK(rig.board.writes.size() == 1);
  if (rig.board.writes.size() == 1) {
    CHECK(!answer(rig.board.writes[0])["ok"].boolean);
    CHECK(answer(rig.board.writes[0])["id"].str() == "c-1");
  }
}

TEST(broken_json_meant_as_setup_gets_an_explicit_error_with_its_id) {
  Rig rig;
  std::string line = withCheck("{\"cmd\":\"setup_info\",\"id\":\"b-1\"}");
  line.erase(line.find("\"len\""), 1);  // a lost byte breaks the JSON
  rig.feed(line + "\n");
  CHECK(rig.qaLines.empty());
  CHECK(rig.board.writes.size() == 1);
  if (rig.board.writes.size() != 1) return;
  const MiniJson::Value a = answer(rig.board.writes[0]);
  CHECK(a["error"].str() == "invalid_command");
  CHECK(a["id"].str() == "b-1");
  CHECK(a["rx"]["len"].u64() == line.size());
}

TEST(an_overlong_setup_line_is_refused_with_line_too_long) {
  Rig rig;
  const std::string line = "{\"cmd\":\"setup_provision\",\"id\":\"o-1\",\"pad\":\"" + std::string(1100, 'p') + "\"}";
  rig.feed(line + "\n");
  CHECK(rig.qaLines.empty());
  CHECK(rig.board.writes.size() == 1);
  if (rig.board.writes.size() != 1) return;
  CHECK(isOneLine(rig.board.writes[0]));
  const MiniJson::Value a = answer(rig.board.writes[0]);
  CHECK(a["error"].str() == "line_too_long");
  CHECK(a["id"].str() == "o-1");
  CHECK(a["rx"]["len"].u64() == line.size());
  CHECK(a["rx"]["crc32"].str() == crcHex(line));
  // The next line is read normally.
  rig.feed(withCheck("{\"cmd\":\"setup_info\",\"id\":\"o-2\"}") + "\n");
  CHECK(rig.board.writes.size() == 2);
  if (rig.board.writes.size() == 2) CHECK(answer(rig.board.writes[1])["ok"].boolean);
}

TEST(provision_and_cancel_answer_not_available_and_echo_no_secret) {
  const MiniJson::Value vectors = loadVectors();
  const MiniJson::Value* item = vectorFor(vectors, "setup_provision");
  CHECK(item != nullptr);
  if (!item) return;
  Rig rig;
  rig.feed(fromHex((*item)["line_hex"].str()) + "\n");
  rig.feed(withCheck("{\"cmd\":\"setup_cancel\",\"id\":\"x-1\"}") + "\n");
  CHECK(rig.board.writes.size() == 2);
  CHECK(rig.qaLines.empty());
  if (rig.board.writes.size() != 2) return;
  const MiniJson::Value a = answer(rig.board.writes[0]);
  CHECK(!a["ok"].boolean);
  CHECK(a["cmd"].str() == "setup_provision");
  CHECK(a["error"].str() == "not_available");
  CHECK(a["id"].str() == (*item)["id"].str());
  CHECK(a["rx"]["len"].u64() == (*item)["rx_len"].u64());
  CHECK(a["rx"]["crc32"].str() == (*item)["rx_crc32"].str());
  CHECK(answer(rig.board.writes[1])["error"].str() == "not_available");
  CHECK(answer(rig.board.writes[1])["cmd"].str() == "setup_cancel");
  for (const std::string& write : rig.board.writes) {
    CHECK(write.find("tok") == std::string::npos);
    CHECK(write.find("p\xc3\xa4sswort") == std::string::npos);
    CHECK(write.find("p\xc3\xa4ssw\xc3\xb6rd1") == std::string::npos);
    CHECK(write.find("Caf") == std::string::npos);
  }
  CHECK(rig.board.reads == 0);
  CHECK(rig.board.starts == 0);
  CHECK(rig.dispatcher.lineBuffersClear());  // the password is gone from memory
}

TEST(provision_reaches_the_provisioner_with_the_v1_fields_and_is_wiped) {
  const MiniJson::Value vectors = loadVectors();
  const MiniJson::Value* item = vectorFor(vectors, "setup_provision");
  CHECK(item != nullptr);
  if (!item) return;
  Rig rig;
  FakeProvisioner provisioner;
  rig.dispatcher.setProvisioner(&provisioner);
  rig.feed(fromHex((*item)["line_hex"].str()) + "\n");
  CHECK(provisioner.requests.size() == 1);
  CHECK(rig.board.writes.size() == 1);
  if (provisioner.requests.size() != 1 || rig.board.writes.size() != 1) return;
  const ProvisioningCodec::ProvisionRequest& r = provisioner.requests[0];
  CHECK(std::string(r.claimToken) == "tok \"x\"\\");
  CHECK(std::string(r.onboardingSessionId) == "11111111-2222-4333-8444-555555555555");
  CHECK(std::string(r.wifiSsid) == "Caf\xc3\xa9 \xe2\x98\x95");
  CHECK(std::string(r.wifiPassword) == "p\xc3\xa4ssw\xc3\xb6rd1");
  const MiniJson::Value a = answer(rig.board.writes[0]);
  CHECK(a["ok"].boolean);
  CHECK(a["cmd"].str() == "setup_provision");
  CHECK(a["id"].str() == (*item)["id"].str());
  CHECK(a["result"]["accepted"].boolean);
  CHECK(a["result"]["next_step"].str() == "connect_to_cloud");
  CHECK(a["result"]["message"].str() == "Provisioning accepted.");
  CHECK(a["rx"]["len"].u64() == (*item)["rx_len"].u64());
  CHECK(a["rx"]["crc32"].str() == (*item)["rx_crc32"].str());
  CHECK(rig.board.writes[0].find("tok") == std::string::npos);
  CHECK(rig.board.writes[0].find("p\xc3\xa4ssw\xc3\xb6rd1") == std::string::npos);
  CHECK(rig.dispatcher.lineBuffersClear());  // line and parsed request both wiped
}

TEST(provision_refusals_and_bad_payloads_answer_ok_false) {
  Rig rig;
  FakeProvisioner provisioner;
  rig.dispatcher.setProvisioner(&provisioner);
  provisioner.reply.error = "busy";
  provisioner.reply.message = "The board is being set up from another device.";
  const std::string body =
      "{\"cmd\":\"setup_provision\",\"id\":\"p-1\",\"schema_version\":1,\"claim_token\":\"t\","
      "\"onboarding_session_id\":\"11111111-2222-4333-8444-555555555555\",\"wifi_ssid\":\"Net\","
      "\"wifi_password\":\"secretpw\"}";
  rig.feed(withCheck(body) + "\n");
  CHECK(rig.board.writes.size() == 1);
  if (rig.board.writes.size() == 1) {
    const MiniJson::Value a = answer(rig.board.writes[0]);
    CHECK(!a["ok"].boolean);
    CHECK(a["error"].str() == "busy");
    CHECK(a["message"].str() == "The board is being set up from another device.");
  }
  // A payload the codec refuses never reaches the provisioner.
  const std::string noToken =
      "{\"cmd\":\"setup_provision\",\"id\":\"p-2\",\"schema_version\":1,"
      "\"onboarding_session_id\":\"11111111-2222-4333-8444-555555555555\",\"wifi_ssid\":\"Net\"}";
  rig.feed(withCheck(noToken) + "\n");
  CHECK(provisioner.requests.size() == 1);
  CHECK(rig.board.writes.size() == 2);
  if (rig.board.writes.size() == 2) {
    const MiniJson::Value a = answer(rig.board.writes[1]);
    CHECK(a["error"].str() == "invalid_payload");
    CHECK(a["message"].str() == ProvisioningCodec::errorMessage(ProvisioningCodec::Error::ClaimTokenMissing));
    CHECK(a["id"].str() == "p-2");
  }
  for (const std::string& write : rig.board.writes) CHECK(write.find("secretpw") == std::string::npos);
  CHECK(rig.dispatcher.lineBuffersClear());
}

TEST(info_gives_the_settings_only_of_a_board_without_an_account) {
  Rig rig;
  rig.feed(withCheck("{\"cmd\":\"setup_info\",\"id\":\"i-1\"}") + "\n");
  rig.board.standalone = true;
  rig.feed(withCheck("{\"cmd\":\"setup_info\",\"id\":\"i-2\"}") + "\n");
  rig.board.weeklyGoal = false;
  rig.feed(withCheck("{\"cmd\":\"setup_info\",\"id\":\"i-3\"}") + "\n");
  CHECK(rig.board.writes.size() == 3);
  if (rig.board.writes.size() != 3) return;
  const MiniJson::Value owned = answer(rig.board.writes[0])["result"];
  CHECK(!owned["standalone"].boolean);
  CHECK(owned["local"].type == MiniJson::Value::Type::Null);
  const MiniJson::Value local = answer(rig.board.writes[1])["result"]["local"];
  CHECK(local["habit_name"].str() == "Read \"10\" pages");
  CHECK(local["timezone"].str() == "Europe/Paris");
  CHECK(local["day_reset"].str() == "03:30");
  CHECK(local["recipe"].str() == "weekly_goal");
  CHECK(local["weekly_target"].u64() == 4);
  const MiniJson::Value simple = answer(rig.board.writes[2])["result"]["local"];
  CHECK(simple["recipe"].str() == "simple");
  CHECK(simple["weekly_target"].type == MiniJson::Value::Type::Null);
}

const char kLocalBody[] =
    "\"schema_version\":1,\"utc\":1797897600,\"timezone\":\"Asia/Kolkata\",\"day_reset\":\"04:00\","
    "\"habit_name\":\"Caf\\u00e9\"";

std::string localLine(const std::string& rest) {
  return withCheck("{\"cmd\":\"setup_local\",\"id\":\"l-1\"," + rest + "}") + "\n";
}

TEST(local_setup_reaches_the_board_and_reports_the_day) {
  Rig rig;
  FakeLocalSetup local;
  local.answer.keepsTime = true;
  std::strcpy(local.answer.today, "2026-12-22");
  rig.feed(localLine(std::string(kLocalBody) + ",\"recipe\":\"simple\""));  // no port yet
  rig.dispatcher.setLocalSetup(&local);
  rig.feed(localLine(std::string(kLocalBody) + ",\"recipe\":\"weekly_goal\",\"weekly_target\":3"));
  rig.feed(localLine(std::string(kLocalBody) + ",\"recipe\":\"simple\""));
  local.answer.error = "has_account";
  local.answer.message = "Owned.";
  rig.feed(localLine(std::string(kLocalBody) + ",\"recipe\":\"simple\""));
  CHECK(rig.board.writes.size() == 4);
  CHECK(local.requests.size() == 3);
  if (rig.board.writes.size() != 4 || local.requests.size() != 3) return;
  CHECK(answer(rig.board.writes[0])["error"].str() == "not_available");
  CHECK(local.requests[0].utc == 1797897600);
  CHECK(std::string(local.requests[0].habitName) == "Caf\xc3\xa9");
  CHECK(std::string(local.requests[0].timezone) == "Asia/Kolkata");
  CHECK(std::string(local.requests[0].dayReset) == "04:00");
  CHECK(local.requests[0].weeklyGoal);
  CHECK(local.requests[0].weeklyTarget == 3);
  CHECK(!local.requests[1].weeklyGoal);
  CHECK(local.requests[1].weeklyTarget == 0);
  CHECK(!local.requests[1].confirmDate);
  const MiniJson::Value a = answer(rig.board.writes[1]);
  CHECK(a["ok"].boolean);
  CHECK(a["cmd"].str() == "setup_local");
  CHECK(a["result"]["keeps_time"].boolean);
  CHECK(a["result"]["today"].str() == "2026-12-22");
  CHECK(!answer(rig.board.writes[3])["ok"].boolean);
  CHECK(answer(rig.board.writes[3])["error"].str() == "has_account");
  CHECK(answer(rig.board.writes[3])["message"].str() == "Owned.");
}

struct FakeHome : SerialSetup::Home {
  bool readHome(SerialSetup::HomeInfo& out) override {
    out = info;
    return known;
  }
  SerialSetup::HomeInfo info;
  bool known = true;
};

TEST(home_answers_with_the_address_and_a_key) {
  Rig rig;
  FakeHome home;
  const std::string line = withCheck("{\"cmd\":\"setup_home\",\"id\":\"h-1\"}") + "\n";
  rig.feed(line);  // no port
  rig.dispatcher.setHome(&home);
  home.info.name = "addone-0042.local";
  rig.feed(line);
  home.info.network = "Caf\xc3\xa9 \"2\"";
  home.info.address = "192.168.1.23";
  std::strcpy(home.info.key, "0123456789abcdef0123456789abcdef");
  rig.feed(line);
  home.known = false;
  rig.feed(line);
  rig.feed("{\"cmd\":\"setup_home\",\"id\":\"h-2\"}\n");  // no check: nothing given
  CHECK(rig.board.writes.size() == 5);
  if (rig.board.writes.size() != 5) return;
  CHECK(answer(rig.board.writes[0])["error"].str() == "not_available");
  const MiniJson::Value away = answer(rig.board.writes[1])["result"], here = answer(rig.board.writes[2])["result"];
  CHECK(away["network"].str().empty() && away["address"].str().empty() && away["key"].str().empty());
  CHECK(away["name"].str() == "addone-0042.local");
  CHECK(here["network"].str() == "Caf\xc3\xa9 \"2\"" && here["address"].str() == "192.168.1.23");
  CHECK(here["key"].str() == "0123456789abcdef0123456789abcdef");
  CHECK(answer(rig.board.writes[3])["error"].str() == "not_available");
  CHECK(!answer(rig.board.writes[4])["ok"].boolean);
}

TEST(local_setup_passes_on_that_the_date_is_right) {
  Rig rig;
  FakeLocalSetup local;
  rig.dispatcher.setLocalSetup(&local);
  for (const char* value : {"true", "false", "null", "1", "\"true\""}) {
    rig.feed(localLine(std::string(kLocalBody) + ",\"recipe\":\"simple\",\"confirm_date\":" + value));
  }
  CHECK(local.requests.size() == 2);
  if (local.requests.size() != 2) return;
  CHECK(local.requests[0].confirmDate && !local.requests[1].confirmDate);
  CHECK(LocalSetup::minutesOfDay("23:59") == 1439 && LocalSetup::minutesOfDay("04:05") == 245);
}

TEST(local_setup_refuses_anything_incomplete) {
  const std::string schema = "\"schema_version\":1,";
  const std::string utc = "\"utc\":1797897600,";
  const std::string zone = "\"timezone\":\"UTC\",";
  const std::string reset = "\"day_reset\":\"00:00\",";
  const std::string name = "\"habit_name\":\"Run\",";
  const std::string simple = "\"recipe\":\"simple\"";
  const std::string goal = "\"recipe\":\"weekly_goal\"";
  const std::vector<std::string> bodies = {
      utc + zone + reset + name + simple,
      "\"schema_version\":2," + utc + zone + reset + name + simple,
      schema + zone + reset + name + simple,
      schema + "\"utc\":-5," + zone + reset + name + simple,
      schema + "\"utc\":1.5e9," + zone + reset + name + simple,
      schema + "\"utc\":\"1797897600\"," + zone + reset + name + simple,
      schema + utc + reset + name + simple,
      schema + utc + zone + name + simple,
      schema + utc + zone + "\"day_reset\":\"24:00\"," + name + simple,
      schema + utc + zone + "\"day_reset\":\"03:60\"," + name + simple,
      schema + utc + zone + "\"day_reset\":\"3:00\"," + name + simple,
      schema + utc + zone + reset + simple,
      schema + utc + zone + reset + "\"habit_name\":\"\"," + simple,
      schema + utc + zone + reset + "\"habit_name\":\"a\\nb\"," + simple,
      schema + utc + zone + reset + "\"habit_name\":\"" + std::string(64, 'x') + "\"," + simple,
      schema + utc + zone + reset + name + "\"recipe\":\"monthly\"",
      schema + utc + zone + reset + name + goal,
      schema + utc + zone + reset + name + goal + ",\"weekly_target\":0",
      schema + utc + zone + reset + name + goal + ",\"weekly_target\":8",
      schema + utc + zone + reset + name + simple + ",\"weekly_target\":3",
      schema + utc + zone + reset + name + name + simple,
  };
  for (const std::string& body : bodies) {
    Rig rig;
    FakeLocalSetup local;
    rig.dispatcher.setLocalSetup(&local);
    rig.feed(localLine(body));
    CHECK(local.requests.empty());
    CHECK(rig.board.writes.size() == 1 && answer(rig.board.writes[0])["error"].str() == "invalid_payload");
  }
  Rig rig;
  FakeLocalSetup local;
  rig.dispatcher.setLocalSetup(&local);
  rig.feed(localLine(schema + utc + zone + reset + "\"habit_name\":\"" + std::string(63, 'x') + "\"," + simple));
  CHECK(local.requests.size() == 1);
}

TEST(cancel_answers_cancelled_or_busy) {
  Rig rig;
  FakeProvisioner provisioner;
  rig.dispatcher.setProvisioner(&provisioner);
  rig.feed(withCheck("{\"cmd\":\"setup_cancel\",\"id\":\"c-1\"}") + "\n");
  provisioner.cancelResult = false;
  rig.feed(withCheck("{\"cmd\":\"setup_cancel\",\"id\":\"c-2\"}") + "\n");
  provisioner.cancelAvailable = false;
  rig.feed(withCheck("{\"cmd\":\"setup_cancel\",\"id\":\"c-3\"}") + "\n");
  CHECK(provisioner.cancels == 3);
  CHECK(rig.board.writes.size() == 3);
  if (rig.board.writes.size() != 3) return;
  CHECK(answer(rig.board.writes[0])["ok"].boolean);
  CHECK(answer(rig.board.writes[0])["result"]["cancelled"].boolean);
  CHECK(answer(rig.board.writes[1])["ok"].boolean);
  CHECK(!answer(rig.board.writes[1])["result"]["cancelled"].boolean);
  CHECK(!answer(rig.board.writes[2])["ok"].boolean);
  CHECK(answer(rig.board.writes[2])["error"].str() == "busy");
}

TEST(event_lines_are_one_json_line_with_only_the_given_fields) {
  char out[256];
  size_t n = SerialSetup::writeEvent(out, sizeof(out), "wifi_failed", "wrong_password", true, true, 202, "");
  CHECK(n > 0);
  std::string line(out, n);
  CHECK(isOneLine(line));
  MiniJson::Value e = answer(line);
  CHECK(e["type"].str() == "setup_event");
  CHECK(e["event"].str() == "wifi_failed");
  CHECK(e["reason"].str() == "wrong_password");
  CHECK(e["final"].boolean);
  CHECK(e["wifi_reason"].u64() == 202);
  std::set<std::string> fields;
  for (const auto& field : e.fields) fields.insert(field.first);
  CHECK(fields == std::set<std::string>({"type", "event", "reason", "final", "wifi_reason"}));

  n = SerialSetup::writeEvent(out, sizeof(out), "claim_failed", "claim_refused", true, true, 0,
                              "Quote \" in message");
  line.assign(out, n);
  e = answer(line);
  CHECK(e["reason"].str() == "claim_refused");
  CHECK(e["message"].str() == "Quote \" in message");
  fields.clear();
  for (const auto& field : e.fields) fields.insert(field.first);
  CHECK(fields.count("wifi_reason") == 0);

  n = SerialSetup::writeEvent(out, sizeof(out), "wifi_connecting", "", false, false, 0, "");
  line.assign(out, n);
  e = answer(line);
  fields.clear();
  for (const auto& field : e.fields) fields.insert(field.first);
  CHECK(fields == std::set<std::string>({"type", "event"}));

  CHECK(SerialSetup::writeEvent(out, 20, "wifi_connecting", "", false, false, 0, "") == 0);  // does not fit
}

TEST(a_damaged_provision_line_never_reaches_the_qa_channel) {
  const MiniJson::Value vectors = loadVectors();
  const MiniJson::Value* item = vectorFor(vectors, "setup_provision");
  if (!item) return;
  std::string line = fromHex((*item)["line_hex"].str());
  line.erase(40, 3);  // JSON broken, the password still in the line
  Rig rig;
  rig.feed(line + "\n");
  CHECK(rig.qaLines.empty());
  CHECK(rig.board.writes.size() == 1);
  if (rig.board.writes.size() == 1) {
    CHECK(rig.board.writes[0].find("p\xc3\xa4ssw\xc3\xb6rd1") == std::string::npos);
  }
  // Neither buffer keeps the line once it is answered.
  CHECK(rig.dispatcher.lineBuffersClear());
}

TEST(unknown_setup_command_is_answered) {
  Rig rig;
  rig.feed(withCheck("{\"cmd\":\"setup_reboot\",\"id\":\"u-1\"}") + "\n");
  CHECK(rig.board.writes.size() == 1);
  if (rig.board.writes.size() == 1) {
    CHECK(answer(rig.board.writes[0])["error"].str() == "unknown_command");
    CHECK(answer(rig.board.writes[0])["id"].str() == "u-1");
  }
}

TEST(qa_lines_reach_the_bench_channel_exactly_as_before) {
  Rig rig;
  // The bench tool's commands: no setup answer, passed through as read.
  const std::vector<std::string> bench = {
      "{\"id\":\"q1\",\"cmd\":\"qa_status\"}",
      "{\"id\":\"q2\",\"cmd\":\"device_info\"}",
      "{\"id\":\"q3\",\"cmd\":\"led_test\",\"pattern\":\"white\"}",
      "{\"id\":\"q4\",\"cmd\":\"rtc_set\",\"epoch\":1765000000}",
      "{\"id\":\"q5\",\"cmd\":\"wipe\",\"confirm\":\"wipe\"}",
      "{\"cmd\":\"qa_exit\",\"id\":\"q6\"}",
  };
  for (const std::string& line : bench) rig.feed(line + "\n");
  CHECK(rig.qaLines == bench);
  CHECK(rig.board.writes.empty());

  // The old reader's rules: '\r' dropped anywhere, empty lines skipped,
  // 512 characters kept, broken JSON passed on (the QA path answers it).
  rig.qaLines.clear();
  rig.feed("{\"id\":\"a\",\r\"cmd\":\"qa_status\"}\r\n");
  rig.feed("\n\r\n\r\r\n");
  rig.feed("not json\n");
  const std::string longLine = "{\"id\":\"l\",\"cmd\":\"qa_status\",\"x\":\"" + std::string(600, 'x') + "\"}";
  rig.feed(longLine + "\n");
  const std::string hugeLine = "{\"id\":\"h\",\"cmd\":\"qa_status\",\"x\":\"" + std::string(1500, 'y') + "\"}";
  rig.feed(hugeLine + "\n");
  CHECK(rig.qaLines.size() == 4);
  if (rig.qaLines.size() == 4) {
    CHECK(rig.qaLines[0] == "{\"id\":\"a\",\"cmd\":\"qa_status\"}");
    CHECK(rig.qaLines[1] == "not json");
    CHECK(rig.qaLines[2] == longLine.substr(0, 512));
    CHECK(rig.qaLines[3] == hugeLine.substr(0, 512));
  }
  CHECK(rig.board.writes.empty());
}

TEST(qa_and_setup_lines_interleave) {
  Rig rig;
  rig.feed("{\"id\":\"q1\",\"cmd\":\"qa_status\"}\n");
  rig.feed(withCheck("{\"cmd\":\"setup_info\",\"id\":\"s1\"}") + "\n");
  rig.feed("{\"id\":\"q2\",\"cmd\":\"qa_status\"}\n");
  CHECK(rig.qaLines.size() == 2);
  CHECK(rig.board.writes.size() == 1);
  if (rig.qaLines.size() == 2) CHECK(rig.qaLines[1] == "{\"id\":\"q2\",\"cmd\":\"qa_status\"}");
}

TEST(lines_split_into_single_bytes_and_crlf_endings_work) {
  Rig rig;
  const std::string line = withCheck("{\"cmd\":\"setup_info\",\"id\":\"crlf\"}");
  rig.feed(line + "\r\n");
  CHECK(rig.board.writes.size() == 1);
  if (rig.board.writes.size() == 1) {
    const MiniJson::Value a = answer(rig.board.writes[0]);
    CHECK(a["ok"].boolean);
    CHECK(a["rx"]["len"].u64() == line.size());  // the '\r' before '\n' is not part of the line
  }
}

TEST(a_repeated_setup_info_is_answered_again) {
  Rig rig;
  const std::string line = withCheck("{\"cmd\":\"setup_info\",\"id\":\"r-1\"}");
  rig.feed(line + "\n" + line + "\n");
  CHECK(rig.board.writes.size() == 2);
  if (rig.board.writes.size() == 2) CHECK(rig.board.writes[0] == rig.board.writes[1]);
}

TEST(info_strings_are_escaped) {
  Rig rig;
  rig.board.failure = "bad \"pass\"\\\n\x01";
  rig.feed(withCheck("{\"cmd\":\"setup_info\",\"id\":\"e-1\"}") + "\n");
  CHECK(rig.board.writes.size() == 1);
  if (rig.board.writes.size() != 1) return;
  CHECK(isOneLine(rig.board.writes[0]));
  CHECK(rig.board.writes[0].find("\"last_failure_reason\":\"bad \\\"pass\\\"\\\\\\n\\u0001\"") != std::string::npos);
}

TEST(scan_is_asynchronous_and_answers_when_done) {
  Rig rig;
  rig.feed(withCheck("{\"cmd\":\"setup_scan\",\"id\":\"s-1\"}") + "\n");
  CHECK(rig.board.starts == 1);
  CHECK(rig.board.writes.empty());  // nothing yet: push() never waits for the radio
  rig.dispatcher.tick();
  CHECK(rig.board.writes.empty());
  CHECK(rig.dispatcher.scanPending());

  rig.board.networks = {
      {"Home", -70, true, "wpa2"},
      {"", -30, true, "wpa2"},         // hidden: skipped
      {"Cafe \"Q\"", -40, false, "open"},
      {"Home", -50, true, "wpa2"},     // the same name, stronger: kept once
  };
  rig.board.pollResult = static_cast<int>(rig.board.networks.size());
  rig.dispatcher.tick();
  CHECK(!rig.dispatcher.scanPending());
  CHECK(rig.board.releases == 1);
  CHECK(rig.board.writes.size() == 1);
  if (rig.board.writes.size() != 1) return;
  CHECK(isOneLine(rig.board.writes[0]));
  const MiniJson::Value a = answer(rig.board.writes[0]);
  CHECK(a["id"].str() == "s-1");
  CHECK(a["cmd"].str() == "setup_scan");
  CHECK(a["ok"].boolean);
  CHECK(a.has("rx"));
  const MiniJson::Value& networks = a["result"]["networks"];
  CHECK(networks.items.size() == 2);
  if (networks.items.size() == 2) {
    CHECK(networks.items[0]["ssid"].str() == "Cafe \"Q\"");
    CHECK(!networks.items[0]["secure"].boolean);
    CHECK(networks.items[0]["auth_mode"].str() == "open");
    CHECK(networks.items[1]["ssid"].str() == "Home");
    CHECK(networks.items[1]["rssi"].text == "-50");
  }
  CHECK(!a["result"]["truncated"].boolean);
  CHECK(a["result"]["schema_version"].u64() == 1);
}

TEST(scan_keeps_the_strongest_twenty_and_fits_one_line) {
  Rig rig;
  for (int i = 0; i < 40; ++i) {
    // 32-byte names full of characters that need escaping.
    std::string name = "N" + std::to_string(i) + std::string(30, '\x01');
    name.resize(32);
    rig.board.networks.push_back({name, -90 + i, true, "wpa2"});
  }
  rig.feed(withCheck("{\"cmd\":\"setup_scan\",\"id\":\"big\"}") + "\n");
  rig.board.pollResult = 40;
  rig.dispatcher.tick();
  CHECK(rig.board.writes.size() == 1);
  if (rig.board.writes.size() != 1) return;
  CHECK(isOneLine(rig.board.writes[0]));
  CHECK(rig.board.writes[0].size() <= SerialSetup::kAnswerBytes);
  const MiniJson::Value a = answer(rig.board.writes[0]);
  const MiniJson::Value& networks = a["result"]["networks"];
  CHECK(networks.items.size() <= SerialSetup::kMaxScanNetworks);
  CHECK(!networks.items.empty());
  if (!networks.items.empty()) CHECK(networks.items[0]["rssi"].text == "-51");  // the strongest first
  CHECK(a["result"]["truncated"].boolean == (networks.items.size() < SerialSetup::kMaxScanNetworks));
}

TEST(scan_failures_are_answered) {
  Rig rig;
  rig.board.startOk = false;
  rig.feed(withCheck("{\"cmd\":\"setup_scan\",\"id\":\"f-1\"}") + "\n");
  CHECK(rig.board.writes.size() == 1);
  if (rig.board.writes.size() == 1) CHECK(answer(rig.board.writes[0])["error"].str() == "scan_failed");
  CHECK(!rig.dispatcher.scanPending());

  rig.board.startOk = true;
  rig.feed(withCheck("{\"cmd\":\"setup_scan\",\"id\":\"f-2\"}") + "\n");
  rig.board.pollResult = SerialSetup::Scanner::kFailed;
  rig.dispatcher.tick();
  CHECK(rig.board.writes.size() == 2);
  if (rig.board.writes.size() == 2) {
    CHECK(answer(rig.board.writes[1])["error"].str() == "scan_failed");
    CHECK(answer(rig.board.writes[1])["id"].str() == "f-2");
  }

  // A scan that never finishes is ended at the timeout.
  rig.board.pollResult = SerialSetup::Scanner::kRunning;
  rig.feed(withCheck("{\"cmd\":\"setup_scan\",\"id\":\"f-3\"}") + "\n");
  rig.board.now += SerialSetup::kScanTimeoutMs - 1;
  rig.dispatcher.tick();
  CHECK(rig.board.writes.size() == 2);
  rig.board.now += 1;
  rig.dispatcher.tick();
  CHECK(rig.board.writes.size() == 3);
  if (rig.board.writes.size() == 3) CHECK(answer(rig.board.writes[2])["id"].str() == "f-3");
  CHECK(!rig.dispatcher.scanPending());
  // Results are never freed after a failure or timeout: the radio may still scan.
  CHECK(rig.board.releases == 0);
  // Only the timeout stops the radio's scan; a failure reported by the radio does not.
  CHECK(rig.board.abandons == 1);
}

TEST(scan_timeout_outlasts_a_bench_scan_and_ends_before_the_page_gives_up) {
  // A bench scan with the hotspot up takes ~7 s; the page waits 15 s
  // (lib/setup/adapters/usb.ts DEFAULT_USB_TIMING.scanTimeoutMs).
  CHECK(SerialSetup::kScanTimeoutMs >= 10000);
  CHECK(SerialSetup::kScanTimeoutMs < 15000);
  Rig rig;
  rig.feed(withCheck("{\"cmd\":\"setup_scan\",\"id\":\"slow\"}") + "\n");
  rig.board.now += 7500;  // past the core's own 6 s async give-up: still waiting
  rig.dispatcher.tick();
  CHECK(rig.dispatcher.scanPending());
  rig.board.networks = {{"Home", -60, true, "wpa2"}};
  rig.board.pollResult = 1;
  rig.dispatcher.tick();
  CHECK(rig.board.writes.size() == 1);
  if (rig.board.writes.size() == 1) CHECK(answer(rig.board.writes[0])["result"]["networks"].items.size() == 1);
  CHECK(rig.board.abandons == 0);
}

TEST(scan_refusals_have_their_own_names_and_never_touch_the_radio) {
  struct Case {
    const char* name;
    std::function<void(SerialSetup::ScanConditions&)> set;
    const char* code;
  };
  const std::vector<Case> cases = {
      {"board busy", [](SerialSetup::ScanConditions& c) { c.boardBusy = true; }, "busy"},
      {"setup attempt", [](SerialSetup::ScanConditions& c) { c.provisioning = true; }, "provisioning_busy"},
      {"wifi join", [](SerialSetup::ScanConditions& c) { c.wifiJoining = true; }, "wifi_joining"},
      {"pairing", [](SerialSetup::ScanConditions& c) { c.pairing = true; }, "pairing_active"},
      {"radio scanning", [](SerialSetup::ScanConditions& c) { c.radioScanning = true; }, "scan_busy"},
      // The order when several hold.
      {"all", [](SerialSetup::ScanConditions& c) {
         c.boardBusy = c.provisioning = c.wifiJoining = c.pairing = c.radioScanning = true;
       }, "busy"},
      {"attempt and join", [](SerialSetup::ScanConditions& c) { c.provisioning = c.wifiJoining = true; },
       "provisioning_busy"},
      {"pairing and scan", [](SerialSetup::ScanConditions& c) { c.pairing = c.radioScanning = true; },
       "pairing_active"},
  };
  for (const Case& test : cases) {
    Rig rig;
    test.set(rig.board.scanConditions);
    rig.feed(withCheck("{\"cmd\":\"setup_scan\",\"id\":\"r\"}") + "\n");
    rig.dispatcher.tick();
    CHECK(rig.board.writes.size() == 1);
    if (rig.board.writes.size() != 1) continue;
    CHECK(isOneLine(rig.board.writes[0]));
    const MiniJson::Value a = answer(rig.board.writes[0]);
    if (a["error"].str() != test.code) std::printf("  case %s: got %s\n", test.name, a["error"].str().c_str());
    CHECK(a["error"].str() == test.code);
    CHECK(a["cmd"].str() == "setup_scan");
    CHECK(a["id"].str() == "r");
    CHECK(!a["ok"].boolean);
    CHECK(a.has("rx"));
    CHECK(!a["message"].str().empty());
    CHECK(rig.board.starts == 0);
    CHECK(rig.board.polls == 0);
    CHECK(rig.board.releases == 0);
    CHECK(!rig.dispatcher.scanPending());
  }
  CHECK(SerialSetup::scanRefusal(SerialSetup::ScanConditions(), false) == nullptr);
}

TEST(a_refused_scan_runs_once_the_board_is_free) {
  Rig rig;
  rig.board.scanConditions.pairing = true;
  rig.feed(withCheck("{\"cmd\":\"setup_scan\",\"id\":\"p-1\"}") + "\n");
  CHECK(rig.board.starts == 0);
  rig.board.scanConditions.pairing = false;
  rig.feed(withCheck("{\"cmd\":\"setup_scan\",\"id\":\"p-2\"}") + "\n");
  CHECK(rig.board.starts == 1);  // a refusal starts no cooldown
  CHECK(rig.dispatcher.scanPending());
}

TEST(a_wifi_join_during_a_scan_drops_its_result) {
  // A join aborts a scan (ESP-IDF esp_wifi_connect, attention 3): what it
  // found is not trusted, sent or kept.
  for (int which = 0; which < 2; ++which) {
    Rig rig;
    rig.board.networks = {{"Home", -50, true, "wpa2"}};
    rig.feed(withCheck("{\"cmd\":\"setup_scan\",\"id\":\"j-1\"}") + "\n");
    CHECK(rig.board.starts == 1);
    if (which == 0) rig.board.scanConditions.provisioning = true;
    else rig.board.scanConditions.wifiJoining = true;
    rig.board.pollResult = 0;
    rig.dispatcher.tick();
    CHECK(rig.board.writes.size() == 1);
    if (rig.board.writes.size() == 1) {
      const MiniJson::Value a = answer(rig.board.writes[0]);
      CHECK(a["error"].str() == (which == 0 ? "provisioning_busy" : "wifi_joining"));
      CHECK(a["id"].str() == "j-1");
    }
    CHECK(rig.board.releases == 1);  // the scan is over: its results go
    CHECK(!rig.dispatcher.scanPending());
    // Nothing was kept: inside the cooldown a new request scans again.
    rig.board.scanConditions = SerialSetup::ScanConditions();
    rig.board.pollResult = SerialSetup::Scanner::kRunning;
    rig.feed(withCheck("{\"cmd\":\"setup_scan\",\"id\":\"j-2\"}") + "\n");
    CHECK(rig.board.starts == 2);
  }
}

TEST(a_pairing_or_busy_board_after_the_scan_keeps_its_result) {
  // Only a Wi-Fi join spoils a scan; a pairing that starts meanwhile does not.
  Rig rig;
  rig.board.networks = {{"Home", -50, true, "wpa2"}};
  rig.feed(withCheck("{\"cmd\":\"setup_scan\",\"id\":\"k\"}") + "\n");
  rig.board.scanConditions.pairing = true;
  rig.board.scanConditions.boardBusy = true;
  rig.board.scanConditions.radioScanning = true;
  rig.board.pollResult = 1;
  rig.dispatcher.tick();
  CHECK(rig.board.writes.size() == 1);
  if (rig.board.writes.size() == 1) CHECK(answer(rig.board.writes[0])["ok"].boolean);
  CHECK(SerialSetup::scanRefusal(rig.board.scanConditions, true) == nullptr);
}

TEST(the_last_result_is_resent_inside_the_cooldown_even_while_busy) {
  // No radio work: a cached list is harmless during an attempt.
  Rig rig;
  rig.board.networks = {{"Home", -50, true, "wpa2"}};
  rig.feed(withCheck("{\"cmd\":\"setup_scan\",\"id\":\"b-1\"}") + "\n");
  rig.board.pollResult = 1;
  rig.dispatcher.tick();
  rig.board.scanConditions.provisioning = true;
  rig.feed(withCheck("{\"cmd\":\"setup_scan\",\"id\":\"b-2\"}") + "\n");
  CHECK(rig.board.writes.size() == 2);
  if (rig.board.writes.size() == 2) CHECK(answer(rig.board.writes[1])["ok"].boolean);
  rig.board.now += SerialSetup::kScanCooldownMs;
  rig.feed(withCheck("{\"cmd\":\"setup_scan\",\"id\":\"b-3\"}") + "\n");
  CHECK(rig.board.writes.size() == 3);
  if (rig.board.writes.size() == 3) CHECK(answer(rig.board.writes[2])["error"].str() == "provisioning_busy");
  CHECK(rig.board.starts == 1);
}

TEST(an_empty_list_is_not_kept) {
  Rig rig;
  rig.feed(withCheck("{\"cmd\":\"setup_scan\",\"id\":\"e-1\"}") + "\n");
  rig.board.pollResult = 0;
  rig.dispatcher.tick();
  CHECK(rig.board.writes.size() == 1);
  rig.board.pollResult = SerialSetup::Scanner::kRunning;
  rig.feed(withCheck("{\"cmd\":\"setup_scan\",\"id\":\"e-2\"}") + "\n");
  CHECK(rig.board.starts == 2);
}

TEST(scan_refusal_messages_are_fixed_words) {
  // Refusals and failures carry fixed words only.
  for (const char* code : {"busy", "provisioning_busy", "wifi_joining", "pairing_active", "scan_busy"}) {
    const std::string message = SerialSetup::scanRefusalMessage(code);
    CHECK(!message.empty());
    CHECK(message.find('%') == std::string::npos);
  }
}

TEST(a_second_scan_request_while_scanning_is_answered_by_that_scan) {
  Rig rig;
  rig.feed(withCheck("{\"cmd\":\"setup_scan\",\"id\":\"a\"}") + "\n");
  const std::string second = withCheck("{\"cmd\":\"setup_scan\",\"id\":\"b\"}");
  rig.feed(second + "\n");
  CHECK(rig.board.starts == 1);
  rig.board.pollResult = 0;
  rig.dispatcher.tick();
  CHECK(rig.board.writes.size() == 1);
  if (rig.board.writes.size() == 1) {
    const MiniJson::Value a = answer(rig.board.writes[0]);
    CHECK(a["id"].str() == "b");
    CHECK(a["rx"]["len"].u64() == second.size());
    CHECK(a["result"]["networks"].items.empty());
  }
}

TEST(setup_info_is_answered_while_a_scan_runs) {
  Rig rig;
  rig.feed(withCheck("{\"cmd\":\"setup_scan\",\"id\":\"s\"}") + "\n");
  rig.feed(withCheck("{\"cmd\":\"setup_info\",\"id\":\"i\"}") + "\n");
  CHECK(rig.board.writes.size() == 1);
  CHECK(rig.dispatcher.scanPending());
}

TEST(scan_switched_off_answers_not_available_and_never_touches_the_radio) {
  Rig rig(false);
  rig.feed(withCheck("{\"cmd\":\"setup_scan\",\"id\":\"off\"}") + "\n");
  rig.dispatcher.tick();
  CHECK(rig.board.writes.size() == 1);
  if (rig.board.writes.size() == 1) {
    const MiniJson::Value a = answer(rig.board.writes[0]);
    CHECK(a["error"].str() == "not_available");
    CHECK(a["cmd"].str() == "setup_scan");
    CHECK(a["id"].str() == "off");
    CHECK(a.has("rx"));
  }
  CHECK(rig.board.starts == 0);
  CHECK(rig.board.polls == 0);
  CHECK(rig.board.releases == 0);
  CHECK(rig.board.conditionReads == 0);
  CHECK(!rig.dispatcher.scanPending());
}

TEST(a_scan_inside_the_cooldown_resends_the_last_result) {
  Rig rig;
  rig.board.networks = {{"Home", -50, true, "wpa2"}};
  rig.feed(withCheck("{\"cmd\":\"setup_scan\",\"id\":\"c-1\"}") + "\n");
  rig.board.pollResult = 1;
  rig.dispatcher.tick();
  CHECK(rig.board.writes.size() == 1);
  rig.board.networks.clear();  // a new scan would find nothing
  rig.board.now += SerialSetup::kScanCooldownMs - 1;
  const std::string again = withCheck("{\"cmd\":\"setup_scan\",\"id\":\"c-2\"}");
  rig.feed(again + "\n");
  CHECK(rig.board.starts == 1);
  CHECK(rig.board.writes.size() == 2);
  if (rig.board.writes.size() == 2) {
    const MiniJson::Value a = answer(rig.board.writes[1]);
    CHECK(a["id"].str() == "c-2");
    CHECK(a["rx"]["len"].u64() == again.size());
    CHECK(a["result"]["networks"].items.size() == 1);
  }
  rig.board.now += 1;  // cooldown over: a real scan again
  rig.feed(withCheck("{\"cmd\":\"setup_scan\",\"id\":\"c-3\"}") + "\n");
  CHECK(rig.board.starts == 2);
  CHECK(rig.dispatcher.scanPending());
}

TEST(mini_json_unicode_escape_needs_four_hex_digits) {
  CHECK(MiniJson::Parser("\"\\u0041\"").parse().str() == "A");
  for (const char* bad : {"\"\\u00zz\"", "\"\\u 7f\"", "\"\\u+07f\"", "\"\\u07\""}) {
    bool threw = false;
    try {
      MiniJson::Parser(bad).parse();
    } catch (const std::exception&) {
      threw = true;
    }
    CHECK(threw);
  }
}

TEST(best_effort_id_and_setup_detection) {
  char id[ProvisioningCodec::kRequestIdMaxChars + 1];
  const std::string a = "{\"cmd\":\"setup_info\",\"id\":\"abc-1\",";
  SerialSetup::bestEffortId(a.data(), a.size(), id);
  CHECK(std::string(id) == "abc-1");
  const std::string b = "{\"id\":\"bad id\"}";
  SerialSetup::bestEffortId(b.data(), b.size(), id);
  CHECK(std::string(id).empty());
  const std::string c = "{\"id\":\"" + std::string(41, 'i') + "\"}";
  SerialSetup::bestEffortId(c.data(), c.size(), id);
  CHECK(std::string(id).empty());
  const std::string d = "{\"id\":\"cut";
  SerialSetup::bestEffortId(d.data(), d.size(), id);
  CHECK(std::string(id).empty());

  const std::string s1 = "{\"cmd\":\"setup_x";
  CHECK(SerialSetup::looksLikeSetupLine(s1.data(), s1.size()));
  const std::string s2 = "garbage,\"tx\":{\"len\":5";
  CHECK(SerialSetup::looksLikeSetupLine(s2.data(), s2.size()));
  const std::string s3 = "{\"id\":\"q\",\"cmd\":\"led_test\",\"pattern\":\"setup_x\"";
  CHECK(!SerialSetup::looksLikeSetupLine(s3.data(), s3.size()));
}

} // namespace

int main(int argc, char** argv) {
  if (argc > 1) gVectorPath = argv[1];
  int failedTests = 0;
  for (const TestCase& test : registry()) {
    gCurrentTest = test.name;
    const int failuresBefore = gFailures;
    try {
      test.body();
    } catch (const std::exception& error) {
      ++gFailures;
      std::printf("  FAIL %s: exception %s\n", test.name, error.what());
    }
    const bool passed = gFailures == failuresBefore;
    if (!passed) ++failedTests;
    std::printf("%s %s\n", passed ? "ok  " : "FAIL", test.name);
  }
  std::printf("\n%zu serial setup tests, %d failed; %d checks, %d failed\n", registry().size(), failedTests, gChecks,
              gFailures);
  return gFailures == 0 ? 0 : 1;
}
