// Host tests for the board's own page (src/board_page.*) and a firmware file
// sent to it (src/local_update.*). Run: firmware/test/host/run_pairing.sh

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include "board_page.h"
#include "hotspot_dns.h"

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

struct FakeFlash : LocalUpdate::Flash {
  size_t capacity() override { return 200000; }
  bool begin(size_t) override { ++begun; data.clear(); return true; }
  bool write(const uint8_t* bytes, size_t length) override {
    data.insert(data.end(), bytes, bytes + length);
    return writeOk;
  }
  bool finish() override { ++finished; return imageOk; }
  void abort() override { ++aborted; }
  bool activate() override { ++activated; return true; }
  uint32_t random() override { return 4200042; }
  std::vector<uint8_t> data;
  bool writeOk = true;
  bool imageOk = true;
  int begun = 0, finished = 0, aborted = 0, activated = 0;
};

struct FakeBoard : BoardPage::Board {
  void setUpLocally(const LocalSetup::Request& request, LocalSetup::Reply& reply) override {
    name = request.habitName;
    reply.error = error;
    reply.message = error ? "No \"room\"." : "";
    reply.keepsTime = true;
    std::strcpy(reply.today, "2027-01-02");
  }
  void readPageInfo(BoardPage::Info& out) override { out = info; }
  const char* updateRefusal() override { return refusal; }
  uint32_t pageNowMs() override { return now; }
  BoardPage::Info info;
  const char* error = nullptr;
  const char* refusal = nullptr;
  uint32_t now = 1000;
  std::string name;
};

std::vector<uint8_t> image(const char* profile = "addone-v1", const char* version = "2.0.1") {
  std::vector<uint8_t> bytes(70000, 0x41);  // 'A', the mark's first letter
  bytes[0] = 0xE9;
  bytes[12] = bytes[13] = 0;
  // What the checker itself leaves in every image, then the real mark.
  const std::string text = std::string(LocalUpdate::kMarkPrefix) + '\0' + LocalUpdate::kMarkPrefix + profile + "|" + version + "|";
  std::copy(text.begin(), text.end(), bytes.begin() + 50000);
  return bytes;
}

const char* verdict(const std::vector<uint8_t>& bytes, size_t step = 1000) {
  LocalUpdate::ImageCheck check;
  check.begin();
  for (size_t at = 0; at < bytes.size(); at += step) check.feed(&bytes[at], std::min(step, bytes.size() - at));
  return check.verdict("addone-v1", "2.0.0");
}

bool is(const char* got, const char* want) { return got && want ? std::strcmp(got, want) == 0 : got == want; }

void testImages() {
  for (size_t step : {1, 7, 1460, 4096, 70000}) CHECK(verdict(image(), step) == nullptr);
  CHECK(verdict(image("addone-v1", "2.0.0")) == nullptr);  // the same version again
  CHECK(is(verdict(image("addone-v1", "1.9.9")), "older_version"));
  CHECK(is(verdict(image("addone-v1", "2.0.0-beta.25")), "older_version"));
  CHECK(is(verdict(image("addone-v1", "latest")), "not_firmware"));
  CHECK(is(verdict(image("other-board")), "wrong_board"));
  std::vector<uint8_t> bytes = image();
  bytes[0] = 0x7F;
  CHECK(is(verdict(bytes), "not_firmware"));
  bytes = image();
  bytes[12] = 9;  // an ESP32-S3 image
  CHECK(is(verdict(bytes), "not_firmware"));
  bytes = image();
  bytes.resize(50010);
  CHECK(is(verdict(bytes), "not_firmware"));
  bytes.assign(70000, '|');
  bytes[0] = 0xE9;
  bytes[12] = bytes[13] = 0;
  CHECK(is(verdict(bytes), "not_firmware"));
}

const char* send(LocalUpdate::Upload& upload, const std::vector<uint8_t>& bytes, uint32_t now) {
  if (const char* error = upload.start(bytes.size())) return error;
  if (const char* error = upload.receive(bytes.data(), bytes.size())) return error;
  return upload.finish(now);
}

