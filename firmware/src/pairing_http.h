#pragma once

// The hotspot's pairing endpoints and POST /session, between HTTP and the
// pairing core (Docs/plans/r5-browser-setup-design.md 3.2-3.3). Pure C++
// (host-tested, firmware/test/host/pairing_http_host_tests.cpp): no Arduino
// includes. ApServer hands it the request body or query parameters and sends
// back the Response; the board's facts and the one provisioning path come in
// through the Board port (FirmwareApp::ProvisioningGlue on the board).
//
// Wire format (all binary fields base64url without padding):
//   POST /api/v1/provisioning/pair          {commit}
//     200 {pair_id, board_pub, nb}
//   POST /api/v1/provisioning/pair/reveal   {pair_id, app_pub, na}
//     200 {pair_id, status:"pending"}
//   GET  /api/v1/provisioning/pair/status?pair_id=..&nonce=..
//     200 {pair_id, status[, mac]}   mac only for pending/confirmed after the reveal
//   POST /api/v1/provisioning/session       {schema_version:2, pair_id, nonce, ct}
//     opened: the v1 JSON goes through ProvisioningCodec into the same
//     provisioning path as a plaintext body, with Source::PairedHotspot; the
//     answer is the v1 session body {schema_version:1, accepted, next_step,
//     reboot_required, message}.
//   POST /api/v1/provisioning/session       {schema_version:1, ...} (plaintext)
//     only on a board that is set up; otherwise 403
//     {..., error:"pairing_required", message}: the body was read into the
//     fixed buffer (to find its schema_version), is never parsed as a Wi-Fi
//     request, and is wiped.
//   Pairing errors: {error} with PairingCore::errorHttpStatus.
//
// One task: every method here, and every call into the core, runs on the
// Arduino loop task (ApServer::loop() serves the hotspot from the loop; the
// button is consumed there; grants and LEDs too). No mutex.
//
// Never logs request bodies, keys, nonces, the code, pair ids or the payload:
// the Log port only ever gets the fixed texts in this file.

#include <stddef.h>
#include <stdint.h>

#include "pairing_core.h"
#include "provisioning_codec.h"
#include "provisioning_core.h"

