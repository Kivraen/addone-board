// Host tests for the one provisioning path (R5 S3): ProvisioningService with
// fake storage, ESP-IDF Wi-Fi store, radio, claim call and clock.
// Run: firmware/test/host/run.sh

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <map>
#include <string>
#include <vector>

#include "provisioning_codec.h"
#include "provisioning_core.h"
#include "provisioning_service.h"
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

using ProvisioningCodec::ProvisionRequest;
using ProvisioningCore::Boot;
using ProvisioningCore::Network;
using ProvisioningCore::Phase;
using ProvisioningCore::Source;
using ProvisioningCore::Submit;
using namespace ProvisioningService;

const char* kSession = "3f2b8c1a-9d4e-4b6f-8a21-0c5d7e9f1a2b";
const char* kSession2 = "aa2b8c1a-9d4e-4b6f-8a21-0c5d7e9f1a2b";

// --- Fakes ---------------------------------------------------------------------

// Every put / remove (and the mirror) is one op. With cutAfter = n, op n and
// everything after it is lost: the power went off there.
struct Ops {
  int count = 0;
  int cutAfter = -1;
  std::vector<std::string> log;
  bool allow(const std::string& what) {
    const bool ok = cutAfter < 0 || count < cutAfter;
    ++count;
    if (ok) log.push_back(what);
    return ok;
  }
};

struct FakeKv : KeyValue {
  explicit FakeKv(Ops& ops) : ops_(ops) {}
  std::map<std::string, std::vector<uint8_t>> blobs;
  std::map<std::string, std::string> strings;
  std::map<std::string, uint32_t> u32s;
  std::string failPutKey;  // a put to this key fails (not a power cut)

  static std::string name(Space space, const char* key) { return std::string(space == Space::Wifi ? "W/" : "C/") + key; }

  bool getString(Space space, const char* key, char* out, size_t capacity) override {
    auto it = strings.find(name(space, key));
    if (it == strings.end() || it->second.size() + 1 > capacity) return false;
    std::memcpy(out, it->second.c_str(), it->second.size() + 1);
    return true;
  }
  bool putString(Space space, const char* key, const char* value) override {
    if (failPutKey == name(space, key) || !ops_.allow("put " + name(space, key))) return false;
    strings[name(space, key)] = value;
    return true;
  }
  bool getU32(Space space, const char* key, uint32_t& out) override {
    auto it = u32s.find(name(space, key));
    if (it == u32s.end()) return false;
    out = it->second;
    return true;
  }
  bool putU32(Space space, const char* key, uint32_t value) override {
    if (failPutKey == name(space, key) || !ops_.allow("put " + name(space, key))) return false;
    u32s[name(space, key)] = value;
    return true;
  }
  std::string readErrorKey;  // a read of this key fails (flash error)
  KvRead getBlob(Space space, const char* key, uint8_t* out, size_t capacity, size_t& length) override {
    if (readErrorKey == name(space, key)) return KvRead::Error;
    auto it = blobs.find(name(space, key));
    if (it == blobs.end()) return KvRead::Absent;
    if (it->second.size() > capacity) return KvRead::Error;
    std::memcpy(out, it->second.data(), it->second.size());
    length = it->second.size();
    return KvRead::Ok;
  }
  bool putBlob(Space space, const char* key, const uint8_t* data, size_t length) override {
    if (failPutKey == name(space, key) || !ops_.allow("put " + name(space, key))) return false;
    blobs[name(space, key)] = std::vector<uint8_t>(data, data + length);
    return true;
  }
  std::string failRemoveKey;  // removing this key fails (flash error)
  int failRemoves = 0;        // how many times; -1: always
  bool remove(Space space, const char* key) override {
    if (failRemoveKey == name(space, key) && failRemoves != 0) {
      if (failRemoves > 0) --failRemoves;
      return false;
    }
    if (!ops_.allow("remove " + name(space, key))) return false;
    const std::string n = name(space, key);
    blobs.erase(n);
    strings.erase(n);
    u32s.erase(n);
    return true;
  }

  bool has(const std::string& n) const { return blobs.count(n) || strings.count(n) || u32s.count(n); }
  bool network(const std::string& n, Network& out) const {
    auto it = blobs.find(n);
    return it != blobs.end() && decodeNetwork(it->second.data(), it->second.size(), out);
  }
  bool attemptKeysGone() const {
    return !has("C/claimToken") && !has("C/sessionId") && !has("C/hwProfile") && !has("C/cand") && !has("C/candMinutes");
  }

private:
  Ops& ops_;
};

struct FakeSystem : SystemWifiStore {
  explicit FakeSystem(Ops& ops) : ops_(ops) {}
  Read ssidState = Read::Absent;
  Read passState = Read::Absent;
  std::vector<uint8_t> ssid;
  std::vector<uint8_t> pass;
  int reads = 0;
  std::vector<Network> writes;
  int clears = 0;
  bool failWrite = false;

  Read give(Read state, const std::vector<uint8_t>& blob, uint8_t* out, size_t capacity, size_t& length) {
    ++reads;
    if (state != Read::Ok) return state;
    if (blob.size() > capacity) return Read::Error;
    std::memcpy(out, blob.data(), blob.size());
    length = blob.size();
    return Read::Ok;
  }
  Read readSsidBlob(uint8_t* out, size_t capacity, size_t& length) override {
    return give(ssidState, ssid, out, capacity, length);
  }
  Read readPasswordBlob(uint8_t* out, size_t capacity, size_t& length) override {
    return give(passState, pass, out, capacity, length);
  }
  // esp_wifi_set_config writes sta.ssid and sta.pswd as separate nvs
  // writes (assumed): two ops, so a power cut can land between them.
  bool cutInside = false;  // the power goes off between the two writes
  bool write(const Network& network) override {
    if (failWrite) return false;
    FakeSystem next = *this;
    next.setStored(network.ssid, network.pass);
    if (!ops_.allow("mirror ssid")) return false;
    ssid = next.ssid;
    ssidState = Read::Ok;
    if (cutInside) {
      cutInside = false;
      ops_.cutAfter = ops_.count;  // this op and everything after it is lost
    }
    if (!ops_.allow("mirror pswd")) return false;
    pass = next.pass;
    passState = Read::Ok;
    writes.push_back(network);
    return true;
  }
  // What the store parses as now ("" name when empty or unreadable).
  Network holds() const {
    Network out;
    std::memset(&out, 0, sizeof(out));
    if (ssidState != Read::Ok) return out;
    if (parseSystemSsid(ssid.data(), ssid.size(), out.ssid) != Parse::Ok) return out;
    if (passState == Read::Ok) parseSystemPassword(pass.data(), pass.size(), out.pass);
    return out;
  }
  int failClears = 0;  // the next n clears are refused by the driver
  bool clear() override {
    if (failClears > 0) {
      --failClears;
      return false;
    }
    if (!ops_.allow("system clear")) return false;
    ++clears;
    setStored("", "");  // an empty config: sta.ssid with length 0
    return true;
  }
  // What the ESP-IDF store holds after older firmware joined this network
  // (assumed layout: uint32 LE length + 32 bytes; password 64 bytes).
  void setStored(const std::string& name, const std::string& password) {
    ssid.assign(36, 0);
    const uint32_t n = static_cast<uint32_t>(name.size());
    ssid[0] = n & 0xff;
    ssid[1] = (n >> 8) & 0xff;
    std::memcpy(ssid.data() + 4, name.data(), name.size());
    pass.assign(65, 0);
    std::memcpy(pass.data(), password.data(), password.size() > 64 ? 64 : password.size());
    ssidState = Read::Ok;
    passState = Read::Ok;
  }

private:
  Ops& ops_;
};

struct FakeWifi : Wifi {
  struct Join {
    std::string ssid;
    std::string pass;
  };
  std::vector<Join> joins;
  int storedJoins = 0;
  bool up = false;
  bool keepUpOnJoin = false;  // the status still shows the old link for a while
  void join(const char* ssid, const char* pass) override {
    joins.push_back({ssid, pass});
    if (!keepUpOnJoin) up = false;  // the join disconnects first
  }
  void joinStored() override { ++storedJoins; }
  bool connected() override { return up; }
  bool flashStuck = false;
  bool writesToFlash() override { return flashStuck; }
  std::string last() const { return joins.empty() ? "" : joins.back().ssid; }
};

struct FakeClaimer : Claimer {
  std::vector<ClaimResult> answers;  // used in order; then the default
  ClaimResult otherwise;
  std::vector<std::string> sessions;
  std::vector<std::string> tokens;
  std::function<void()> during;  // runs inside the call (an event mid-call)
  std::string reasonText;
  ClaimResult redeem(const ProvisionRequest& request) override {
    sessions.push_back(request.onboardingSessionId);
    tokens.push_back(request.claimToken);
    if (during) {
      std::function<void()> once = during;
      during = nullptr;
      once();
    }
    if (!answers.empty()) {
      ClaimResult r = answers.front();
      answers.erase(answers.begin());
      return r;
    }
    return otherwise;
  }
};

struct FakeClock : ProvisioningCore::Clock {
  uint32_t now = 5000;
  uint32_t nowMs() override { return now; }
};

// The setup_event line the board writes for a WireEvent.
std::string wireLine(const WireEvent& e) {
  char out[256];
  const size_t n = SerialSetup::writeEvent(out, sizeof(out), e.event, e.reason, e.hasFinal, e.isFinal, e.wifiReason,
                                           e.message);
  std::string line(out, n);
  return line.size() > 2 ? line.substr(1, line.size() - 2) : line;  // without the framing newlines
}

struct FakeListener : Listener {
  std::vector<std::string> wire;    // the setup_event lines, in order
  std::vector<std::string> events;  // "event/reason[/final]"
  std::vector<std::string> claimReasons;
  std::vector<std::string> retries;
  int hotspotRequests = 0;
  void onEvent(const ProvisioningCore::Event& event, const char* claimReason) override {
    std::string line = std::string(ProvisioningCore::eventWireName(event.kind)) + "/" +
                       ProvisioningCore::causeWireName(event.cause) + (event.isFinal ? "/final" : "");
    events.push_back(line);
    claimReasons.push_back(claimReason ? claimReason : "");
    wire.push_back(wireLine(wireEvent(event, claimReason)));
  }
  void onClaimRetry(const char* reason) override {
    retries.push_back(reason ? reason : "");
    wire.push_back(wireLine(wireClaimRetry(reason)));
  }
  void onHotspotRequested() override { ++hotspotRequests; }
  bool saw(const std::string& line) const {
    for (const std::string& e : events) {
      if (e == line) return true;
    }
    return false;
  }
};

ClaimResult answer(ClaimResult::Kind kind, const char* reason = "", uint32_t retryMs = 3000) {
  ClaimResult r;
  r.kind = kind;
  r.reason = reason;
  r.retryAfterMs = retryMs;
  return r;
}

ProvisionRequest request(const char* token, const char* session, const char* ssid, const char* pass) {
  ProvisionRequest r;
  std::memset(&r, 0, sizeof(r));
  std::strncpy(r.claimToken, token, sizeof(r.claimToken) - 1);
  std::strncpy(r.onboardingSessionId, session, sizeof(r.onboardingSessionId) - 1);
  std::strncpy(r.wifiSsid, ssid, sizeof(r.wifiSsid) - 1);
  std::strncpy(r.wifiPassword, pass, sizeof(r.wifiPassword) - 1);
  std::strncpy(r.hardwareProfileHint, "addone-v1", sizeof(r.hardwareProfileHint) - 1);
  return r;
}

Network net(const char* ssid, const char* pass) {
  Network n;
  std::memset(&n, 0, sizeof(n));
  std::strncpy(n.ssid, ssid, sizeof(n.ssid) - 1);
  std::strncpy(n.pass, pass, sizeof(n.pass) - 1);
  return n;
}