void testUpload() {
  using State = LocalUpdate::Upload::State;
  FakeFlash flash;
  LocalUpdate::Upload upload(flash, "addone-v1", "2.0.0");
  CHECK(!upload.press(0));

  // Nothing is installed without a press that began after the code was up.
  CHECK(send(upload, image(), 5000) == nullptr);
  CHECK(upload.state() == State::Waiting);
  CHECK(upload.code() == 42);
  CHECK(is(upload.start(70000), "busy"));  // a second sender cannot replace the file
  CHECK(!upload.press(4000));
  CHECK(!upload.press(5500));
  CHECK(flash.activated == 0);
  CHECK(upload.press(6000));
  CHECK(flash.activated == 1 && flash.aborted == 0);
  CHECK(upload.state() == State::Idle);
  CHECK(!upload.press(7000));

  // The code runs out.
  CHECK(send(upload, image(), 5000) == nullptr);
  upload.tick(5000 + LocalUpdate::kCodeShownForMs - 1);
  CHECK(upload.state() == State::Waiting);
  upload.tick(5000 + LocalUpdate::kCodeShownForMs);
  CHECK(upload.state() == State::Idle);
  CHECK(!upload.press(5000 + LocalUpdate::kCodeShownForMs));
  CHECK(flash.activated == 1);

  // Every failure frees the slot for another try.
  CHECK(is(upload.start(200001), "too_large"));
  CHECK(is(upload.start(100), "not_firmware"));
  CHECK(is(send(upload, image("other-board"), 1), "wrong_board"));
  CHECK(flash.aborted == 1);
  flash.imageOk = false;
  CHECK(is(send(upload, image(), 1), "damaged"));
  CHECK(flash.aborted == 1);  // finish() already ended it
  flash.imageOk = true;
  flash.writeOk = false;
  CHECK(is(send(upload, std::vector<uint8_t>(70000, 0x41), 1), "not_firmware"));  // refused before the flash sees it
  CHECK(is(send(upload, image(), 1), "write_failed"));
  CHECK(flash.aborted == 3);
  flash.writeOk = true;
  CHECK(upload.start(70000) == nullptr);
  CHECK(is(upload.finish(1), "incomplete"));
  CHECK(upload.start(70000) == nullptr);
  const std::vector<uint8_t> more(70001);
  CHECK(is(upload.receive(more.data(), more.size()), "not_firmware"));
  CHECK(upload.start(70000) == nullptr);
  upload.drop();
  CHECK(upload.state() == State::Idle && flash.aborted == 6);
}

