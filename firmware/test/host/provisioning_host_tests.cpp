// Host tests for the setup payload codec and the Wi-Fi commit rule (R5 S1).
// Run: firmware/test/host/run.sh

#include <cstdio>
#include <cstring>
#include <fstream>
#include <functional>
#include <sstream>
#include <map>
#include <string>
#include <vector>

#include "provisioning_codec.h"
#include "provisioning_core.h"
#include "mini_json.h"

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

using ProvisioningCodec::Error;
using ProvisioningCodec::ProvisionRequest;
using namespace ProvisioningCore;

// --- Payload helpers -------------------------------------------------------

const char* kSession = "3f2b8c1a-9d4e-4b6f-8a21-0c5d7e9f1a2b";
const char* kSession2 = "aa2b8c1a-9d4e-4b6f-8a21-0c5d7e9f1a2b";

std::string jsonString(const std::string& value) {
  std::string out = "\"";
  for (char ch : value) {
    if (ch == '"' || ch == '\\') {
      out += '\\';
    }
    out += ch;
  }
  return out + "\"";
}

std::string payload(const std::string& token, const std::string& session, const std::string& ssid,
                    const std::string& password, const std::string& extra = "") {
  return "{\"schema_version\":1,\"claim_token\":" + jsonString(token) +
         ",\"onboarding_session_id\":" + jsonString(session) + ",\"wifi_ssid\":" + jsonString(ssid) +
         ",\"wifi_password\":" + jsonString(password) + extra + "}";
}

Error parse(const std::string& json, ProvisionRequest& out) {
  return ProvisioningCodec::parseProvision(json.data(), json.size(), out);
}

Error parse(const std::string& json) {
  ProvisionRequest out;
  return parse(json, out);
}

ProvisionRequest request(const std::string& token, const std::string& session, const std::string& ssid,
                         const std::string& password) {
  ProvisionRequest out;
  const Error error = parse(payload(token, session, ssid, password), out);
  if (error != Error::None) {
    std::printf("  test payload rejected: %s\n", ProvisioningCodec::errorMessage(error));
  }
  return out;
}

// --- Codec -------------------------------------------------------------------

TEST(codec_accepts_the_v1_body) {
  ProvisionRequest out;
  const std::string json = payload("tok_abc", kSession, "Home WiFi", "secret123", ",\"hardware_profile_hint\":\"addone-v1\"");
  CHECK(parse(json, out) == Error::None);
  CHECK(std::string(out.claimToken) == "tok_abc");
  CHECK(std::string(out.onboardingSessionId) == kSession);
  CHECK(std::string(out.wifiSsid) == "Home WiFi");
  CHECK(std::string(out.wifiPassword) == "secret123");
  CHECK(std::string(out.hardwareProfileHint) == "addone-v1");

  CHECK(parse(payload("t", kSession, "Open", ""), out) == Error::None);
  CHECK(out.wifiPassword[0] == '\0');
  CHECK(out.hardwareProfileHint[0] == '\0');
}

TEST(codec_keeps_a_256_character_token_whole_and_rejects_longer) {
  ProvisionRequest out;
  const std::string t128(128, 'a');
  CHECK(parse(payload(t128, kSession, "Net", ""), out) == Error::None);
  CHECK(std::strlen(out.claimToken) == 128);  // today's 128-byte buffer cut this to 127

  std::string t256;
  for (int i = 0; i < 256; ++i) t256 += static_cast<char>('!' + (i % 90));
  // Avoid quote/backslash ambiguity by escaping through jsonString.
  CHECK(parse(payload(t256, kSession, "Net", ""), out) == Error::None);
  CHECK(std::string(out.claimToken) == t256);

  CHECK(parse(payload(std::string(257, 'a'), kSession, "Net", "")) == Error::ClaimTokenInvalid);
}

TEST(codec_claim_token_rules) {
  CHECK(parse(payload("", kSession, "Net", "")) == Error::ClaimTokenMissing);
  CHECK(parse(payload(" tok", kSession, "Net", "")) == Error::ClaimTokenInvalid);
  CHECK(parse(payload("tok ", kSession, "Net", "")) == Error::ClaimTokenInvalid);
  CHECK(parse(payload("to k", kSession, "Net", "")) == Error::None);
  CHECK(parse("{\"schema_version\":1,\"claim_token\":\"t\\u00e9\",\"onboarding_session_id\":\"" + std::string(kSession) +
              "\",\"wifi_ssid\":\"N\"}") == Error::ClaimTokenInvalid);
  CHECK(parse("{\"schema_version\":1,\"claim_token\":\"t\\tx\",\"onboarding_session_id\":\"" + std::string(kSession) +
              "\",\"wifi_ssid\":\"N\"}") == Error::ClaimTokenInvalid);
  CHECK(parse("{\"schema_version\":1,\"claim_token\":42,\"onboarding_session_id\":\"" + std::string(kSession) +
              "\",\"wifi_ssid\":\"N\"}") == Error::ClaimTokenInvalid);
  CHECK(parse("{\"schema_version\":1,\"onboarding_session_id\":\"" + std::string(kSession) + "\",\"wifi_ssid\":\"N\"}") ==
        Error::ClaimTokenMissing);
}

TEST(codec_session_id_must_be_uuid_shaped) {
  CHECK(parse(payload("t", "", "Net", "")) == Error::SessionIdMissing);
  CHECK(parse(payload("t", "not-a-uuid", "Net", "")) == Error::SessionIdInvalid);
  CHECK(parse(payload("t", "3f2b8c1a9d4e4b6f8a210c5d7e9f1a2b", "Net", "")) == Error::SessionIdInvalid);
  CHECK(parse(payload("t", "3f2b8c1a-9d4e-4b6f-8a21-0c5d7e9f1a2g", "Net", "")) == Error::SessionIdInvalid);
  CHECK(parse(payload("t", "3F2B8C1A-9D4E-4B6F-8A21-0C5D7E9F1A2B", "Net", "")) == Error::None);
  CHECK(parse(payload("t", std::string(kSession) + "0", "Net", "")) == Error::SessionIdInvalid);
}

TEST(codec_ssid_limits_in_bytes) {
  CHECK(parse(payload("t", kSession, "", "")) == Error::SsidMissing);
  CHECK(parse(payload("t", kSession, std::string(32, 's'), "")) == Error::None);
  CHECK(parse(payload("t", kSession, std::string(33, 's'), "")) == Error::SsidInvalid);
  // 11 x U+00E9 = 22 bytes fits; 17 x = 34 bytes does not.
  std::string eleven, seventeen;
  for (int i = 0; i < 11; ++i) eleven += "\\u00e9";
  for (int i = 0; i < 17; ++i) seventeen += "\\u00e9";
  const std::string head = "{\"schema_version\":1,\"claim_token\":\"t\",\"onboarding_session_id\":\"" + std::string(kSession) +
                           "\",\"wifi_ssid\":\"";
  ProvisionRequest out;
  CHECK(parse(head + eleven + "\"}", out) == Error::None);
  CHECK(std::strlen(out.wifiSsid) == 22);
  CHECK(parse(head + seventeen + "\"}") == Error::SsidInvalid);
  CHECK(parse(head + "a\\u0000b\"}") == Error::SsidInvalid);
  CHECK(parse(head + "a\\nb\"}") == Error::SsidInvalid);
  CHECK(parse(head + "\\ud83d\\ude00\"}", out) == Error::None);  // a surrogate pair is 4 bytes
  CHECK(std::strlen(out.wifiSsid) == 4);
  CHECK(parse(head + "\\ud83d\"}") == Error::SsidInvalid);  // lone surrogate
}