bool same(const Network& a, const Network& b) {
  return std::strcmp(a.ssid, b.ssid) == 0 && std::strcmp(a.pass, b.pass) == 0;
}

// The flash that survives a reboot.
struct Flash {
  Ops ops;
  FakeKv kv{ops};
  FakeSystem system{ops};

  // A board set up with this firmware: ao_wifi, the ESP-IDF store and the
  // fingerprint agree.
  void saveNetwork(const char* ssid, const char* pass) {
    saveOwnOnly(ssid, pass);
    system.setStored(ssid, pass);
    kv.u32s["W/sysFp"] = fingerprintNetwork(net(ssid, pass));
    kv.u32s["W/sysEpoch"] = resetEpoch;
  }
  uint32_t resetEpoch = 3;  // the board's factory-reset counter (ProvisioningStore)
  void saveOwnOnly(const char* ssid, const char* pass) {
    uint8_t blob[kNetworkBlobBytes];
    encodeNetwork(net(ssid, pass), blob);
    kv.blobs["W/net"] = std::vector<uint8_t>(blob, blob + sizeof(blob));
  }
};

// One power-on: RAM, radio and clock are new; the flash is the same.
struct Board {
  explicit Board(Flash& f) : flash(f), service(f.kv, f.system, wifi, claimer, clock, listener) {}
  Flash& flash;
  FakeWifi wifi;
  FakeClaimer claimer;
  FakeClock clock;
  FakeListener listener;
  Service service;

  UpgradeCopy copy = UpgradeCopy::NothingStored;
  Boot outcome = Boot::JoinSaved;
  void start() {
    copy = service.begin(flash.resetEpoch);
    outcome = service.boot();
  }
  void tick() { service.tick(); }
  void advance(uint32_t ms, uint32_t stepMs = 1000) {
    for (uint32_t done = 0; done < ms; done += stepMs) {
      clock.now += stepMs;
      service.tick();
    }
  }
  void connect() {
    wifi.up = true;
    service.tick();
  }
  void drop(uint8_t reason) {
    wifi.up = false;
    service.onWifiDisconnected(reason);
    service.tick();
  }
};

// --- Network blobs and the ESP-IDF layout -------------------------------------

TEST(network_blob_round_trip_and_rejects) {
  uint8_t blob[kNetworkBlobBytes];
  encodeNetwork(net("Caf\xc3\xa9", "secret"), blob);
  Network out;
  CHECK(decodeNetwork(blob, sizeof(blob), out));
  CHECK(same(out, net("Caf\xc3\xa9", "secret")));
  CHECK(!decodeNetwork(blob, sizeof(blob) - 1, out));
  blob[0] = 2;
  CHECK(!decodeNetwork(blob, sizeof(blob), out));
  encodeNetwork(net("", "x"), blob);
  CHECK(!decodeNetwork(blob, sizeof(blob), out));  // a network has a name
}

TEST(system_store_parsers) {
  Flash f;
  f.system.setStored("HomeNet", "pw12345678");
  char ssid[33];
  char pass[64];
  CHECK(parseSystemSsid(f.system.ssid.data(), f.system.ssid.size(), ssid) == Parse::Ok);
  CHECK(std::string(ssid) == "HomeNet");
  CHECK(parseSystemPassword(f.system.pass.data(), f.system.pass.size(), pass) == Parse::Ok);
  CHECK(std::string(pass) == "pw12345678");
  CHECK(parseSystemPassword(f.system.pass.data(), 64, pass) == Parse::Ok);

  std::vector<uint8_t> empty(36, 0);
  CHECK(parseSystemSsid(empty.data(), empty.size(), ssid) == Parse::Empty);
  std::vector<uint8_t> tooLong = f.system.ssid;
  tooLong[0] = 33;
  CHECK(parseSystemSsid(tooLong.data(), tooLong.size(), ssid) == Parse::Bad);
  CHECK(parseSystemSsid(f.system.ssid.data(), 35, ssid) == Parse::Bad);
  std::vector<uint8_t> raw(64, 'a');  // a 64-hex-digit key: does not fit a Network
  CHECK(parseSystemPassword(raw.data(), raw.size(), pass) == Parse::Bad);

  // The length field is bounded before anything is copied: 33 up to any
  // value is refused, and the output buffer is not written past.
  for (uint32_t n : {33u, 34u, 64u, 99u, 255u, 0x10000u, 0xffffffffu}) {
    // Readable bytes past the 36 the store gave, so an unbounded copy shows
    // in the guard instead of stopping at a stray NUL.
    std::vector<uint8_t> blob(36 + 128, 'x');
    blob[0] = n & 0xff;
    blob[1] = (n >> 8) & 0xff;
    blob[2] = (n >> 16) & 0xff;
    blob[3] = (n >> 24) & 0xff;
    char guarded[33 + 8];
    std::memset(guarded, 0x5a, sizeof(guarded));
    CHECK(parseSystemSsid(blob.data(), 36, guarded) == Parse::Bad);
    for (size_t i = 33; i < sizeof(guarded); ++i) CHECK(guarded[i] == 0x5a);
    CHECK(guarded[0] == '\0');
  }
  std::vector<uint8_t> full = f.system.ssid;  // exactly 32 is fine
  full[0] = 32;
  for (size_t i = 4; i < 36; ++i) full[i] = 'n';
  CHECK(parseSystemSsid(full.data(), full.size(), ssid) == Parse::Ok);
  CHECK(std::strlen(ssid) == 32);
  // A NUL inside the counted name is refused.
  std::vector<uint8_t> embedded = f.system.ssid;  // "HomeNet", length 7
  embedded[4 + 3] = 0;
  CHECK(parseSystemSsid(embedded.data(), embedded.size(), ssid) == Parse::Bad);
}

TEST(upgrade_copy_never_guesses) {
  {
    Flash f;  // a password read error is not an open network
    f.system.setStored("HomeNet", "pw12345678");
    f.system.passState = SystemWifiStore::Read::Error;
    Board b(f);
    b.start();
    CHECK(b.copy == UpgradeCopy::Unreadable);
    CHECK(!f.kv.has("W/net"));
    CHECK(b.service.usesStoredFallback());
  }
  {
    Flash f;  // the copy cannot be written: not reported as copied
    f.system.setStored("HomeNet", "pw12345678");
    f.kv.failPutKey = "W/net";
    Board b(f);
    b.start();
    CHECK(b.copy == UpgradeCopy::CopyFailed);
    CHECK(!b.service.hasSavedNetwork());
    CHECK(b.service.usesStoredFallback());
    CHECK(!f.kv.has("W/sysFp"));
  }
}

TEST(with_only_the_radios_config_a_failed_attempt_rejoins_it_not_the_hotspot) {
  Flash f;
  f.system.setStored("HomeNet", std::string(64, 'f'));  // a raw key: unreadable here
  Board b(f);
  b.start();
  CHECK(b.service.usesStoredFallback());
  b.service.submit(request("t", kSession, "NewNet", "wrongpw1"), Source::PlaintextHotspot, true);
  b.drop(15);
  b.drop(15);
  b.clock.now += 30000;
  b.drop(15);
  CHECK(b.listener.saw("reverted/wrong_password/final"));
  CHECK(b.wifi.storedJoins == 1);  // the radio's own config again
  CHECK(b.listener.hotspotRequests == 0);
  b.connect();
  CHECK(b.service.phase() == Phase::Idle);
  // Steady state keeps using it.
  b.service.joinSaved();
  CHECK(b.wifi.storedJoins == 2);
}

TEST(a_join_needs_a_new_connection_before_any_claim) {
  // The radio may still report the old link right after a join: no claim
  // may run on it. Only a drop and a new connection count.
  Flash f;
  f.saveNetwork("OldNet", "oldpass1");
  Board b(f);
  b.start();
  b.wifi.up = true;  // on OldNet, not yet seen by tick()
  b.wifi.keepUpOnJoin = true;
  b.claimer.otherwise = answer(ClaimResult::Kind::Claimed);
  b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, true);
  b.tick();
  b.advance(5000);
  CHECK(b.claimer.sessions.empty());
  b.drop(8);
  b.connect();
  CHECK(b.claimer.sessions.size() == 1);
}

TEST(the_return_to_tracking_rules) {
  using ProvisioningService::afterAttemptEnded;
  CHECK(afterAttemptEnded(false, true, false) == AfterAttempt::KeepState);
  CHECK(afterAttemptEnded(true, false, false) == AfterAttempt::StayInSetup);
  CHECK(afterAttemptEnded(true, true, true) == AfterAttempt::StayInSetup);
  CHECK(afterAttemptEnded(true, true, false) == AfterAttempt::ReturnToTracking);
  // Back to tracking only off any attempt and on the saved network; the
  // hotspot is stopped first if it is up.
  TrackingReturn r = trackingReturn(true, false, Phase::Idle, true);
  CHECK(r.enter && r.stopHotspot);
  r = trackingReturn(true, false, Phase::Idle, false);
  CHECK(r.enter && !r.stopHotspot);
  CHECK(trackingReturn(true, false, Phase::Hotspot, false).enter);
  CHECK(!trackingReturn(false, false, Phase::Hotspot, false).enter);
  CHECK(!trackingReturn(true, true, Phase::Idle, false).enter);
  CHECK(!trackingReturn(true, false, Phase::Reverting, false).enter);
  CHECK(!trackingReturn(false, false, Phase::Idle, true).enter);
  CHECK(!trackingReturn(false, false, Phase::Idle, true).stopHotspot);
}

// --- Upgrade copy ----------------------------------------------------------------

TEST(upgrade_copy_from_the_esp_idf_store) {
  Flash f;
  f.system.setStored("HomeNet", "pw12345678");
  {
    Board b(f);
    b.start();
    CHECK(b.copy == UpgradeCopy::Copied);
    Network saved;
    CHECK(f.kv.network("W/net", saved));
    CHECK(same(saved, net("HomeNet", "pw12345678")));
    CHECK(b.service.hasSavedNetwork());
    CHECK(f.system.writes.empty());  // read only
    // Boot with no attempt leaves the join to the firmware's reconnect policy.
    CHECK(b.wifi.joins.empty());
    CHECK(b.listener.hotspotRequests == 0);
    b.service.joinSaved();
    CHECK(b.wifi.last() == "HomeNet");
    CHECK(b.wifi.joins.back().pass == "pw12345678");
  }
  // Already copied and unchanged: nothing is written again.
  {
    const int opsBefore = f.ops.count;
    Board again(f);
    again.start();
    CHECK(again.copy == UpgradeCopy::AlreadySaved);
    CHECK(!again.service.mirrorPending());
    int writes = 0;
    for (int i = 0; i < static_cast<int>(f.ops.log.size()); ++i) {
      if (i >= opsBefore && f.ops.log[i].rfind("put W/", 0) == 0) ++writes;
    }
    CHECK(writes == 0);
  }
}

TEST(a_rollback_that_changed_the_wifi_is_followed_at_the_next_boot) {
  // New firmware copied HomeNet; the bootloader rolled back; the owner
  // changed Wi-Fi with the old app (only the ESP-IDF store changes); the next
  // update must join the newer network, not the stale copy.
  Flash f;
  f.system.setStored("HomeNet", "pw12345678");
  {
    Board b(f);
    b.start();
    CHECK(b.copy == UpgradeCopy::Copied);
  }
  f.system.setStored("NewHome", "newhome99");  // older firmware, after a rollback
  {
    Board b(f);
    b.start();
    CHECK(b.copy == UpgradeCopy::Recopied);
    b.service.joinSaved();
    CHECK(b.wifi.last() == "NewHome");
    CHECK(b.wifi.joins.back().pass == "newhome99");
  }
  {
    Board b(f);  // and it stays
    b.start();
    CHECK(b.copy == UpgradeCopy::AlreadySaved);
  }
  // Older firmware's factory reset erased the store and raised the reset
  // epoch: nothing is saved now.
  f.system.setStored("", "");
  f.resetEpoch += 1;
  Board b(f);
  b.start();
  CHECK(b.copy == UpgradeCopy::StoreCleared);
  CHECK(!b.service.hasSavedNetwork());
  CHECK(!f.kv.has("W/net"));
  // No second copy of the password: only a hash sits next to ao_wifi/net.
  CHECK(!f.kv.has("W/sysFp"));
}