void testEndpoint() {
  FakeFlash flash;
  FakeBoard board;
  LocalUpdate::Upload upload(flash, "addone-v1", "2.0.0");
  BoardPage::Endpoint page(board, upload);
  PairingHttp::Response out;

  board.info.firmwareVersion = "2.0.0";
  page.info(out);
  CHECK(out.status == 200);
  CHECK(std::string(out.body) == "{\"firmware_version\":\"2.0.0\",\"has_account\":false,\"standalone\":false}");
  board.info.standalone = true;
  board.info.local.habitName = "Say \"hi\"";
  board.info.local.timezone = "Europe/Paris";
  board.info.local.dayReset = "03:30:00";
  board.info.local.weeklyGoal = true;
  board.info.local.weeklyTarget = 4;
  page.info(out);
  CHECK(std::string(out.body) ==
        "{\"firmware_version\":\"2.0.0\",\"has_account\":false,\"standalone\":true,\"habit_name\":\"Say \\\"hi\\\"\","
        "\"timezone\":\"Europe/Paris\",\"day_reset\":\"03:30\",\"weekly_target\":4}");
  CHECK(out.length == std::strlen(out.body));
  board.info.homeName = "addone-1a2b.local";
  board.info.homeNetwork = "Home \"5\"";
  board.info.homeAddress = "192.168.1.20";
  page.info(out);
  CHECK(std::string(out.body).find(",\"home\":{\"name\":\"addone-1a2b.local\",\"network\":\"Home \\\"5\\\"\",\"address\":\"192.168.1.20\"}}") !=
        std::string::npos);
  const std::string network(32, '"');
  board.info.homeNetwork = network.c_str();
  // The longest answer: 63 quotes, each escaped, and the longest zone.
  const std::string quotes(63, '"');
  const std::string zone(63, 'z');
  board.info.local.habitName = quotes.c_str();
  board.info.local.timezone = zone.c_str();
  page.info(out);
  CHECK(out.status == 200);

  const std::string body =
      "{\"schema_version\":1,\"utc\":1798848000,\"habit_name\":\"Read\",\"timezone\":\"UTC\",\"day_reset\":\"00:00\",\"recipe\":\"simple\"}";
  page.setUp(body.data(), body.size(), out);
  CHECK(out.status == 200 && board.name == "Read");
  CHECK(std::string(out.body) == "{\"keeps_time\":true,\"today\":\"2027-01-02\"}");
  board.error = "storage_failed";
  page.setUp(body.data(), body.size(), out);
  CHECK(out.status == 409);
  CHECK(std::string(out.body) == "{\"error\":\"storage_failed\",\"message\":\"No \\\"room\\\".\"}");
  page.setUp("{}", 2, out);
  CHECK(out.status == 400);

  const std::vector<uint8_t> file = image();
  for (const char* refusal : {"has_account", "not_set_up", "busy"}) {
    board.refusal = refusal;
    CHECK(!page.updateStart(file.size(), out));
    CHECK(out.status == 409 && flash.begun == 0);
  }
  board.refusal = nullptr;
  CHECK(page.updateStart(file.size(), out));
  CHECK(page.updateReceive(file.data(), file.size(), out));
  page.updateFinish(out);
  CHECK(out.status == 200);
  CHECK(std::string(out.body) == "{\"code\":\"00042\",\"version\":\"2.0.1\"}");
  CHECK(!page.updateStart(file.size(), out));
  CHECK(out.status == 409);
  page.updateDropped();
  CHECK(page.updateStart(file.size(), out));
  page.updateFinish(out);
  CHECK(out.status == 400 && std::string(out.body).find("incomplete") != std::string::npos);
}

PairingHttp::HeadScreen screen(const std::string& head) { return PairingHttp::screenRequestHead(head.data(), head.size(), false); }

void testRequests() {
  using PairingHttp::HeadVerdict;
  const std::string host = "Host: 192.168.4.1\r\n";
  const std::string json = "Content-Type: application/json\r\n";
  const std::string bin = "Content-Type: application/octet-stream\r\n";
  CHECK(screen("GET /api/v1/local/info HTTP/1.1\r\n" + host + "\r\n").verdict == HeadVerdict::Pass);
  CHECK(screen("GET /api/v1/local/info HTTP/1.1\r\n\r\n").status == 403);
  CHECK(screen("GET /api/v1/local/info HTTP/1.1\r\nHost: evil.example\r\n\r\n").status == 403);

  const std::string setup = "POST /api/v1/local/setup HTTP/1.1\r\n";
  CHECK(screen(setup + host + json + "Content-Length: 1024\r\n\r\n").verdict == HeadVerdict::Pass);
  CHECK(screen(setup + host + json + "Content-Length: 1025\r\n\r\n").status == 413);
  CHECK(screen(setup + json + "Content-Length: 10\r\n\r\n").status == 403);
  CHECK(screen(setup + host + "Content-Length: 10\r\n\r\n").status == 415);
  CHECK(screen(setup + host + "Content-Type: text/plain\r\nContent-Length: 10\r\n\r\n").status == 415);
  CHECK(screen("OPTIONS /api/v1/local/setup HTTP/1.1\r\n" + host + "\r\n").status == 405);

  const std::string update = "POST /api/v1/local/update HTTP/1.1\r\n";
  CHECK(screen(update + host + bin + "Content-Length: 2031616\r\n\r\n").verdict == HeadVerdict::Pass);
  CHECK(screen(update + host + bin + "Content-Length: 9999999\r\n\r\n").status == 413);
  CHECK(screen(update + host + json + "Content-Length: 70000\r\n\r\n").status == 415);
  CHECK(screen(update + bin + "Content-Length: 70000\r\n\r\n").status == 403);

  // A file streams: the bytes that came with the head are handed over, the
  // rest is the caller's, and the 2 s deadline of small requests does not apply.
  PairingHttp::Exchange exchange;
  exchange.begin(0);
  const std::string first = update + host + bin + "Content-Length: 70000\r\n\r\n\xE9" "abc";
  std::memcpy(exchange.space(), first.data(), first.size());
  exchange.received(first.size(), 1);
  CHECK(exchange.phase() == PairingHttp::Exchange::Phase::Stream);
  CHECK(exchange.streamLength() == 70000);
  CHECK(std::string(exchange.body(), exchange.bodyLength()) == "\xE9" "abc");
  CHECK(exchange.spaceLength() == 0);
  exchange.tick(60000);
  CHECK(exchange.phase() == PairingHttp::Exchange::Phase::Stream);
  exchange.end();
  CHECK(exchange.clear());

  exchange.begin(0);
  const std::string headOnly = update + host + bin + "Expect: 100-continue\r\nContent-Length: 70000\r\n\r\n";
  std::memcpy(exchange.space(), headOnly.data(), headOnly.size());
  exchange.received(headOnly.size(), 1);
  CHECK(exchange.phase() == PairingHttp::Exchange::Phase::Stream && exchange.bodyLength() == 0);
  CHECK(exchange.takeContinue());
}