TEST(codec_password_up_to_63_bytes_no_minimum) {
  // The AP contract sets no minimum; empty is an open network.
  CHECK(parse(payload("t", kSession, "Net", "")) == Error::None);
  CHECK(parse(payload("t", kSession, "Net", "p")) == Error::None);
  CHECK(parse(payload("t", kSession, "Net", std::string(7, 'p'))) == Error::None);
  CHECK(parse(payload("t", kSession, "Net", std::string(8, 'p'))) == Error::None);
  CHECK(parse(payload("t", kSession, "Net", std::string(63, 'p'))) == Error::None);
  CHECK(parse(payload("t", kSession, "Net", std::string(64, 'p'))) == Error::PasswordInvalid);
  CHECK(parse("{\"schema_version\":1,\"claim_token\":\"t\",\"onboarding_session_id\":\"" + std::string(kSession) +
              "\",\"wifi_ssid\":\"N\",\"wifi_password\":\"abcdefg\\u0001\"}") == Error::PasswordInvalid);
}

TEST(codec_schema_version_must_be_exactly_1) {
  const std::string rest = ",\"claim_token\":\"t\",\"onboarding_session_id\":\"" + std::string(kSession) + "\",\"wifi_ssid\":\"N\"}";
  CHECK(parse("{\"schema_version\":1" + rest) == Error::None);
  CHECK(parse("{\"schema_version\":2" + rest) == Error::BadSchemaVersion);
  CHECK(parse("{\"schema_version\":\"1\"" + rest) == Error::BadSchemaVersion);
  CHECK(parse("{\"schema_version\":1.0" + rest) == Error::BadSchemaVersion);
  CHECK(parse("{\"schema_version\":10" + rest) == Error::BadSchemaVersion);
  CHECK(parse("{\"x\":1" + rest) == Error::BadSchemaVersion);
}

TEST(codec_rejects_duplicates_and_malformed_json) {
  CHECK(parse(payload("t", kSession, "Net", "", ",\"claim_token\":\"other\"")) == Error::DuplicateField);
  const std::string good = payload("t", kSession, "Net", "");
  CHECK(parse(good + "x") == Error::NotJson);
  CHECK(parse(good + good) == Error::NotJson);
  CHECK(parse(good.substr(0, good.size() - 1)) == Error::NotJson);
  CHECK(parse("[" + good + "]") == Error::NotJson);
  CHECK(parse("") == Error::NotJson);
  CHECK(parse("{\"schema_version\":1,}") == Error::NotJson);
  CHECK(parse("{\"a\":\"\\x\"}") == Error::NotJson);
  CHECK(parse("  " + good + " \r\n") == Error::None);
}

TEST(codec_ignores_unknown_fields_including_nested_ones) {
  ProvisionRequest out;
  const std::string json =
      payload("t", kSession, "Net", "", ",\"cmd\":\"setup_provision\",\"id\":\"7\",\"meta\":{\"a\":[1,2,{\"b\":null}],\"c\":true}");
  CHECK(parse(json, out) == Error::None);
  CHECK(std::string(out.wifiSsid) == "Net");
}

TEST(codec_length_limit_and_no_secret_left_on_error) {
  const std::string pad(1100, ' ');
  CHECK(parse(payload("t", kSession, "Net", "") + pad) == Error::TooLong);
  ProvisionRequest out;
  CHECK(parse(payload("t", "bad", "Net", "secretpass"), out) == Error::SessionIdInvalid);
  CHECK(out.wifiPassword[0] == '\0' && out.claimToken[0] == '\0');
  for (int e = 0; e <= static_cast<int>(Error::ProfileHintInvalid); ++e) {
    const std::string message = ProvisioningCodec::errorMessage(static_cast<Error>(e));
    CHECK(!message.empty());
    CHECK(message.find("secretpass") == std::string::npos);
  }
}

TEST(codec_profile_hint_is_optional_and_bounded) {
  CHECK(parse(payload("t", kSession, "Net", "", ",\"hardware_profile_hint\":\"" + std::string(31, 'h') + "\"")) == Error::None);
  CHECK(parse(payload("t", kSession, "Net", "", ",\"hardware_profile_hint\":\"" + std::string(32, 'h') + "\"")) ==
        Error::ProfileHintInvalid);
  // The shipped app sends null: the same as not sending it.
  ProvisionRequest out;
  CHECK(parse(payload("t", kSession, "Net", "", ",\"hardware_profile_hint\":null"), out) == Error::None);
  CHECK(out.hardwareProfileHint[0] == '\0');
  CHECK(parse(payload("t", kSession, "Net", "", ",\"hardware_profile_hint\":7")) == Error::ProfileHintInvalid);
  CHECK(parse(payload("t", kSession, "Net", "", ",\"hardware_profile_hint\":nul")) == Error::NotJson);
}

TEST(codec_same_command) {
  const ProvisionRequest a = request("t", kSession, "Net", "password1");
  CHECK(ProvisioningCodec::sameCommand(a, request("t", kSession, "Net", "password1")));
  CHECK(!ProvisioningCodec::sameCommand(a, request("t", kSession2, "Net", "password1")));
  CHECK(!ProvisioningCodec::sameCommand(a, request("u", kSession, "Net", "password1")));
  CHECK(!ProvisioningCodec::sameCommand(a, request("t", kSession, "Net2", "password1")));
  CHECK(!ProvisioningCodec::sameCommand(a, request("t", kSession, "Net", "password2")));
}

// --- Serial framing ------------------------------------------------------------

uint32_t crcOf(const std::string& text) {
  return ProvisioningCodec::crc32(reinterpret_cast<const uint8_t*>(text.data()), text.size());
}

TEST(crc32_matches_the_standard_check_values) {
  CHECK(crcOf("123456789") == 0xCBF43926u);
  CHECK(crcOf("") == 0u);
  // Shared with tests/setup-serial-protocol.test.mjs.
  CHECK(crcOf("{\"cmd\":\"setup_info\",\"id\":\"1\"}") == 0x2C86FE0Cu);
}

TEST(framer_reports_each_line_with_length_and_crc) {
  ProvisioningCodec::LineFramer framer;
  const std::string stream = "{\"cmd\":\"setup_info\",\"id\":\"1\"}\r\nnoise\n";
  std::vector<std::string> lines;
  std::vector<size_t> lengths;
  std::vector<uint32_t> crcs;
  for (char ch : stream) {
    if (framer.push(static_cast<uint8_t>(ch)) == ProvisioningCodec::LineFramer::Status::Line) {
      lines.push_back(framer.line());
      lengths.push_back(framer.length());
      crcs.push_back(framer.crc());
    }
  }
  CHECK(lines.size() == 2);
  CHECK(lines[0] == "{\"cmd\":\"setup_info\",\"id\":\"1\"}");
  CHECK(lengths[0] == lines[0].size());
  CHECK(crcs[0] == crcOf(lines[0]));
  CHECK(lines[1] == "noise");
  CHECK(crcs[1] == crcOf("noise"));
}

TEST(framer_keeps_a_carriage_return_inside_a_line) {
  ProvisioningCodec::LineFramer framer;
  for (char ch : std::string("a\rb\r\r")) framer.push(static_cast<uint8_t>(ch));
  CHECK(framer.push('\n') == ProvisioningCodec::LineFramer::Status::Line);
  CHECK(std::string(framer.line()) == "a\rb\r");
  CHECK(framer.length() == 4);
  CHECK(framer.crc() == crcOf("a\rb\r"));
}