TEST(a_failed_mirror_is_finished_later_and_never_blocks_the_commit) {
  Flash f;
  f.saveNetwork("OldNet", "oldpass1");
  {
    Board b(f);
    b.start();
    b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, true);
    b.claimer.otherwise = answer(ClaimResult::Kind::Claimed);
    f.system.failWrite = true;
    b.connect();
    // The cloud said claimed: the commit finished without the copy.
    CHECK(!b.service.hasPendingClaim());
    CHECK(b.listener.saw("claimed//final"));
    Network saved;
    CHECK(f.kv.network("W/net", saved) && same(saved, net("NewNet", "newpass1")));
    CHECK(b.service.mirrorPending());
    b.advance(61000);  // still failing: kept pending
    CHECK(b.service.mirrorPending());
  }
  // Next boot: ao_wifi wins and the copy is made.
  f.system.failWrite = false;
  Board b(f);
  b.start();
  CHECK(b.copy == UpgradeCopy::AlreadySaved);
  CHECK(b.service.mirrorPending());
  b.tick();
  CHECK(b.service.mirrorPending());  // not before the board is on its network
  b.connect();
  CHECK(!b.service.mirrorPending());
  CHECK(same(f.system.holds(), net("NewNet", "newpass1")));
  CHECK(!f.kv.has("W/sysNext"));
  // During the same boot the retry runs every 60 s.
  Flash g;
  g.saveNetwork("OldNet", "oldpass1");
  Board c(g);
  c.start();
  c.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, true);
  c.claimer.otherwise = answer(ClaimResult::Kind::Claimed);
  g.system.failWrite = true;
  c.connect();
  g.system.failWrite = false;
  c.advance(30000);
  CHECK(c.service.mirrorPending());
  c.advance(31000);
  CHECK(!c.service.mirrorPending());
  CHECK(same(g.system.holds(), net("NewNet", "newpass1")));
}

TEST(upgrade_copy_absent_open_and_unreadable) {
  {
    Flash f;  // nothing anywhere: a new board
    Board b(f);
    b.start();
    CHECK(b.copy == UpgradeCopy::NothingStored);
    CHECK(!b.service.hasSavedNetwork());
    CHECK(b.outcome == Boot::OpenHotspot);
    CHECK(b.listener.hotspotRequests == 0);  // at boot the firmware decides
    CHECK(f.ops.count == 0 || f.kv.attemptKeysGone());
  }
  {
    Flash f;  // an open network: no sta.pswd
    f.system.setStored("Cafe", "");
    f.system.passState = SystemWifiStore::Read::Absent;
    Board b(f);
    b.start();
    CHECK(b.copy == UpgradeCopy::Copied);
    Network saved;
    CHECK(f.kv.network("W/net", saved) && same(saved, net("Cafe", "")));
  }
  {
    Flash f;  // a layout this firmware does not know
    f.system.setStored("HomeNet", "pw");
    f.system.ssid.resize(40);
    Board b(f);
    b.start();
    CHECK(b.copy == UpgradeCopy::Unreadable);
    CHECK(b.service.usesStoredFallback());
    CHECK(!f.kv.has("W/net"));
    b.service.joinSaved();
    CHECK(b.wifi.storedJoins == 1);  // bare WiFi.begin(): whatever the radio holds
    CHECK(b.wifi.joins.empty());
  }
  {
    Flash f;  // a raw 64-character key
    f.system.setStored("HomeNet", std::string(64, 'f'));
    Board b(f);
    b.start();
    CHECK(b.copy == UpgradeCopy::Unreadable);
    CHECK(!f.kv.has("W/net"));
  }
  {
    Flash f;  // sta.ssid holds an empty name
    f.system.setStored("", "");
    Board b(f);
    b.start();
    CHECK(b.copy == UpgradeCopy::NothingStored);
  }
  {
    Flash f;  // nvs read error
    f.system.ssidState = SystemWifiStore::Read::Error;
    Board b(f);
    b.start();
    CHECK(b.copy == UpgradeCopy::Unreadable);
  }
}

// --- Happy paths --------------------------------------------------------------------

TEST(happy_path_over_usb_on_a_new_board) {
  Flash f;
  Board b(f);
  b.start();
  f.ops.log.clear();  // boot removes leftovers of an interrupted save; not part of this run
  const ProvisionRequest r = request("tok_usb", kSession, "NewNet", "newpass1");
  CHECK(b.service.submit(r, Source::Usb, false) == Submit::Accepted);
  CHECK(b.wifi.last() == "NewNet");
  CHECK(b.service.hasPendingClaim());
  b.advance(3000);
  CHECK(b.claimer.sessions.empty());  // not on the network yet: no claim
  b.claimer.otherwise = answer(ClaimResult::Kind::Claimed);
  b.connect();
  CHECK(b.claimer.sessions.size() == 1);
  CHECK(b.claimer.tokens[0] == "tok_usb");
  CHECK(b.claimer.sessions[0] == kSession);
  CHECK(b.listener.saw("wifi_connecting/"));
  CHECK(b.listener.saw("wifi_connected/"));
  CHECK(b.listener.saw("claimed//final"));
  CHECK(!b.service.hasPendingClaim());
  Network saved;
  CHECK(f.kv.network("W/net", saved) && same(saved, net("NewNet", "newpass1")));
  CHECK(f.kv.attemptKeysGone());
  CHECK(f.system.writes.size() == 1 && same(f.system.writes[0], net("NewNet", "newpass1")));
  CHECK(f.kv.u32s["W/sysFp"] == fingerprintNetwork(net("NewNet", "newpass1")));
  CHECK(b.service.scratchClear());
  // Write order of the whole run: attempt with the token last, saved, mirror,
  // then the token removed first.
  const std::vector<std::string> expected = {
      "put C/cand", "put C/candMinutes", "put C/hwProfile", "put C/sessionId", "put C/claimToken",
      "put W/net",  "put W/sysNext", "mirror ssid", "mirror pswd", "put W/sysFp", "put W/sysEpoch", "remove W/sysNext",
      "remove C/claimToken", "remove C/sessionId", "remove C/hwProfile", "remove C/cand", "remove C/candMinutes",
  };
  CHECK(f.ops.log == expected);
}

TEST(happy_path_over_the_hotspot_on_a_set_up_board) {
  Flash f;
  f.saveNetwork("OldNet", "oldpass1");
  Board b(f);
  b.start();
  CHECK(b.copy == UpgradeCopy::AlreadySaved);
  CHECK(b.outcome == Boot::JoinSaved);
  const ProvisionRequest r = request("tok_ap", kSession, "NewNet", "newpass1");
  CHECK(b.service.submit(r, Source::PlaintextHotspot, true) == Submit::Accepted);
  CHECK(b.wifi.last() == "NewNet");
  b.claimer.otherwise = answer(ClaimResult::Kind::Claimed);
  b.connect();
  Network saved;
  CHECK(f.kv.network("W/net", saved) && same(saved, net("NewNet", "newpass1")));
  CHECK(b.listener.saw("claimed//final"));
}

TEST(plaintext_on_a_board_that_is_not_set_up_is_refused_before_any_write) {
  Flash f;
  Board b(f);
  b.start();
  const int opsBefore = f.ops.count;
  CHECK(b.service.submit(request("t", kSession, "Net", "pw123456"), Source::PlaintextHotspot, false) ==
        Submit::PairingRequired);
  CHECK(f.ops.count == opsBefore);
  CHECK(b.wifi.joins.empty());
}

// --- Failures ------------------------------------------------------------------------

TEST(wrong_password_three_handshake_failures_reverts) {
  Flash f;
  f.saveNetwork("OldNet", "oldpass1");
  Board b(f);
  b.start();
  CHECK(b.service.submit(request("t", kSession, "NewNet", "wrongpw1"), Source::Usb, true) == Submit::Accepted);
  b.drop(202);
  b.drop(15);
  CHECK(b.service.hasPendingClaim());
  b.clock.now += 30000;
  b.drop(204);
  CHECK(!b.service.hasPendingClaim());
  CHECK(b.listener.saw("wifi_failed/wrong_password/final"));
  CHECK(b.listener.saw("reverted/wrong_password/final"));
  CHECK(b.wifi.last() == "OldNet");
  CHECK(b.wifi.joins.back().pass == "oldpass1");
  Network saved;
  CHECK(f.kv.network("W/net", saved) && same(saved, net("OldNet", "oldpass1")));
  CHECK(f.kv.attemptKeysGone());
  CHECK(b.claimer.sessions.empty());
  CHECK(f.system.writes.empty());
  // Back on the old network: no hotspot.
  b.connect();
  CHECK(b.service.phase() == Phase::Idle);
  CHECK(b.listener.hotspotRequests == 0);
}

TEST(the_boards_own_leave_does_not_break_a_run_of_refused_passwords) {
  Flash f;
  f.saveNetwork("OldNet", "oldpass1");
  Board b(f);
  b.start();
  b.service.submit(request("t", kSession, "NewNet", "wrongpw1"), Source::Usb, true);
  // The Arduino core's auto-reconnect does WiFi.disconnect() (reason 8)
  // between the router's refusals.
  b.drop(15);
  b.drop(8);
  b.drop(15);
  b.drop(8);
  b.clock.now += 30000;
  b.drop(15);
  CHECK(b.listener.saw("wifi_failed/wrong_password/final"));
  // A drop with reason 8 while on the attempt's network still counts as a
  // drop: no claim until connected again, and the join is retried.
  Flash g;
  g.saveNetwork("OldNet", "oldpass1");
  Board c(g);
  c.start();
  c.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, true);
  c.claimer.answers.push_back(answer(ClaimResult::Kind::RetryLater));
  c.connect();
  CHECK(c.service.phase() == Phase::Connected);
  c.drop(8);
  CHECK(c.service.phase() == Phase::Joining);
  const size_t joins = c.wifi.joins.size();
  c.advance(61000);
  CHECK(c.wifi.joins.size() == joins + 3);  // every 20 s
  CHECK(c.claimer.sessions.size() == 1);
}

TEST(network_never_appears_retries_then_ends_at_the_deadline) {
  Flash f;
  f.saveNetwork("OldNet", "oldpass1");
  Board b(f);
  b.start();
  CHECK(b.service.submit(request("t", kSession, "Gone", "pw123456"), Source::Usb, true) == Submit::Accepted);
  b.drop(201);  // NO_AP_FOUND
  b.advance(61000);
  CHECK(b.listener.saw("wifi_failed/"));  // not final: still trying
  CHECK(b.wifi.last() == "Gone");
  CHECK(b.service.hasPendingClaim());
  b.advance(19 * 60000);
  CHECK(!b.service.hasPendingClaim());
  CHECK(b.listener.saw("wifi_failed/deadline/final"));
  CHECK(b.wifi.last() == "OldNet");
  CHECK(b.claimer.sessions.empty());
}

