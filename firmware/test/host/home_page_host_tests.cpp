// Host tests for the web app on the home network (src/home_access.*,
// src/home_page.*) and its requests. Run: firmware/test/host/run_pairing.sh

#include <cstdio>
#include <cstring>
#include <string>

#include "home_page.h"

namespace {

int gChecks = 0;
int gFailures = 0;
#define CHECK(condition)                                                  \
  do {                                                                    \
    ++gChecks;                                                            \
    if (!(condition)) {                                                   \
      ++gFailures;                                                        \
      std::printf("  FAIL %s (%s:%d)\n", #condition, __FILE__, __LINE__); \
    }                                                                     \
  } while (0)

using HomeAccess::Access;
using HomeAccess::Result;
using PairingHttp::Route;

struct FakePort : HomeAccess::Port {
  uint32_t random() override { return next++; }
  bool save(const HomeAccess::Keys& keys) override {
    if (saveOk) saved = keys;
    return saveOk;
  }
  uint32_t next = 4200042;  // the first code is 00042
  bool saveOk = true;
  HomeAccess::Keys saved;
};

struct FakeBoard : HomePage::Board {
  bool readState(HomePage::State& out) override {
    out = state;
    return !busy;
  }
  const char* setDay(int32_t d, bool isDone) override {
    day = d;
    done = isDone;
    return refusal;
  }
  const char* setLook(const HomePage::Look& wanted) override {
    look = wanted;
    return refusal;
  }
  void setUpLocally(const LocalSetup::Request& request, LocalSetup::Reply& reply) override {
    name = request.habitName;
    reply.error = setupError;
    reply.message = "No.";
  }
  bool forgetNetwork() override { return forgetOk; }
  uint32_t homeNowMs() override { return now; }
  HomePage::State state;
  HomePage::Look look;
  std::string name;
  int32_t day = 0;
  bool done = false, busy = false, forgetOk = true;
  const char* refusal = nullptr;
  const char* setupError = nullptr;
  uint32_t now = 1000;
};

std::string connect(Access& access, uint32_t now) {
  char code[8], key[HomeAccess::kKeyChars + 1];
  CHECK(access.showCode(now) == Result::Ok);
  std::snprintf(code, sizeof(code), "%05u", static_cast<unsigned>(access.code()));
  CHECK(access.enter(code, now, key) == Result::Ok);
  return key;
}

void testAccess() {
  FakePort port;
  Access access(port);
  char key[HomeAccess::kKeyChars + 1];
  CHECK(!access.allowed(nullptr, 0) && !access.allowed("", 0));
  CHECK(access.enter("00042", 0, key) == Result::NoCode);

  // The code keeps its zeros; a second browser asking sees the same one.
  CHECK(access.showCode(0) == Result::Ok && access.code() == 42);
  CHECK(access.showCode(1000) == Result::Ok && access.code() == 42);
  CHECK(access.enter("42", 1000, key) == Result::WrongCode && key[0] == '\0');
  CHECK(access.enter("00042", 1000, key) == Result::Ok && std::strlen(key) == HomeAccess::kKeyChars);
  CHECK(!access.codeShown() && access.browsers() == 1 && port.saved.count == 1);
  CHECK(access.allowed(key, HomeAccess::kKeyChars));
  CHECK(!access.allowed(key, HomeAccess::kKeyChars - 1));
  std::string other = key;
  other[31] = other[31] == '0' ? '1' : '0';
  CHECK(!access.allowed(other.c_str(), other.size()));
  other[31] = 'G';
  CHECK(!access.allowed(other.c_str(), other.size()));
  CHECK(access.enter("00042", 1000, key) == Result::NoCode);  // a code works once

  // Kept over a restart.
  Access later(port);
  const std::string first = connect(access, 2000);
  later.load(port.saved);
  CHECK(later.allowed(first.c_str(), first.size()));

  // The ninth browser takes the place of the oldest.
  Access full(port);
  std::string keys[HomeAccess::kMaxBrowsers + 1];
  for (auto& each : keys) each = connect(full, 0);
  CHECK(full.browsers() == HomeAccess::kMaxBrowsers);
  CHECK(!full.allowed(keys[0].c_str(), keys[0].size()) && full.allowed(keys[1].c_str(), keys[1].size()));
  CHECK(full.allowed(keys[8].c_str(), keys[8].size()));

  // Nothing changes when it cannot be saved.
  port.saveOk = false;
  CHECK(!full.forgetOthers(keys[3].c_str(), keys[3].size()) && !full.forgetAll());
  CHECK(full.browsers() == HomeAccess::kMaxBrowsers);
  port.saveOk = true;
  CHECK(!full.forgetOthers(keys[0].c_str(), keys[0].size()));  // not one of them
  CHECK(full.forgetOthers(keys[3].c_str(), keys[3].size()) && full.browsers() == 1);
  CHECK(full.allowed(keys[3].c_str(), keys[3].size()) && !full.allowed(keys[4].c_str(), keys[4].size()));
  CHECK(full.forgetAll() && !full.allowed(keys[3].c_str(), keys[3].size()));

  // A key over the cable needs no code and leaves one that shows alone.
  Access cable(port);
  char given[HomeAccess::kKeyChars + 1];
  CHECK(cable.showCode(0) == Result::Ok && cable.addBrowser(given) == Result::Ok && cable.codeShown());
  CHECK(cable.allowed(given, HomeAccess::kKeyChars) && port.saved.count == 1);
  port.saveOk = false;
  CHECK(cable.addBrowser(given) == Result::StorageFailed && given[0] == '\0' && cable.browsers() == 1);
}

void testGuessing() {
  FakePort port;
  Access access(port);
  char key[HomeAccess::kKeyChars + 1];
  uint32_t now = 0xFFFFF000U;  // millis() wraps on the way
  unsigned guesses = 0, codes = 0;
  uint32_t lastWait = 0;
  while (access.showCode(now) != Result::Locked) {
    CHECK(access.codeShown());
    ++codes;
    while (access.codeShown()) {
      access.enter("99999", now, key);
      ++guesses;
    }
    const uint32_t wait = access.waitMs(now);
    CHECK(wait >= lastWait && wait <= HomeAccess::kLongestWaitMs);
    lastWait = wait;
    if (codes < HomeAccess::kMaxMisses) CHECK(access.showCode(now + wait - 1) == Result::Wait);
    now += wait;
    CHECK(access.waitMs(now) == 0);
  }
  CHECK(codes == HomeAccess::kMaxMisses && guesses == 30);
  CHECK(access.showCode(now + 86400000U) == Result::Locked);
  access.unlock();  // the button hold
  CHECK(access.showCode(now + 86400000U) == Result::Ok);

  // A code runs out, and the button puts it away; both make the next one wait.
  Access quiet(port);
  quiet.showCode(0);
  quiet.tick(HomeAccess::kCodeShownForMs - 1);
  CHECK(quiet.codeShown());
  quiet.tick(HomeAccess::kCodeShownForMs);
  CHECK(!quiet.codeShown() && quiet.showCode(HomeAccess::kCodeShownForMs) == Result::Wait);
  quiet.unlock();
  CHECK(quiet.showCode(HomeAccess::kCodeShownForMs) == Result::Ok);
  quiet.dismiss(HomeAccess::kCodeShownForMs + 1);
  CHECK(!quiet.codeShown() && quiet.showCode(HomeAccess::kCodeShownForMs + 2) == Result::Wait);
}

void testPage() {
  FakePort port;
  Access access(port);
  FakeBoard board;
  HomePage::Endpoint page(board, access);
  PairingHttp::Response out;
  std::string key;
  const auto ask = [&](Route route, const std::string& body = "") {
    page.handle(route, key.empty() ? nullptr : key.c_str(), key.size(), body.data(), body.size(), out);
    CHECK(out.length == std::strlen(out.body));
    return std::string(out.body);
  };

  // Without a key: only whether it is connected, and the way in.
  CHECK(ask(Route::HomeInfo) == "{\"connected\":false}");
  for (Route route : {Route::HomeBoard, Route::HomeDay, Route::HomeLook, Route::HomeSetup, Route::HomeForget}) {
    ask(route, "{\"date\":\"2027-01-02\",\"done\":true}");
    CHECK(out.status == 401);
  }
  CHECK(board.day == 0);
  CHECK(ask(Route::HomeConnect, "{}") == "{\"code_shown\":true}" && access.codeShown());
  ask(Route::HomeCode, "{\"code\":\"11111\"}");
  CHECK(out.status == 403);
  ask(Route::HomeCode, "{\"code\":42}");
  CHECK(out.status == 400);
  ask(Route::HomeCode, "{\"code\":\"000421\"}");
  CHECK(out.status == 400);
  const std::string answer = ask(Route::HomeCode, "{\"code\":\"00042\"}");
  CHECK(out.status == 200 && answer.size() == 10 + HomeAccess::kKeyChars);
  key = answer.substr(8, HomeAccess::kKeyChars);
  CHECK(ask(Route::HomeInfo) == "{\"connected\":true}");

  // The board.
  board.state.firmwareVersion = "2.0.0";
  board.state.name = "addone-0042.local";
  board.state.address = "192.168.1.23";
  board.state.local.habitName = "Say \"hi\"";
  board.state.local.timezone = "Europe/Paris";
  board.state.local.dayReset = "03:30:00";
  board.state.brightness = 70;
  CHECK(ask(Route::HomeBoard) ==
        "{\"firmware_version\":\"2.0.0\",\"name\":\"addone-0042.local\",\"address\":\"192.168.1.23\",\"habit_name\":\"Say \\\"hi\\\"\",\"timezone\":\"Europe/Paris\",\"day_reset\":\"03:30\","
        "\"weekly_target\":null,\"palette\":\"classic\",\"brightness\":70,\"ambient_auto\":false,\"clock_from_network\":false,"
        "\"browsers\":1,\"today\":null}");
  CHECK(DayLog::parseDate("2027-01-02", board.state.today));
  board.state.start = board.state.today - 9;
  board.state.hasToday = true;
  std::strcpy(board.state.days, "03");
  board.state.lights[0][1] = 1;
  board.state.lights[7][20] = 3;
  const std::string whole = ask(Route::HomeBoard);
  CHECK(whole.find("\"today\":\"2027-01-02\",\"start\":\"2026-12-24\",\"days\":\"03\",\"lights\":\"010") != std::string::npos);
  CHECK(whole.substr(whole.size() - 4) == "03\"}");
  // The longest answer fits.
  const std::string quotes(63, '"'), zone(63, 'z');
  board.state.local.habitName = quotes.c_str();
  board.state.local.timezone = zone.c_str();
  std::memset(board.state.days, 'f', sizeof(board.state.days) - 1);
  ask(Route::HomeBoard);
  CHECK(out.status == 200);
  board.busy = true;
  ask(Route::HomeBoard);
  CHECK(out.status == 503);
  board.busy = false;

  // Changes.
  ask(Route::HomeDay, "{\"date\":\"2027-01-01\",\"done\":true}");
  CHECK(out.status == 200 && board.day == board.state.today - 1 && board.done);
  ask(Route::HomeDay, "{\"done\":false,\"date\":\"2027-01-01\"}");
  CHECK(out.status == 200 && !board.done);
  for (const char* bad : {"", "{}", "{\"date\":\"2027-01-01\"}", "{\"date\":\"2027-02-30\",\"done\":true}",
                          "{\"date\":\"2027-01-01\",\"done\":1}", "{\"date\":\"2027-01-01\",\"done\":null}",
                          "{\"date\":\"2027-01-01\",\"done\":true,\"done\":false}"}) {
    ask(Route::HomeDay, bad);
    CHECK(out.status == 400);
  }
  board.refusal = "The board cannot change that day.";
  CHECK(ask(Route::HomeDay, "{\"date\":\"2027-01-01\",\"done\":true}") ==
        "{\"error\":\"not_changed\",\"message\":\"The board cannot change that day.\"}");
  board.refusal = nullptr;
  ask(Route::HomeLook, "{\"brightness\":100,\"ambient_auto\":true,\"palette\":\"ice\"}");
  CHECK(out.status == 200 && board.look.brightness == 100 && board.look.ambientAuto && std::string(board.look.palette) == "ice");
  for (const char* bad : {"{\"brightness\":101,\"ambient_auto\":true,\"palette\":\"ice\"}",
                          "{\"brightness\":-1,\"ambient_auto\":true,\"palette\":\"ice\"}",
                          "{\"brightness\":1.5,\"ambient_auto\":true,\"palette\":\"ice\"}",
                          "{\"brightness\":1e2,\"ambient_auto\":true,\"palette\":\"ice\"}",
                          "{\"brightness\":50,\"ambient_auto\":true,\"palette\":\"a-name-that-is-too-long\"}"}) {
    ask(Route::HomeLook, bad);
    CHECK(out.status == 400);
  }
  const std::string setup =
      "{\"schema_version\":1,\"utc\":1798848000,\"habit_name\":\"Read\",\"timezone\":\"UTC\",\"day_reset\":\"00:00\",\"recipe\":\"simple\"}";
  ask(Route::HomeSetup, setup);
  CHECK(out.status == 200 && board.name == "Read");
  board.setupError = "date_check";
  CHECK(ask(Route::HomeSetup, setup) == "{\"error\":\"date_check\",\"message\":\"No.\"}" && out.status == 409);
  ask(Route::HomeForget, "{}");
  CHECK(out.status == 200 && access.browsers() == 1);

  // From the hotspot page: the network goes first, then every key.
  board.forgetOk = false;
  page.leaveNetwork(out);
  CHECK(out.status == 409 && access.browsers() == 1);
  board.forgetOk = true;
  page.leaveNetwork(out);
  CHECK(out.status == 200 && access.browsers() == 0);
  ask(Route::HomeBoard);
  CHECK(out.status == 401);
}

void testRequests() {
  using PairingHttp::HeadVerdict;
  PairingHttp::HomeHosts hosts;
  hosts.name = "addone-1a2b.local";
  hosts.address = "192.168.1.20";
  const auto home = [&](const std::string& head) {
    return PairingHttp::screenRequestHead(head.data(), head.size(), false, &hosts);
  };
  const auto hotspot = [](const std::string& head) {
    return PairingHttp::screenRequestHead(head.data(), head.size(), false, nullptr);
  };
  const std::string name = "Host: AddOne-1A2B.local\r\n", json = "Content-Type: application/json\r\nContent-Length: 2\r\n\r\n";
  CHECK(home("GET / HTTP/1.1\r\n" + name + "\r\n").verdict == HeadVerdict::Pass);
  CHECK(home("GET / HTTP/1.1\r\nHost: 192.168.1.20\r\n\r\n").verdict == HeadVerdict::Pass);
  CHECK(home("GET / HTTP/1.1\r\nHost: evil.example\r\n\r\n").status == 403);  // DNS rebinding
  CHECK(home("GET / HTTP/1.1\r\n\r\n").status == 403);
  CHECK(home("POST /api/v1/home/day HTTP/1.1\r\n" + name + json).verdict == HeadVerdict::Pass);
  CHECK(home("POST /api/v1/home/day HTTP/1.1\r\n" + name + "Content-Type: text/plain\r\nContent-Length: 2\r\n\r\n").status == 415);
  CHECK(home("GET /api/v1/home/day HTTP/1.1\r\n" + name + "\r\n").status == 405);

  const std::string head = "GET /api/v1/home/board HTTP/1.1\r\n" + name + "X-AddOne-Key: abc123\r\n\r\n";
  const PairingHttp::HeadScreen pass = home(head);
  CHECK(pass.verdict == HeadVerdict::Pass && head.substr(pass.keyOffset, pass.keyLength) == "abc123");
  CHECK(home("GET /api/v1/home/board HTTP/1.1\r\n" + name + "\r\n").keyLength == 0);

  // Neither side answers the other's requests; no firmware file at home.
  for (const char* path : {"/api/v1/provisioning/info", "/api/v1/provisioning/networks", "/api/v1/local/info", "/wifi.js"}) {
    CHECK(home(std::string("GET ") + path + " HTTP/1.1\r\n" + name + "\r\n").status == 404);
  }
  CHECK(home("POST /api/v1/local/update HTTP/1.1\r\n" + name + json).status == 404);
  CHECK(home("POST /api/v1/provisioning/session HTTP/1.1\r\n" + name + json).status == 404);
  CHECK(hotspot("GET /api/v1/home/board HTTP/1.1\r\nHost: 192.168.4.1\r\n\r\n").status == 404);
  CHECK(hotspot("POST /api/v1/local/forget-wifi HTTP/1.1\r\nHost: evil.example\r\n" + json).status == 403);
  CHECK(hotspot("POST /api/v1/local/forget-wifi HTTP/1.1\r\nHost: 192.168.4.1\r\n" + json).verdict == HeadVerdict::Pass);

  // A browser's spare connection gives way; one that is sending does not.
  PairingHttp::Exchange exchange;
  exchange.begin(1000, &hosts);
  CHECK(!exchange.silentFor(300, 1299) && exchange.silentFor(300, 1300));
  exchange.space()[0] = 'G';
  exchange.received(1, 1300);
  CHECK(!exchange.silentFor(300, 1400));

  ProvisioningCodec::ProvisionRequest request{};
  CHECK(!HomePage::isHomeRequest(request));
  std::strcpy(request.claimToken, HomePage::kHomeClaimToken);
  CHECK(HomePage::isHomeRequest(request));
}

}  // namespace

int main() {
  testAccess();
  testGuessing();
  testPage();
  testRequests();
  std::printf("home page host tests: %d checks, %d failures\n", gChecks, gFailures);
  return gFailures == 0 ? 0 : 1;
}