TEST(framer_reports_overflow_then_recovers) {
  ProvisioningCodec::LineFramer framer;
  const std::string big(ProvisioningCodec::kMaxLineBytes + 1, 'x');
  for (char ch : big) CHECK(framer.push(static_cast<uint8_t>(ch)) == ProvisioningCodec::LineFramer::Status::Pending);
  CHECK(framer.push('\n') == ProvisioningCodec::LineFramer::Status::Overflow);
  CHECK(framer.length() == big.size());
  CHECK(framer.crc() == crcOf(big));
  const std::string exact(ProvisioningCodec::kMaxLineBytes, 'y');
  for (char ch : exact) framer.push(static_cast<uint8_t>(ch));
  CHECK(framer.push('\n') == ProvisioningCodec::LineFramer::Status::Line);
  CHECK(std::strlen(framer.line()) == exact.size());
}

TEST(rx_echo_format) {
  char out[64];
  CHECK(ProvisioningCodec::writeRxEcho(out, sizeof(out), 31, 0x0000ABCDu) > 0);
  CHECK(std::string(out) == "{\"len\":31,\"crc32\":\"0000abcd\"}");
  CHECK(ProvisioningCodec::writeRxEcho(out, 8, 31, 1) == 0);
}

ProvisioningCodec::Envelope envelope(const std::string& line) {
  return ProvisioningCodec::parseEnvelope(line.data(), line.size());
}

TEST(envelope_routes_setup_commands_only) {
  using ProvisioningCodec::Command;
  CHECK(envelope("{\"cmd\":\"setup_info\",\"id\":\"a-1\"}").command == Command::Info);
  CHECK(envelope("{\"cmd\":\"setup_info\",\"id\":\"a-1\"}").idValid);
  CHECK(std::string(envelope("{\"id\":\"a-1\",\"cmd\":\"setup_scan\"}").id) == "a-1");
  CHECK(envelope("{\"cmd\":\"setup_scan\"}").command == Command::Scan);
  CHECK(!envelope("{\"cmd\":\"setup_scan\"}").idValid);
  CHECK(envelope(payload("t", kSession, "N", "", ",\"cmd\":\"setup_provision\",\"id\":\"9\"")).command == Command::Provision);
  CHECK(envelope("{\"cmd\":\"setup_cancel\",\"id\":\"9\"}").command == Command::Cancel);
  CHECK(envelope("{\"cmd\":\"setup_reboot\",\"id\":\"9\"}").command == Command::Unknown);
  CHECK(envelope("{\"cmd\":\"qa_status\",\"id\":\"9\"}").command == Command::NotSetup);
  CHECK(envelope("{\"cmd\":\"setup_info\",\"cmd\":\"setup_scan\"}").command == Command::Invalid);
  CHECK(envelope("AddOne firmware 2.0.0").command == Command::Invalid);
  CHECK(envelope("{\"cmd\":1}").command == Command::Invalid);
  CHECK(!envelope("{\"cmd\":\"setup_info\",\"id\":\"has space\"}").idValid);
  CHECK(!envelope("{\"cmd\":\"setup_info\",\"id\":\"" + std::string(41, 'i') + "\"}").idValid);
  CHECK(envelope("{\"cmd\":\"setup_info\",\"id\":\"" + std::string(40, 'i') + "\"}").idValid);
  // An over-long setup_* name is a setup command this firmware does not know.
  CHECK(envelope("{\"cmd\":\"setup_" + std::string(40, 'x') + "\",\"id\":\"9\"}").command == Command::Unknown);
  CHECK(envelope("{\"cmd\":\"qa_" + std::string(40, 'x') + "\",\"id\":\"9\"}").command == Command::NotSetup);
}

std::string fromHex(const std::string& hex) {
  std::string out;
  for (size_t i = 0; i + 1 < hex.size(); i += 2) out += static_cast<char>(std::stoi(hex.substr(i, 2), nullptr, 16));
  return out;
}

std::string gVectorPath = "test/vectors/setup_serial_v1.json";

// "" when the line may be applied (rejectionCode returned nullptr).
std::string rejection(const char* code) {
  return code ? code : "";
}

TEST(shared_serial_vectors_verify_on_the_board) {
  std::ifstream file(gVectorPath, std::ios::binary);
  std::stringstream text;
  text << file.rdbuf();
  CHECK(!text.str().empty());
  if (text.str().empty()) return;
  const MiniJson::Value vectors = MiniJson::Parser(text.str()).parse();
  CHECK(vectors["scheme"].str() == "addone-setup-serial-v1");
  CHECK(vectors["commands"].items.size() >= 2);
  for (const MiniJson::Value& item : vectors["commands"].items) {
    const std::string line = fromHex(item["line_hex"].str());
    ProvisioningCodec::LineFramer framer;
    ProvisioningCodec::LineFramer::Status status = ProvisioningCodec::LineFramer::Status::Pending;
    for (char ch : line + "\n") status = framer.push(static_cast<uint8_t>(ch));
    CHECK(status == ProvisioningCodec::LineFramer::Status::Line);
    CHECK(framer.length() == item["rx_len"].u64());
    char echo[64];
    ProvisioningCodec::writeRxEcho(echo, sizeof(echo), framer.length(), framer.crc());
    CHECK(std::string(echo).find(item["rx_crc32"].str()) != std::string::npos);
    const ProvisioningCodec::Envelope env = ProvisioningCodec::parseEnvelope(framer.line(), framer.length());
    CHECK(env.integrity == ProvisioningCodec::Integrity::Ok);
    CHECK(env.txLength == item["tx_len"].u64());
    CHECK(env.txCrc == static_cast<uint32_t>(std::stoul(item["tx_crc32"].str(), nullptr, 16)));
    CHECK(std::string(env.id) == item["id"].str());
    CHECK(ProvisioningCodec::rejectionCode(status, env) == nullptr);
    if (item["cmd"].str() == "setup_provision") {
      ProvisionRequest out;
      CHECK(ProvisioningCodec::parseProvision(framer.line(), framer.length(), out) == Error::None);
      CHECK(std::string(out.wifiSsid) == item["fields"]["wifi_ssid"].str());
      CHECK(std::string(out.claimToken) == item["fields"]["claim_token"].str());
    }
  }
}

TEST(board_applies_nothing_that_did_not_arrive_intact) {
  using ProvisioningCodec::Integrity;
  const std::string good = "{\"cmd\":\"setup_info\",\"id\":\"1\",\"tx\":{\"len\":28,\"crc32\":\"500af7e5\"}}";
  CHECK(envelope(good).integrity == Integrity::Ok);
  std::string damaged = good;
  damaged[26] = '2';  // one byte of the id changed in transit
  CHECK(envelope(damaged).integrity == Integrity::Mismatch);
  CHECK(rejection(ProvisioningCodec::rejectionCode(ProvisioningCodec::LineFramer::Status::Line, envelope(damaged))) ==
        "check_mismatch");
  std::string dropped = good;
  dropped.erase(14, 1);  // one byte lost: "setup_nfo"
  CHECK(envelope(dropped).command == ProvisioningCodec::Command::Unknown);
  std::string renamed = good;
  renamed[8] = 'q';  // corrupted into a name that is not setup_*: still checked
  CHECK(envelope(renamed).command == ProvisioningCodec::Command::NotSetup);
  CHECK(envelope(renamed).integrity == Integrity::Mismatch);
  CHECK(envelope(dropped).integrity == Integrity::Mismatch);
  CHECK(envelope("{\"cmd\":\"setup_info\",\"id\":\"1\"}").integrity == Integrity::Missing);
  CHECK(rejection(ProvisioningCodec::rejectionCode(ProvisioningCodec::LineFramer::Status::Line,
                                                     envelope("{\"cmd\":\"setup_info\",\"id\":\"1\"}"))) == "check_missing");
  CHECK(envelope("{\"cmd\":\"setup_info\",\"id\":\"1\",\"tx\":{\"len\":028,\"crc32\":\"500af7e5\"}}").integrity ==
        Integrity::Missing);
  CHECK(envelope("{\"cmd\":\"setup_info\",\"id\":\"1\",\"tx\":{\"len\":28,\"crc32\":\"500AF7E5\"}}").integrity ==
        Integrity::Missing);
  ProvisioningCodec::Envelope overflow;
  CHECK(rejection(ProvisioningCodec::rejectionCode(ProvisioningCodec::LineFramer::Status::Overflow, overflow)) ==
        "line_too_long");
  CHECK(rejection(ProvisioningCodec::rejectionCode(ProvisioningCodec::LineFramer::Status::Line,
                                                     envelope("{\"cmd\":\"setup_info\",\"tx\":{\"len\":1,\"crc32\":\"00000000\"}}"))) ==
        "id_invalid");
}