TEST(claim_refused_reverts_and_passes_the_server_reason) {
  Flash f;
  f.saveNetwork("OldNet", "oldpass1");
  Board b(f);
  b.start();
  CHECK(b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, true) == Submit::Accepted);
  b.claimer.otherwise = answer(ClaimResult::Kind::Final, "owned_by_other_account");
  b.connect();
  CHECK(b.listener.saw("claim_failed/claim_refused/final"));
  bool reasonSeen = false;
  for (const std::string& r : b.listener.claimReasons) reasonSeen = reasonSeen || r == "owned_by_other_account";
  CHECK(reasonSeen);
  CHECK(b.wifi.last() == "OldNet");
  Network saved;
  CHECK(f.kv.network("W/net", saved) && same(saved, net("OldNet", "oldpass1")));
  CHECK(f.system.writes.empty());
  CHECK(f.kv.attemptKeysGone());
}

TEST(claim_reason_is_reduced_to_a_plain_code) {
  Flash f;
  f.saveNetwork("OldNet", "oldpass1");
  Board b(f);
  b.start();
  b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, true);
  b.claimer.otherwise = answer(ClaimResult::Kind::Final, "bad\"reason\n");
  b.connect();
  for (const std::string& r : b.listener.claimReasons) CHECK(r.find('"') == std::string::npos && r.find('\n') == std::string::npos);
}

TEST(claim_retry_later_waits_for_the_server_delay) {
  Flash f;
  f.saveNetwork("OldNet", "oldpass1");
  Board b(f);
  b.start();
  b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, true);
  b.claimer.answers.push_back(answer(ClaimResult::Kind::RetryLater, "rate_limited", 5000));
  b.claimer.otherwise = answer(ClaimResult::Kind::Claimed);
  b.connect();
  CHECK(b.claimer.sessions.size() == 1);
  CHECK(b.listener.retries.size() == 1 && b.listener.retries[0] == "rate_limited");
  b.advance(4000);
  CHECK(b.claimer.sessions.size() == 1);
  b.advance(2000);
  CHECK(b.claimer.sessions.size() == 2);
  CHECK(!b.service.hasPendingClaim());
}

TEST(a_late_claim_answer_never_saves_an_untested_network) {
  // (a) The network dropped while the call was out: the answer finds the
  // board off the candidate and is ignored; the next connection claims again.
  {
    Flash f;
    f.saveNetwork("OldNet", "oldpass1");
    Board b(f);
    b.start();
    b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, true);
    b.claimer.otherwise = answer(ClaimResult::Kind::Claimed);
    b.claimer.during = [&]() {
      b.wifi.up = false;
      b.service.onWifiDisconnected(8);
    };
    b.connect();
    Network saved;
    CHECK(f.kv.network("W/net", saved) && same(saved, net("OldNet", "oldpass1")));
    CHECK(b.service.hasPendingClaim());
    b.connect();
    CHECK(b.claimer.sessions.size() == 2);
    CHECK(f.kv.network("W/net", saved) && same(saved, net("NewNet", "newpass1")));
  }
  // (b) The attempt was replaced while the call was out: the answer belongs
  // to the old session and changes nothing.
  {
    Flash f;
    f.saveNetwork("OldNet", "oldpass1");
    Board b(f);
    b.start();
    b.service.submit(request("t1", kSession, "First", "firstpw1"), Source::Usb, true);
    b.claimer.answers.push_back(answer(ClaimResult::Kind::Claimed));
    b.claimer.during = [&]() {
      CHECK(b.service.submit(request("t2", kSession2, "Second", "secondpw"), Source::Usb, true) == Submit::Accepted);
    };
    b.connect();
    Network saved;
    CHECK(f.kv.network("W/net", saved) && same(saved, net("OldNet", "oldpass1")));
    CHECK(b.service.hasPendingClaim());
    CHECK(std::string(b.service.core().pendingRequest().onboardingSessionId) == kSession2);
    CHECK(!b.listener.saw("claimed//final"));
    CHECK(f.system.writes.empty());
  }
  // (c) A retry answer for a replaced attempt is not reported for the new one.
  {
    Flash f;
    f.saveNetwork("OldNet", "oldpass1");
    Board b(f);
    b.start();
    b.service.submit(request("t1", kSession, "First", "firstpw1"), Source::Usb, true);
    b.claimer.answers.push_back(answer(ClaimResult::Kind::RetryLater, "timeout"));
    b.claimer.during = [&]() { b.service.submit(request("t2", kSession2, "Second", "secondpw"), Source::Usb, true); };
    b.connect();
    CHECK(b.listener.retries.empty());
  }
}

TEST(commit_failure_keeps_the_attempt_and_commits_on_the_next_answer) {
  Flash f;
  f.saveNetwork("OldNet", "oldpass1");
  Board b(f);
  b.start();
  b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, true);
  b.claimer.otherwise = answer(ClaimResult::Kind::Claimed);
  f.kv.failPutKey = "W/net";
  b.connect();
  CHECK(b.service.hasPendingClaim());
  CHECK(b.listener.retries.size() == 1 && b.listener.retries[0] == "commit_failed");
  f.kv.failPutKey.clear();
  b.advance(3000);
  CHECK(!b.service.hasPendingClaim());
  Network saved;
  CHECK(f.kv.network("W/net", saved) && same(saved, net("NewNet", "newpass1")));
}

TEST(no_saved_network_and_a_failed_attempt_asks_for_the_hotspot) {
  Flash f;
  Board b(f);
  b.start();
  b.service.submit(request("t", kSession, "NewNet", "wrongpw1"), Source::Usb, false);
  b.drop(15);
  b.drop(15);
  b.clock.now += 30000;
  b.drop(15);
  CHECK(b.listener.saw("hotspot_reopened/no_network/final"));
  CHECK(b.listener.hotspotRequests == 1);
  CHECK(f.kv.attemptKeysGone());
}

TEST(saved_network_also_down_after_a_revert_asks_for_the_hotspot) {
  Flash f;
  f.saveNetwork("OldNet", "oldpass1");
  Board b(f);
  b.start();
  b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, true);
  b.service.cancel();
  CHECK(b.wifi.last() == "OldNet");
  b.advance(61000);
  CHECK(b.listener.saw("hotspot_reopened/no_network/final"));
  CHECK(b.listener.hotspotRequests == 1);
}

// --- Cancel and replacement -------------------------------------------------------------

TEST(cancel_drops_the_attempt_and_reverts) {
  Flash f;
  f.saveNetwork("OldNet", "oldpass1");
  Board b(f);
  b.start();
  CHECK(!b.service.cancel());
  b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, true);
  CHECK(b.service.cancel());
  CHECK(b.listener.saw("reverted/cancelled/final"));
  CHECK(b.wifi.last() == "OldNet");
  CHECK(f.kv.attemptKeysGone());
  CHECK(!b.service.cancel());
  // A claim never runs for a cancelled attempt.
  b.claimer.otherwise = answer(ClaimResult::Kind::Claimed);
  b.connect();
  CHECK(b.claimer.sessions.empty());
}

TEST(a_second_provision_replaces_the_pending_one_by_the_rules) {
  Flash f;
  f.saveNetwork("OldNet", "oldpass1");
  Board b(f);
  b.start();
  const ProvisionRequest first = request("t1", kSession, "First", "firstpw1");
  CHECK(b.service.submit(first, Source::PlaintextHotspot, true) == Submit::Accepted);
  // The same command again (a resend, or after a reboot): nothing restarts.
  const size_t joins = b.wifi.joins.size();
  CHECK(b.service.submit(first, Source::PlaintextHotspot, true) == Submit::AcceptedRepeat);
  CHECK(b.wifi.joins.size() == joins);
  // Plaintext from someone else: busy.
  CHECK(b.service.submit(request("t9", kSession2, "Evil", "evilpass"), Source::PlaintextHotspot, true) == Submit::Busy);
  CHECK(b.wifi.last() == "First");
  // The same sender corrects its password.
  CHECK(b.service.submit(request("t1", kSession, "First", "fixedpw1"), Source::PlaintextHotspot, true) ==
        Submit::Accepted);
  CHECK(b.wifi.joins.back().pass == "fixedpw1");
  // USB replaces anything.
  CHECK(b.service.submit(request("t2", kSession2, "Second", "secondpw"), Source::Usb, true) == Submit::Accepted);
  CHECK(b.wifi.last() == "Second");
  Network cand;
  CHECK(f.kv.network("C/cand", cand) && same(cand, net("Second", "secondpw")));
  CHECK(f.kv.strings["C/claimToken"] == "t2");
  b.claimer.otherwise = answer(ClaimResult::Kind::Claimed);
  b.connect();
  CHECK(b.claimer.tokens.size() == 1 && b.claimer.tokens[0] == "t2");
  Network saved;
  CHECK(f.kv.network("W/net", saved) && same(saved, net("Second", "secondpw")));
}

// --- Reboots and power cuts ---------------------------------------------------------------

TEST(a_pending_attempt_resumes_after_a_reboot) {
  Flash f;
  f.saveNetwork("OldNet", "oldpass1");
  {
    Board b(f);
    b.start();
    b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, true);
  }
  Board b(f);
  b.start();
  CHECK(b.outcome == Boot::ResumeCandidate);
  CHECK(b.wifi.last() == "NewNet");  // a resumed attempt joins at boot
  CHECK(b.service.pendingMinutes() == 1);
  // The same command after the reboot is the same command.
  CHECK(b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, true) == Submit::AcceptedRepeat);
  b.claimer.otherwise = answer(ClaimResult::Kind::Claimed);
  b.connect();
  Network saved;
  CHECK(f.kv.network("W/net", saved) && same(saved, net("NewNet", "newpass1")));
}

TEST(a_claim_from_older_firmware_runs_on_the_saved_network) {
  Flash f;
  f.system.setStored("HomeNet", "pw12345678");  // older firmware's Wi-Fi
  f.kv.strings["C/claimToken"] = "old_tok";      // and its pending claim
  f.kv.strings["C/sessionId"] = kSession;
  f.kv.strings["C/hwProfile"] = "addone-v1";
  Board b(f);
  b.start();
  CHECK(b.copy == UpgradeCopy::Copied);
  CHECK(b.outcome == Boot::ClaimOnSaved);
  CHECK(b.wifi.last() == "HomeNet");
  b.claimer.otherwise = answer(ClaimResult::Kind::Claimed);
  b.connect();
  CHECK(b.claimer.tokens.size() == 1 && b.claimer.tokens[0] == "old_tok");
  CHECK(f.kv.attemptKeysGone());
  CHECK(f.system.writes.empty());  // nothing new to mirror
}

TEST(the_deadline_holds_across_reboots) {
  Flash f;
  f.saveNetwork("OldNet", "oldpass1");
  {
    Board b(f);
    b.start();
    b.service.submit(request("t", kSession, "Gone", "pw123456"), Source::Usb, true);
    b.advance(5 * 60000, 10000);
    CHECK(b.service.pendingMinutes() == 5);
  }
  // Every boot counts the cut-short minute: a board rebooting every 10 s
  // ends the attempt in at most 15 more boots.
  int boots = 0;
  bool ended = false;
  while (boots < 30 && !ended) {
    Board b(f);
    b.start();
    ++boots;
    b.advance(10000);
    ended = !b.service.hasPendingClaim();
    if (ended) {
      CHECK(b.listener.saw("wifi_failed/deadline/final"));
      CHECK(b.wifi.last() != "Gone" || b.service.phase() != Phase::Joining);
    }
  }
  CHECK(ended);
  CHECK(boots <= 15);
  CHECK(f.kv.attemptKeysGone());
  Network saved;
  CHECK(f.kv.network("W/net", saved) && same(saved, net("OldNet", "oldpass1")));
}