namespace PairingHttp {

// Every path the hotspot serves (ApServer registers exactly these; the info
// and session paths equal ProvisioningContract's).
constexpr const char* kRootPath = "/";
constexpr const char* kInfoPath = "/api/v1/provisioning/info";
constexpr const char* kNetworksPath = "/api/v1/provisioning/networks";
constexpr const char* kSessionPath = "/api/v1/provisioning/session";
constexpr const char* kPairPath = "/api/v1/provisioning/pair";
constexpr const char* kRevealPath = "/api/v1/provisioning/pair/reveal";
constexpr const char* kStatusPath = "/api/v1/provisioning/pair/status";
// The board's own page (board_page.h).
constexpr const char* kLocalInfoPath = "/api/v1/local/info";
constexpr const char* kLocalSetupPath = "/api/v1/local/setup";
constexpr const char* kLocalUpdatePath = "/api/v1/local/update";
constexpr const char* kLocalScriptPath = "/wifi.js";
constexpr const char* kLocalLeavePath = "/api/v1/local/forget-wifi";
// The board's web app on the home network (home_page.h).
constexpr const char* kHomeInfoPath = "/api/v1/home/info";
constexpr const char* kHomeConnectPath = "/api/v1/home/connect";
constexpr const char* kHomeCodePath = "/api/v1/home/code";
constexpr const char* kHomeBoardPath = "/api/v1/home/board";
constexpr const char* kHomeDayPath = "/api/v1/home/day";
constexpr const char* kHomeLookPath = "/api/v1/home/look";
constexpr const char* kHomeSetupPath = "/api/v1/home/setup";
constexpr const char* kHomeForgetPath = "/api/v1/home/forget-others";
// The hotspot's address. The /local routes answer to no other Host.
constexpr const char* kHotspotHost = "192.168.4.1";

constexpr size_t kMaxPairBodyBytes = 256;
constexpr size_t kMaxRevealBodyBytes = 512;
// A v2 body: 1040 bytes of ct||tag are 1387 base64url characters.
constexpr size_t kMaxSessionV2BodyBytes = 1600;
constexpr size_t kMaxLocalSetupBodyBytes = 1024;
// A firmware file: read in pieces, never into the body buffer. The update slot
// decides the real limit.
constexpr size_t kMaxUpdateBytes = 4UL * 1024UL * 1024UL;
// Longer bodies are not even scanned for their schema_version.
constexpr size_t kMaxScannedBodyBytes = 4096;
constexpr size_t kMaxCiphertextBytes = PairingCore::kMaxPlaintextBytes + PairingCore::kTagBytes;
constexpr size_t kResponseBytes = 1024;

// Design 3.3, shown by the v1.0.2 app under "Couldn't connect".
constexpr const char* kPairingRequiredMessage =
    "This board needs the latest AddOne app, or set it up from the web page over USB.";

struct Response {
  int status = 500;
  char body[kResponseBytes];
  size_t length = 0;
};

enum class SubmitResult : uint8_t { Accepted = 0, Busy, PairingRequired, StorageFailed, NotAvailable };

class Board {
public:
  virtual ~Board() {}
  // Design 3.3: ready for tracking AND an operating token.
  virtual bool boardSetUp() = 0;
  // The exact hardware_uid /info reports; 0 when the board has none.
  virtual size_t hardwareUid(char* out, size_t capacity) = 0;
  // Not during an update's boot check, a factory reset, a wipe or bench QA.
  virtual bool provisioningAvailable() = 0;
  // The one provisioning path. The request is wiped by the caller afterwards.
  virtual SubmitResult submit(const ProvisioningCodec::ProvisionRequest& request,
                              ProvisioningCore::Source source) = 0;
};

class Log {
public:
  virtual ~Log() {}
  // Static text only; never a value from a request.
  virtual void line(const char* text) = 0;
};

class Endpoint {
public:
  Endpoint(PairingCore::Core& core, Board& board, Log& log);
  ~Endpoint();

  void pair(const char* body, size_t length, Response& out);
  void reveal(const char* body, size_t length, Response& out);
  // Query parameters as the server decoded them; nullptr when absent.
  void status(const char* pairId, size_t pairIdLength, const char* nonce, size_t nonceLength, Response& out);
  void session(const char* body, size_t length, Response& out);

  // The /info members this module owns, with a leading comma:
  //   ,"pairing_scheme":"p256-commit-sas-v1","pair_ready":true
  // Returns the length written, 0 when `capacity` is too small.
  size_t writeInfoFields(char* out, size_t capacity);

  // The pairing display is anything but Idle or Ready (no Wi-Fi scan now).
  bool pairingBusy();

  // Test hook: every buffer that held a request secret is zero.
  bool scratchClear() const;

private:
  void syncUid_();
  void sessionV1_(const char* body, size_t length, Response& out);
  void sessionV2_(const char* body, size_t length, Response& out);
  void submit_(ProvisioningCore::Source source, Response& out);
  void wipeScratch_();