TEST(a_resend_is_the_same_command_only_with_the_same_id_and_check) {
  ProvisioningCodec::CommandMemory memory;
  const ProvisioningCodec::Envelope first =
      envelope("{\"cmd\":\"setup_info\",\"id\":\"1\",\"tx\":{\"len\":28,\"crc32\":\"500af7e5\"}}");
  CHECK(!memory.isRepeat(first));
  memory.remember(first);
  CHECK(memory.isRepeat(first));
  ProvisioningCodec::Envelope corrected = first;
  corrected.txCrc ^= 1;  // same id, different content: processed
  CHECK(!memory.isRepeat(corrected));
  ProvisioningCodec::Envelope otherId = first;
  std::strcpy(otherId.id, "2");
  CHECK(!memory.isRepeat(otherId));
  ProvisioningCodec::Envelope unchecked = first;
  unchecked.integrity = ProvisioningCodec::Integrity::Mismatch;
  CHECK(!memory.isRepeat(unchecked));
  memory.forget();
  CHECK(!memory.isRepeat(first));
}

// --- Core fakes ------------------------------------------------------------------

const char* keyName(Key key) {
  switch (key) {
    case Key::SavedNetwork: return "saved";
    case Key::Candidate: return "cand";
    case Key::CandMinutes: return "candMinutes";
    case Key::ProfileHint: return "hint";
    case Key::SessionId: return "session";
    case Key::ClaimToken: return "token";
  }
  return "?";
}

std::string show(const Network& network) {
  return std::string(network.ssid) + "/" + network.pass;
}

Network net(const char* ssid, const char* pass) {
  Network out;
  std::memset(&out, 0, sizeof(out));
  std::strcpy(out.ssid, ssid);
  std::strcpy(out.pass, pass);
  return out;
}

class FakeStorage : public Storage {
public:
  std::map<Key, std::string> strings;
  std::map<Key, uint32_t> numbers;
  std::map<Key, std::string> networks;  // "ssid/pass", written whole
  std::string mirrored;
  std::vector<std::string> log;
  int ops = 0;
  int cutAfter = -1;  // ops beyond this are lost (power cut); -1: never
  bool failWrites = false;
  bool failU32 = false;
  bool failMirror = false;

  bool readString(Key key, char* out, size_t capacity) override {
    auto found = strings.find(key);
    if (found == strings.end() || found->second.size() + 1 > capacity) return false;
    std::memcpy(out, found->second.c_str(), found->second.size() + 1);
    return true;
  }
  bool writeString(Key key, const char* value) override {
    if (!take_(std::string("put ") + keyName(key))) return true;
    if (failWrites) return false;
    strings[key] = value;
    return true;
  }
  bool readU32(Key key, uint32_t& out) override {
    auto found = numbers.find(key);
    if (found == numbers.end()) return false;
    out = found->second;
    return true;
  }
  bool writeU32(Key key, uint32_t value) override {
    if (!take_(std::string("put ") + keyName(key))) return true;
    if (failWrites || failU32) return false;
    numbers[key] = value;
    return true;
  }
  bool readNetwork(Key key, Network& out) override {
    auto found = networks.find(key);
    if (found == networks.end()) return false;
    const size_t slash = found->second.find('/');
    out = net(found->second.substr(0, slash).c_str(), found->second.substr(slash + 1).c_str());
    return true;
  }
  bool writeNetwork(Key key, const Network& value) override {
    if (!take_(std::string("put ") + keyName(key))) return true;
    if (failWrites) return false;
    networks[key] = show(value);
    return true;
  }
  void remove(Key key) override {
    if (!take_(std::string("del ") + keyName(key))) return;
    strings.erase(key);
    numbers.erase(key);
    networks.erase(key);
  }
  bool mirrorSavedNetwork(const Network& network) override {
    if (!take_("mirror")) return true;
    if (failWrites || failMirror) return false;
    mirrored = show(network);
    return true;
  }
  bool has(Key key) const { return strings.count(key) || numbers.count(key) || networks.count(key); }
  std::string get(Key key) const {
    auto found = strings.find(key);
    return found == strings.end() ? std::string("<none>") : found->second;
  }
  std::string saved() const {
    auto found = networks.find(Key::SavedNetwork);
    return found == networks.end() ? std::string("<none>") : found->second;
  }
  bool anyAttemptKey() const {
    return has(Key::ClaimToken) || has(Key::SessionId) || has(Key::ProfileHint) || has(Key::Candidate) ||
           has(Key::CandMinutes);
  }

private:
  bool take_(const std::string& entry) {
    if (cutAfter >= 0 && ops >= cutAfter) return false;
    ++ops;
    log.push_back(entry);
    return true;
  }
};

class FakeClock : public Clock {
public:
  uint32_t now = 1000;
  uint32_t nowMs() override { return now; }
};

class FakeRadio : public Radio {
public:
  std::vector<std::string> joins;  // "ssid/pass"
  int hotspotOpens = 0;
  int storedJoins = 0;
  void join(const char* ssid, const char* pass) override { joins.push_back(std::string(ssid) + "/" + pass); }
  void joinStored() override { ++storedJoins; }
  bool onNetwork = false;
  bool linked() override { return onNetwork; }
  void openHotspot() override { ++hotspotOpens; }
  std::string lastJoin() const { return joins.empty() ? "" : joins.back(); }
};

class FakeEvents : public Events {
public:
  std::vector<Event> events;
  void emit(const Event& event) override { events.push_back(event); }
  int count(EventKind kind) const {
    int n = 0;
    for (const Event& e : events) n += e.kind == kind ? 1 : 0;
    return n;
  }
  bool has(EventKind kind, Cause cause, bool isFinal) const {
    for (const Event& e : events) {
      if (e.kind == kind && e.cause == cause && e.isFinal == isFinal) return true;
    }
    return false;
  }
};

struct Board {
  FakeStorage storage;
  FakeClock clock;
  FakeRadio radio;
  FakeEvents events;
  Core core{storage, clock, radio, events};

  void withSaved(const char* ssid, const char* pass) { storage.networks[Key::SavedNetwork] = std::string(ssid) + "/" + pass; }
  void advance(uint32_t ms, uint32_t step = 1000) {
    for (uint32_t done = 0; done < ms; done += step) {
      clock.now += step;
      core.tick();
    }
  }
  ClaimAnswerResult answer(ClaimAnswer answer) { return core.onClaimAnswer(core.pendingRequest().onboardingSessionId, answer); }
};

// The same storage after a reboot: a new Core, new radio and events.
struct Rebooted {
  FakeClock clock;
  FakeRadio radio;
  FakeEvents events;
  Core core;
  Boot outcome;
  explicit Rebooted(FakeStorage& storage) : core(storage, clock, radio, events), outcome(Boot::JoinSaved) {
    storage.cutAfter = -1;
    outcome = core.boot();
  }
  void advance(uint32_t ms) {
    for (uint32_t done = 0; done < ms; done += 1000) {
      clock.now += 1000;
      core.tick();
    }
  }
};