// Replays a run with the power cut at every op; after the reboot the board
// holds the old network or a resumable attempt, never a mix, and never the
// new network without a `claimed` answer.
void powerCutReplay(const std::function<void(Board&)>& run, bool claimedInRun, bool allowFirst = false) {
  int total = 0;
  {
    Flash f;
    f.saveNetwork("OldNet", "oldpass1");
    Board b(f);
    b.start();
    const int before = f.ops.count;
    run(b);
    total = f.ops.count - before;
  }
  CHECK(total > 0);
  for (int cut = 0; cut <= total; ++cut) {
    Flash f;
    f.saveNetwork("OldNet", "oldpass1");
    {
      Board b(f);
      b.start();
      f.ops.cutAfter = f.ops.count + cut;
      run(b);
    }
    f.ops.cutAfter = -1;
    Board after(f);
    after.start();
    Network saved;
    const bool hasSaved = f.kv.network("W/net", saved);
    CHECK(hasSaved);
    const bool old = hasSaved && same(saved, net("OldNet", "oldpass1"));
    const bool fresh = hasSaved && same(saved, net("NewNet", "newpass1"));
    CHECK(old || fresh);
    if (fresh) CHECK(claimedInRun);
    if (after.service.hasPendingClaim()) {
      // Resumable: a whole token with its own session and candidate, joined at boot.
      const ProvisionRequest& p = after.service.core().pendingRequest();
      const bool isNew = std::string(p.claimToken) == "tok_cut" && std::string(p.onboardingSessionId) == kSession;
      const bool isFirst = allowFirst && std::string(p.claimToken) == "tok_x" &&
                           std::string(p.onboardingSessionId) == kSession2;
      CHECK(isNew || isFirst);
      CHECK(after.outcome == Boot::ResumeCandidate);
      Network cand;
      CHECK(f.kv.network("C/cand", cand));
      CHECK(same(cand, isNew ? net("NewNet", "newpass1") : net("Other", "otherpw1")));
      CHECK(after.wifi.last() == cand.ssid);
    } else {
      CHECK(f.kv.attemptKeysGone());
      CHECK(after.wifi.joins.empty());  // the firmware rejoins the saved network
      // A copy into the ESP-IDF store cut between its two writes heals: after
      // one tick the store holds exactly the saved network.
      after.tick();
      CHECK(same(f.system.holds(), saved));
      CHECK(!after.service.mirrorPending());
    }
    // The mirror, when written, is a whole network that matches flash.
    for (const Network& m : f.system.writes) CHECK(same(m, net("NewNet", "newpass1")));
  }
}

TEST(power_cut_at_every_write_of_a_successful_setup) {
  powerCutReplay(
      [](Board& b) {
        b.service.submit(request("tok_cut", kSession, "NewNet", "newpass1"), Source::Usb, true);
        b.claimer.otherwise = answer(ClaimResult::Kind::Claimed);
        b.connect();
      },
      true);
}

TEST(power_cut_at_every_write_of_a_failed_setup) {
  powerCutReplay(
      [](Board& b) {
        b.service.submit(request("tok_cut", kSession, "NewNet", "newpass1"), Source::Usb, true);
        b.drop(15);
        b.drop(15);
        b.clock.now += 30000;
        b.drop(15);
      },
      false);
}

TEST(power_cut_at_every_write_of_a_replacement) {
  powerCutReplay(
      [](Board& b) {
        b.service.submit(request("tok_x", kSession2, "Other", "otherpw1"), Source::Usb, true);
        b.service.submit(request("tok_cut", kSession, "NewNet", "newpass1"), Source::Usb, true);
      },
      false, true);
}

// --- Factory reset and secrets ----------------------------------------------------------------

TEST(factory_reset_erases_the_attempt_the_saved_network_and_the_esp_idf_store) {
  Flash f;
  f.system.setStored("HomeNet", "pw12345678");
  {
    Board b(f);
    b.start();
    b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, true);
    f.ops.log.clear();
    CHECK(b.service.eraseAll(4));
    CHECK(f.kv.has("W/erasing"));
    b.service.eraseFinished(4);
    CHECK(!f.kv.has("W/erasing"));
    CHECK(f.ops.log.front() == "put W/erasing");
    f.ops.log.erase(f.ops.log.begin());
    CHECK(!f.ops.log.empty() && f.ops.log.front() == "remove C/claimToken");
    // The ESP-IDF store goes before ao_wifi.
    size_t clearAt = 0;
    size_t netAt = 0;
    for (size_t i = 0; i < f.ops.log.size(); ++i) {
      if (f.ops.log[i] == "system clear") clearAt = i;
      if (f.ops.log[i] == "remove W/net") netAt = i;
    }
    CHECK(clearAt > 0 && netAt > clearAt);
    CHECK(!b.service.hasSavedNetwork());
  }
  CHECK(f.kv.attemptKeysGone());
  CHECK(!f.kv.has("W/net"));
  CHECK(f.system.clears == 1);
  Board b(f);
  b.start();
  CHECK(b.copy == UpgradeCopy::NothingStored);  // the copy does not come back
  CHECK(b.outcome == Boot::OpenHotspot);
}

TEST(a_power_cut_inside_the_factory_reset_never_brings_the_old_network_back) {
  // The reset as FirmwareApp runs it: eraseAll, the user state, eraseFinished.
  for (int cut = 0; cut < 16; ++cut) {
    Flash f;
    f.saveNetwork("HomeNet", "pw12345678");
    bool marked = false;
    {
      Board b(f);
      b.start();
      f.ops.cutAfter = f.ops.count + cut;
      b.service.eraseAll(4);
      marked = f.kv.has("W/erasing");
      if (f.ops.allow("user state")) f.kv.u32s["C/userCleared"] = 1;
      b.service.eraseFinished(4);
    }
    f.ops.cutAfter = -1;
    Board b(f);
    b.start();
    uint32_t target = 0;
    if (!marked) {
      // Cut before anything happened: the board is as it was (reset again).
      CHECK(b.service.hasSavedNetwork());
      continue;
    }
    // From the mark on, the network is gone for good, at this boot and after.
    CHECK(!b.service.hasSavedNetwork());
    CHECK(same(f.system.holds(), net("", "")));
    if (b.service.eraseResumed(target)) {
      CHECK(b.copy == UpgradeCopy::EraseResumed);
      CHECK(target == 4);
      b.service.eraseFinished(4);  // FirmwareApp repeats the user-state part first
    }
    CHECK(!f.kv.has("W/erasing"));
    Board again(f);
    again.start();
    CHECK(!again.service.hasSavedNetwork());
    CHECK(!again.service.eraseResumed(target));
  }
}

TEST(a_power_cut_inside_the_factory_reset_never_leaves_an_empty_board_in_its_account) {
  // The whole reset: eraseAll, then finishFactoryReset with the board's steps.
  struct Steps : FactoryResetSteps {
    Flash& f;
    explicit Steps(Flash& flash) : f(flash) {}
    void set(const char* key, uint32_t value) {
      if (f.ops.allow(key)) f.kv.u32s[key] = value;
    }
    uint32_t resetEpoch() override { return f.resetEpoch; }
    bool clearHabit() override {
      set("H/settings", 0);
      set("H/days", 0);
      return true;
    }
    void waitToRetry() override {}
    void raiseResetEpoch() override {
      if (f.ops.allow("epoch")) ++f.resetEpoch;
    }
    void clearUserState() override { set("H/account", 0); }
    void clearCloudKeys() override { set("H/keys", 0); }
  };
  const char* const kAll[] = {"H/settings", "H/days", "H/account", "H/keys"};
  int cut = 0;
  for (bool finished = false; !finished; ++cut) {
    Flash f;
    f.saveNetwork("HomeNet", "pw12345678");
    for (const char* key : kAll) f.kv.u32s[key] = 1;
    {
      Board b(f);
      b.start();
      const int before = f.ops.count;
      f.ops.cutAfter = before + cut;
      b.service.eraseAll(4);
      Steps steps(f);
      finishFactoryReset(b.service, steps, 4);
      finished = f.ops.count - before <= cut;
    }
    f.ops.cutAfter = -1;
    Board b(f);
    b.start();
    uint32_t target = 0;
    if (b.service.eraseResumed(target)) {
      Steps steps(f);
      finishFactoryReset(b.service, steps, target);
    }
    // All of it or nothing.
    const uint32_t kept = b.service.hasSavedNetwork() ? 1 : 0;
    for (const char* key : kAll) CHECK(f.kv.u32s[key] == kept);
    CHECK(f.resetEpoch == 4 - kept);
  }
  CHECK(cut > 12);
}

TEST(a_store_clear_the_driver_refuses_is_retried_and_never_lets_the_old_network_back) {
  Flash f;
  f.saveNetwork("HomeNet", "pw12345678");
  {
    Board b(f);
    b.start();
    f.system.failClears = 1;  // refused once (station connecting): retried at once
    b.service.eraseAll(4);
    b.service.eraseFinished(4);
    CHECK(!b.service.storeClearPending());
    CHECK(f.system.clears == 1);
  }
  Flash g;
  g.saveNetwork("HomeNet", "pw12345678");
  {
    Board b(g);
    b.start();
    g.system.failClears = 2;  // refused twice: the store still holds HomeNet
    b.service.eraseAll(4);
    b.service.eraseFinished(4);
    CHECK(b.service.storeClearPending());
    CHECK(g.kv.has("W/eraseStore"));
  }
  {
    Board b(g);
    g.system.failClears = 2;  // still refused at the next boot
    b.start();
    CHECK(!b.service.hasSavedNetwork());  // not copied back from the store
    CHECK(!b.service.usesStoredFallback());
    b.service.joinSaved();
    CHECK(b.wifi.storedJoins == 0);  // and not joined from it either
    CHECK(b.wifi.joins.empty());
  }
  Board b(g);
  b.start();  // now the clear works
  CHECK(!g.kv.has("W/eraseStore"));
  CHECK(same(g.system.holds(), net("", "")));
  CHECK(!b.service.hasSavedNetwork());
}

// --- Second review: never lose a working saved network ---------------------------

TEST(a_copy_whose_mark_cannot_be_written_never_touches_the_store) {
  // sysFp = Old, commit New, the sysNext put fails, the power goes off
  // between the store's two writes: the next boot must not take a mixed
  // New-name / old-password pair for an owner's change.
  Flash f;
  f.saveNetwork("NewNet", "oldpass1");  // the same name before, another password
  {
    Board b(f);
    b.start();
    b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, true);
    b.claimer.otherwise = answer(ClaimResult::Kind::Claimed);
    f.kv.failPutKey = "W/sysNext";
    f.system.cutInside = true;
    b.connect();
    CHECK(b.listener.saw("claimed//final"));
    CHECK(same(f.system.holds(), net("NewNet", "oldpass1")));  // untouched
  }
  f.kv.failPutKey.clear();
  f.system.cutInside = false;
  f.ops.cutAfter = -1;
  Board b(f);
  b.start();
  CHECK(b.copy == UpgradeCopy::AlreadySaved);
  b.service.joinSaved();
  CHECK(b.wifi.joins.back().pass == "newpass1");
  b.connect();
  CHECK(same(f.system.holds(), net("NewNet", "newpass1")));
}

TEST(an_unreadable_saved_network_is_left_alone) {
  for (int variant = 0; variant < 2; ++variant) {
    Flash f;
    f.saveNetwork("HomeNet", "pw12345678");
    f.kv.u32s["W/sysNext"] = 77;
    if (variant == 0) {
      f.kv.readErrorKey = "W/net";  // a flash read error
    } else {
      f.kv.blobs["W/net"][0] = 9;  // a version this firmware does not know
    }
    const std::vector<uint8_t> before = f.kv.blobs["W/net"];
    f.system.setStored("Other", "otherpass");  // not copied over it either
    Board b(f);
    b.start();
    CHECK(b.copy == UpgradeCopy::SavedUnreadable);
    CHECK(b.service.usesStoredFallback());
    CHECK(!b.service.hasSavedNetwork());
    b.advance(120000);
    CHECK(f.system.writes.empty());  // no mirror
    CHECK(f.kv.blobs["W/net"] == before);
    CHECK(f.kv.u32s["W/sysNext"] == 77);
    b.service.joinSaved();
    CHECK(b.wifi.storedJoins == 1);
  }
}

