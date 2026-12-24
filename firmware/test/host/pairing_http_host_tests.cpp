// Host tests for the hotspot pairing endpoints and POST /session
// (firmware/src/pairing_http.*), with the real pairing core and the OpenSSL
// crypto port, plus the device self-test (pairing_selftest.*).
// Run: firmware/test/host/run_pairing.sh

#include <cstdio>
#include <cstring>
#include <fstream>
#include <functional>
#include <set>
#include <sstream>
#include <string>
#include <vector>

#include "mini_json.h"
#include "pairing_core.h"
#include "pairing_host_crypto.h"
#include "pairing_http.h"
#include "pairing_selftest.h"
#include "pairing_wiring.h"
#include "provisioning_codec.h"
#include "source_text.h"

namespace {

int gChecks = 0;
int gFailures = 0;
std::string gCurrentTest;
std::string gVectorPath = "firmware/test/vectors/pairing_p256_commit_sas_v1.json";

#define CHECK(condition)                                                                              \
  do {                                                                                                \
    ++gChecks;                                                                                        \
    if (!(condition)) {                                                                               \
      ++gFailures;                                                                                    \
      std::printf("  FAIL %s: %s (%s:%d)\n", gCurrentTest.c_str(), #condition, __FILE__, __LINE__); \
    }                                                                                                 \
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

#define TEST(name)                         \
  void name();                             \
  Registrar registrar_##name(#name, name); \
  void name()

using namespace PairingCore;
using Bytes = std::vector<uint8_t>;
using PairingHttp::Response;
using PairingHttp::SubmitResult;

// --- Helpers -----------------------------------------------------------------------

Bytes fromHex(const std::string& text) {
  Bytes out;
  for (size_t i = 0; i + 1 < text.size(); i += 2) {
    out.push_back(static_cast<uint8_t>(std::stoul(text.substr(i, 2), nullptr, 16)));
  }
  return out;
}

std::string b64(const uint8_t* data, size_t length) {
  std::string out(base64urlEncodedLength(length) + 1, '\0');
  if (!base64urlEncode(data, length, &out[0], out.size())) return "<encode failed>";
  out.resize(out.size() - 1);
  return out;
}
std::string b64(const Bytes& bytes) { return b64(bytes.data(), bytes.size()); }

Bytes unb64(const std::string& text) {
  Bytes out(text.size() + 4);
  size_t length = 0;
  if (!base64urlDecode(text.data(), text.size(), out.data(), out.size(), length)) return Bytes{0xde, 0xad};
  out.resize(length);
  return out;
}

const MiniJson::Value& vectors() {
  static MiniJson::Value value;
  static bool loaded = false;
  if (!loaded) {
    std::ifstream file(gVectorPath);
    std::stringstream buffer;
    buffer << file.rdbuf();
    const std::string text = buffer.str();
    if (text.empty()) {
      std::printf("cannot read %s\n", gVectorPath.c_str());
      std::exit(2);
    }
    value = MiniJson::Parser(text).parse();
    loaded = true;
  }
  return value;
}

const MiniJson::Value& happy() { return vectors()["happy"]; }
const MiniJson::Value& bodies() { return happy()["bodies"]; }
Bytes hv(const char* field) { return fromHex(happy()[field].str()); }
const std::string& uid() { return happy()["hardware_uid"].str(); }

std::string codeText(uint32_t code) {
  char text[12];
  std::snprintf(text, sizeof(text), "%05u", static_cast<unsigned>(code));
  return text;
}

// Every log line any endpoint wrote, and every secret any test handled: the
// last test checks that no line holds any of them.
std::vector<std::string>& allLogLines() {
  static std::vector<std::string> lines;
  return lines;
}
std::set<std::string>& secrets() {
  static std::set<std::string> values;
  return values;
}
void secret(const std::string& value) {
  if (value.size() >= 4) secrets().insert(value);
}

MiniJson::Value parse(const Response& response) {
  try {
    return MiniJson::Parser(std::string(response.body, response.length)).parse();
  } catch (...) {
    return MiniJson::Value();
  }
}

std::string field(const Response& response, const char* name) {
  const MiniJson::Value value = parse(response);
  if (!value.has(name)) return "<missing>";
  const MiniJson::Value& item = value[name];
  if (item.type == MiniJson::Value::Type::String) return item.text;
  if (item.type == MiniJson::Value::Type::Bool) return item.boolean ? "true" : "false";
  return item.text;
}

bool hasField(const Response& response, const char* name) { return parse(response).has(name); }

class FakeBoard : public PairingHttp::Board {
public:
  bool available = true;
  std::string hardwareUidValue = uid();
  SubmitResult answer = SubmitResult::Accepted;
  int submits = 0;
  ProvisioningCore::Source lastSource = ProvisioningCore::Source::Usb;
  ProvisioningCodec::ProvisionRequest last{};

  size_t hardwareUid(char* out, size_t capacity) override {
    if (hardwareUidValue.empty() || hardwareUidValue.size() >= capacity) return 0;
    std::memcpy(out, hardwareUidValue.data(), hardwareUidValue.size());
    out[hardwareUidValue.size()] = '\0';
    return hardwareUidValue.size();
  }
  bool provisioningAvailable() override { return available; }
  SubmitResult submit(const ProvisioningCodec::ProvisionRequest& request, ProvisioningCore::Source source) override {
    ++submits;
    lastSource = source;
    last = request;
    return answer;
  }
};

class CaptureLog : public PairingHttp::Log {
public:
  std::vector<std::string> lines;
  void line(const char* text) override {
    lines.push_back(text);
    allLogLines().push_back(text);
  }
};

// The board side: core, endpoint, fakes. Randomness: the vector's (so the
// answers equal the vector bodies), or the system's.
struct Rig {
  PairingHost::Crypto crypto;
  PairingHost::ScriptedRandom scripted;
  PairingHost::SystemRandom system;
  PairingHost::ManualClock clock;
  Core core;
  FakeBoard board;
  CaptureLog log;
  PairingHttp::Endpoint http{core, board, log};
  Response response;

  explicit Rig(bool grant = true, bool systemRandom = false)
      : core(crypto, systemRandom ? static_cast<Random&>(system) : static_cast<Random&>(scripted), clock) {
    scripted.bytes = hv("board_random_hex");
    if (grant) core.grantFromBoot(ResetReason::PowerOn);
  }
  void addFreshRandom(uint8_t tweak) {
    Bytes more = hv("board_random_hex");
    more.back() ^= tweak;
    scripted.bytes.insert(scripted.bytes.end(), more.begin(), more.end());
  }

  const Response& pair(const std::string& body) {
    http.pair(body.data(), body.size(), response);
    return response;
  }
  const Response& reveal(const std::string& body) {
    http.reveal(body.data(), body.size(), response);
    return response;
  }
  const Response& status(const std::string& pairId, const std::string& nonce) {
    http.status(pairId.data(), pairId.size(), nonce.data(), nonce.size(), response);
    return response;
  }
  const Response& session(const std::string& body) {
    http.session(body.data(), body.size(), response);
    return response;
  }
  std::string info() {
    char out[128];
    const size_t length = http.writeInfoFields(out, sizeof(out));
    return std::string(out, length);
  }
  void pressAfterGuard() {
    clock.advance(kPressGuardMs);
    core.press(clock.now, clock.now);
  }
};

std::string pairBody(const std::string& commit) { return "{\"commit\":\"" + commit + "\"}"; }
std::string revealBody(const std::string& pairId, const std::string& appPub, const std::string& na) {
  return "{\"pair_id\":\"" + pairId + "\",\"app_pub\":\"" + appPub + "\",\"na\":\"" + na + "\"}";
}
std::string sessionBody(const std::string& pairId, const std::string& nonce, const std::string& ct) {
  return "{\"schema_version\":2,\"pair_id\":\"" + pairId + "\",\"nonce\":\"" + nonce + "\",\"ct\":\"" + ct + "\"}";
}

std::string vectorPair() { return pairBody(bodies()["pair_request"]["commit"].str()); }
std::string vectorReveal() {
  const MiniJson::Value& r = bodies()["reveal_request"];
  return revealBody(r["pair_id"].str(), r["app_pub"].str(), r["na"].str());
}
std::string vectorSession() {
  const MiniJson::Value& r = bodies()["session_request"];
  return sessionBody(r["pair_id"].str(), r["nonce"].str(), r["ct"].str());
}
const std::string& vectorPairId() { return happy()["pair_id"].str(); }
std::string statusNonce() { return b64(fromHex(vectors()["status_mac"]["nonce_hex"].str())); }

// Pair, reveal and press with the vector bodies.
void driveVectorToConfirmed(Rig& rig) {
  rig.pair(vectorPair());
  rig.reveal(vectorReveal());
  rig.pressAfterGuard();
}

// The phone's side with fresh keys (as in pairing_host_tests.cpp).
struct Phone {
  PairingHost::Crypto crypto;
  PairingHost::SystemRandom random;
  uint8_t scalar[kScalarBytes];
  uint8_t pub[kPointBytes];
  uint8_t na[kNonceBytes];
  uint8_t commit[kDigestBytes];
  uint8_t key[kKeyBytes];
  uint32_t code = 0;

  bool start() {
    for (int i = 0; i < 8; ++i) {
      if (!random.fill(scalar, sizeof(scalar))) return false;
      if (crypto.publicKeyFromScalar(scalar, pub) == ScalarResult::Ok) break;
    }
    return random.fill(na, sizeof(na)) && computeCommitment(crypto, pub, na, commit);
  }
  bool onAnswer(const Bytes& boardPub, const Bytes& nb) {
    if (boardPub.size() != kPointBytes || nb.size() != kNonceBytes) return false;
    uint8_t z[kCoordinateBytes];
    uint8_t t[kMaxTranscriptBytes];
    const size_t length = buildTranscript(uid().data(), uid().size(), pub, boardPub.data(), na, nb.data(), t, sizeof(t));
    return length > 0 && crypto.ecdhSharedX(scalar, boardPub.data(), z) &&
           deriveSessionKey(crypto, z, t, length, key) && deriveCode(crypto, t, length, code);
  }
  Bytes seal(const std::string& pairId, const std::string& plaintext, Bytes& nonce) {
    nonce.assign(kGcmNonceBytes, 0);
    random.fill(nonce.data(), nonce.size());
    uint8_t aad[kAadBytes];
    const size_t aadLength = buildAad(pairId.data(), pairId.size(), aad, sizeof(aad));
    Bytes ct;
    crypto.aesGcmSeal(key, nonce.data(), aad, aadLength, reinterpret_cast<const uint8_t*>(plaintext.data()),
                      plaintext.size(), ct);
    return ct;
  }
};

// A fresh-key pairing driven to confirmed over HTTP; returns the pair_id.
std::string driveFreshToConfirmed(Rig& rig, Phone& phone) {
  if (!phone.start()) return "";
  const Response& answer = rig.pair(pairBody(b64(phone.commit, sizeof(phone.commit))));
  if (answer.status != 200) return "";
  const std::string pairId = field(answer, "pair_id");
  const Bytes boardPub = unb64(field(answer, "board_pub"));
  const Bytes nb = unb64(field(answer, "nb"));
  secret(field(answer, "board_pub"));
  secret(field(answer, "nb"));
  secret(pairId);
  if (!phone.onAnswer(boardPub, nb)) return "";
  secret(codeText(phone.code));
  secret(b64(phone.pub, sizeof(phone.pub)));
  secret(b64(phone.na, sizeof(phone.na)));
  secret(b64(phone.commit, sizeof(phone.commit)));
  if (rig.reveal(revealBody(pairId, b64(phone.pub, sizeof(phone.pub)), b64(phone.na, sizeof(phone.na)))).status != 200) {
    return "";
  }
  rig.pressAfterGuard();
  return pairId;
}

// --- Happy path ------------------------------------------------------------------------

TEST(happy_path_over_http_with_the_vector_bodies) {
  Rig rig;
  CHECK(rig.info() == ",\"pairing_scheme\":\"p256-commit-sas-v1\",\"pair_ready\":true");

  const Response& answer = rig.pair(vectorPair());
  CHECK(answer.status == 200);
  CHECK(field(answer, "pair_id") == bodies()["pair_answer"]["pair_id"].str());
  CHECK(field(answer, "board_pub") == bodies()["pair_answer"]["board_pub"].str());
  CHECK(field(answer, "nb") == bodies()["pair_answer"]["nb"].str());
  CHECK(rig.info() == ",\"pairing_scheme\":\"p256-commit-sas-v1\",\"pair_ready\":false");

  // Before the reveal: pending without a MAC.
  const Response& early = rig.status(vectorPairId(), statusNonce());
  CHECK(early.status == 200);
  CHECK(field(early, "status") == "pending");
  CHECK(!hasField(early, "mac"));

  const Response& revealed = rig.reveal(vectorReveal());
  CHECK(revealed.status == 200);
  CHECK(field(revealed, "pair_id") == vectorPairId());
  CHECK(field(revealed, "status") == "pending");
  uint32_t shown = 0;
  CHECK(rig.core.shownCode(shown));
  CHECK(codeText(shown) == happy()["code_text"].str());

  const Response& pending = rig.status(vectorPairId(), statusNonce());
  CHECK(pending.status == 200);
  CHECK(field(pending, "pair_id") == vectorPairId());
  CHECK(field(pending, "status") == "pending");
  CHECK(field(pending, "mac") == vectors()["status_mac"]["pending_mac_b64"].str());

  rig.pressAfterGuard();
  const Response& confirmed = rig.status(vectorPairId(), statusNonce());
  CHECK(field(confirmed, "status") == "confirmed");
  CHECK(field(confirmed, "mac") == vectors()["status_mac"]["confirmed_mac_b64"].str());

  // Not set up: the encrypted session is still accepted, once.
  const Response& opened = rig.session(vectorSession());
  CHECK(opened.status == 200);
  CHECK(field(opened, "accepted") == "true");
  CHECK(field(opened, "next_step") == "connect_to_cloud");
  CHECK(field(opened, "reboot_required") == "true");
  CHECK(rig.board.submits == 1);
  CHECK(rig.board.lastSource == ProvisioningCore::Source::PairedHotspot);
  ProvisioningCodec::ProvisionRequest expected;
  const std::string& plaintext = happy()["plaintext"].str();
  CHECK(ProvisioningCodec::parseProvision(plaintext.data(), plaintext.size(), expected) == ProvisioningCodec::Error::None);
  CHECK(std::strcmp(rig.board.last.claimToken, expected.claimToken) == 0);
  CHECK(std::strcmp(rig.board.last.onboardingSessionId, expected.onboardingSessionId) == 0);
  CHECK(std::strcmp(rig.board.last.wifiSsid, expected.wifiSsid) == 0);
  CHECK(std::strcmp(rig.board.last.wifiPassword, expected.wifiPassword) == 0);
  CHECK(rig.http.scratchClear());

  // Delivered exactly once.
  const Response& again = rig.session(vectorSession());
  CHECK(again.status == 409);
  CHECK(field(again, "error") == "pair_used");
  CHECK(rig.board.submits == 1);
  const Response& used = rig.status(vectorPairId(), statusNonce());
  CHECK(field(used, "status") == "used");
  CHECK(!hasField(used, "mac"));
  CHECK(rig.core.allSecretsZero());
  CHECK(rig.info() == ",\"pairing_scheme\":\"p256-commit-sas-v1\",\"pair_ready\":false");
}

TEST(fresh_keys_round_trip_delivers_the_payload_once) {
  Rig rig(true, true);
  Phone phone;
  const std::string pairId = driveFreshToConfirmed(rig, phone);
  CHECK(!pairId.empty());
  const std::string payload =
      "{\"schema_version\":1,\"claim_token\":\"fresh-claim-token-secret-42\",\"onboarding_session_id\":"
      "\"11111111-2222-4333-8444-555555555555\",\"wifi_ssid\":\"Fresh Net\",\"wifi_password\":\"fresh-pass-secret\"}";
  secret("fresh-claim-token-secret-42");
  secret("fresh-pass-secret");
  secret("Fresh Net");
  secret("11111111-2222-4333-8444-555555555555");
  Bytes nonce;
  const Bytes ct = phone.seal(pairId, payload, nonce);
  secret(b64(nonce));
  secret(b64(ct).substr(0, 24));
  CHECK(rig.session(sessionBody(pairId, b64(nonce), b64(ct))).status == 200);
  CHECK(rig.board.submits == 1);
  CHECK(std::strcmp(rig.board.last.claimToken, "fresh-claim-token-secret-42") == 0);
  CHECK(std::strcmp(rig.board.last.wifiPassword, "fresh-pass-secret") == 0);
  CHECK(rig.session(sessionBody(pairId, b64(nonce), b64(ct))).status == 409);
  CHECK(rig.board.submits == 1);
}

// --- Every error -------------------------------------------------------------------------

TEST(pair_errors) {
  {
    Rig rig(false);  // no grant
    const Response& r = rig.pair(vectorPair());
    CHECK(r.status == 409);
    CHECK(field(r, "error") == "pair_needs_button");
    CHECK(rig.info() == ",\"pairing_scheme\":\"p256-commit-sas-v1\",\"pair_ready\":false");
  }
  {
    Rig rig;
    CHECK(rig.pair(vectorPair()).status == 200);
    const Response& r = rig.pair(vectorPair());
    CHECK(r.status == 429);
    CHECK(field(r, "error") == "pair_rate_limited");
  }
  {
    Rig rig;
    rig.board.hardwareUidValue = "";
    const Response& r = rig.pair(vectorPair());
    CHECK(r.status == 500);
    CHECK(field(r, "error") == "pair_internal");
  }
  {
    Rig rig;
    driveVectorToConfirmed(rig);
    rig.clock.advance(kPairIntervalMs);
    const Response& r = rig.pair(vectorPair());
    CHECK(r.status == 409);
    CHECK(field(r, "error") == "pair_busy");
  }
}

TEST(malformed_pair_requests_change_nothing) {
  Rig rig;
  const std::string commit = bodies()["pair_request"]["commit"].str();
  const Bytes commitBytes = unb64(commit);
  const std::vector<std::string> bad = {
      "",
      "not json",
      "[]",
      "{}",
      "{\"commit\":42}",
      "{\"commit\":null}",
      "{\"commit\":\"" + commit + "=\"}",                                   // padding
      "{\"commit\":\"" + commit.substr(0, commit.size() - 1) + "!\"}",      // not base64url
      "{\"commit\":\"" + b64(Bytes(commitBytes.begin(), commitBytes.end() - 1)) + "\"}",  // 31 bytes
      "{\"commit\":\"" + b64(Bytes(33, 1)) + "\"}",                         // 33 bytes
      "{\"commit\":\"\\u0041" + commit.substr(1) + "\"}",                   // escaped
      "{\"commit\":\"" + commit + "\",\"commit\":\"" + commit + "\"}",      // repeated
      "{\"commit\":\"" + commit + "\"" + std::string(300, ' ') + "}",       // too long
      "{\"commit\":\"" + commit + "\"} trailing",
  };
  for (const std::string& body : bad) {
    const Response& r = rig.pair(body);
    CHECK(r.status == 400);
    CHECK(field(r, "error") == "pair_bad_request");
  }
  CHECK(rig.core.pairBudget() == kPairBudget);
  CHECK(!rig.core.hasActivePairing());
  CHECK(rig.pair(vectorPair()).status == 200);  // unknown members are ignored too
}

TEST(reveal_errors) {
  {
    Rig rig;
    rig.pair(vectorPair());
    const Response& unknown = rig.reveal(revealBody(b64(Bytes(16, 7)), bodies()["reveal_request"]["app_pub"].str(),
                                                    bodies()["reveal_request"]["na"].str()));
    CHECK(unknown.status == 404);
    CHECK(field(unknown, "error") == "pair_unknown");
    const Response& malformed = rig.reveal("{\"pair_id\":\"" + vectorPairId() + "\",\"app_pub\":7}");
    CHECK(malformed.status == 400);
    CHECK(field(malformed, "error") == "pair_bad_request");
    CHECK(rig.core.hasActivePairing());  // neither changed anything

    Bytes na = hv("na_hex");
    na[0] ^= 1;
    const Response& refused = rig.reveal(revealBody(vectorPairId(), bodies()["reveal_request"]["app_pub"].str(), b64(na)));
    CHECK(refused.status == 403);
    CHECK(field(refused, "error") == "pair_refused");
    CHECK(field(rig.status(vectorPairId(), statusNonce()), "status") == "refused");
    CHECK(rig.reveal(vectorReveal()).status == 403);
  }
  {
    Rig rig;
    rig.addFreshRandom(1);
    rig.pair(vectorPair());
    rig.clock.advance(kPairIntervalMs);
    CHECK(rig.pair(vectorPair()).status == 200);  // replaces the first
    const Response& r = rig.reveal(vectorReveal());
    CHECK(r.status == 409);
    CHECK(field(r, "error") == "pair_replaced");
  }
  {
    Rig rig;
    rig.pair(vectorPair());
    CHECK(rig.reveal(vectorReveal()).status == 200);
    CHECK(rig.reveal(vectorReveal()).status == 200);  // an HTTP retry
    Bytes na = hv("na_hex");
    na[3] ^= 1;
    const Response& r = rig.reveal(revealBody(vectorPairId(), bodies()["reveal_request"]["app_pub"].str(), b64(na)));
    CHECK(r.status == 409);
    CHECK(field(r, "error") == "pair_already_revealed");
  }
  {
    Rig rig;
    rig.pair(vectorPair());
    rig.clock.advance(kRevealWindowMs);
    const Response& r = rig.reveal(vectorReveal());
    CHECK(r.status == 410);
    CHECK(field(r, "error") == "pair_expired");
  }
  {
    // Wrong lengths reach the core, which ends the pairing (design 3.2 step 3).
    Rig rig;
    rig.pair(vectorPair());
    const Bytes na = hv("na_hex");
    const Response& r = rig.reveal(revealBody(vectorPairId(), bodies()["reveal_request"]["app_pub"].str(),
                                              b64(Bytes(na.begin(), na.end() - 1))));
    CHECK(r.status == 403);
    CHECK(field(r, "error") == "pair_refused");
  }
}

TEST(session_errors) {
  {
    Rig rig;
    rig.pair(vectorPair());
    rig.reveal(vectorReveal());
    const Response& r = rig.session(vectorSession());  // before the press
    CHECK(r.status == 409);
    CHECK(field(r, "error") == "pair_not_confirmed");
    CHECK(rig.board.submits == 0);
  }
  {
    Rig rig;
    driveVectorToConfirmed(rig);
    Bytes ct = unb64(bodies()["session_request"]["ct"].str());
    ct.back() ^= 1;
    const std::string body = sessionBody(vectorPairId(), bodies()["session_request"]["nonce"].str(), b64(ct));
    const Response& first = rig.session(body);
    CHECK(first.status == 400);
    CHECK(field(first, "error") == "pair_open_failed");
    CHECK(rig.session(body).status == 400);
    const Response& third = rig.session(body);
    CHECK(third.status == 403);
    CHECK(field(third, "error") == "pair_refused");
    CHECK(rig.board.submits == 0);
    CHECK(rig.http.scratchClear());
  }
  {
    Rig rig;
    driveVectorToConfirmed(rig);
    const std::string nonce = bodies()["session_request"]["nonce"].str();
    const std::string ct = bodies()["session_request"]["ct"].str();
    const std::vector<std::string> bad = {
        "{\"schema_version\":2}",
        "{\"schema_version\":2,\"pair_id\":\"" + vectorPairId() + "\",\"nonce\":\"" + nonce + "\"}",
        "{\"schema_version\":2,\"pair_id\":7,\"nonce\":\"" + nonce + "\",\"ct\":\"" + ct + "\"}",
        sessionBody(vectorPairId(), nonce + "=", ct),
        sessionBody(vectorPairId(), nonce, ct + "*"),
        sessionBody(vectorPairId(), nonce, b64(Bytes(kMaxPlaintextBytes + kTagBytes + 1, 0x41))),
        sessionBody(vectorPairId(), nonce, ct) + std::string(1700, ' '),
        "{\"schema_version\":2,\"pair_id\":\"" + vectorPairId() + "\",\"pair_id\":\"" + vectorPairId() +
            "\",\"nonce\":\"" + nonce + "\",\"ct\":\"" + ct + "\"}",
    };
    for (const std::string& body : bad) {
      const Response& r = rig.session(body);
      CHECK(r.status == 400);
      CHECK(field(r, "error") == "pair_bad_request");
    }
    // Wrong lengths that decode: the core refuses them without decrypting.
    const Response& shortNonce = rig.session(sessionBody(vectorPairId(), b64(Bytes(11, 1)), ct));
    CHECK(shortNonce.status == 400);
    CHECK(field(shortNonce, "error") == "pair_bad_request");
    CHECK(rig.crypto.openCalls == 0);
    CHECK(field(rig.status(vectorPairId(), statusNonce()), "status") == "confirmed");
    const Response& unknown = rig.session(sessionBody(b64(Bytes(16, 9)), nonce, ct));
    CHECK(unknown.status == 404);
    CHECK(field(unknown, "error") == "pair_unknown");
    CHECK(rig.session(vectorSession()).status == 200);  // still confirmed after all that
    CHECK(rig.board.submits == 1);
  }
  {
    Rig rig;
    driveVectorToConfirmed(rig);
    rig.clock.advance(kSendWindowMs);
    const Response& r = rig.session(vectorSession());
    CHECK(r.status == 410);
    CHECK(field(r, "error") == "pair_expired");
  }
}

TEST(a_session_while_provisioning_is_unavailable_is_not_decrypted) {
  Rig rig;
  driveVectorToConfirmed(rig);
  rig.board.available = false;
  const Response& r = rig.session(vectorSession());
  CHECK(r.status == 503);
  CHECK(field(r, "error") == "not_available");
  CHECK(field(r, "accepted") == "false");
  CHECK(rig.crypto.openCalls == 0);
  CHECK(field(rig.status(vectorPairId(), statusNonce()), "status") == "confirmed");
  rig.board.available = true;
  CHECK(rig.session(vectorSession()).status == 200);
  CHECK(rig.board.submits == 1);
}

TEST(an_opened_payload_that_is_not_a_valid_v1_body_is_refused) {
  Rig rig(true, true);
  Phone phone;
  const std::string pairId = driveFreshToConfirmed(rig, phone);
  Bytes nonce;
  const Bytes ct = phone.seal(pairId, "{\"schema_version\":1,\"wifi_ssid\":\"x\"}", nonce);
  const Response& r = rig.session(sessionBody(pairId, b64(nonce), b64(ct)));
  CHECK(r.status == 400);
  CHECK(field(r, "error") == "session_invalid");
  CHECK(field(r, "message") == "Claim token missing.");
  CHECK(rig.board.submits == 0);
  CHECK(field(rig.status(pairId, statusNonce()), "status") == "used");  // the pairing is spent
  CHECK(rig.http.scratchClear());
}

TEST(provisioning_outcomes_map_to_the_v1_session_answers) {
  struct Case {
    SubmitResult result;
    int status;
    const char* error;
  };
  const Case cases[] = {
      {SubmitResult::Busy, 409, "busy"},
      {SubmitResult::PairingRequired, 403, "pairing_required"},
      {SubmitResult::StorageFailed, 500, "storage_failed"},
      {SubmitResult::NotAvailable, 503, "not_available"},
  };
  for (const Case& c : cases) {
    Rig rig;
    driveVectorToConfirmed(rig);
    rig.board.answer = c.result;
    const Response& r = rig.session(vectorSession());
    CHECK(r.status == c.status);
    CHECK(field(r, "error") == c.error);
    CHECK(field(r, "accepted") == "false");
    CHECK(field(r, "next_step") == "retry");
    CHECK(rig.http.scratchClear());
  }
}

TEST(status_errors_and_unknown_ids) {
  Rig rig;
  rig.pair(vectorPair());
  Response r;
  rig.http.status(vectorPairId().data(), vectorPairId().size(), nullptr, 0, r);
  CHECK(r.status == 400);
  CHECK(field(r, "error") == "pair_bad_request");
  rig.http.status(nullptr, 0, statusNonce().data(), statusNonce().size(), r);
  CHECK(r.status == 400);
  CHECK(field(rig.status(vectorPairId(), b64(Bytes(15, 1))), "error") == "pair_bad_request");
  CHECK(rig.status(vectorPairId(), b64(Bytes(17, 1))).status == 400);
  CHECK(rig.status(vectorPairId(), statusNonce() + "=").status == 400);
  CHECK(rig.status("not-a-pair-id\"<>", statusNonce()).status == 400);  // never echoed
  const std::string other = b64(Bytes(16, 3));
  const Response& unknown = rig.status(other, statusNonce());
  CHECK(unknown.status == 200);
  CHECK(field(unknown, "pair_id") == other);
  CHECK(field(unknown, "status") == "unknown");
  CHECK(!hasField(unknown, "mac"));
  // A MAC for another nonce does not verify: it is bound to the poll.
  rig.reveal(vectorReveal());
  const std::string otherNonce = b64(fromHex(vectors()["status_mac"]["other_nonce_hex"].str()));
  CHECK(field(rig.status(vectorPairId(), otherNonce), "mac") ==
        b64(fromHex(vectors()["status_mac"]["pending_other_nonce_mac_hex"].str())));
  CHECK(field(rig.status(vectorPairId(), otherNonce), "mac") != vectors()["status_mac"]["pending_mac_b64"].str());
}

// --- Plaintext v1 ---------------------------------------------------------------------------

TEST(plaintext_v1_is_refused_unread) {
  Rig rig;
  const std::string& plaintext = happy()["plaintext"].str();
  const std::vector<std::string> bodiesToRefuse = {
      plaintext,
      "{\"schema_version\":1,\"claim_token\":\" padded \"}",  // invalid, but never read
      "{\"schema_version\":3}",
      "{\"wifi_ssid\":\"x\"}",
      "not json at all",
  };
  for (const std::string& body : bodiesToRefuse) {
    const Response& r = rig.session(body);
    CHECK(r.status == 403);
    CHECK(field(r, "error") == "pairing_required");
    CHECK(field(r, "message") == PairingHttp::kPairingRequiredMessage);
    CHECK(field(r, "message") == "This board needs the latest AddOne app, or set it up from the web page over USB.");
    CHECK(field(r, "accepted") == "false");
  }
  CHECK(rig.board.submits == 0);
  CHECK(rig.http.scratchClear());
  const Response& empty = rig.session("");
  CHECK(empty.status == 400);
  CHECK(field(empty, "message") == "Provisioning payload missing.");
}

TEST(a_network_with_a_password_is_never_joined_as_an_open_one) {
  const std::string src = gVectorPath.substr(0, gVectorPath.rfind("test/vectors/")) + "src/";
  const std::string ports = readFile(src + "provisioning_ports.cpp");
  CHECK(count(ports, "kLowestSecurity = WIFI_AUTH_WPA_PSK;") == 1);
  CHECK(count(functionBody(ports, "void ArduinoWifi::begin()"), "WiFi.setMinSecurity(kLowestSecurity);") == 1);
  CHECK(count(functionBody(ports, "void staConfigFor("), "refuseOpenCopy(conf);") == 1);
  CHECK(count(functionBody(ports, "class ArduinoStoredSteps"), "refuseOpenCopy(conf);") == 1);
  // Nothing else may lower it again: the setting is global.
  CHECK(count(readFile(src + "ap_server.cpp") + readFile(src + "firmware_app.cpp"), "setMinSecurity") == 0);
}

// --- /info, schema detection, helpers ---------------------------------------------------------

TEST(info_fields_carry_the_exact_scheme_and_pair_ready) {
  Rig granted;
  CHECK(granted.info() == ",\"pairing_scheme\":\"p256-commit-sas-v1\",\"pair_ready\":true");
  Rig none(false);
  CHECK(none.info() == ",\"pairing_scheme\":\"p256-commit-sas-v1\",\"pair_ready\":false");
  char tiny[10];
  CHECK(granted.http.writeInfoFields(tiny, sizeof(tiny)) == 0);
  CHECK(tiny[0] == '\0');
  // The fields complete a JSON object.
  const std::string info = "{\"schema_version\":1" + granted.info() + "}";
  const MiniJson::Value parsed = MiniJson::Parser(info).parse();
  CHECK(parsed["pairing_scheme"].str() == kScheme);
  CHECK(parsed["pair_ready"].boolean);
}

TEST(session_schema_reads_only_schema_version) {
  using PairingHttp::Schema;
  using PairingHttp::sessionSchema;
  auto s = [](const std::string& body) { return sessionSchema(body.data(), body.size()); };
  CHECK(s("{\"schema_version\":1}") == Schema::V1);
  CHECK(s(" {\"a\":[1,{\"b\":2}],\"schema_version\":2} ") == Schema::V2);
  CHECK(s("{\"schema_version\":2.0}") == Schema::Other);
  CHECK(s("{\"schema_version\":\"2\"}") == Schema::Other);
  CHECK(s("{\"schema_version\":12}") == Schema::Other);
  CHECK(s("{\"schema_version\":2,\"schema_version\":2}") == Schema::Other);
  CHECK(s("{}") == Schema::Other);
  CHECK(s("[2]") == Schema::Other);
  CHECK(s("") == Schema::Other);
  CHECK(s("{\"schema_version\":2") == Schema::Other);
}

TEST(button_release_timing_maps_short_medium_and_long) {
  using PairingHttp::Release;
  using PairingHttp::classifyRelease;
  CHECK(classifyRelease(1000, 1000, 5000) == Release::Short);
  CHECK(classifyRelease(1000, 1100, 5000) == Release::Short);
  CHECK(classifyRelease(1000, 1000 + kMaxShortPressMs, 5000) == Release::Short);
  CHECK(classifyRelease(1000, 1001 + kMaxShortPressMs, 5000) == Release::Medium);
  CHECK(classifyRelease(1000, 3000, 5000) == Release::Medium);
  CHECK(classifyRelease(1000, 5999, 5000) == Release::Medium);
  CHECK(classifyRelease(1000, 6000, 5000) == Release::Long);
  CHECK(classifyRelease(0xFFFFFF00u, 0x00000010u, 5000) == Release::Short);  // across the millis wrap
  CHECK(classifyRelease(2000, 1000, 5000) == Release::Long);                 // up before down: never short

  // Only a Short release reaches the core, and the core counts it by its
  // down time; a 1.5-5 s release would never confirm even if it did.
  Rig rig;
  driveVectorToConfirmed(rig);  // pressAfterGuard used down == up
  CHECK(field(rig.status(vectorPairId(), statusNonce()), "status") == "confirmed");
  Rig medium;
  medium.pair(vectorPair());
  medium.reveal(vectorReveal());
  medium.clock.advance(kPressGuardMs + 2000);
  CHECK(medium.core.press(medium.clock.now - 2000, medium.clock.now) == PressResult::Ignored);
  CHECK(medium.core.press(medium.clock.now - 100, medium.clock.now) == PressResult::Confirmed);
}

TEST(code_digits_are_zero_padded) {
  uint8_t digits[kCodeDigits];
  CHECK(PairingHttp::codeDigits(42, digits));
  CHECK(digits[0] == 0 && digits[1] == 0 && digits[2] == 0 && digits[3] == 4 && digits[4] == 2);
  CHECK(PairingHttp::codeDigits(62351, digits));
  CHECK(digits[0] == 6 && digits[1] == 2 && digits[2] == 3 && digits[3] == 5 && digits[4] == 1);
  CHECK(PairingHttp::codeDigits(0, digits));
  CHECK(digits[0] == 0 && digits[4] == 0);
  CHECK(PairingHttp::codeDigits(99999, digits));
  CHECK(!PairingHttp::codeDigits(100000, digits));
}

TEST(reset_reasons_map_from_esp_idf_and_only_power_on_and_external_grant) {
  using PairingHttp::resetReasonFromEsp;
  // ESP-IDF 4.4 esp_reset_reason_t order (esp_system.h).
  const ResetReason expected[] = {ResetReason::Unknown,     ResetReason::PowerOn,           ResetReason::External,
                                  ResetReason::Software,    ResetReason::Panic,             ResetReason::InterruptWatchdog,
                                  ResetReason::TaskWatchdog, ResetReason::OtherWatchdog,    ResetReason::DeepSleep,
                                  ResetReason::Brownout,    ResetReason::Sdio};
  for (int value = 0; value <= 10; ++value) {
    CHECK(resetReasonFromEsp(value) == expected[value]);
    CHECK(static_cast<int>(resetReasonFromEsp(value)) == value);
    CHECK(bootMayGrant(resetReasonFromEsp(value)) == (value == 1 || value == 2));
  }
  CHECK(resetReasonFromEsp(11) == ResetReason::Unknown);
  CHECK(resetReasonFromEsp(-1) == ResetReason::Unknown);
}

// --- Device self-test ------------------------------------------------------------------------

class HostProbe : public PairingSelfTest::Probe {
public:
  uint32_t t = 0;
  uint32_t micros() override { return t += 7; }
  uint32_t stackFreeMinBytes() override { return 4096; }
};

bool sameBytes(const uint8_t* data, size_t length, const std::string& hex) {
  const Bytes expected = fromHex(hex);
  return expected.size() == length && std::memcmp(data, expected.data(), length) == 0;
}

TEST(self_test_values_match_the_vector_file) {
  namespace V = PairingSelfTest::Vectors;
  const MiniJson::Value& sm = vectors()["status_mac"];
  CHECK(std::string(V::kHardwareUid) == uid());
  CHECK(std::string(V::kPairId) == happy()["pair_id"].str());
  CHECK(codeText(V::kCode) == happy()["code_text"].str());
  CHECK(sameBytes(V::kAppPub, sizeof(V::kAppPub), happy()["app_pub_hex"].str()));
  CHECK(sameBytes(V::kNa, sizeof(V::kNa), happy()["na_hex"].str()));
  CHECK(sameBytes(V::kCommit, sizeof(V::kCommit), happy()["commit_hex"].str()));
  CHECK(sameBytes(V::kBoardPrivate, sizeof(V::kBoardPrivate), happy()["board_private_hex"].str()));
  CHECK(sameBytes(V::kBoardPub, sizeof(V::kBoardPub), happy()["board_pub_hex"].str()));
  CHECK(sameBytes(V::kNb, sizeof(V::kNb), happy()["nb_hex"].str()));
  CHECK(sameBytes(V::kPairIdBytes, sizeof(V::kPairIdBytes), happy()["pair_id_bytes_hex"].str()));
  CHECK(sameBytes(V::kZ, sizeof(V::kZ), happy()["z_hex"].str()));
  CHECK(sameBytes(V::kSessionKey, sizeof(V::kSessionKey), happy()["k_hex"].str()));
  CHECK(sameBytes(V::kStatusKey, sizeof(V::kStatusKey), sm["k_status_hex"].str()));
  CHECK(sameBytes(V::kStatusNonce, sizeof(V::kStatusNonce), sm["nonce_hex"].str()));
  CHECK(sameBytes(V::kPendingMac, sizeof(V::kPendingMac), sm["pending_mac_hex"].str()));
  CHECK(sameBytes(V::kConfirmedMac, sizeof(V::kConfirmedMac), sm["confirmed_mac_hex"].str()));
  CHECK(sameBytes(V::kGcmNonce, sizeof(V::kGcmNonce), happy()["gcm_nonce_hex"].str()));
  CHECK(sameBytes(V::kCiphertextWithTag, sizeof(V::kCiphertextWithTag), happy()["ct_with_tag_hex"].str()));
  PairingHost::Crypto crypto;
  const std::string& plaintext = happy()["plaintext"].str();
  uint8_t digest[kDigestBytes];
  crypto.sha256(reinterpret_cast<const uint8_t*>(plaintext.data()), plaintext.size(), digest);
  CHECK(std::memcmp(digest, V::kPlaintextSha256, kDigestBytes) == 0);
  CHECK(V::kPlaintextBytes == plaintext.size());
  CHECK(V::kInvalidPointCount == vectors()["invalid_points"].items.size());
  size_t offset = 0;
  for (size_t i = 0; i < vectors()["invalid_points"].items.size(); ++i) {
    const std::string& hex = vectors()["invalid_points"].items[i]["hex"].str();
    CHECK(V::kInvalidPointLengths[i] == hex.size() / 2);
    CHECK(sameBytes(V::kInvalidPointBytes + offset, V::kInvalidPointLengths[i], hex));
    offset += V::kInvalidPointLengths[i];
  }
  CHECK(offset == sizeof(V::kInvalidPointBytes));
}

TEST(self_test_passes_on_the_host_crypto) {
  PairingHost::Crypto crypto;
  HostProbe probe;
  const PairingSelfTest::Result result = PairingSelfTest::run(crypto, probe);
  CHECK(result.commitment);
  CHECK(result.keygen);
  CHECK(result.ecdh);
  CHECK(result.sessionKey);
  CHECK(result.statusKey);
  CHECK(result.code);
  CHECK(result.statusMacs);
  CHECK(result.gcmOpen);
  CHECK(result.gcmTamperRefused);
  CHECK(result.invalidPoints);
  CHECK(result.invalidPointsRefused == 14);
  CHECK(result.coreRun);
  CHECK(result.allPassed());
  CHECK(result.keygenUs > 0 && result.ecdhUs > 0 && result.gcmOpenUs > 0);
  CHECK(result.stackFreeMinBytes == 4096);
}

TEST(self_test_fails_on_a_broken_crypto_port) {
  PairingHost::Crypto crypto;
  crypto.failNextOpen = true;
  HostProbe probe;
  const PairingSelfTest::Result result = PairingSelfTest::run(crypto, probe);
  CHECK(!result.gcmOpen);
  CHECK(!result.allPassed());
}

// --- Last: nothing secret in any log line -----------------------------------------------------------

// --- Review 6: body caps and field types (N5) -------------------------------------------------

// `body` with spaces before its final '}' so it is exactly `length` bytes.
std::string padTo(const std::string& body, size_t length) {
  if (body.size() > length || body.empty() || body.back() != '}') return "<cannot pad>";
  return body.substr(0, body.size() - 1) + std::string(length - body.size(), ' ') + "}";
}

TEST(each_body_is_accepted_exactly_at_its_cap_and_refused_one_byte_over) {
  {
    Rig rig;
    const std::string atCap = padTo(vectorPair(), PairingHttp::kMaxPairBodyBytes);
    CHECK(atCap.size() == 256);
    CHECK(rig.pair(padTo(vectorPair(), PairingHttp::kMaxPairBodyBytes + 1)).status == 400);
    CHECK(!rig.core.hasActivePairing());
    CHECK(rig.core.pairBudget() == kPairBudget);
    CHECK(rig.pair(atCap).status == 200);
  }
  {
    Rig rig;
    rig.pair(vectorPair());
    const std::string atCap = padTo(vectorReveal(), PairingHttp::kMaxRevealBodyBytes);
    CHECK(atCap.size() == 512);
    const Response& over = rig.reveal(padTo(vectorReveal(), PairingHttp::kMaxRevealBodyBytes + 1));
    CHECK(over.status == 400);
    CHECK(field(over, "error") == "pair_bad_request");
    CHECK(rig.core.display() == Display::Waiting);  // nothing changed
    CHECK(rig.reveal(atCap).status == 200);
  }
  {
    Rig rig;
    driveVectorToConfirmed(rig);
    const std::string atCap = padTo(vectorSession(), PairingHttp::kMaxSessionV2BodyBytes);
    CHECK(atCap.size() == 1600);
    const Response& over = rig.session(padTo(vectorSession(), PairingHttp::kMaxSessionV2BodyBytes + 1));
    CHECK(over.status == 400);
    CHECK(field(over, "error") == "pair_bad_request");
    CHECK(rig.crypto.openCalls == 0);
    CHECK(rig.session(atCap).status == 200);
    CHECK(rig.board.submits == 1);
  }
}

TEST(every_binary_field_must_be_a_json_string) {
  const std::vector<std::string> notStrings = {"42", "null", "true", "[]", "{}", "[\"x\"]"};
  {
    Rig rig;
    for (const std::string& value : notStrings) {
      CHECK(rig.pair("{\"commit\":" + value + "}").status == 400);
    }
    CHECK(!rig.core.hasActivePairing());
    CHECK(rig.core.pairBudget() == kPairBudget);
  }
  {
    Rig rig;
    rig.pair(vectorPair());
    const MiniJson::Value& r = bodies()["reveal_request"];
    for (const std::string& value : notStrings) {
      const std::string pairId = "\"" + r["pair_id"].str() + "\"";
      const std::string appPub = "\"" + r["app_pub"].str() + "\"";
      const std::string na = "\"" + r["na"].str() + "\"";
      const std::string bodies3[] = {
          "{\"pair_id\":" + value + ",\"app_pub\":" + appPub + ",\"na\":" + na + "}",
          "{\"pair_id\":" + pairId + ",\"app_pub\":" + value + ",\"na\":" + na + "}",
          "{\"pair_id\":" + pairId + ",\"app_pub\":" + appPub + ",\"na\":" + value + "}",
      };
      for (const std::string& body : bodies3) {
        const Response& answer = rig.reveal(body);
        CHECK(answer.status == 400);
        CHECK(field(answer, "error") == "pair_bad_request");
      }
    }
    CHECK(rig.core.display() == Display::Waiting);  // still waiting for its reveal
    CHECK(rig.reveal(vectorReveal()).status == 200);
  }
  {
    Rig rig;
    driveVectorToConfirmed(rig);
    const MiniJson::Value& r = bodies()["session_request"];
    for (const std::string& value : notStrings) {
      const std::string pairId = "\"" + vectorPairId() + "\"";
      const std::string nonce = "\"" + r["nonce"].str() + "\"";
      const std::string ct = "\"" + r["ct"].str() + "\"";
      const std::string bodies3[] = {
          "{\"schema_version\":2,\"pair_id\":" + value + ",\"nonce\":" + nonce + ",\"ct\":" + ct + "}",
          "{\"schema_version\":2,\"pair_id\":" + pairId + ",\"nonce\":" + value + ",\"ct\":" + ct + "}",
          "{\"schema_version\":2,\"pair_id\":" + pairId + ",\"nonce\":" + nonce + ",\"ct\":" + value + "}",
      };
      for (const std::string& body : bodies3) {
        CHECK(rig.session(body).status == 400);
      }
    }
    CHECK(rig.crypto.openCalls == 0);
    CHECK(rig.session(vectorSession()).status == 200);
  }
}

// --- Review 6, S1: the request-head screen and the body buffer ----------------------------------

using PairingHttp::HeadVerdict;
using PairingHttp::Route;

PairingHttp::HeadScreen screenText(const std::string& text, bool timedOut = false) {
  return PairingHttp::screenRequestHead(text.data(), text.size(), timedOut);
}

std::string postHead(const char* path, size_t length, const std::string& extra = "") {
  return std::string("POST ") + path + " HTTP/1.1\r\nHost: 192.168.4.1\r\nContent-Type: application/json\r\n" +
         "Content-Length: " + std::to_string(length) + "\r\n" + extra + "\r\n";
}

TEST(the_head_screen_passes_only_known_routes_within_their_caps) {
  struct Cap {
    const char* path;
    Route route;
    size_t cap;
  };
  const Cap caps[] = {{PairingHttp::kPairPath, Route::Pair, 256},
                      {PairingHttp::kRevealPath, Route::Reveal, 512},
                      {PairingHttp::kSessionPath, Route::Session, 1600}};
  for (const Cap& c : caps) {
    CHECK(PairingHttp::routeBodyCap(c.route) == c.cap);
    const PairingHttp::HeadScreen at = screenText(postHead(c.path, c.cap));
    CHECK(at.verdict == HeadVerdict::Pass);
    CHECK(at.route == c.route);
    CHECK(at.contentLength == static_cast<long>(c.cap));
    const PairingHttp::HeadScreen over = screenText(postHead(c.path, c.cap + 1));
    CHECK(over.verdict == HeadVerdict::Reject);
    CHECK(over.status == 413);
    CHECK(over.error && std::string(over.error) == "request_too_large");
    // N6: no query arguments on a POST route.
    const std::string withQuery = std::string(c.path) + "?plain=%7B%7D";
    const PairingHttp::HeadScreen query = screenText(postHead(withQuery.c_str(), 10));
    CHECK(query.verdict == HeadVerdict::Reject);
    CHECK(query.status == 400);
    CHECK(screenText(postHead((std::string(c.path) + "?").c_str(), 10)).verdict == HeadVerdict::Reject);
    // The head may run into the body: still judged on the head alone.
    CHECK(screenText(postHead(c.path, 7) + "{\"a\":1}").verdict == HeadVerdict::Pass);
    // A POST without a body passes (the endpoint answers it).
    CHECK(screenText(std::string("POST ") + c.path + " HTTP/1.1\r\n\r\n").verdict == HeadVerdict::Pass);
  }
  const char* gets[] = {PairingHttp::kRootPath, PairingHttp::kInfoPath, PairingHttp::kNetworksPath,
                        PairingHttp::kStatusPath};
  for (const char* path : gets) {
    CHECK(screenText(std::string("GET ") + path + " HTTP/1.1\r\nHost: x\r\n\r\n").verdict == HeadVerdict::Pass);
    CHECK(screenText(std::string("GET ") + path + "?a=b HTTP/1.0\r\n\r\n").verdict == HeadVerdict::Pass);
    const PairingHttp::HeadScreen post = screenText(postHead(path, 2));
    CHECK(post.verdict == HeadVerdict::Reject);
    CHECK(post.status == 405);
    CHECK(screenText(std::string("GET ") + path + " HTTP/1.1\r\nContent-Length: 5\r\n\r\n").status == 400);
  }
  CHECK(screenText("GET /api/v1/provisioning/pair HTTP/1.1\r\n\r\n").status == 405);
  CHECK(screenText("PUT /api/v1/provisioning/session HTTP/1.1\r\n\r\n").status == 405);
  CHECK(screenText("DELETE / HTTP/1.1\r\n\r\n").status == 405);
  CHECK(screenText("GET /generate_204 HTTP/1.1\r\n\r\n").status == 404);
  CHECK(screenText("GET /api/v1/provisioning/info/ HTTP/1.1\r\n\r\n").status == 404);
}

TEST(the_head_screen_refuses_what_webserver_would_mishandle) {
  const char* session = PairingHttp::kSessionPath;
  // multipart: WebServer parses it with no limit and can loop for ever.
  const PairingHttp::HeadScreen multipart =
      screenText(std::string("POST ") + session +
                 " HTTP/1.1\r\nContent-Type: multipart/form-data; boundary=x\r\nContent-Length: 10\r\n\r\n");
  CHECK(multipart.verdict == HeadVerdict::Reject);
  CHECK(multipart.status == 415);
  CHECK(screenText(std::string("POST ") + session + " HTTP/1.1\r\ncontent-type: MULTIPART/mixed\r\n\r\n").status == 415);
  CHECK(screenText(postHead(session, 10, "Transfer-Encoding: chunked\r\n")).status == 400);
  CHECK(screenText(postHead(session, 10, "Content-Length: 10\r\n")).status == 400);  // twice
  CHECK(screenText(std::string("POST ") + session + " HTTP/1.1\r\nContent-Length: 1e3\r\n\r\n").status == 400);
  CHECK(screenText(std::string("POST ") + session + " HTTP/1.1\r\nContent-Length: -1\r\n\r\n").status == 400);
  CHECK(screenText(std::string("POST ") + session + " HTTP/1.1\r\nContent-Length: 99999999999\r\n\r\n").status == 400);
  CHECK(screenText(std::string("POST ") + session + " HTTP/1.1\r\nContent-Length:\r\n\r\n").status == 400);
  CHECK(screenText(std::string("POST ") + session + " HTTP/1.1\r\nNo colon here\r\n\r\n").status == 400);
  CHECK(screenText(std::string("POST ") + session + " HTTP/1.1\r\n folded: x\r\n\r\n").status == 400);
  CHECK(screenText(std::string("POST ") + session + " HTTP/1.1\nHost: x\r\n\r\n").verdict == HeadVerdict::Reject);
  CHECK(screenText(std::string("POST ") + session + " HTTP/2\r\n\r\n").status == 400);
  CHECK(screenText(std::string("POST  ") + session + " HTTP/1.1\r\n\r\n").status == 400);
  const std::string nul = std::string("POST ") + session + " HTTP/1.1\r\nX: a" + std::string(1, '\0') + "b\r\n\r\n";
  CHECK(screenText(nul).status == 400);
}

TEST(the_head_screen_waits_without_blocking_and_bounds_size_and_time) {
  const std::string head = "GET /api/v1/provisioning/info HTTP/1.1\r\nHost: x\r\n\r\n";
  for (size_t cut = 0; cut < head.size(); ++cut) {
    const std::string part = head.substr(0, cut);
    CHECK(screenText(part).verdict == HeadVerdict::Wait);  // a slow client: the loop moves on
    const PairingHttp::HeadScreen late = screenText(part, true);
    CHECK(late.verdict == HeadVerdict::Reject);
    CHECK(late.status == 408);
  }
  CHECK(screenText(head, true).verdict == HeadVerdict::Pass);  // all there in time
  // Exactly the cap passes; one byte more does not (and nothing longer is read).
  const std::string start = "GET /api/v1/provisioning/info HTTP/1.1\r\nX-Pad: ";
  const std::string exact = start + std::string(PairingHttp::kMaxRequestHeadBytes - start.size() - 4, 'a') + "\r\n\r\n";
  CHECK(exact.size() == PairingHttp::kMaxRequestHeadBytes);
  CHECK(screenText(exact).verdict == HeadVerdict::Pass);
  const std::string over = start + std::string(PairingHttp::kMaxRequestHeadBytes - start.size() - 3, 'a') + "\r\n\r\n";
  const PairingHttp::HeadScreen big = screenText(over);
  CHECK(big.verdict == HeadVerdict::Reject);
  CHECK(big.status == 431);
  CHECK(screenText(std::string(PairingHttp::kMaxRequestHeadBytes, 'G')).status == 431);
  CHECK(screenText(std::string(PairingHttp::kMaxRequestHeadBytes - 1, 'G')).verdict == HeadVerdict::Wait);
}

TEST(the_body_buffer_holds_at_most_the_cap_and_is_wiped) {
  using State = PairingHttp::BodyBuffer::State;
  PairingHttp::BodyBuffer body;
  CHECK(body.clear());
  body.start(0, 256, 100);
  CHECK(body.state() == State::Complete);
  CHECK(body.length() == 0);
  body.start(-5, 256, 100);
  CHECK(body.state() == State::Complete);
  body.start(257, 256, 100);
  CHECK(body.state() == State::TooLarge);  // decided before a byte is read
  CHECK(body.wanted() == 0);
  body.start(PairingHttp::kMaxBodyBytes + 1, 4096, 100);
  CHECK(body.state() == State::TooLarge);  // never over the one buffer
  body.start(256, 256, 100);
  CHECK(body.state() == State::Reading);
  CHECK(body.wanted() == 256);
  std::memset(body.tail(), 'a', 100);
  body.commit(100);
  CHECK(body.wanted() == 156);
  std::memset(body.tail(), 'b', 156);
  body.commit(156);
  CHECK(body.state() == State::Complete);
  CHECK(body.length() == 256);
  CHECK(body.data()[0] == 'a' && body.data()[255] == 'b' && body.data()[256] == '\0');
  body.wipe();
  CHECK(body.clear());
  CHECK(body.state() == State::Idle);

  body.start(10, 256, 1000);
  body.commit(11);  // more than asked: refused, not guessed
  CHECK(body.state() == State::TooLarge);
  body.start(10, 256, 1000);
  body.commit(4);
  CHECK(!body.deadlinePassed(1000 + PairingHttp::kBodyDeadlineMs - 1));
  CHECK(body.deadlinePassed(1000 + PairingHttp::kBodyDeadlineMs));
  body.abandon();
  CHECK(body.state() == State::Incomplete);
  body.start(10, 256, 0xFFFFFF00u);  // millis() wraps
  CHECK(!body.deadlinePassed(0x00000010u));
  CHECK(body.deadlinePassed(0xFFFFFF00u + PairingHttp::kBodyDeadlineMs));
  body.wipe();
  CHECK(body.clear());

  Response r;
  PairingHttp::refuseBody(Route::Pair, State::TooLarge, r);
  CHECK(r.status == 413);
  CHECK(field(r, "error") == "request_too_large");
  PairingHttp::refuseBody(Route::Reveal, State::Incomplete, r);
  CHECK(r.status == 408);
  CHECK(field(r, "error") == "request_timeout");
  PairingHttp::refuseBody(Route::Session, State::TooLarge, r);
  CHECK(r.status == 413);
  CHECK(field(r, "accepted") == "false");  // the v1 session shape the shipped app reads
  CHECK(field(r, "next_step") == "retry");
  CHECK(field(r, "error") == "request_too_large");
  PairingHttp::refuseRequest(Route::None, 404, "not_found", r);
  CHECK(r.status == 404);
  CHECK(field(r, "error") == "not_found");
}

// --- Review 6, S4: the wiring decisions -----------------------------------------------------------

using PairingWiring::BootFacts;
using PairingWiring::BootGrant;
using PairingWiring::Entry;
using PairingWiring::Visual;

struct FakePort : PairingWiring::Port {
  std::vector<std::pair<uint32_t, uint32_t>> releases;
  int shortDrops = 0;
  int timedDrops = 0;
  int heldIgnored = 0;
  int ownerWrites = 0;
  bool ownerRecovery = false;
  bool takeTimedRelease(uint32_t& downMs, uint32_t& upMs) override {
    if (releases.empty()) return false;
    downMs = releases.front().first;
    upMs = releases.front().second;
    releases.erase(releases.begin());
    return true;
  }
  void dropShortPresses() override { ++shortDrops; }
  void dropTimedReleases() override {
    ++timedDrops;
    releases.clear();
  }
  void ignoreHeldPress() override { ++heldIgnored; }
  void writeOwnerRecovery(bool open) override {
    ++ownerWrites;
    ownerRecovery = open;
  }
  void log(const char* text) override { allLogLines().push_back(text); }
};

struct Wired {
  Rig rig{false};
  FakePort port;
  PairingWiring::Controller wiring{rig.core, port};
  uint8_t digits[kCodeDigits] = {0, 0, 0, 0, 0};

  // One setup tick as FirmwareApp runs it: button, then LEDs.
  bool freePress = false;
  Visual tick(bool portalReady = true) {
    freePress = wiring.setupTick(5000, rig.clock.now);
    const Visual visual = wiring.visual(false, portalReady, true, digits);
    wiring.drawn(visual, rig.clock.now, digits);
    return visual;
  }
  void release(uint32_t downMs, uint32_t upMs) { port.releases.push_back({downMs, upMs}); }
};

BootFacts bootFacts(ResetReason reason) {
  BootFacts facts;
  facts.reason = reason;
  facts.resetEpoch = 7;
  return facts;
}

BootFacts factoryFacts() {
  BootFacts facts = bootFacts(ResetReason::Software);
  facts.factoryGrantPresent = true;
  facts.factoryGrantDeleted = true;
  facts.factoryGrantEpoch = 7;
  return facts;
}

const ResetReason kAllReasons[] = {ResetReason::Unknown,      ResetReason::PowerOn,       ResetReason::External,
                                   ResetReason::Software,     ResetReason::Panic,         ResetReason::InterruptWatchdog,
                                   ResetReason::TaskWatchdog, ResetReason::OtherWatchdog, ResetReason::DeepSleep,
                                   ResetReason::Brownout,     ResetReason::Sdio};

TEST(boot_grants_only_for_power_on_or_the_one_shot_factory_reset_flag) {
  for (ResetReason reason : kAllReasons) {
    const bool physical = reason == ResetReason::PowerOn || reason == ResetReason::External;
    for (bool setUp : {false, true}) {
      CHECK(PairingWiring::bootGrant(bootFacts(reason), false, setUp) == BootGrant::None);  // not into setup
      CHECK(PairingWiring::bootGrant(bootFacts(reason), true, setUp) ==
            (physical ? BootGrant::PowerOn : BootGrant::None));
      BootFacts withFlag = factoryFacts();
      withFlag.reason = reason;
      const BootGrant expected = physical ? BootGrant::PowerOn
                                 : (reason == ResetReason::Software && !setUp) ? BootGrant::AfterFactoryReset
                                                                               : BootGrant::None;
      CHECK(PairingWiring::bootGrant(withFlag, true, setUp) == expected);
      CHECK(PairingWiring::bootGrant(withFlag, false, setUp) == BootGrant::None);
    }
  }
  // Every condition of the one-shot flag on its own.
  CHECK(PairingWiring::bootGrant(factoryFacts(), true, false) == BootGrant::AfterFactoryReset);
  BootFacts f = factoryFacts();
  f.factoryGrantPresent = false;
  CHECK(PairingWiring::bootGrant(f, true, false) == BootGrant::None);
  f = factoryFacts();
  f.factoryGrantDeleted = false;  // the delete did not reach flash
  CHECK(PairingWiring::bootGrant(f, true, false) == BootGrant::None);
  f = factoryFacts();
  f.factoryGrantEpoch = 6;  // another reset's flag
  CHECK(PairingWiring::bootGrant(f, true, false) == BootGrant::None);
  f.factoryGrantEpoch = 8;
  CHECK(PairingWiring::bootGrant(f, true, false) == BootGrant::None);
  CHECK(PairingWiring::bootGrant(factoryFacts(), true, true) == BootGrant::None);   // set up
  CHECK(PairingWiring::bootGrant(factoryFacts(), false, false) == BootGrant::None); // not into setup
}

TEST(owner_recovery_flag_forces_setup_only_on_a_power_on_boot) {
  for (ResetReason reason : kAllReasons) {
    BootFacts facts = bootFacts(reason);
    CHECK(!PairingWiring::ownerRecoveryForcesSetup(facts));
    facts.ownerRecoveryOpen = true;
    const bool physical = reason == ResetReason::PowerOn || reason == ResetReason::External;
    CHECK(PairingWiring::ownerRecoveryForcesSetup(facts) == physical);
    facts.pendingOtaBoot = true;
    CHECK(!PairingWiring::ownerRecoveryForcesSetup(facts));
  }
}

TEST(controller_boot_grants_once_and_otherwise_opens_setup_without_a_grant) {
  {
    Wired w;
    CHECK(w.wiring.boot(bootFacts(ResetReason::PowerOn), true, true) == BootGrant::PowerOn);
    CHECK(w.rig.core.pairBudget() == kPairBudget);
    CHECK(w.rig.core.setupOpen());
  }
  {
    Wired w;
    CHECK(w.wiring.boot(factoryFacts(), true, false) == BootGrant::AfterFactoryReset);
    CHECK(w.rig.core.pairBudget() == kPairBudget);
    CHECK(!w.rig.core.grantFromBoot(ResetReason::PowerOn));  // the boot's one grant is used
  }
  for (ResetReason reason : kAllReasons) {
    if (reason == ResetReason::PowerOn || reason == ResetReason::External) continue;
    Wired w;
    CHECK(w.wiring.boot(bootFacts(reason), true, false) == BootGrant::None);
    CHECK(w.rig.core.pairBudget() == 0);
    CHECK(w.rig.core.setupOpen());  // N3: open, so a hold in setup is refused by the core
    CHECK(!w.rig.core.grantOnEnteringSetup());
    CHECK(!w.rig.core.grantFromBoot(ResetReason::PowerOn));  // the boot decision was taken
  }
  {
    Wired w;  // boots into tracking: nothing here (leftSetup runs through enterState_)
    CHECK(w.wiring.boot(bootFacts(ResetReason::PowerOn), false, true) == BootGrant::None);
    CHECK(w.rig.core.pairBudget() == 0);
    CHECK(!w.rig.core.setupOpen());
  }
}

TEST(entering_setup_grants_only_for_the_hold_and_the_owner_command) {
  {
    Wired w;
    w.release(1, 2);
    w.wiring.enteredSetup(Entry::HoldFromTracking);
    CHECK(w.rig.core.pairBudget() == kPairBudget);
    CHECK(w.port.ownerRecovery);  // (A) a replug re-arms
    CHECK(w.port.releases.empty());  // a release from before setup is dropped
  }
  {
    Wired w;
    w.wiring.enteredSetup(Entry::OwnerCommand);
    CHECK(w.rig.core.pairBudget() == kPairBudget);
    CHECK(w.port.ownerRecovery);
  }
  {
    Wired w;
    w.wiring.enteredSetup(Entry::Other);
    CHECK(w.rig.core.pairBudget() == 0);
    CHECK(w.rig.core.setupOpen());
    CHECK(!w.port.ownerRecovery);
    CHECK(w.port.ownerWrites == 0);
    CHECK(!w.rig.core.grantOnEnteringSetup());
  }
}

TEST(leaving_setup_ends_the_pairing_spends_the_budget_and_drops_presses) {
  Wired w;
  w.wiring.enteredSetup(Entry::HoldFromTracking);
  CHECK(w.rig.pair(vectorPair()).status == 200);
  CHECK(w.rig.reveal(vectorReveal()).status == 200);
  w.tick();
  const int shortDropsBefore = w.port.shortDrops;
  w.release(5, 6);
  w.wiring.leftSetup();
  CHECK(!w.rig.core.setupOpen());  // fails if leaveSetup() is not called
  CHECK(w.rig.core.pairBudget() == 0);
  CHECK(!w.rig.core.hasActivePairing());
  CHECK(field(w.rig.status(vectorPairId(), statusNonce()), "status") == "expired");
  CHECK(w.port.shortDrops == shortDropsBefore + 1);
  CHECK(w.port.releases.empty());
  CHECK(w.port.heldIgnored == 1);  // N4: a press still held never toggles the habit
  CHECK(!w.port.ownerRecovery);    // (A) cleared on every exit
  CHECK(!w.wiring.codeDrawn());
  // The next hold from tracking gives its own grant.
  w.wiring.enteredSetup(Entry::HoldFromTracking);
  CHECK(w.rig.core.pairBudget() == kPairBudget);
}

TEST(the_setup_tick_never_grants) {
  Wired w;
  w.wiring.enteredSetup(Entry::Other);
  for (int i = 0; i < 50; ++i) {
    const uint32_t t = w.rig.clock.now;
    w.release(t, t + 100);    // short
    w.release(t, t + 2000);   // medium
    w.release(t, t + 5000);   // the hold
    w.release(t, t + 9000);
    w.release(t + 10, t);     // wrapped
    w.tick();
    w.rig.clock.advance(250);
    CHECK(w.rig.core.pairBudget() == 0);  // fails if a grant is added to the setup tick
    CHECK(!w.rig.core.pairReady());
  }
  CHECK(w.port.shortDrops >= 50);  // counted presses are dropped on every tick
}

TEST(the_press_guard_counts_from_the_first_frame_that_drew_the_code) {
  // S2: the core's code is visible at t0, but the loop stalls and first draws
  // it 3 s later. A press 2.5 s after t0 is not confirmed; 2 s after the draw is.
  Wired w;
  w.wiring.enteredSetup(Entry::OwnerCommand);
  CHECK(w.rig.pair(vectorPair()).status == 200);
  CHECK(w.rig.reveal(vectorReveal()).status == 200);
  const uint32_t t0 = w.rig.clock.now;
  CHECK(w.rig.core.display() == Display::Code);
  w.release(t0 + 2500, t0 + 2600);  // the core alone would accept this one
  w.rig.clock.now = t0 + 3000;      // the stalled loop runs again
  w.wiring.setupTick(5000, w.rig.clock.now);
  CHECK(field(w.rig.status(vectorPairId(), statusNonce()), "status") == "pending");
  CHECK(!w.wiring.codeDrawn());  // nothing drawn yet
  CHECK(w.tick() == Visual::Code);
  CHECK(w.wiring.codeDrawn());
  CHECK(w.wiring.codeDrawnAtMs() == t0 + 3000);
  CHECK(codeText(w.digits[0] * 10000 + w.digits[1] * 1000 + w.digits[2] * 100 + w.digits[3] * 10 + w.digits[4]) ==
        happy()["code_text"].str());
  w.rig.clock.now = t0 + 4000;
  CHECK(w.tick() == Visual::Code);
  CHECK(w.wiring.codeDrawnAtMs() == t0 + 3000);  // the first frame counts, not the latest
  w.release(t0 + 4999, t0 + 5100);  // 1999 ms after the draw
  w.rig.clock.now = t0 + 5200;
  w.tick();
  CHECK(field(w.rig.status(vectorPairId(), statusNonce()), "status") == "pending");
  w.release(t0 + 5000, t0 + 5300);  // exactly 2 s after the draw
  w.rig.clock.now = t0 + 5400;
  w.tick();
  CHECK(field(w.rig.status(vectorPairId(), statusNonce()), "status") == "confirmed");
  CHECK(w.tick() == Visual::Confirmed);
  CHECK(!w.wiring.codeDrawn());  // reset when the LEDs no longer show the code
}

TEST(a_press_with_nothing_drawn_or_too_long_never_reaches_the_core) {
  Wired w;
  w.wiring.enteredSetup(Entry::OwnerCommand);
  w.rig.pair(vectorPair());
  w.rig.reveal(vectorReveal());
  const uint32_t t0 = w.rig.clock.now;
  // The LEDs show something else (e.g. the code was never drawn): no press.
  w.wiring.drawn(Visual::Recovery, t0, w.digits);
  w.release(t0 + 5000, t0 + 5100);
  w.rig.clock.now = t0 + 6000;
  w.wiring.setupTick(5000, w.rig.clock.now);
  CHECK(field(w.rig.status(vectorPairId(), statusNonce()), "status") == "pending");
  w.tick();  // drawn now
  w.release(t0 + 9000, t0 + 9000 + kMaxShortPressMs + 1);  // a medium press
  w.release(t0 + 9000, t0 + 9000 + 5000);                   // a hold
  w.rig.clock.now = t0 + 15000;
  w.tick();
  CHECK(field(w.rig.status(vectorPairId(), statusNonce()), "status") == "pending");
  CHECK(PairingWiring::pressMayReachCore(true, 100, 2100));
  CHECK(!PairingWiring::pressMayReachCore(true, 100, 2099));
  CHECK(!PairingWiring::pressMayReachCore(false, 100, 999999));
  CHECK(PairingWiring::pressMayReachCore(true, 0xFFFFFF00u, 0xFFFFFF00u + kPressGuardMs));  // wraps
  CHECK(!PairingWiring::pressMayReachCore(true, 5000, 100));  // went down before the draw
}

TEST(a_press_without_a_pairing_is_free_to_cancel_setup) {
  Wired w;
  w.wiring.enteredSetup(Entry::HoldFromTracking);
  const uint32_t t0 = w.rig.clock.now;
  w.tick();
  CHECK(!w.freePress);
  w.release(t0 - 5000, t0 + 300);  // letting go of the hold that opened setup
  w.release(t0 + 400, t0 + 400 + kMaxShortPressMs + 1);  // too long for a press
  w.rig.clock.now = t0 + 3000;
  w.tick();
  CHECK(!w.freePress);
  w.release(t0 + 3100, t0 + 3200);
  w.rig.clock.now = t0 + 3300;
  w.tick();
  CHECK(w.freePress);
  w.tick();
  CHECK(!w.freePress);  // once
}

TEST(a_press_during_or_right_after_a_pairing_never_cancels_setup) {
  Wired w;
  w.wiring.enteredSetup(Entry::HoldFromTracking);
  const uint32_t t0 = w.rig.clock.now;
  w.rig.pair(vectorPair());  // the phone asks; no code on the LEDs yet
  w.release(t0 + 10, t0 + 100);
  w.rig.clock.now = t0 + 200;
  w.tick();
  CHECK(!w.freePress);
  w.rig.reveal(vectorReveal());
  w.tick();                      // the code is drawn
  w.release(t0 + 300, t0 + 400);  // too early for the code
  w.rig.clock.now = t0 + 500;
  w.tick();
  CHECK(!w.freePress);
  w.wiring.hotspotStopped();  // the code goes away under the finger
  w.release(t0 + 600, t0 + 700);
  w.rig.clock.now = t0 + 800;
  w.tick();
  CHECK(!w.freePress);
  w.release(t0 + 500 + kPressGuardMs, t0 + 600 + kPressGuardMs);
  w.rig.clock.now = t0 + 700 + kPressGuardMs;
  w.tick();
  CHECK(w.freePress);

  // Weeks later the time since that pairing no longer fits a signed number.
  const uint32_t later = t0 + 0x90000000u;
  w.rig.clock.now = later;
  w.wiring.enteredSetup(Entry::HoldFromTracking);
  w.release(later + 3000, later + 3100);
  w.rig.clock.now = later + 3200;
  w.tick();
  CHECK(w.freePress);
}

TEST(a_hotspot_stop_or_an_accepted_attempt_spends_the_budget) {
  {
    Wired w;
    w.wiring.enteredSetup(Entry::HoldFromTracking);
    w.rig.pair(vectorPair());
    w.rig.reveal(vectorReveal());
    w.tick();
    w.wiring.hotspotStopped();  // N1
    CHECK(w.rig.core.pairBudget() == 0);
    CHECK(!w.rig.core.hasActivePairing());
    CHECK(!w.wiring.codeDrawn());
    CHECK(w.rig.core.setupOpen());  // still in setup: a hold still grants nothing
  }
  {
    Wired w;  // N10: USB or plaintext v1 accepted while a pairing waits
    w.wiring.enteredSetup(Entry::OwnerCommand);
    w.rig.pair(vectorPair());
    w.wiring.provisioningAccepted();
    CHECK(w.rig.core.pairBudget() == 0);
    CHECK(!w.rig.core.hasActivePairing());
    CHECK(w.rig.info() == ",\"pairing_scheme\":\"p256-commit-sas-v1\",\"pair_ready\":false");
  }
  {
    Wired w;  // N10 after a paired session: the used pairing stays "used"
    w.wiring.enteredSetup(Entry::OwnerCommand);
    driveVectorToConfirmed(w.rig);
    CHECK(w.rig.session(vectorSession()).status == 200);
    w.wiring.provisioningAccepted();
    CHECK(field(w.rig.status(vectorPairId(), statusNonce()), "status") == "used");
    CHECK(w.rig.core.pairBudget() == 0);
  }
}

TEST(the_led_choice_follows_the_core) {
  using PairingWiring::VisualFacts;
  VisualFacts f;
  f.portalReady = true;
  f.hotspotRunning = true;
  f.display = Display::Idle;
  CHECK(PairingWiring::chooseVisual(f) == Visual::Recovery);
  f.display = Display::Ready;
  CHECK(PairingWiring::chooseVisual(f) == Visual::Ready);
  f.failureFlash = true;
  CHECK(PairingWiring::chooseVisual(f) == Visual::Recovery);
  f.failureFlash = false;
  f.portalReady = false;
  CHECK(PairingWiring::chooseVisual(f) == Visual::Recovery);
  f.portalReady = true;
  f.hotspotRunning = false;
  CHECK(PairingWiring::chooseVisual(f) == Visual::Recovery);
  for (bool flash : {false, true}) {
    f.failureFlash = flash;
    f.display = Display::Waiting;
    CHECK(PairingWiring::chooseVisual(f) == Visual::Waiting);
    f.display = Display::Interrupted;
    CHECK(PairingWiring::chooseVisual(f) == Visual::Interrupted);
    f.display = Display::Confirmed;
    CHECK(PairingWiring::chooseVisual(f) == Visual::Confirmed);
    f.display = Display::Code;
    f.codeAvailable = false;
    CHECK(PairingWiring::chooseVisual(f) == Visual::Waiting);  // never digits without shownCode()
    f.codeAvailable = true;
    CHECK(PairingWiring::chooseVisual(f) == Visual::Code);
  }
}

// --- Review 7: the hotspot's own HTTP exchange --------------------------------------------------

using Phase = PairingHttp::Exchange::Phase;

// Feeds `text` to `ex` in pieces of the given sizes (the rest in one piece),
// as the socket code does: never more than spaceLength() at a time.
void feed(PairingHttp::Exchange& ex, const std::string& text, const std::vector<size_t>& pieces, uint32_t now) {
  size_t at = 0;
  size_t piece = 0;
  while (at < text.size() && (ex.phase() == Phase::Head || ex.phase() == Phase::Body)) {
    size_t want = piece < pieces.size() ? pieces[piece++] : text.size() - at;
    if (want > text.size() - at) want = text.size() - at;
    while (want > 0 && (ex.phase() == Phase::Head || ex.phase() == Phase::Body)) {
      size_t n = want < ex.spaceLength() ? want : ex.spaceLength();
      if (n == 0) return;
      std::memcpy(ex.space(), text.data() + at, n);
      ex.received(n, now);
      at += n;
      want -= n;
    }
  }
}

std::string request(const char* method, const std::string& target, const std::string& body,
                    const std::string& extra = "") {
  std::string text = std::string(method) + " " + target + " HTTP/1.1\r\nHost: 192.168.4.1\r\n" + extra;
  if (!body.empty() || std::string(method) == "POST") {
    text += "Content-Type: application/json\r\nContent-Length: " + std::to_string(body.size()) + "\r\n";
  }
  return text + "\r\n" + body;
}

TEST(a_head_split_at_every_byte_boundary_still_passes) {
  const std::string body = vectorReveal();
  const std::string text = request("POST", PairingHttp::kRevealPath, body);
  for (size_t cut = 1; cut < text.size(); ++cut) {
    PairingHttp::Exchange ex;
    ex.begin(1000);
    feed(ex, text, {cut}, 1000 + 50);  // two sends, 50 ms apart
    CHECK(ex.phase() == Phase::Ready);
    CHECK(ex.route() == Route::Reveal);
    CHECK(std::string(ex.body(), ex.bodyLength()) == body);
    CHECK(ex.headHoldsNoBody());  // body bytes that came with the head were moved, not left
  }
  PairingHttp::Exchange bytewise;
  bytewise.begin(0);
  feed(bytewise, text, std::vector<size_t>(text.size(), 1), 10);
  CHECK(bytewise.phase() == Phase::Ready);
  CHECK(std::string(bytewise.body(), bytewise.bodyLength()) == body);
  bytewise.end();
  CHECK(bytewise.clear());
  CHECK(bytewise.phase() == Phase::Idle);

  // A GET with a query, split everywhere.
  const std::string get = request("GET", std::string(PairingHttp::kStatusPath) + "?pair_id=abc&nonce=xyz", "");
  for (size_t cut = 1; cut < get.size(); ++cut) {
    PairingHttp::Exchange ex;
    ex.begin(0);
    feed(ex, get, {cut}, 0);
    CHECK(ex.phase() == Phase::Ready);
    CHECK(ex.route() == Route::Status);
    CHECK(std::string(ex.query(), ex.queryLength()) == "pair_id=abc&nonce=xyz");
  }
}

TEST(the_exchange_counts_its_deadlines_from_pickup_and_refuses_readably) {
  {
    PairingHttp::Exchange ex;
    ex.begin(5000);
    const std::string text = request("GET", PairingHttp::kInfoPath, "");
    feed(ex, text.substr(0, 10), {}, 5000);
    ex.tick(5000 + PairingHttp::kHeadDeadlineMs - 1);
    CHECK(ex.phase() == Phase::Head);
    ex.tick(5000 + PairingHttp::kHeadDeadlineMs);  // 2 s from pickup, however slowly it dripped
    CHECK(ex.phase() == Phase::Refused);
    Response r;
    ex.refusal(r);
    CHECK(r.status == 408);
    CHECK(field(r, "error") == "request_timeout");
    CHECK(ex.spaceLength() == 0);  // nothing more is read into it
    CHECK(ex.clear());
  }
  {
    PairingHttp::Exchange ex;  // ONE 2 s from pickup covers the head and the body
    ex.begin(0);
    const std::string text = request("POST", PairingHttp::kPairPath, vectorPair());
    const size_t headLength = text.size() - vectorPair().size();
    feed(ex, text.substr(0, headLength + 3), {}, 1500);
    CHECK(ex.phase() == Phase::Body);
    ex.tick(PairingHttp::kRequestDeadlineMs - 1);
    CHECK(ex.phase() == Phase::Body);
    ex.tick(PairingHttp::kRequestDeadlineMs);  // not 1500 + 2000
    CHECK(ex.phase() == Phase::Refused);
    Response r;
    ex.refusal(r);
    CHECK(r.status == 408);
    CHECK(ex.clear());  // the part of the body that came is wiped
  }
  {
    PairingHttp::Exchange ex;  // refusals carry a readable body
    ex.begin(0);
    feed(ex, request("POST", std::string(PairingHttp::kSessionPath) + "?plain={}", "{}"), {}, 0);
    CHECK(ex.phase() == Phase::Refused);
    Response r;
    ex.refusal(r);
    CHECK(r.status == 400);
    CHECK(field(r, "accepted") == "false");
    CHECK(field(r, "error") == "bad_request");
  }
  {
    PairingHttp::Exchange ex;  // over the cap: refused from the head alone
    ex.begin(0);
    feed(ex, postHead(PairingHttp::kSessionPath, 100000), {}, 0);
    CHECK(ex.phase() == Phase::Refused);
    Response r;
    ex.refusal(r);
    CHECK(r.status == 413);
  }
  {
    // More bytes than Content-Length: dropped the same way in one chunk or split.
    const std::string body = vectorPair();
    const std::string text = request("POST", PairingHttp::kPairPath, body) + "GET / HTTP/1.1\r\n\r\n";
    for (size_t cut = 0; cut < text.size(); ++cut) {
      PairingHttp::Exchange ex;
      ex.begin(0);
      feed(ex, text, cut == 0 ? std::vector<size_t>{} : std::vector<size_t>{cut}, 0);
      CHECK(ex.phase() == Phase::Ready);
      CHECK(ex.route() == Route::Pair);
      CHECK(std::string(ex.body(), ex.bodyLength()) == body);
      CHECK(ex.headHoldsNoBody());
      CHECK(ex.spaceLength() == 0);  // nothing more is read
    }
  }
  {
    PairingHttp::Exchange ex;  // a head that never ends: 431 at 1,024 bytes
    ex.begin(0);
    feed(ex, "GET / HTTP/1.1\r\nX: " + std::string(2000, 'a'), {}, 0);
    CHECK(ex.phase() == Phase::Refused);
    Response r;
    ex.refusal(r);
    CHECK(r.status == 431);
  }
}

TEST(expect_100_continue_is_answered_before_the_body) {
  PairingHttp::Exchange ex;
  ex.begin(0);
  const std::string body = vectorSession();
  const std::string head = postHead(PairingHttp::kSessionPath, body.size(), "Expect: 100-continue\r\n");
  feed(ex, head, {}, 0);
  CHECK(ex.phase() == Phase::Body);
  CHECK(ex.takeContinue());
  CHECK(!ex.takeContinue());  // once
  feed(ex, body, {}, 1000);
  CHECK(ex.phase() == Phase::Ready);
  CHECK(std::string(ex.body(), ex.bodyLength()) == body);
  // The body already arriving with the head: no 100 needed.
  PairingHttp::Exchange quick;
  quick.begin(0);
  feed(quick, head + body.substr(0, 10), {}, 0);
  CHECK(!quick.takeContinue());
  CHECK(screenText(postHead(PairingHttp::kSessionPath, 10, "Expect: something-else\r\n")).status == 400);
  CHECK(std::string(PairingHttp::kContinueResponse) == "HTTP/1.1 100 Continue\r\n\r\n");
}

TEST(response_heads_are_formatted_with_length_and_close) {
  char out[192];
  const size_t length = PairingHttp::formatResponseHead(out, sizeof(out), 200, "application/json", 42);
  CHECK(std::string(out, length) ==
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 42\r\nConnection: close\r\n\r\n");
  const size_t html = PairingHttp::formatResponseHead(out, sizeof(out), 200, "text/html", 7);
  CHECK(std::string(out, html).find("Content-Type: text/html\r\n") != std::string::npos);
  const size_t refused = PairingHttp::formatResponseHead(out, sizeof(out), 413, nullptr, 0);
  CHECK(std::string(out, refused).find("HTTP/1.1 413 Payload Too Large\r\n") == 0);
  CHECK(PairingHttp::formatResponseHead(out, 20, 200, "application/json", 1) == 0);
  for (int status : {200, 400, 403, 404, 405, 408, 409, 410, 413, 415, 429, 431, 500, 503}) {
    CHECK(std::string(PairingHttp::statusText(status)) != "Error");
  }
}

TEST(the_status_query_is_parsed_with_caps) {
  const char* pairId = nullptr;
  const char* nonce = nullptr;
  size_t pairIdLength = 0;
  size_t nonceLength = 0;
  std::string held;  // the parsed spans point into it
  auto parse = [&](const std::string& q) {
    held = q;
    return PairingHttp::parseStatusQuery(held.data(), held.size(), pairId, pairIdLength, nonce, nonceLength);
  };
  CHECK(parse("pair_id=" + vectorPairId() + "&nonce=" + statusNonce()));
  CHECK(std::string(pairId, pairIdLength) == vectorPairId());
  CHECK(std::string(nonce, nonceLength) == statusNonce());
  CHECK(parse("nonce=" + statusNonce() + "&pair_id=" + vectorPairId() + "&t=1"));  // order, unknown keys
  CHECK(std::string(pairId, pairIdLength) == vectorPairId());
  CHECK(parse(""));
  CHECK(pairId == nullptr && nonce == nullptr);
  CHECK(parse("pair_id=x"));
  CHECK(nonce == nullptr);
  CHECK(!parse("pair_id=a&pair_id=b"));  // repeated
  CHECK(!parse("pair_id=a%41"));         // no escapes
  CHECK(!parse("pair_id=a+b"));
  CHECK(!parse("pair_id"));              // no '='
  CHECK(!parse("&&&"));                  // a flood of empty parts
  CHECK(!parse("pair_id=a&&nonce=b"));
  CHECK(!parse("a=1&b=2&c=3&d=4&e=5"));  // over 4 parts
  CHECK(parse("a=1&b=2&c=3&d=4"));
  CHECK(!parse("pair_id=" + std::string(PairingHttp::kMaxStatusQueryBytes, 'a')));
  CHECK(!parse("pair_id=a&"));
  // Over HTTP: a refused query is answered pair_bad_request, as a missing one is.
  PairingHttp::Exchange ex;
  ex.begin(0);
  feed(ex, request("GET", std::string(PairingHttp::kStatusPath) + "?" + std::string(300, '&'), ""), {}, 0);
  CHECK(ex.phase() == Phase::Ready);  // a long query is still one well-formed head
  CHECK(!PairingHttp::parseStatusQuery(ex.query(), ex.queryLength(), pairId, pairIdLength, nonce, nonceLength));
}

TEST(header_values_are_trimmed_of_spaces_and_tabs) {
  const std::string head = std::string("POST ") + PairingHttp::kPairPath +
                           " HTTP/1.1\r\nContent-Length:\t \t12\t \r\nContent-Type:\tapplication/json\r\n\r\n";
  const PairingHttp::HeadScreen screen = screenText(head);
  CHECK(screen.verdict == HeadVerdict::Pass);
  CHECK(screen.contentLength == 12);
  CHECK(screenText(std::string("POST ") + PairingHttp::kPairPath + " HTTP/1.1\r\nContent-Length: 1\t2\r\n\r\n").status ==
        400);
  CHECK(screenText(std::string("POST ") + PairingHttp::kSessionPath +
                   " HTTP/1.1\r\nContent-Type:\t multipart/form-data\r\n\r\n").status == 415);
  CHECK(screenText(std::string("GET ") + PairingHttp::kInfoPath + " HTTP/1.1\r\nContent-Length:\t0\t\r\n\r\n").verdict ==
        HeadVerdict::Pass);
}

TEST(networks_scans_are_cached_and_never_start_while_a_pairing_is_on_the_leds) {
  using PairingHttp::NetworksAnswer;
  CHECK(PairingHttp::networksAnswer(false, 0, false) == NetworksAnswer::Scan);
  CHECK(PairingHttp::networksAnswer(true, 0, false) == NetworksAnswer::Cache);
  CHECK(PairingHttp::networksAnswer(true, PairingHttp::kNetworksCacheMs - 1, false) == NetworksAnswer::Cache);
  CHECK(PairingHttp::networksAnswer(true, PairingHttp::kNetworksCacheMs, false) == NetworksAnswer::Scan);
  CHECK(PairingHttp::networksAnswer(true, 999999, true) == NetworksAnswer::Cache);  // stale, but no scan now
  CHECK(PairingHttp::networksAnswer(false, 0, true) == NetworksAnswer::Unavailable);
  Rig rig;
  CHECK(rig.core.display() == Display::Ready);
  CHECK(!rig.http.pairingBusy());   // a grant waits: a scan is allowed
  rig.pair(vectorPair());
  CHECK(rig.core.display() == Display::Waiting);
  CHECK(rig.http.pairingBusy());    // waiting for the reveal: no scan
  rig.reveal(vectorReveal());
  CHECK(rig.http.pairingBusy());    // the code
  rig.pressAfterGuard();
  CHECK(rig.http.pairingBusy());    // confirmed
  Rig ended;
  ended.pair(vectorPair());
  ended.core.grantFromOwnerCommand();  // replaces the waiting pairing
  CHECK(ended.core.display() == Display::Interrupted);
  CHECK(ended.http.pairingBusy());  // interrupted: no scan
  ended.clock.advance(PairingCore::kInterruptedMs);
  CHECK(ended.core.display() == Display::Ready);
  CHECK(!ended.http.pairingBusy());
  Rig idle(false);
  CHECK(idle.core.display() == Display::Idle);
  CHECK(!idle.http.pairingBusy());
}

TEST(drawn_restarts_the_guard_when_the_digits_change) {
  Wired w;
  uint8_t a[kCodeDigits] = {1, 2, 3, 4, 5};
  uint8_t b[kCodeDigits] = {1, 2, 3, 4, 6};
  w.wiring.drawn(Visual::Code, 100, a);
  w.wiring.drawn(Visual::Code, 900, a);
  CHECK(w.wiring.codeDrawnAtMs() == 100);
  w.wiring.drawn(Visual::Code, 1500, b);  // another code without a frame in between
  CHECK(w.wiring.codeDrawn());
  CHECK(w.wiring.codeDrawnAtMs() == 1500);
  w.wiring.drawn(Visual::Waiting, 1600, b);
  CHECK(!w.wiring.codeDrawn());
  w.wiring.drawn(Visual::Code, 1700, b);
  CHECK(w.wiring.codeDrawnAtMs() == 1700);
}

TEST(an_accepted_attempt_clears_owner_recovery_and_a_pending_claim_blocks_it) {
  Wired w;
  w.wiring.enteredSetup(Entry::HoldFromTracking);
  CHECK(w.port.ownerRecovery);
  w.wiring.provisioningAccepted();
  CHECK(!w.port.ownerRecovery);
  BootFacts facts = bootFacts(ResetReason::PowerOn);
  facts.ownerRecoveryOpen = true;
  CHECK(PairingWiring::ownerRecoveryForcesSetup(facts));
  facts.pendingClaim = true;  // a power blip during the resumed candidate join
  CHECK(!PairingWiring::ownerRecoveryForcesSetup(facts));
}

TEST(a_factory_grant_flag_whose_delete_did_not_commit_never_grants) {
  for (ResetReason reason : kAllReasons) {
    for (bool setUp : {false, true}) {
      BootFacts f = factoryFacts();
      f.reason = reason;
      f.factoryGrantDeleted = false;
      CHECK(PairingWiring::bootGrant(f, true, setUp) != BootGrant::AfterFactoryReset);
      Wired w;
      CHECK(w.wiring.boot(f, true, setUp) != BootGrant::AfterFactoryReset);
    }
  }
}

// --- Review 8 ----------------------------------------------------------------------------------

PairingHttp::ScannedNetwork net(const std::string& ssid, int rssi, bool secure = true) {
  PairingHttp::ScannedNetwork n{};
  const size_t len = ssid.size() < PairingHttp::kMaxSsidBytes ? ssid.size() : PairingHttp::kMaxSsidBytes;
  std::memcpy(n.ssid, ssid.data(), len);
  n.ssidLength = len;
  n.rssi = rssi;
  n.secure = secure;
  n.authMode = secure ? "wpa2" : "open";
  return n;
}

MiniJson::Value pj(const std::string& text) {
  for (char c : text) CHECK(static_cast<unsigned char>(c) >= 0x20);  // no raw control byte
  return MiniJson::Parser(text).parse();
}
long num(const MiniJson::Value& v) { return std::strtol(v.text.c_str(), nullptr, 10); }

TEST(json_escaping_covers_every_control_byte) {
  char out[64];
  size_t at = 0;
  const char text[] = {'a', 0x01, '"', '\\', '\n', 0x1f, 'b'};
  CHECK(PairingHttp::appendJsonEscaped(out, sizeof(out), at, text, sizeof(text)));
  CHECK(std::string(out, at) == "a\\u0001\\\"\\\\\\n\\u001fb");
  CHECK(pj("\"" + std::string(out, at) + "\"").str() == std::string(text, sizeof(text)));
  for (int c = 0; c < 0x20; ++c) {
    char one = static_cast<char>(c);
    size_t n = 0;
    CHECK(PairingHttp::appendJsonEscaped(out, sizeof(out), n, &one, 1));
    for (size_t i = 0; i < n; ++i) CHECK(static_cast<unsigned char>(out[i]) >= 0x20);
  }
  size_t full = 0;
  CHECK(!PairingHttp::appendJsonEscaped(out, 6, full, text, 2));  // "a\u0001" + NUL needs 8
  CHECK(full == 0);
}

TEST(the_networks_answer_lists_the_strongest_twenty_within_three_kilobytes) {
  // An SSID with 0x01 in it: valid JSON.
  std::vector<PairingHttp::ScannedNetwork> nets = {net(std::string("we\x01ird", 6), -40), net("", -10),
                                                    net("Home", -70), net("Home", -50), net("Cafe", -60, false)};
  char out[PairingHttp::kMaxNetworksJsonBytes + 1];
  size_t listed = 0;
  size_t length = PairingHttp::writeNetworksJson(nets.data(), nets.size(), out, sizeof(out), &listed);
  CHECK(length > 0 && length == std::strlen(out));
  CHECK(listed == 3);  // empty and the weaker duplicate dropped
  const MiniJson::Value parsed = pj(std::string(out, length));
  CHECK(num(parsed["schema_version"]) == 1);
  CHECK(parsed["networks"].items.size() == 3);
  CHECK(parsed["networks"].items[0]["ssid"].str() == std::string("we\x01ird", 6));
  CHECK(parsed["networks"].items[1]["ssid"].str() == "Home");
  CHECK(num(parsed["networks"].items[1]["rssi"]) == -50);  // the stronger one
  CHECK(parsed["networks"].items[2]["secure"].boolean == false);
  CHECK(parsed["networks"].items[2]["auth_mode"].str() == "open");

  // 80 networks with 32-byte names full of escapes: at most 20, at most 3 KB, valid.
  std::vector<PairingHttp::ScannedNetwork> many;
  for (int i = 0; i < 80; ++i) {
    std::string name(32, '\x02');
    name[0] = static_cast<char>('A' + i % 26);
    name[1] = static_cast<char>('a' + i / 26);
    many.push_back(net(name, -30 - i));
  }
  char roomy[8192];  // a bigger buffer still gets at most 3 KB
  length = PairingHttp::writeNetworksJson(many.data(), many.size(), roomy, sizeof(roomy), &listed);
  CHECK(length <= PairingHttp::kMaxNetworksJsonBytes);
  if (length > PairingHttp::kMaxNetworksJsonBytes) length = 0;  // (fail cleanly, not overflow `out`)
  std::memcpy(out, roomy, length);
  out[length] = '\0';
  CHECK(listed > 0 && listed <= PairingHttp::kMaxListedNetworks);
  const MiniJson::Value big = pj(std::string(out, length));
  CHECK(big["networks"].items.size() == listed);
  CHECK(num(big["networks"].items[0]["rssi"]) == -30);  // strongest first
  // Plain names: exactly 20.
  std::vector<PairingHttp::ScannedNetwork> plain;
  for (int i = 0; i < 60; ++i) plain.push_back(net("net" + std::to_string(i), -90 + i));
  length = PairingHttp::writeNetworksJson(plain.data(), plain.size(), out, sizeof(out), &listed);
  CHECK(listed == PairingHttp::kMaxListedNetworks);
  CHECK(pj(std::string(out, length))["networks"].items[0]["ssid"].str() == "net59");
  // None, and a buffer too small for anything.
  length = PairingHttp::writeNetworksJson(nullptr, 0, out, sizeof(out), &listed);
  CHECK(std::string(out, length) == "{\"schema_version\":1,\"networks\":[]}");
  CHECK(PairingHttp::writeNetworksJson(plain.data(), plain.size(), out, 10, &listed) == 0);
  CHECK(listed == 0);
  // An answer always fits the head + body buffer.
  CHECK(PairingHttp::kMaxAnswerBodyBytes >= PairingHttp::kMaxNetworksJsonBytes);
}

TEST(bare_lf_and_cr_inside_a_header_value_are_refused) {
  const std::string start = std::string("GET ") + PairingHttp::kInfoPath + " HTTP/1.1\r\nX-A: one";
  CHECK(screenText(start + "\ntwo\r\n\r\n").status == 400);
  CHECK(screenText(start + "\rtwo\r\n\r\n").status == 400);
  CHECK(screenText(start + "two\r\n\r\n").verdict == HeadVerdict::Pass);
}

TEST(status_query_duplicate_nonce_and_exchange_edges) {
  const char* pairId = nullptr;
  const char* nonce = nullptr;
  size_t pairIdLength = 0;
  size_t nonceLength = 0;
  const std::string dup = "pair_id=a&nonce=b&nonce=c";
  CHECK(!PairingHttp::parseStatusQuery(dup.data(), dup.size(), pairId, pairIdLength, nonce, nonceLength));

  PairingHttp::Exchange ex;  // received() past spaceLength(): refused, never trusted
  ex.begin(0);
  const size_t room = ex.spaceLength();
  ex.received(room + 1, 0);
  CHECK(ex.phase() == Phase::Refused);
  CHECK(ex.spaceLength() == 0);
  CHECK(ex.clear());

  PairingHttp::Exchange used;  // begin() on a used exchange starts clean
  used.begin(0);
  feed(used, request("POST", PairingHttp::kPairPath, vectorPair()), {}, 0);
  CHECK(used.phase() == Phase::Ready);
  used.begin(5000);
  CHECK(used.phase() == Phase::Head);
  CHECK(used.clear());
  CHECK(used.spaceLength() == PairingHttp::kMaxRequestHeadBytes);
  used.tick(5000 + PairingHttp::kRequestDeadlineMs - 1);
  CHECK(used.phase() == Phase::Head);  // its clock restarted

  char out[256];
  const size_t length = PairingHttp::formatResponseHead(out, sizeof(out), 200, "application/json", 5);
  CHECK(length > 0);
  CHECK(PairingHttp::formatResponseHead(out, length + 1, 200, "application/json", 5) == length);  // exactly fills
  CHECK(PairingHttp::formatResponseHead(out, length, 200, "application/json", 5) == 0);          // one short
  CHECK(out[0] == '\0');
  char big[PairingHttp::kMaxAnswerHeadBytes];
  CHECK(PairingHttp::formatResponseHead(big, sizeof(big), 431, "application/json", 999999) > 0);
}

TEST(no_log_line_holds_a_secret) {
  // The vector values every test above used.
  const MiniJson::Value& b = bodies();
  for (const char* name : {"app_pub", "na", "pair_id"}) secret(b["reveal_request"][name].str());
  for (const char* name : {"board_pub", "nb"}) secret(b["pair_answer"][name].str());
  secret(b["pair_request"]["commit"].str());
  secret(b["session_request"]["nonce"].str());
  secret(b["session_request"]["ct"].str().substr(0, 24));
  secret(happy()["code_text"].str());
  secret(statusNonce());
  secret(vectors()["status_mac"]["pending_mac_b64"].str());
  secret("test-claim-token-not-real-0123456789");
  secret("test-password-not-real");
  secret("Test Network");
  secret("3f2b8c1a-9d4e-4b6f-8a21-0c5d7e9f1a2b");
  CHECK(!allLogLines().empty());
  CHECK(secrets().size() > 20);
  for (const std::string& line : allLogLines()) {
    for (const std::string& value : secrets()) {
      if (line.find(value) != std::string::npos) {
        std::printf("  log line \"%s\" holds a secret\n", line.c_str());
        CHECK(false);
      }
    }
    // Nor any run of 5 digits (a code) or a base64url run as long as a pair_id.
    int digitsRun = 0;
    int base64Run = 0;
    for (char c : line) {
      digitsRun = (c >= '0' && c <= '9') ? digitsRun + 1 : 0;
      const bool b64char = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' ||
                           c == '_';
      base64Run = b64char ? base64Run + 1 : 0;
      CHECK(digitsRun < 5);
      CHECK(base64Run < 22);  // a pair_id is 22; the longest error name 21
    }
  }
}

}  // namespace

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
  std::printf("\n%zu pairing HTTP tests, %d failed; %d checks, %d failed\n", registry().size(), failedTests, gChecks,
              gFailures);
  return gFailures == 0 ? 0 : 1;
}