const ProvisionRequest kA = request("tokA", kSession, "NewNet", "newpass12");
const ProvisionRequest kB = request("tokB", kSession2, "OtherNet", "otherpass");

// --- Core: the write order ---------------------------------------------------------

TEST(core_writes_the_claim_token_last) {
  Board b;
  b.withSaved("Home", "homepass1");
  b.core.boot();
  b.storage.log.clear();
  CHECK(b.core.submit(kA, Source::Usb, false) == Submit::Accepted);
  const std::vector<std::string> expected = {"put cand", "put candMinutes", "put hint", "put session", "put token"};
  CHECK(b.storage.log == expected);
  CHECK(b.storage.saved() == "Home/homepass1");  // saved untouched
  CHECK(b.radio.lastJoin() == "NewNet/newpass12");
  CHECK(b.core.phase() == Phase::Joining);
  CHECK(b.events.count(EventKind::WifiConnecting) == 1);
}

TEST(core_clears_the_claim_token_first_and_keeps_saved_on_final_answer) {
  Board b;
  b.withSaved("Home", "homepass1");
  b.core.boot();
  b.core.submit(kA, Source::Usb, false);
  b.core.onWifiConnected();
  CHECK(b.core.readyToClaim());
  b.storage.log.clear();
  CHECK(b.answer(ClaimAnswer::Final) == ClaimAnswerResult::Applied);
  CHECK(!b.storage.log.empty() && b.storage.log.front() == "del token");
  CHECK(!b.storage.anyAttemptKey());
  CHECK(b.storage.saved() == "Home/homepass1");
  CHECK(b.radio.lastJoin() == "Home/homepass1");
  CHECK(b.core.phase() == Phase::Reverting);
  CHECK(b.events.has(EventKind::ClaimFailed, Cause::ClaimRefused, true));
  CHECK(b.events.count(EventKind::Reverted) == 1);
  b.core.onWifiConnected();
  CHECK(b.core.phase() == Phase::Idle);
}

TEST(core_commits_the_saved_network_in_one_write_then_mirror_then_clears) {
  Board b;
  b.withSaved("Home", "homepass1");
  b.core.boot();
  b.core.submit(kA, Source::Usb, false);
  b.core.onWifiConnected();
  b.storage.log.clear();
  CHECK(b.answer(ClaimAnswer::Claimed) == ClaimAnswerResult::Applied);
  CHECK(b.storage.log.size() >= 3);
  CHECK(b.storage.log[0] == "put saved");
  CHECK(b.storage.log[1] == "mirror");
  CHECK(b.storage.log[2] == "del token");
  CHECK(b.storage.saved() == "NewNet/newpass12");
  CHECK(b.storage.mirrored == "NewNet/newpass12");
  CHECK(!b.storage.anyAttemptKey());
  CHECK(b.core.phase() == Phase::Idle);
  CHECK(b.events.count(EventKind::Claimed) == 1);
}

TEST(core_keeps_the_claim_when_the_commit_write_fails) {
  Board b;
  b.withSaved("Home", "homepass1");
  b.core.boot();
  b.core.submit(kA, Source::Usb, false);
  b.core.onWifiConnected();
  b.storage.failWrites = true;
  CHECK(b.answer(ClaimAnswer::Claimed) == ClaimAnswerResult::CommitFailed);
  CHECK(b.core.hasPendingClaim());
  CHECK(b.storage.has(Key::ClaimToken));
  CHECK(b.events.count(EventKind::Claimed) == 0);
  b.storage.failWrites = false;
  CHECK(b.answer(ClaimAnswer::Claimed) == ClaimAnswerResult::Applied);
  CHECK(!b.core.hasPendingClaim());
  CHECK(b.storage.saved() == "NewNet/newpass12");
}

TEST(a_commit_that_never_lands_falls_back_to_a_whole_working_network) {
  // Review repro (core_extra 4): the saved-network write keeps failing, then
  // the deadline: the board must return to a network that works, never a mix.
  Board b;
  b.withSaved("Home", "homepass1");
  b.core.boot();
  b.core.submit(kA, Source::Usb, false);
  b.core.onWifiConnected();
  b.storage.failWrites = true;
  b.answer(ClaimAnswer::Claimed);
  b.storage.failWrites = false;
  b.advance(21 * 60000);
  CHECK(!b.core.hasPendingClaim());
  CHECK(b.storage.saved() == "Home/homepass1");
  CHECK(b.radio.lastJoin() == "Home/homepass1");

  // The saved write lands but the mirror fails: the commit still finishes
  // (the saved network is the truth; the shell retries the copy).
  Board m;
  m.withSaved("Home", "homepass1");
  m.core.boot();
  m.core.submit(kA, Source::Usb, false);
  m.core.onWifiConnected();
  m.storage.failMirror = true;
  CHECK(m.answer(ClaimAnswer::Claimed) == ClaimAnswerResult::Applied);
  CHECK(!m.core.hasPendingClaim());
  CHECK(m.events.has(EventKind::Claimed, Cause::None, true));
  CHECK(m.storage.saved() == "NewNet/newpass12");
}

TEST(core_with_only_the_radios_stored_config_reverts_there_not_to_the_hotspot) {
  Board b;  // nothing saved, but the radio's flash config holds a network
  b.core.setStoredFallback(true);
  b.core.boot();
  const int opensAtBoot = b.radio.hotspotOpens;
  b.core.submit(kA, Source::Usb, true);
  b.core.onWifiDisconnected(15);
  b.core.onWifiDisconnected(15);
  b.clock.now += 30000;
  b.core.onWifiDisconnected(15);
  CHECK(b.events.has(EventKind::Reverted, Cause::WrongPassword, true));
  CHECK(b.radio.storedJoins == 1);
  CHECK(b.radio.hotspotOpens == opensAtBoot);
  b.core.onWifiConnected();
  CHECK(b.core.phase() == Phase::Idle);
  // Without the stored config it is the hotspot, as before.
  Board c;
  c.core.boot();
  const int before = c.radio.hotspotOpens;
  c.core.submit(kA, Source::Usb, true);
  c.core.cancel();
  CHECK(c.radio.hotspotOpens == before + 1);
  CHECK(c.radio.storedJoins == 0);
}

// --- Core: stale claim answers (review blocker 1) ----------------------------------

TEST(a_late_answer_for_a_replaced_attempt_changes_nothing) {
  Board b;
  b.withSaved("Home", "homepass1");
  b.core.boot();
  b.core.submit(kA, Source::Usb, true);
  b.core.onWifiConnected();
  // A's claim is in flight; USB replaces it with B (a typo'd password).
  b.core.submit(request("tokB", kSession2, "TypoNet", "typopass1"), Source::Usb, true);
  CHECK(b.core.onClaimAnswer(kSession, ClaimAnswer::Claimed) == ClaimAnswerResult::Stale);
  CHECK(b.storage.saved() == "Home/homepass1");  // B's untested network is not saved
  CHECK(b.core.hasPendingClaim());
  CHECK(std::string(b.core.pendingRequest().claimToken) == "tokB");
  CHECK(b.core.onClaimAnswer(kSession, ClaimAnswer::Final) == ClaimAnswerResult::Stale);
  CHECK(b.core.hasPendingClaim());  // a late refusal of A does not end B
  CHECK(b.events.count(EventKind::Claimed) == 0);
  CHECK(b.events.count(EventKind::ClaimFailed) == 0);
}