TEST(the_store_alone_never_makes_the_board_forget_its_network) {
  struct Case {
    const char* what;
    std::function<void(Flash&)> setup;
  };
  const std::vector<Case> cases = {
      {"store absent", [](Flash& f) { f.system.ssidState = SystemWifiStore::Read::Absent; f.resetEpoch += 1; }},
      {"store unreadable", [](Flash& f) { f.system.ssidState = SystemWifiStore::Read::Error; f.resetEpoch += 1; }},
      {"emptied, epoch unchanged", [](Flash& f) { f.system.setStored("", ""); }},
      {"emptied, no fingerprint known", [](Flash& f) {
         f.system.setStored("", "");
         f.kv.u32s.erase("W/sysFp");
         f.resetEpoch += 1;
       }},
      {"emptied, no epoch known", [](Flash& f) {
         f.system.setStored("", "");
         f.kv.u32s.erase("W/sysEpoch");
         f.resetEpoch += 1;
       }},
  };
  for (const Case& c : cases) {
    Flash f;
    f.saveNetwork("HomeNet", "pw12345678");
    c.setup(f);
    Board b(f);
    b.start();
    CHECK(b.service.hasSavedNetwork());
    if (!b.service.hasSavedNetwork()) std::printf("  case: %s\n", c.what);
    CHECK(b.copy == UpgradeCopy::AlreadySaved);
    CHECK(b.service.mirrorPending());
    f.system.ssidState = f.system.ssidState == SystemWifiStore::Read::Error ? SystemWifiStore::Read::Ok
                                                                             : f.system.ssidState;
    b.connect();
    CHECK(same(f.system.holds(), net("HomeNet", "pw12345678")));
  }
  {
    // A first boot that copied the store but could not write the
    // fingerprint must not forget either.
    Flash f;
    f.system.setStored("HomeNet", "pw12345678");
    f.kv.failPutKey = "W/sysFp";
    {
      Board b(f);
      b.start();
      CHECK(b.copy == UpgradeCopy::Copied);
    }
    f.kv.failPutKey.clear();
    f.system.setStored("", "");
    f.resetEpoch += 1;
    Board b(f);
    b.start();
    CHECK(b.service.hasSavedNetwork());
  }
}

TEST(the_mirror_retry_waits_while_an_attempt_runs) {
  Flash f;
  f.saveNetwork("OldNet", "oldpass1");
  Board b(f);
  b.start();
  b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, true);
  b.claimer.otherwise = answer(ClaimResult::Kind::Claimed);
  f.system.failWrite = true;
  b.connect();
  CHECK(b.service.mirrorPending());
  f.system.failWrite = false;
  b.claimer.otherwise = answer(ClaimResult::Kind::RetryLater, "", 60000);
  b.service.submit(request("t2", kSession2, "Third", "thirdpw1"), Source::Usb, true);
  b.advance(180000);
  CHECK(f.system.writes.empty());  // not while the attempt is pending
  b.service.cancel();
  b.connect();  // back on the saved network
  b.advance(61000);
  CHECK(!b.service.mirrorPending());
  CHECK(same(f.system.holds(), net("NewNet", "newpass1")));
}

TEST(claim_retry_passes_only_a_plain_server_reason) {
  CHECK(std::string(wireClaimRetry("session_not_bound").reason) == "session_not_bound");
  CHECK(std::string(wireClaimRetry("Bad\"},\"x\":\"1").reason).empty());
  CHECK(std::string(wireClaimRetry("has space").reason).empty());
  CHECK(std::string(wireClaimRetry(std::string(60, 'a').c_str()).reason).empty());
  CHECK(std::string(wireClaimRetry(nullptr).reason).empty());
  Flash f;
  Board b(f);
  b.start();
  b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, false);
  b.claimer.answers.push_back(answer(ClaimResult::Kind::RetryLater, "evil\"reason"));
  b.claimer.otherwise = answer(ClaimResult::Kind::RetryLater, "", 60000);
  b.connect();
  CHECK(!b.listener.retries.empty() && b.listener.retries[0].empty());
  CHECK(b.listener.wire.back().find("evil") == std::string::npos);
}

struct FakeSteps : StoredConfigSteps {
  std::vector<std::string> log;
  int setFailures = 0;
  bool hotspot = false;
  bool reloadOk = true;
  void stopStation() override { log.push_back("stop"); }
  bool setSnapshot() override {
    log.push_back("set");
    if (setFailures > 0) {
      --setFailures;
      return false;
    }
    return true;
  }
  void wait(uint32_t) override { log.push_back("wait"); }
  bool hotspotUp() override { return hotspot; }
  bool reloadFromFlash() override {
    log.push_back("reload");
    return reloadOk;
  }
  void begin() override { log.push_back("begin"); }
};

TEST(putting_the_radios_config_back_checks_every_step) {
  using V = std::vector<std::string>;
  {
    FakeSteps s;  // no join by name yet: the RAM config is the flash one
    CHECK(restoreStoredConfig(s, false) == StoredRestore::Snapshot);
    CHECK(s.log == V({"begin"}));
  }
  {
    FakeSteps s;  // always stop the station first (it may be connecting)
    CHECK(restoreStoredConfig(s, true) == StoredRestore::Snapshot);
    CHECK(s.log == V({"stop", "set", "begin"}));
  }
  {
    FakeSteps s;
    s.setFailures = 1;
    CHECK(restoreStoredConfig(s, true) == StoredRestore::SnapshotRetried);
    CHECK(s.log == V({"stop", "set", "wait", "stop", "set", "begin"}));
  }
  {
    FakeSteps s;
    s.setFailures = 2;
    CHECK(restoreStoredConfig(s, true) == StoredRestore::Reloaded);
    CHECK(s.log == V({"stop", "set", "wait", "stop", "set", "reload", "begin"}));
  }
  {
    FakeSteps s;  // with the hotspot up the radio is not restarted, and the
    s.setFailures = 2;  // failed candidate still in RAM is not joined
    s.hotspot = true;
    CHECK(restoreStoredConfig(s, true) == StoredRestore::Unrestored);
    CHECK(s.log == V({"stop", "set", "wait", "stop", "set"}));
  }
  {
    FakeSteps s;
    s.setFailures = 2;
    s.reloadOk = false;
    CHECK(restoreStoredConfig(s, true) == StoredRestore::Unrestored);
    CHECK(s.log.back() == "reload");
  }
}

TEST(an_unused_hotspot_on_a_set_up_board_gives_way_to_the_saved_network) {
  const uint32_t t = kHotspotIdleReturnMs;
  {
    HotspotSession h;  // opened by the service after a USB attempt failed
    h.opened(false, 0);
    h.attemptEnded(true, 1000);
    CHECK(!h.shouldReturn(true, false, false, 1000 + t - 1));
    CHECK(h.shouldReturn(true, false, false, 1000 + t));
    CHECK(!h.armed());  // once
  }
  {
    HotspotSession h;  // a phone on it, or an attempt, restarts the wait
    h.opened(false, 0);
    h.attemptEnded(true, 0);
    CHECK(!h.shouldReturn(true, false, true, t));
    CHECK(!h.shouldReturn(true, false, false, t + t - 1));
    CHECK(!h.shouldReturn(true, true, false, 3 * t));
    CHECK(h.shouldReturn(true, false, false, 4 * t));
  }
  {
    HotspotSession h;  // a new board keeps its hotspot
    h.opened(false, 0);
    h.attemptEnded(false, 0);
    CHECK(!h.shouldReturn(false, false, false, 10 * t));
  }
  {
    // The owner opened it: the longer wait holds for the whole session, also
    // after a failed attempt and a restarted hotspot.
    HotspotSession h;
    h.opened(true, 0);
    h.attemptEnded(true, 1000);
    h.opened(false, 2000);  // reopened after the failure (resetForRecovery)
    h.attemptEnded(true, 3000);
    CHECK(h.ownerRequested());
    CHECK(!h.shouldReturn(true, false, false, 2000 + kOwnerHotspotIdleReturnMs - 1));
    CHECK(h.shouldReturn(true, false, false, 2000 + kOwnerHotspotIdleReturnMs));
    h.closed();  // leaving setup ends the session
    CHECK(!h.ownerRequested());
    h.opened(false, 0);
    h.attemptEnded(true, 0);
    CHECK(h.shouldReturn(true, false, false, t));
  }
  {
    HotspotSession h;  // armed, then the owner presses the button
    h.opened(false, 0);
    h.attemptEnded(true, 0);
    h.opened(true, 10);
    CHECK(!h.shouldReturn(true, false, false, 10 + t));
    CHECK(h.shouldReturn(true, false, false, 10 + kOwnerHotspotIdleReturnMs));
  }
  {
    HotspotSession h;  // the owner's phone stays joined: half an hour, not for ever
    h.opened(true, 0);
    CHECK(!h.shouldReturn(true, false, true, kOwnerHotspotMaxMs - 1));
    CHECK(h.shouldReturn(true, false, true, kOwnerHotspotMaxMs));
  }
  {
    HotspotSession h;  // never while the new Wi-Fi is being tried, nor right after
    h.opened(true, 0);
    CHECK(!h.shouldReturn(true, true, true, 2 * kOwnerHotspotMaxMs));
    CHECK(!h.shouldReturn(true, false, true, 2 * kOwnerHotspotMaxMs + 1000));
  }
  {
    HotspotSession h;  // a new board has nothing to go back to
    h.opened(true, 0);
    CHECK(!h.shouldReturn(false, false, false, 10 * kOwnerHotspotMaxMs));
  }
}

TEST(tracking_retries_the_saved_network_for_ever) {
  using A = ReconnectPolicy::Action;
  ReconnectPolicy p;
  uint32_t now = 1000;
  std::vector<uint32_t> begins;
  int exhausted = 0;
  int giveUps = 0;
  // Router off for 2 hours.
  for (; now < 1000 + 2UL * 3600UL * 1000UL; now += 500) {
    const A a = p.tick(false, now);
    if (a == A::Begin) begins.push_back(now);
    if (a == A::Exhausted) ++exhausted;
    if (a == A::GiveUp) ++giveUps;
  }
  CHECK(exhausted == 1);  // logged once, as before
  CHECK(begins.size() > 50);  // shipped firmware: 3, then never again
  CHECK(begins[1] - begins[0] == 15000 + 5000);
  CHECK(begins[2] - begins[1] == 15000 + 15000);
  for (size_t i = 3; i < begins.size(); ++i) {
    CHECK(begins[i] - begins[i - 1] == 15000 + kReconnectSlowMs);
  }
  CHECK(giveUps + exhausted == static_cast<int>(begins.size()) - 1 || giveUps + exhausted == static_cast<int>(begins.size()));
  // The router comes back: connected resets it; the next drop starts quick.
  CHECK(p.tick(true, now) == A::None);
  CHECK(p.tries() == 0);
  CHECK(p.tick(false, now + 1) == A::Begin);
  CHECK(p.tries() == 1);
  // Survives the millisecond counter wrapping.
  ReconnectPolicy w;
  uint32_t t = 0xFFFFFFFFu - 20000u;
  int wrapBegins = 0;
  for (int i = 0; i < 2000; ++i, t += 500) {
    if (w.tick(false, t) == A::Begin) ++wrapBegins;
  }
  CHECK(wrapBegins >= 4);
}