// A phone's name lookups on the board's Wi-Fi (src/hotspot_dns.h).
void testNames() {
  const uint8_t board[4] = {192, 168, 4, 1};
  auto question = [](const std::string& name, char type) {
    std::string bytes("\x12\x34\x01\x00\x00\x01\x00\x00\x00\x00\x00\x00", 12);
    size_t start = 0;
    while (start < name.size()) {
      const size_t dot = std::min(name.find('.', start), name.size());
      bytes += static_cast<char>(dot - start);
      bytes += name.substr(start, dot - start);
      start = dot + 1;
    }
    return bytes + std::string("\0\0", 2) + type + std::string("\0\1", 2);
  };
  auto ask = [&](const std::string& query) {
    // Exact-size heap copies: a read or write past them fails under a sanitizer.
    std::vector<uint8_t> in(query.begin(), query.end());
    std::vector<uint8_t> out(HotspotDns::kMaxAnswerBytes);
    out.resize(HotspotDns::answer(in.data(), in.size(), board, out.data()));
    return std::string(out.begin(), out.end());
  };

  const std::string apple = question("captive.apple.com", 1);
  std::string expected = apple + std::string("\xC0\x0C\0\1\0\1\0\0\0\5\0\4\xC0\xA8\4\1", 16);
  expected[2] = '\x85';
  expected[3] = '\x80';
  expected[7] = 1;
  CHECK(ask(apple) == expected);
  // What some phones add (EDNS) is left out of the answer.
  std::string edns = apple + std::string("\0\0\x29\x10\0\0\0\0\0\0\0", 11);
  edns[11] = 1;
  CHECK(ask(edns) == expected);
  // IPv6 and HTTPS records: answered, with none.
  for (const char type : {char(28), char(65)}) {
    const std::string query = question("connectivitycheck.gstatic.com", type), none = ask(query);
    CHECK(none.size() == query.size() && none[7] == 0 && (none[3] & 0x0F) == 0);
  }
  // The longest name still fits; a longer one gets nothing.
  const std::string label(63, 'a');
  CHECK(ask(question(label + "." + label + "." + label + "." + std::string(61, 'a'), 1)).size() == HotspotDns::kMaxAnswerBytes);
  CHECK(ask(question(label + "." + label + "." + label + "." + label, 1)).empty());
  // Not a question, two questions, a compressed name, cut short at every byte.
  std::string bad = apple;
  bad[2] = '\x81';
  CHECK(ask(bad).empty());
  bad = apple;
  bad[5] = 2;
  CHECK(ask(bad).empty());
  bad = apple;
  bad[12] = '\xC0';
  CHECK(ask(bad).empty());
  for (size_t length = 0; length < apple.size(); ++length) CHECK(ask(apple.substr(0, length)).empty());
  CHECK(ask(std::string(600, '\0')).empty());
}

}  // namespace

int main() {
  testImages();
  testUpload();
  testEndpoint();
  testRequests();
  testNames();
  std::printf("board page host tests: %d checks, %d failures\n", gChecks, gFailures);
  return gFailures == 0 ? 0 : 1;
}