TEST(a_claim_answer_counts_only_while_on_the_attempts_network) {
  Board b;
  b.withSaved("Home", "homepass1");
  b.core.boot();
  b.core.submit(kA, Source::Usb, false);
  CHECK(b.core.onClaimAnswer(kSession, ClaimAnswer::Claimed) == ClaimAnswerResult::Stale);  // still joining
  CHECK(b.storage.saved() == "Home/homepass1");
  b.core.onWifiConnected();
  CHECK(b.core.onClaimAnswer(nullptr, ClaimAnswer::Claimed) == ClaimAnswerResult::Stale);
  CHECK(b.core.onClaimAnswer(kSession2, ClaimAnswer::Claimed) == ClaimAnswerResult::Stale);
  CHECK(b.core.onClaimAnswer(kSession, ClaimAnswer::Claimed) == ClaimAnswerResult::Applied);
  CHECK(b.core.onClaimAnswer(kSession, ClaimAnswer::Final) == ClaimAnswerResult::Stale);  // over
  CHECK(b.storage.saved() == "NewNet/newpass12");
}

// --- Core: boot ---------------------------------------------------------------------

TEST(boot_deletes_a_candidate_without_a_claim) {
  FakeStorage storage;
  storage.networks[Key::SavedNetwork] = "Home/homepass1";
  storage.networks[Key::Candidate] = "NewNet/newpass12";
  storage.numbers[Key::CandMinutes] = 3;
  storage.strings[Key::SessionId] = kSession;
  Rebooted r(storage);
  CHECK(r.outcome == Boot::JoinSaved);
  CHECK(!storage.anyAttemptKey());
  CHECK(r.radio.lastJoin() == "Home/homepass1");
}

TEST(boot_legacy_claim_with_nothing_saved_but_the_radios_config_reverts_there) {
  // Older firmware's claim mid-setup, no network of our own, an unreadable
  // ESP-IDF store: back to the radio's config, never the hotspot.
  Board b;
  b.storage.strings[Key::ClaimToken] = "tokOld";
  b.storage.strings[Key::SessionId] = kSession;
  b.core.setStoredFallback(true);
  const int opens = b.radio.hotspotOpens;
  CHECK(b.core.boot() == Boot::JoinSaved);
  CHECK(b.radio.storedJoins == 1);
  CHECK(b.radio.hotspotOpens == opens);
  CHECK(b.events.has(EventKind::Reverted, Cause::NoNetwork, true));
  CHECK(!b.core.hasPendingClaim());
}

TEST(boot_runs_a_claim_without_candidate_on_the_saved_network) {
  FakeStorage storage;
  storage.networks[Key::SavedNetwork] = "Home/homepass1";
  storage.strings[Key::ClaimToken] = "tokOld";
  storage.strings[Key::SessionId] = kSession;
  Rebooted r(storage);
  CHECK(r.outcome == Boot::ClaimOnSaved);
  CHECK(r.radio.lastJoin() == "Home/homepass1");
  CHECK(std::string(r.core.pendingRequest().claimToken) == "tokOld");
  r.core.onWifiConnected();
  CHECK(r.core.readyToClaim());
  storage.log.clear();
  CHECK(r.core.onClaimAnswer(kSession, ClaimAnswer::Claimed) == ClaimAnswerResult::Applied);
  CHECK(storage.log.front() == "del token");  // nothing new to save
  CHECK(storage.saved() == "Home/homepass1");
  CHECK(!storage.anyAttemptKey());
}

TEST(boot_resumes_claim_and_candidate) {
  Board b;
  b.withSaved("Home", "homepass1");
  b.core.boot();
  b.core.submit(kA, Source::Usb, false);
  Rebooted r(b.storage);
  CHECK(r.outcome == Boot::ResumeCandidate);
  CHECK(r.radio.lastJoin() == "NewNet/newpass12");
  CHECK(ProvisioningCodec::sameCommand(r.core.pendingRequest(), kA));
}

TEST(boot_with_nothing_saved_opens_the_hotspot) {
  FakeStorage storage;
  Rebooted r(storage);
  CHECK(r.outcome == Boot::OpenHotspot);
  CHECK(r.radio.hotspotOpens == 1);
  CHECK(r.radio.joins.empty());
}

// --- Core: deadline and join failures -------------------------------------------------

TEST(deadline_is_20_minutes_of_pending_time) {
  Board b;
  b.withSaved("Home", "homepass1");
  b.core.boot();
  b.core.submit(kA, Source::Usb, false);
  b.core.onWifiConnected();
  b.advance(19 * 60000);
  CHECK(b.core.hasPendingClaim());
  CHECK(b.storage.numbers[Key::CandMinutes] == 19);
  b.advance(60000);
  CHECK(!b.core.hasPendingClaim());
  CHECK(b.events.has(EventKind::ClaimFailed, Cause::Deadline, true));
  CHECK(b.radio.lastJoin() == "Home/homepass1");
}

TEST(deadline_survives_reboots_and_boot_loops) {
  Board b;
  b.withSaved("Home", "homepass1");
  b.core.boot();
  b.core.submit(kA, Source::Usb, false);
  b.advance(10 * 60000);
  CHECK(b.storage.numbers[Key::CandMinutes] == 10);
  {
    Rebooted r(b.storage);
    CHECK(r.outcome == Boot::ResumeCandidate);
    CHECK(r.core.pendingMinutes() == 11);  // the interrupted minute counts
    r.advance(8 * 60000);
    CHECK(r.core.hasPendingClaim());
    r.advance(60000);
    CHECK(!r.core.hasPendingClaim());
    CHECK(r.events.has(EventKind::WifiFailed, Cause::Deadline, true));
  }
  // A board that reboots every few seconds still ends the attempt.
  Board loop;
  loop.withSaved("Home", "homepass1");
  loop.core.boot();
  loop.core.submit(kA, Source::Usb, false);
  int boots = 0;
  for (; boots < 25; ++boots) {
    Rebooted r(loop.storage);
    if (r.outcome != Boot::ResumeCandidate) break;
  }
  CHECK(boots == static_cast<int>(kDeadlineMinutes) - 1);
  CHECK(!loop.storage.anyAttemptKey());
}

TEST(a_boot_that_cannot_record_its_minute_ends_the_attempt) {
  // Review repro (core_extra 3): failing minute writes must not let a
  // boot-looping board resume forever.
  Board b;
  b.withSaved("Home", "homepass1");
  b.core.boot();
  b.core.submit(kA, Source::Usb, false);
  b.storage.failU32 = true;
  int boots = 0;
  for (; boots < 100; ++boots) {
    Rebooted r(b.storage);
    if (r.outcome != Boot::ResumeCandidate) {
      CHECK(r.events.has(EventKind::WifiFailed, Cause::StorageFailed, true));
      CHECK(r.radio.lastJoin() == "Home/homepass1");
      break;
    }
  }
  CHECK(boots == 0);
  CHECK(!b.storage.has(Key::ClaimToken));
}

TEST(a_clock_stepping_back_ends_the_attempt_with_one_write) {
  // nowMs is millis(); a backwards step reads as a very long time.
  Board b;
  b.withSaved("Home", "homepass1");
  b.clock.now = 100000;
  b.core.boot();
  b.core.submit(kA, Source::Usb, false);
  b.storage.log.clear();
  b.clock.now = 50000;
  b.core.tick();
  CHECK(!b.core.hasPendingClaim());
  CHECK(b.events.has(EventKind::WifiFailed, Cause::Deadline, true));
  int minuteWrites = 0;
  for (const std::string& entry : b.storage.log) minuteWrites += entry == "put candMinutes" ? 1 : 0;
  CHECK(minuteWrites == 1);
}