TEST(the_mirror_retry_backs_off_and_never_runs_off_the_network) {
  CHECK(mirrorRetryDelayMs(1) == 60000);
  CHECK(mirrorRetryDelayMs(2) == 5UL * 60000UL);
  CHECK(mirrorRetryDelayMs(3) == 30UL * 60000UL);
  CHECK(mirrorRetryDelayMs(4) == 0);
  {
    // Off the network it never runs (a join may be in progress, and the
    // driver refuses a config then).
    Flash f;
    f.saveNetwork("OldNet", "oldpass1");
    Board b(f);
    b.start();
    b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, true);
    b.claimer.otherwise = answer(ClaimResult::Kind::Claimed);
    f.kv.failPutKey = "W/sysNext";
    b.connect();
    CHECK(b.service.mirrorFailures() == 1);
    f.kv.failPutKey.clear();
    b.drop(201);
    b.advance(3UL * 3600UL * 1000UL, 10000);
    CHECK(b.service.mirrorFailures() == 1);
    CHECK(f.system.writes.empty());
    b.connect();
    CHECK(!b.service.mirrorPending());
  }
  {
    // On the network: tries at +1, +5 and +30 minutes, then next boot only.
    Flash f;
    f.saveNetwork("OldNet", "oldpass1");
    Board b(f);
    b.start();
    b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, true);
    b.claimer.otherwise = answer(ClaimResult::Kind::Claimed);
    f.kv.failPutKey = "W/sysNext";
    b.connect();
    std::vector<uint32_t> at;
    const uint32_t start = b.clock.now;
    uint8_t seen = b.service.mirrorFailures();
    for (uint32_t done = 0; done < 3UL * 3600UL * 1000UL; done += 1000) {
      b.clock.now += 1000;
      b.tick();
      if (b.service.mirrorFailures() != seen) {
        seen = b.service.mirrorFailures();
        at.push_back((b.clock.now - start) / 60000);
      }
    }
    CHECK(at == std::vector<uint32_t>({1, 6, 36}));
    CHECK(b.service.mirrorPending());
    f.kv.failPutKey.clear();
    Board again(f);
    again.start();
    again.connect();
    CHECK(!again.service.mirrorPending());
  }
}

TEST(a_failed_switch_back_to_ram_storage_is_retried_then_reloaded_or_stuck) {
  struct Steps : RamStorageSteps {
    int failures = 0;
    bool hotspot = false;
    bool reloadOk = true;
    int reloads = 0;
    bool setRamStorage() override {
      if (failures > 0) {
        --failures;
        return false;
      }
      return true;
    }
    bool hotspotUp() override { return hotspot; }
    bool reloadRadio() override {
      ++reloads;
      return reloadOk;
    }
  };
  Steps a;
  CHECK(backToRamStorage(a) == RamStorage::Back);
  Steps b;
  b.failures = 1;
  CHECK(backToRamStorage(b) == RamStorage::BackRetried);
  Steps c;
  c.failures = 2;
  CHECK(backToRamStorage(c) == RamStorage::Reloaded);
  Steps d;
  d.failures = 2;
  d.hotspot = true;
  CHECK(backToRamStorage(d) == RamStorage::Stuck);
  CHECK(d.reloads == 0);  // never drops the hotspot
  Steps e;
  e.failures = 2;
  e.reloadOk = false;
  CHECK(backToRamStorage(e) == RamStorage::Stuck);
  // Stuck: no new setup attempt until the board restarts.
  Flash f;
  f.saveNetwork("OldNet", "oldpass1");
  Board board(f);
  board.start();
  board.wifi.flashStuck = true;
  CHECK(board.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, true) == Submit::StorageFailed);
  CHECK(board.wifi.joins.empty());
  CHECK(f.kv.attemptKeysGone());
}

TEST(a_pending_copy_does_not_hide_an_older_firmware_reset_or_move) {
  // A copy was under way (sysNext), then a rollback.
  {
    // Older firmware's factory reset: the store is empty and the counter grew.
    Flash f;
    f.saveNetwork("HomeNet", "pw12345678");
    f.kv.u32s["W/sysNext"] = fingerprintNetwork(net("HomeNet", "pw12345678"));
    f.system.setStored("", "");
    f.resetEpoch += 1;
    Board b(f);
    b.start();
    CHECK(b.copy == UpgradeCopy::StoreCleared);
    CHECK(!b.service.hasSavedNetwork());
    CHECK(!f.kv.has("W/sysNext"));
  }
  {
    // The owner moved the board to another network under older firmware.
    Flash f;
    f.saveNetwork("OldNet", "oldpass1");  // sysFp = OldNet
    uint8_t blob[kNetworkBlobBytes];
    encodeNetwork(net("NewNet", "newpass1"), blob);
    f.kv.blobs["W/net"] = std::vector<uint8_t>(blob, blob + sizeof(blob));
    f.kv.u32s["W/sysNext"] = fingerprintNetwork(net("NewNet", "newpass1"));
    f.system.setStored("Cafe", "cafepass9");
    Board b(f);
    b.start();
    CHECK(b.copy == UpgradeCopy::Recopied);
    b.service.joinSaved();
    CHECK(b.wifi.last() == "Cafe");
    CHECK(!f.kv.has("W/sysNext"));
  }
  {
    // But half of the network being copied is never taken for a move.
    for (int half = 0; half < 2; ++half) {
      Flash f;
      f.saveNetwork("OldNet", "oldpass1");
      uint8_t blob[kNetworkBlobBytes];
      encodeNetwork(net("NewNet", "newpass1"), blob);
      f.kv.blobs["W/net"] = std::vector<uint8_t>(blob, blob + sizeof(blob));
      f.kv.u32s["W/sysNext"] = fingerprintNetwork(net("NewNet", "newpass1"));
      if (half == 0) {
        f.system.setStored("NewNet", "oldpass1");
      } else {
        f.system.setStored("OldNet", "newpass1");
      }
      Board b(f);
      b.start();
      CHECK(b.copy == UpgradeCopy::AlreadySaved);
      b.service.joinSaved();
      CHECK(b.wifi.joins.back().pass == "newpass1");
      CHECK(b.service.mirrorPending());
    }
  }
}

TEST(an_erase_mark_that_cannot_be_removed_never_wipes_a_board_set_up_again) {
  Flash f;
  f.saveNetwork("HomeNet", "pw12345678");
  {
    Board b(f);
    b.start();
    f.kv.failRemoveKey = "W/erasing";
    f.kv.failRemoves = -1;
    b.service.eraseAll(4);
    f.resetEpoch = 4;  // FirmwareApp raised it
    b.service.eraseFinished(4);
    CHECK(f.kv.has("W/erasing"));  // stuck
  }
  {
    // Not set up again yet: the next boot finishes the reset once more
    // (harmless: nothing to wipe).
    Board b(f);
    b.start();
    CHECK(b.copy == UpgradeCopy::EraseResumed);
    b.service.eraseFinished(4);
    // Set up again over USB.
    b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, false);
    b.claimer.otherwise = answer(ClaimResult::Kind::Claimed);
    b.connect();
    CHECK(b.listener.saw("claimed//final"));
  }
  Board b(f);
  b.start();  // the mark is still there, but the board was set up again
  CHECK(b.copy == UpgradeCopy::AlreadySaved);
  CHECK(b.service.hasSavedNetwork());
  uint32_t target = 0;
  CHECK(!b.service.eraseResumed(target));
  // A mark that can be removed is removed on that boot.
  f.kv.failRemoves = 0;
  Board c(f);
  c.start();
  CHECK(!f.kv.has("W/erasing"));
  CHECK(c.service.hasSavedNetwork());
  // A cut before the counter was raised still resumes, network or not.
  Flash g;
  g.saveNetwork("HomeNet", "pw12345678");
  g.kv.u32s["W/erasing"] = 4;  // reset began; counter still 3, net still there
  Board d(g);
  d.start();
  CHECK(d.copy == UpgradeCopy::EraseResumed);
  CHECK(!d.service.hasSavedNetwork());
}

TEST(removing_the_erase_mark_is_retried_once) {
  Flash f;
  f.saveNetwork("HomeNet", "pw12345678");
  Board b(f);
  b.start();
  f.kv.failRemoveKey = "W/erasing";
  f.kv.failRemoves = 1;  // the first remove fails
  b.service.eraseAll(4);
  b.service.eraseFinished(4);
  CHECK(!f.kv.has("W/erasing"));
}

TEST(a_setup_after_a_resumed_reset_records_the_new_reset_counter) {
  Flash f;
  f.saveNetwork("HomeNet", "pw12345678");
  f.kv.u32s["W/erasing"] = 4;
  Board b(f);
  b.start();  // counter 3: resumes
  CHECK(b.copy == UpgradeCopy::EraseResumed);
  struct Steps : FactoryResetSteps {
    Flash& f;
    std::vector<std::string> log;
    explicit Steps(Flash& flash) : f(flash) {}
    uint32_t resetEpoch() override { return f.resetEpoch; }
    int refusals = 0;
    bool clearHabit() override {
      log.push_back(f.kv.has("W/erasing") ? "habit+mark" : "habit");
      return refusals-- <= 0;
    }
    void waitToRetry() override { log.push_back("wait"); }
    void raiseResetEpoch() override {
      log.push_back("raise");
      ++f.resetEpoch;
    }
    void clearUserState() override { log.push_back("user"); }
    void clearCloudKeys() override { log.push_back(f.kv.has("W/erasing") ? "cloud+mark" : "cloud"); }
  } steps(f);
  finishFactoryReset(b.service, steps, 4);
  CHECK(steps.log == std::vector<std::string>({"habit+mark", "raise", "user", "cloud+mark"}));  // the mark goes last
  CHECK(!f.kv.has("W/erasing"));
  // Again (a second resume): never raised past the target.
  steps.log.clear();
  finishFactoryReset(b.service, steps, 4);
  CHECK(steps.log == std::vector<std::string>({"user", "cloud"}));
  CHECK(f.resetEpoch == 4);
  b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, false);
  b.claimer.otherwise = answer(ClaimResult::Kind::Claimed);
  b.connect();
  CHECK(f.kv.u32s["W/sysEpoch"] == 4);
}

TEST(a_reset_tries_again_when_the_flash_refuses_to_clear_the_days_but_never_hangs) {
  for (int refusals : {1, 4, 1000}) {
    Flash f;
    f.saveNetwork("HomeNet", "pw12345678");
    Board b(f);
    b.start();
    struct Steps : FactoryResetSteps {
      Flash& f;
      int refusals, tries = 0, waits = 0;
      bool marked = true, early = false;
      Steps(Flash& flash, int count) : f(flash), refusals(count) {}
      uint32_t resetEpoch() override { return f.resetEpoch; }
      bool clearHabit() override {
        marked = marked && f.kv.has("W/erasing");
        return ++tries > refusals;
      }
      void waitToRetry() override { ++waits; }
      void raiseResetEpoch() override {
        early = tries <= refusals;
        ++f.resetEpoch;
      }
      void clearUserState() override {}
      void clearCloudKeys() override {}
    } steps(f, refusals);
    b.service.eraseAll(4);
    finishFactoryReset(b.service, steps, 4);
    CHECK(steps.marked);
    CHECK(steps.tries == (refusals < 5 ? refusals + 1 : 5));
    CHECK(steps.waits == steps.tries - 1);
    CHECK(steps.early == (refusals >= 5));
    CHECK(f.resetEpoch == 4);
    CHECK(!f.kv.has("W/erasing"));
  }
}