  PairingCore::Core& core_;
  Board& board_;
  Log& log_;
  // Kept off the loop task's stack.
  uint8_t ct_[kMaxCiphertextBytes];
  uint8_t plain_[PairingCore::kMaxPlaintextBytes];
  ProvisioningCodec::ProvisionRequest request_;
};

// --- Pure helpers ------------------------------------------------------------------

// `schema_version` of a /session body, read without touching any other member.
enum class Schema : uint8_t { Other = 0, V1, V2 };
Schema sessionSchema(const char* body, size_t length);

// How a button release counts (debounced down and up times, same clock):
// Short (at most PairingCore::kMaxShortPressMs) may confirm a code; Medium
// (1.5 s to the hold) is nothing; Long (the hold, `longHoldMs`) is the
// tracking-mode hold. up < down wraps to a huge value and is Long.
enum class Release : uint8_t { Short = 0, Medium, Long };
Release classifyRelease(uint32_t downMs, uint32_t upMs, uint32_t longHoldMs);

// The code as 5 digits, zero-padded (00042). False for a value >= 100000.
bool codeDigits(uint32_t code, uint8_t digits[PairingCore::kCodeDigits]);

// The ESP-IDF 4.4 esp_reset_reason_t value (esp_system.h) as the core's
// ResetReason; unknown values map to Unknown (no grant).
PairingCore::ResetReason resetReasonFromEsp(int espResetReason);

// --- The hotspot's HTTP, request by request (review 6 S1, review 7) -------------
//
// The setup hotspot does not use Arduino's WebServer (2.0.17 reads heads byte
// by byte with no total limit, mallocs bodies to Content-Length and can loop
// for ever on a multipart body). ApServer accepts one connection at a time
// and only moves bytes: it CONSUMES what has arrived into an Exchange on each
// loop pass (never blocking), and the Exchange (pure, host-tested) collects
// the head into a fixed buffer, screens it, collects the body into a fixed
// buffer, and says when to answer, refuse or send "100 Continue". Every
// parse and every response head is formatted here.

constexpr size_t kMaxRequestHeadBytes = 1024;  // request line + headers + blank line
// One deadline from pickup (accept) for the whole request, head AND body.
// With the close drain (500 ms) a slow client holds the one slot about 2.5 s.
constexpr uint32_t kRequestDeadlineMs = 2000;
constexpr uint32_t kHeadDeadlineMs = kRequestDeadlineMs;
constexpr uint32_t kBodyDeadlineMs = kRequestDeadlineMs;  // BodyBuffer, counted from its start()
// The session route takes v1 (the codec caps it at 1024) and v2 (1600).
constexpr size_t kMaxSessionBodyBytes = kMaxSessionV2BodyBytes;
constexpr size_t kMaxBodyBytes = kMaxSessionBodyBytes;

enum class Route : uint8_t {
  None = 0, Root, Info, Networks, Status, Pair, Reveal, Session, LocalInfo, LocalSetup, LocalUpdate,
  LocalScript, LocalLeave,
  HomeInfo, HomeConnect, HomeCode, HomeBoard, HomeDay, HomeLook, HomeSetup, HomeForget
};
bool isHomeRoute(Route route);
// The body cap of a POST route; 0 for the GET routes.
size_t routeBodyCap(Route route);
bool routeIsPost(Route route);

enum class HeadVerdict : uint8_t { Wait = 0, Pass, Reject };
struct HeadScreen {
  HeadVerdict verdict = HeadVerdict::Wait;
  Route route = Route::None;
  int status = 0;              // for Reject
  const char* error = nullptr; // for Reject: request_too_large, request_timeout, ...
  long contentLength = 0;      // for Pass: 0 when absent
  size_t headBytes = 0;        // for Pass: the head's length, CRLF CRLF included
  size_t queryOffset = 0;      // for Pass: the query after '?', within the head
  size_t queryLength = 0;      //   (0: none)
  bool expectContinue = false; // for Pass: "Expect: 100-continue"
  size_t keyOffset = 0;        // for Pass: the X-AddOne-Key value, within the head
  size_t keyLength = 0;        //   (0: none)
};
// A connection that came in on the home network, not on the hotspot: the two
// names it may use for the board. It gets `/` and the Home routes only, and the
// hotspot never gets a Home route.
struct HomeHosts {
  const char* name = "";     // addone-1a2b.local
  const char* address = "";  // 192.168.1.23
};
// `bytes[0..length)`: what has arrived of the request so far (may run into the
// body). `timedOut`: kRequestDeadlineMs has passed since pickup.
// Pass only for: a known path with its own method (GET / POST), HTTP/1.x, a
// head of at most kMaxRequestHeadBytes ending in CRLF CRLF, well-formed header
// lines, at most one Content-Length of digits within the route's cap, no
// Transfer-Encoding, and for POST: no query string, no multipart body; for
// GET: no body. The /local routes also need Host: 192.168.4.1 (a site that
// points its own name at the board gets 403) and, for POST, their own content
// type (a page from another site cannot send that without a preflight, and
// OPTIONS is refused).
HeadScreen screenRequestHead(const char* bytes, size_t length, bool timedOut, const HomeHosts* home = nullptr);

// One POST body, read by the server's raw handler. One fixed buffer: there is
// one request at a time on the one task.
class BodyBuffer {
public:
  enum class State : uint8_t { Idle = 0, Reading, Complete, TooLarge, Incomplete };
  BodyBuffer() { wipe(); }
  ~BodyBuffer() { wipe(); }
  // `declaredLength`: the Content-Length (<= 0: no body). Over `cap` (or over
  // kMaxBodyBytes) is TooLarge before a byte is read.
  void start(long declaredLength, size_t cap, uint32_t nowMs);
  // Bytes still expected; 0 unless Reading.
  size_t wanted() const;
  // Where the next bytes go, `wanted()` long; then commit() what was read.
  char* tail() { return data_ + length_; }
  void commit(size_t length);
  // The deadline passed, or the client went away: Reading becomes Incomplete.
  void abandon();
  bool deadlinePassed(uint32_t nowMs) const;
  State state() const { return state_; }
  const char* data() const { return data_; }
  size_t length() const { return length_; }
  void wipe();
  bool clear() const;  // test hook: every byte is zero

private:
  char data_[kMaxBodyBytes + 1];
  size_t length_ = 0;
  size_t expected_ = 0;
  uint32_t startedMs_ = 0;
  State state_ = State::Idle;
};

// One request/answer on one connection (ApServer feeds it the bytes).
class Exchange {
public:
  // Stream: a firmware file. body() holds the bytes that came with the head;
  // the caller reads the rest of streamLength() itself, with its own deadline.
  enum class Phase : uint8_t { Idle = 0, Head, Body, Stream, Ready, Refused };
  Exchange() { end(); }
  ~Exchange() { end(); }
  // A connection was picked up (accepted): the head's 2 s start now.
  // `home`: see HomeHosts; it must outlive the exchange.
  void begin(uint32_t nowMs, const HomeHosts* home = nullptr);
  // Where the next received bytes go and how many fit now (the rest of the
  // head buffer while reading the head, the rest of the declared body while
  // reading it; 0 otherwise). Never more than a fixed buffer.
  char* space();
  size_t spaceLength() const;
  // `length` bytes were written at space().
  void received(size_t length, uint32_t nowMs);
  // One deadline, 2 s from pickup, for head and body together.
  void tick(uint32_t nowMs);
  // True once, when the head asked for "Expect: 100-continue" and the body
  // has not started to arrive: send kContinueResponse.
  bool takeContinue();
  Phase phase() const { return phase_; }
  // Nothing has arrived for `forMs`: a browser's spare connection.
  bool silentFor(uint32_t forMs, uint32_t nowMs) const {
    return phase_ == Phase::Head && headLength_ == 0 && nowMs - pickedUpMs_ >= forMs;
  }
  Route route() const { return screen_.route; }
  const char* query() const { return head_ + screen_.queryOffset; }
  size_t queryLength() const { return phase_ == Phase::Ready ? screen_.queryLength : 0; }
  const char* key() const { return screen_.keyLength ? head_ + screen_.keyOffset : nullptr; }
  size_t keyLength() const { return screen_.keyLength; }
  const char* body() const { return body_.data(); }
  size_t bodyLength() const { return body_.length(); }
  size_t streamLength() const { return static_cast<size_t>(screen_.contentLength); }
  // For Refused: the answer.
  void refusal(Response& out) const;
  // Bytes after the declared body are dropped (one request per connection),
  // whether they came with the head or later.
  // Back to Idle; the head and body buffers are wiped. On every exit path.
  void end();
  bool clear() const;  // test hook: both buffers are all zero
  bool headHoldsNoBody() const;  // test hook: past the head, the head buffer is zero

private:
  void refuse_(int status, const char* error);
  void headArrived_(uint32_t nowMs);