TEST(join_timeout_is_not_final) {
  Board b;
  b.withSaved("Home", "homepass1");
  b.core.boot();
  b.core.submit(kA, Source::Usb, false);
  b.core.onWifiDisconnected(201);  // no AP found
  b.advance(60000);
  CHECK(b.core.hasPendingClaim());
  CHECK(b.events.has(EventKind::WifiFailed, Cause::None, false));
  CHECK(b.radio.lastJoin() == "NewNet/newpass12");  // retried by name
  b.advance(5 * 60000);
  b.core.onWifiConnected();  // router came back
  CHECK(b.core.readyToClaim());
}

TEST(a_failed_join_tries_again_within_seconds) {
  Board b;
  b.withSaved("Home", "homepass1");
  b.core.boot();
  b.core.submit(kA, Source::Usb, false);
  size_t tries = b.radio.joins.size();
  b.core.onWifiDisconnected(202);  // the library leaves this one alone
  b.advance(2000);
  CHECK(b.radio.joins.size() == tries);
  b.advance(1000);
  CHECK(b.radio.joins.size() == tries + 1);
  b.core.onWifiDisconnected(201);  // the library is trying again: not disturbed
  b.advance(19000);
  CHECK(b.radio.joins.size() == tries + 1);
  b.advance(1000);
  CHECK(b.radio.joins.size() == tries + 2);  // silence: started again
  CHECK(b.radio.lastJoin() == "NewNet/newpass12");
  CHECK(!b.events.has(EventKind::WifiFailed, Cause::None, false));  // still reported once a minute
  b.core.onWifiConnected();
  tries = b.radio.joins.size();
  b.advance(120000);
  CHECK(b.radio.joins.size() == tries);  // on the network: no more joins
}

TEST(refusals_in_a_short_bad_spell_are_no_wrong_password) {
  Board b;
  b.withSaved("Home", "homepass1");
  b.core.boot();
  b.core.submit(kA, Source::Usb, false);
  for (int refused = 0; refused < 9; ++refused) {
    b.core.onWifiDisconnected(202);
    b.advance(3000);
  }
  CHECK(b.core.hasPendingClaim());
  b.core.onWifiConnected();
  CHECK(b.core.readyToClaim());
}

TEST(waiting_for_an_address_is_not_cut_off) {
  Board b;
  b.core.boot();
  b.core.submit(kA, Source::Usb, false);
  const size_t tries = b.radio.joins.size();
  b.radio.onNetwork = true;
  b.advance(59000);
  CHECK(b.radio.joins.size() == tries);
  b.advance(1000);
  CHECK(b.radio.joins.size() == tries + 1);  // a minute, as before
}

TEST(going_back_to_the_saved_network_tries_again_too) {
  Board b;
  b.withSaved("Home", "homepass1");
  b.core.boot();
  b.core.submit(kA, Source::Usb, false);
  for (int refused = 0; refused < 3; ++refused) {
    b.core.onWifiDisconnected(202);
    b.clock.now += 15000;
  }
  CHECK(b.core.phase() == Phase::Reverting);
  const size_t tries = b.radio.joins.size();
  b.advance(20000);
  CHECK(b.radio.joins.size() == tries + 1);
  CHECK(b.radio.lastJoin() == "Home/homepass1");
  CHECK(b.radio.hotspotOpens == 0);
}

TEST(three_handshake_failures_in_a_row_mean_wrong_password) {
  Board b;
  b.withSaved("Home", "homepass1");
  b.core.boot();
  b.core.submit(kA, Source::Usb, false);
  b.core.onWifiDisconnected(202);
  b.core.onWifiDisconnected(15);
  b.core.onWifiDisconnected(201);  // breaks the run
  b.core.onWifiDisconnected(204);
  b.core.onWifiDisconnected(202);
  CHECK(b.core.hasPendingClaim());
  b.clock.now += 30000;
  b.core.onWifiDisconnected(15);
  CHECK(!b.core.hasPendingClaim());
  CHECK(b.events.has(EventKind::WifiFailed, Cause::WrongPassword, true));
  CHECK(b.storage.saved() == "Home/homepass1");
  CHECK(b.radio.lastJoin() == "Home/homepass1");
  CHECK(!isHandshakeFailure(201) && !isHandshakeFailure(2));
}

TEST(revert_reopens_the_hotspot_when_the_saved_network_fails_too) {
  Board b;
  b.withSaved("Home", "homepass1");
  b.core.boot();
  b.core.submit(kA, Source::Usb, false);
  b.core.onWifiConnected();
  b.answer(ClaimAnswer::Final);
  CHECK(b.core.phase() == Phase::Reverting);
  b.advance(59000);
  CHECK(b.radio.hotspotOpens == 0);
  b.advance(1000);
  CHECK(b.radio.hotspotOpens == 1);
  CHECK(b.core.phase() == Phase::Hotspot);
  CHECK(b.events.count(EventKind::HotspotReopened) == 1);

  Board none;  // nothing saved: straight to the hotspot
  none.core.boot();
  CHECK(none.core.submit(kA, Source::Usb, false) == Submit::Accepted);
  none.core.onWifiConnected();
  none.answer(ClaimAnswer::Final);
  CHECK(none.core.phase() == Phase::Hotspot);
  CHECK(none.radio.hotspotOpens == 2);  // once at boot, once now
}

// --- Core: repeats and replacement -------------------------------------------------

TEST(a_repeated_provision_is_the_same_command) {
  Board b;
  b.withSaved("Home", "homepass1");
  b.core.boot();
  b.core.submit(kA, Source::Usb, false);
  b.advance(5 * 60000);
  b.storage.log.clear();
  const size_t joins = b.radio.joins.size();
  CHECK(b.core.submit(kA, Source::Usb, false) == Submit::AcceptedRepeat);
  CHECK(b.storage.log.empty());
  CHECK(b.radio.joins.size() == joins);
  CHECK(b.core.pendingMinutes() == 5);

  Rebooted r(b.storage);  // after a reboot, a new id but the same content
  CHECK(r.core.submit(kA, Source::Usb, false) == Submit::AcceptedRepeat);
  CHECK(r.core.pendingMinutes() == 6);
}

TEST(replacement_rule) {
  Board b;
  b.withSaved("Home", "homepass1");
  b.core.boot();
  CHECK(b.core.submit(kA, Source::PlaintextHotspot, false) == Submit::PairingRequired);
  CHECK(!b.storage.anyAttemptKey());
  CHECK(b.core.submit(kA, Source::PlaintextHotspot, true) == Submit::Accepted);
  CHECK(b.core.submit(kB, Source::PlaintextHotspot, true) == Submit::Busy);
  // The same sender (same session AND token) correcting its network replaces
  // its own plaintext attempt; anyone else still gets Busy.
  b.storage.log.clear();
  CHECK(b.core.submit(request("tokA", kSession, "NewNet", "rightpass"), Source::PlaintextHotspot, true) == Submit::Accepted);
  CHECK(b.storage.log.front() == "del token");
  CHECK(std::string(b.core.pendingRequest().wifiPassword) == "rightpass");
  CHECK(b.radio.lastJoin() == "NewNet/rightpass");
  CHECK(b.core.submit(request("tokA", kSession, "FixedName", "rightpass"), Source::PlaintextHotspot, true) == Submit::Accepted);
  CHECK(b.core.submit(request("tokX", kSession, "Evil", "evilpass1"), Source::PlaintextHotspot, true) == Submit::Busy);
  CHECK(b.core.submit(request("tokA", kSession2, "Evil", "evilpass1"), Source::PlaintextHotspot, true) == Submit::Busy);
  CHECK(b.core.submit(request("tokA2", kSession, "Evil", "evilpass1"), Source::PlaintextHotspot, true) == Submit::Busy);
  CHECK(std::string(b.radio.lastJoin()) == "FixedName/rightpass");
  CHECK(std::string(b.core.pendingRequest().claimToken) == "tokA");

  b.storage.log.clear();
  CHECK(b.core.submit(kB, Source::Usb, true) == Submit::Accepted);
  CHECK(b.storage.log.front() == "del token");  // the old attempt ends first
  CHECK(b.storage.log.back() == "put token");
  CHECK(b.storage.get(Key::ClaimToken) == "tokB");
  CHECK(b.radio.lastJoin() == "OtherNet/otherpass");

  CHECK(b.core.submit(kA, Source::PairedHotspot, false) == Submit::Accepted);
  CHECK(b.storage.get(Key::ClaimToken) == "tokA");
  CHECK(b.core.submit(kB, Source::PlaintextHotspot, true) == Submit::Busy);
}