TEST(remaining_store_rules) {
  {
    // An unreadable saved network while a store clear is pending: the radio's
    // config is the erased network, never a fallback.
    Flash f;
    f.saveNetwork("HomeNet", "pw12345678");
    f.kv.u32s["W/eraseStore"] = 1;
    f.kv.readErrorKey = "W/net";
    f.system.failClears = 2;
    Board b(f);
    b.start();
    CHECK(b.copy == UpgradeCopy::SavedUnreadable);
    CHECK(!b.service.usesStoredFallback());
  }
  {
    // A different whole network in the store, but no fingerprint known:
    // not taken for an owner's change.
    Flash f;
    f.saveNetwork("HomeNet", "pw12345678");
    f.kv.u32s.erase("W/sysFp");
    f.system.setStored("Cafe", "cafepass9");
    Board b(f);
    b.start();
    CHECK(b.copy == UpgradeCopy::AlreadySaved);
    b.service.joinSaved();
    CHECK(b.wifi.last() == "HomeNet");
  }
  {
    // A successful copy ends a pending store clear.
    Flash f;
    f.kv.u32s["W/eraseStore"] = 1;
    f.system.failClears = 2;
    Board b(f);
    b.start();
    CHECK(b.service.storeClearPending());
    b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, false);
    b.claimer.otherwise = answer(ClaimResult::Kind::Claimed);
    b.connect();
    CHECK(!b.service.storeClearPending());
    CHECK(!f.kv.has("W/eraseStore"));
  }
  {
    // The Wi-Fi erase removes every store mark.
    Flash f;
    f.saveNetwork("HomeNet", "pw12345678");
    f.kv.u32s["W/sysNext"] = 1;
    Board b(f);
    b.start();
    b.service.eraseAll(4);
    CHECK(!f.kv.has("W/sysFp"));
    CHECK(!f.kv.has("W/sysEpoch"));
    CHECK(!f.kv.has("W/sysNext"));
    CHECK(!f.kv.has("W/net"));
  }
  {
    // The fingerprint and counter are written again when the counter is missing.
    Flash f;
    f.saveNetwork("HomeNet", "pw12345678");
    f.kv.u32s.erase("W/sysEpoch");
    Board b(f);
    b.start();
    CHECK(f.kv.has("W/sysEpoch"));
    CHECK(f.kv.u32s["W/sysEpoch"] == f.resetEpoch);
  }
}

// --- The wire, scenario by scenario (the setup page's contract) -----------------------

// The event names in order, with repeats of the last one folded.
std::string names(const std::vector<std::string>& wire) {
  std::string out;
  std::string last;
  for (const std::string& line : wire) {
    const size_t at = line.find("\"event\":\"") + 9;
    const std::string name = line.substr(at, line.find('"', at) - at);
    if (name == last) continue;
    out += (out.empty() ? "" : " ") + name;
    last = name;
  }
  return out;
}

void show(const char* scenario, const FakeListener& l) {
  if (!std::getenv("ADDONE_PRINT_EVENTS")) return;
  std::printf("# %s\n", scenario);
  std::string last;
  int repeats = 0;
  for (const std::string& line : l.wire) {
    if (line == last) {
      ++repeats;
      continue;
    }
    if (repeats) std::printf("  (the line above %d more times)\n", repeats);
    repeats = 0;
    std::printf("%s\n", line.c_str());
    last = line;
  }
  if (repeats) std::printf("  (the line above %d more times)\n", repeats);
}

bool finalOnlyWhereThePageExpectsIt(const FakeListener& l) {
  for (const std::string& line : l.wire) {
    const bool hasFinal = line.find("\"final\":") != std::string::npos;
    const bool allowed = line.find("\"event\":\"wifi_failed\"") != std::string::npos ||
                         line.find("\"event\":\"claim_failed\"") != std::string::npos;
    if (hasFinal != allowed) return false;
    if (line.find("claim_reason") != std::string::npos) return false;
  }
  return true;
}

TEST(wire_happy_path) {
  Flash f;
  Board b(f);
  b.start();
  b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, false);
  b.claimer.answers.push_back(answer(ClaimResult::Kind::RetryLater, "session_not_bound"));
  b.claimer.otherwise = answer(ClaimResult::Kind::Claimed);
  b.connect();
  b.advance(3000);
  show("happy path (new board, USB)", b.listener);
  CHECK(names(b.listener.wire) == "wifi_connecting wifi_connected claim_retry claimed");
  CHECK(b.listener.wire[2] == "{\"type\":\"setup_event\",\"event\":\"claim_retry\",\"reason\":\"session_not_bound\"}");
  CHECK(b.listener.wire.back() == "{\"type\":\"setup_event\",\"event\":\"claimed\"}");
  CHECK(finalOnlyWhereThePageExpectsIt(b.listener));
}

TEST(wire_wrong_password) {
  Flash f;
  f.saveNetwork("OldNet", "oldpass1");
  Board b(f);
  b.start();
  b.service.submit(request("t", kSession, "NewNet", "wrongpw1"), Source::Usb, true);
  b.drop(15);
  b.drop(15);
  b.clock.now += 30000;
  b.drop(15);
  show("wrong password (saved network present)", b.listener);
  CHECK(names(b.listener.wire) == "wifi_connecting wifi_failed reverted");
  CHECK(b.listener.wire[1] ==
        "{\"type\":\"setup_event\",\"event\":\"wifi_failed\",\"reason\":\"wrong_password\",\"final\":true,"
        "\"wifi_reason\":15,\"message\":\"The router refused the password.\"}");
  CHECK(b.listener.wire[2] == "{\"type\":\"setup_event\",\"event\":\"reverted\",\"reason\":\"wrong_password\",\"wifi_reason\":15}");
  CHECK(finalOnlyWhereThePageExpectsIt(b.listener));
}

TEST(wire_network_not_found_until_the_deadline) {
  Flash f;
  f.saveNetwork("OldNet", "oldpass1");
  Board b(f);
  b.start();
  b.service.submit(request("t", kSession, "Gone", "pw123456"), Source::Usb, true);
  b.drop(201);
  b.advance(20 * 60000, 5000);
  show("network not found (20 minutes)", b.listener);
  CHECK(names(b.listener.wire) == "wifi_connecting wifi_failed reverted");
  int nonFinal = 0;
  for (const std::string& line : b.listener.wire) nonFinal += line.find("\"final\":false") != std::string::npos;
  CHECK(nonFinal == 19);  // one per 60 s join timeout
  CHECK(b.listener.wire[b.listener.wire.size() - 2].find("\"reason\":\"deadline\",\"final\":true") != std::string::npos);
  CHECK(finalOnlyWhereThePageExpectsIt(b.listener));
}

TEST(wire_claim_refused_and_owned_elsewhere) {
  for (const char* reason : {"registration_limit", "owned_by_other_account"}) {
    Flash f;
    f.saveNetwork("OldNet", "oldpass1");
    Board b(f);
    b.start();
    b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, true);
    b.claimer.otherwise = answer(ClaimResult::Kind::Final, reason);
    b.connect();
    show(reason, b.listener);
    CHECK(names(b.listener.wire) == "wifi_connecting wifi_connected claim_failed reverted");
    const std::string& failed = b.listener.wire[2];
    CHECK(failed.find("\"reason\":\"claim_refused\",\"final\":true") != std::string::npos);
    CHECK(failed.find(std::string("\"message\":\"") + claimRefusalMessage(reason)) != std::string::npos);
    CHECK(finalOnlyWhereThePageExpectsIt(b.listener));
  }
  CHECK(std::string(claimRefusalMessage("owned_by_other_account")).find("belongs to another account") != std::string::npos);
}

TEST(wire_deadline_while_on_the_network) {
  Flash f;
  f.saveNetwork("OldNet", "oldpass1");
  Board b(f);
  b.start();
  b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, true);
  b.claimer.otherwise = answer(ClaimResult::Kind::RetryLater, "", 60000);
  b.connect();
  b.advance(20 * 60000, 5000);
  show("deadline while connected (claim never confirmed)", b.listener);
  CHECK(names(b.listener.wire) == "wifi_connecting wifi_connected claim_retry claim_failed reverted");
  const std::string& failed = b.listener.wire[b.listener.wire.size() - 2];
  CHECK(failed.find("\"event\":\"claim_failed\",\"reason\":\"claim_failed\",\"final\":true") != std::string::npos);
  CHECK(finalOnlyWhereThePageExpectsIt(b.listener));
}

TEST(wire_cancel_and_no_saved_network) {
  {
    Flash f;
    f.saveNetwork("OldNet", "oldpass1");
    Board b(f);
    b.start();
    b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, true);
    b.service.cancel();
    show("cancel (saved network present)", b.listener);
    CHECK(names(b.listener.wire) == "wifi_connecting reverted");
    CHECK(b.listener.wire.back() == "{\"type\":\"setup_event\",\"event\":\"reverted\",\"reason\":\"cancelled\"}");
  }
  {
    Flash f;
    Board b(f);
    b.start();
    b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, false);
    b.service.cancel();
    show("cancel (no saved network)", b.listener);
    CHECK(names(b.listener.wire) == "wifi_connecting hotspot_reopened");
  }
  {
    Flash f;
    Board b(f);
    b.start();
    b.service.submit(request("t", kSession, "NewNet", "wrongpw1"), Source::Usb, false);
    b.drop(15);
    b.drop(15);
    b.clock.now += 30000;
    b.drop(15);
    show("wrong password (no saved network)", b.listener);
    CHECK(names(b.listener.wire) == "wifi_connecting wifi_failed hotspot_reopened");
    CHECK(b.listener.wire.back() == "{\"type\":\"setup_event\",\"event\":\"hotspot_reopened\",\"reason\":\"no_network\",\"wifi_reason\":15}");
    CHECK(finalOnlyWhereThePageExpectsIt(b.listener));
  }
  {
    Flash f;
    f.saveNetwork("OldNet", "oldpass1");
    Board b(f);
    b.start();
    b.service.submit(request("t", kSession, "NewNet", "newpass1"), Source::Usb, true);
    b.claimer.otherwise = answer(ClaimResult::Kind::Final, "owned_by_other_account");
    b.connect();
    b.advance(61000);  // the saved network does not come back either
    show("claim refused, then the saved network is down too", b.listener);
    CHECK(names(b.listener.wire) == "wifi_connecting wifi_connected claim_failed reverted hotspot_reopened");
  }
}

TEST(secrets_leave_ram_after_use) {
  Flash f;
  f.saveNetwork("OldNet", "oldpass1");
  Board b(f);
  b.start();
  b.service.submit(request("tok_secret", kSession, "NewNet", "newpass1"), Source::Usb, true);
  b.claimer.answers.push_back(answer(ClaimResult::Kind::RetryLater));
  b.connect();
  CHECK(b.service.scratchClear());  // the claim call's copy is gone between calls
  b.claimer.otherwise = answer(ClaimResult::Kind::Claimed);
  b.advance(3000);
  CHECK(b.service.scratchClear());
  // The core's copy of the request is wiped once the attempt ends.
  const ProvisionRequest& pending = b.service.core().pendingRequest();
  const uint8_t* bytes = reinterpret_cast<const uint8_t*>(&pending);
  bool zero = true;
  for (size_t i = 0; i < sizeof(pending); ++i) zero = zero && bytes[i] == 0;
  CHECK(zero);
  // secureZero itself.
  char buffer[16] = "password";
  secureZero(buffer, sizeof(buffer));
  for (char c : buffer) CHECK(c == 0);
}

} // namespace

int main() {
  int failedTests = 0;
  for (const TestCase& test : registry()) {
    gCurrentTest = test.name;
    const int failuresBefore = gFailures;
    test.body();
    const bool passed = gFailures == failuresBefore;
    if (!passed) ++failedTests;
    std::printf("%s %s\n", passed ? "ok  " : "FAIL", test.name);
  }
  std::printf("\n%zu provisioning service tests, %d failed; %d checks, %d failed\n", registry().size(), failedTests,
              gChecks, gFailures);
  return gFailures == 0 ? 0 : 1;
}