  char head_[kMaxRequestHeadBytes];
  size_t headLength_ = 0;
  uint32_t pickedUpMs_ = 0;
  const HomeHosts* home_ = nullptr;
  HeadScreen screen_;
  BodyBuffer body_;
  Phase phase_ = Phase::Idle;
  bool continueDue_ = false;
  int refuseStatus_ = 0;
  const char* refuseError_ = nullptr;
};

constexpr const char* kContinueResponse = "HTTP/1.1 100 Continue\r\n\r\n";
// "HTTP/1.1 <status> <text>\r\nContent-Type: ..\r\nContent-Length: N\r\n
// Connection: close\r\n\r\n". Returns the length, 0 if it does not fit.
size_t formatResponseHead(char* out, size_t capacity, int status, const char* contentType, size_t contentLength,
                          bool gzip = false);
const char* statusText(int status);

// GET /pair/status's query: `pair_id` and `nonce`, raw base64url (no '%' or
// '+': the app's encodeURIComponent leaves base64url as it is). At most
// kMaxStatusQueryBytes and kMaxStatusQueryParts parts; a repeated key, a part
// without '=' or an escape is refused (false). Unknown keys are ignored. A
// missing key comes back as nullptr (the endpoint answers pair_bad_request).
constexpr size_t kMaxStatusQueryBytes = 128;
constexpr size_t kMaxStatusQueryParts = 4;
bool parseStatusQuery(const char* query,
                      size_t length,
                      const char*& pairId,
                      size_t& pairIdLength,
                      const char*& nonce,
                      size_t& nonceLength);

// GET /networks (review 7): a scan blocks the loop for seconds, so results
// are kept for kNetworksCacheMs, and no scan starts while a code is on the
// LEDs or a pairing is confirmed (the cache, or 503 not_available).
constexpr uint32_t kNetworksCacheMs = 10000;
enum class NetworksAnswer : uint8_t { Scan = 0, Cache, Unavailable };
// `pairingBusy`: the pairing display is anything but Idle or Ready (waiting
// for the reveal, interrupted, a code, confirmed): no scan then. The board
// also passes true while the radio already scans (a USB setup_scan).
NetworksAnswer networksAnswer(bool hasCache, uint32_t cacheAgeMs, bool pairingBusy);

// The /networks answer, kept small so it fits the socket's send buffer in one
// write (review 8): the strongest kMaxListedNetworks distinct, non-empty SSIDs,
// strongest first, and never more than kMaxNetworksJsonBytes in all.
constexpr size_t kMaxListedNetworks = 20;
constexpr size_t kMaxNetworksJsonBytes = 3072;
constexpr size_t kMaxSsidBytes = 32;
struct ScannedNetwork {
  char ssid[kMaxSsidBytes + 1];
  size_t ssidLength;
  int rssi;
  bool secure;
  const char* authMode;  // static text
};
// Sorts `networks` in place (strongest first). Writes
// {"schema_version":1,"networks":[{"ssid","rssi","secure","auth_mode"},..]}
// NUL-terminated; returns its length (0 if `capacity` is too small even for
// an empty list). `listed`: how many entries went in.
size_t writeNetworksJson(ScannedNetwork* networks, size_t count, char* out, size_t capacity, size_t* listed);

// Appends `text` as a JSON string body (no quotes): '"' and '\\' escaped, every
// control byte below 0x20 as \u00XX (\n, \r, \t as themselves). False, and
// `at` unchanged, if it does not fit with a NUL after it.
bool appendJsonEscaped(char* out, size_t capacity, size_t& at, const char* text, size_t length);

// The largest answer body ApServer sends (/networks is the largest).
constexpr size_t kMaxAnswerBodyBytes = kMaxNetworksJsonBytes;
constexpr size_t kMaxAnswerHeadBytes = 160;

// The answer for a request refused by the screen or the body reader. The
// session route keeps the v1 session body (with `error`); the others {error}.
void refuseRequest(Route route, int status, const char* error, Response& out);
// For a body that is not Complete (TooLarge 413, Incomplete 408).
void refuseBody(Route route, BodyBuffer::State state, Response& out);

} // namespace PairingHttp