TEST(cancel_drops_the_attempt_and_reverts) {
  Board b;
  b.withSaved("Home", "homepass1");
  b.core.boot();
  b.core.submit(kA, Source::Usb, false);
  b.core.cancel();
  CHECK(!b.storage.anyAttemptKey());
  CHECK(b.events.has(EventKind::Reverted, Cause::Cancelled, true));
  CHECK(b.radio.lastJoin() == "Home/homepass1");
}

TEST(storage_failure_while_saving_leaves_no_attempt) {
  Board b;
  b.withSaved("Home", "homepass1");
  b.core.boot();
  b.storage.failWrites = true;
  CHECK(b.core.submit(kA, Source::Usb, false) == Submit::StorageFailed);
  b.storage.failWrites = false;
  CHECK(!b.storage.anyAttemptKey());
  CHECK(!b.core.hasPendingClaim());
}

TEST(wire_names_are_stable) {
  CHECK(std::string(causeWireName(Cause::WrongPassword)) == "wrong_password");
  CHECK(std::string(causeWireName(Cause::None)).empty());
  CHECK(std::string(eventWireName(EventKind::HotspotReopened)) == "hotspot_reopened");
  CHECK(std::string(causeWireName(static_cast<Cause>(kCauseCount))).empty());
}

// --- Power cut after every single write ----------------------------------------------

struct Scenario {
  const char* name;
  bool saved;
  std::function<void(Board&)> setup;  // not cut
  std::function<void(Board&)> run;    // cut after each write
};

// Whole: a pair that was at some time saved or successfully tested.
bool savedIsWhole(const FakeStorage& s) {
  const std::string saved = s.saved();
  return saved == "Home/homepass1" || saved == "NewNet/newpass12" || saved == "<none>";
}

TEST(power_cut_after_every_write_boots_into_a_safe_state) {
  const std::vector<Scenario> scenarios = {
      {"provision", true, [](Board&) {}, [](Board& b) { b.core.submit(kA, Source::Usb, false); }},
      {"provision_no_saved", false, [](Board&) {}, [](Board& b) { b.core.submit(kA, Source::Usb, false); }},
      {"replace", true, [](Board& b) { b.core.submit(kA, Source::PlaintextHotspot, true); },
       [](Board& b) { b.core.submit(kB, Source::Usb, true); }},
      {"replace_while_claiming", true,
       [](Board& b) {
         b.core.submit(kA, Source::Usb, true);
         b.core.onWifiConnected();
       },
       [](Board& b) {
         b.core.submit(kB, Source::Usb, true);
         b.core.onClaimAnswer(kSession, ClaimAnswer::Claimed);  // A's late answer
       }},
      {"commit", true, [](Board& b) { b.core.submit(kA, Source::Usb, false); b.core.onWifiConnected(); },
       [](Board& b) { b.answer(ClaimAnswer::Claimed); }},
      {"commit_no_saved", false, [](Board& b) { b.core.submit(kA, Source::Usb, false); b.core.onWifiConnected(); },
       [](Board& b) { b.answer(ClaimAnswer::Claimed); }},
      {"final_answer", true, [](Board& b) { b.core.submit(kA, Source::Usb, false); b.core.onWifiConnected(); },
       [](Board& b) { b.answer(ClaimAnswer::Final); }},
      {"deadline", true, [](Board& b) { b.core.submit(kA, Source::Usb, false); }, [](Board& b) { b.advance(21 * 60000, 30000); }},
      {"wrong_password_no_saved", false, [](Board& b) { b.core.submit(kA, Source::Usb, false); },
       [](Board& b) {
         b.core.onWifiDisconnected(202);
         b.core.onWifiDisconnected(202);
         b.clock.now += 30000;
         b.core.onWifiDisconnected(202);
       }},
  };

  int cuts = 0;
  for (const Scenario& scenario : scenarios) {
    int total = -1;
    for (int cut = 0;; ++cut) {
      Board b;
      if (scenario.saved) b.withSaved("Home", "homepass1");
      b.core.boot();
      scenario.setup(b);
      b.storage.ops = 0;
      b.storage.cutAfter = total < 0 ? -1 : cut;
      scenario.run(b);
      if (total < 0) {
        total = b.storage.ops;  // first pass: count the writes, no cut
        cut = -1;
        continue;
      }
      if (cut > total) break;
      ++cuts;

      Rebooted r(b.storage);
      const bool resumes = r.outcome == Boot::ResumeCandidate;
      const bool reverts = r.outcome == Boot::JoinSaved;
      const bool hotspot = r.outcome == Boot::OpenHotspot;
      if (!(resumes || reverts || hotspot)) {
        std::printf("  scenario %s cut %d: unexpected outcome %d\n", scenario.name, cut, static_cast<int>(r.outcome));
      }
      CHECK(resumes || reverts || hotspot);
      // On every path, resume included, the saved network is whole and was
      // saved or tested at some time: never an untested candidate.
      if (!savedIsWhole(b.storage)) {
        std::printf("  scenario %s cut %d: saved %s\n", scenario.name, cut, b.storage.saved().c_str());
      }
      CHECK(savedIsWhole(b.storage));
      if (resumes) {
        // The resumed attempt is one whole request, never a mix of two.
        CHECK(ProvisioningCodec::sameCommand(r.core.pendingRequest(), kA) ||
              ProvisioningCodec::sameCommand(r.core.pendingRequest(), kB));
        CHECK(r.radio.lastJoin() == std::string(r.core.pendingRequest().wifiSsid) + "/" + r.core.pendingRequest().wifiPassword);
      } else {
        CHECK(!b.storage.anyAttemptKey());
        if (reverts) CHECK(r.radio.lastJoin() == b.storage.saved());
        if (hotspot) CHECK(r.radio.hotspotOpens == 1);
      }
      // After a resume runs to its deadline, the board lands on a whole network.
      if (resumes) {
        r.advance(21 * 60000);
        CHECK(savedIsWhole(b.storage));
        CHECK(!b.storage.anyAttemptKey());
      }
    }
  }
  CHECK(cuts > 50);
}

} // namespace

int main(int argc, char** argv) {
  if (argc > 1) gVectorPath = argv[1];
  int failedTests = 0;
  for (const TestCase& test : registry()) {
    gCurrentTest = test.name;
    const int failuresBefore = gFailures;
    test.body();
    const bool passed = gFailures == failuresBefore;
    if (!passed) ++failedTests;
    std::printf("%s %s\n", passed ? "ok  " : "FAIL", test.name);
  }
  std::printf("\n%zu provisioning tests, %d failed; %d checks, %d failed\n", registry().size(), failedTests, gChecks,
              gFailures);
  return gFailures == 0 ? 0 : 1;
}
