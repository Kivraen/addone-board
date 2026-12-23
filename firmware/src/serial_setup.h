#pragma once

// USB setup commands on the serial channel (`addone-setup-serial-v1`,
// Docs/plans/r5-browser-setup-design.md, 2.3; stages S2-S3). Pure C++
// (host-tested): bytes in, single answer lines out, through small ports.
//
// One serial channel carries two protocols. Every received byte goes through
// this dispatcher, which decides per line:
//   - setup lines (cmd "setup_*", or a damaged line that carries the setup
//     check) are answered here with one `setup_response` line;
//   - everything else is handed back unchanged to the bench/QA channel, with
//     exactly the old reader's rules: '\r' dropped anywhere, at most 512
//     characters kept, empty lines skipped.
//
// Rules this module enforces:
//   - a setup line is applied only after its `tx` length + CRC verifies
//     (ProvisioningCodec::parseEnvelope / rejectionCode); otherwise it is
//     answered with an explicit error and nothing is applied;
//   - every answer carries `rx`: the length and CRC-32 of the line received;
//   - every answer is built in one buffer and handed to Output::writeLine
//     once, starting and ending with '\n', so it is a line of its own even if
//     another task's log line was cut between its text and its line end;
//   - nothing from a received line is ever echoed except a request id;
//     answers never hold a Wi-Fi password, claim token, root or proof key.
//
// setup_info and setup_scan are served (setup_scan since S5; its rules are in
// scanRefusal() and Dispatcher::tick()). setup_provision and setup_cancel go
// to the Provisioner (ProvisioningService, S3) and setup_local to the
// LocalSetup::Port; without one they answer `not_available`.

#include <stddef.h>
#include <stdint.h>

#include "local_setup.h"
#include "provisioning_codec.h"

namespace SerialSetup {

constexpr int kProtocolVersion = 1;
constexpr size_t kQaLineMaxChars = 512;      // the bench channel's limit, unchanged
constexpr size_t kAnswerBytes = 3072;        // one answer line, both newlines included
constexpr size_t kMaxScanNetworks = 20;      // strongest unique networks reported
// A scan on the bench takes about 7 s with the hotspot up. The board's
// Scanner reads the radio's own done/scanning flags, so the core's ~6 s
// async give-up (WiFi.scanComplete) does not cut it short; this is the
// backstop, kept under the page's 15 s wait so the board answers first.
constexpr uint32_t kScanTimeoutMs = 12000;
constexpr uint32_t kScanCooldownMs = 10000;   // a scan request inside this resends the last result

// What `setup_info` reports (design 2.3). Only public facts about the board:
// there is deliberately no field for a secret. Strings must stay valid until
// the call that reads them returns; "" for lastFailureReason means none.
struct BoardInfo {
  const char* hardwareUid = "";        // "" until an AK_ board has its identity
  const char* identityState = "";
  const char* identityScheme = "";
  const char* identityEnv = "";
  bool registered = false;
  const char* firmwareVersion = "";
  const char* identityMinFirmwareVersion = "";
  const char* hardwareProfile = "";
  const char* state = "";
  const char* provisioningState = "";
  bool pendingClaim = false;
  bool readyForTracking = false;
  bool hasOperatingToken = false;
  bool wifiConnected = false;
  const char* lastFailureReason = "";
  bool timeSet = false;      // the board knows the time now
  bool rtcPresent = false;   // it keeps the time while it has no power
  bool standalone = false;   // set up without an account; `local` holds its settings
  LocalSetup::Current local;
};

class Board {
public:
  virtual ~Board() {}
  // Before each applied setup_info: the radio on in station mode if it is off,
  // then the identity loaded or created (design 2.3).
  virtual void prepareForInfo() = 0;
  virtual void readInfo(BoardInfo& out) = 0;
};

struct ScanEntry {
  char ssid[ProvisioningCodec::kSsidMaxBytes + 1];
  int rssi;
  bool secure;
  const char* authMode;  // static text, as GET /networks reports it
};

// What decides whether a USB scan may run now. Read from the board before a
// scan starts and again when it ends.
struct ScanConditions {
  bool boardBusy = false;      // an update's boot check, a factory reset or wipe, bench QA
  bool provisioning = false;   // a setup attempt is pending (USB or hotspot)
  bool wifiJoining = false;    // the station is joining a network (a setup attempt or its revert)
  bool pairing = false;        // a pairing code is on the LEDs, or a pairing is under way
  bool radioScanning = false;  // the radio is scanning already (the hotspot's scan, or one given up on)
};

// The error code a setup_scan gets, or nullptr when it may run. In this
// order: "busy", "provisioning_busy", "wifi_joining", "pairing_active",
// "scan_busy". `finishing`: asked when a scan has just ended; then only a
// Wi-Fi join that overlapped it counts (a join aborts a scan, so its result
// is not trusted).
const char* scanRefusal(const ScanConditions& conditions, bool finishing);
// The words that go with a scanRefusal() code.
const char* scanRefusalMessage(const char* code);

class Scanner {
public:
  virtual ~Scanner() {}
  static constexpr int kRunning = -1;
  static constexpr int kFailed = -2;
  virtual void conditions(ScanConditions& out) = 0;
  // Starts an asynchronous scan. False when it could not start.
  virtual bool start() = 0;
  // kRunning, kFailed, or the number of results.
  virtual int poll() = 0;
  virtual bool entry(int index, ScanEntry& out) = 0;
  // Frees the results. Called only after poll() returned a count: no scan
  // runs then.
  virtual void release() = 0;
  // The scan ran past kScanTimeoutMs: stop the radio's scan. Never frees
  // results (the radio may still be writing them).
  virtual void abandon() = 0;
};

// What the board answers to one setup_provision. `error` null: ok:true with
// result {accepted, next_step, message}. Otherwise ok:false with that code.
struct ProvisionReply {
  const char* error = nullptr;  // "busy", "storage_failed", "not_available"
  bool accepted = false;
  const char* nextStep = "retry";
  const char* message = "";
};

class Provisioner {
public:
  virtual ~Provisioner() {}
  // The request is wiped by the dispatcher after the call.
  virtual ProvisionReply provision(const ProvisioningCodec::ProvisionRequest& request) = 0;
  // setup_cancel. True when an attempt was pending. False in `available`:
  // busy now (an update check, a reset, bench QA), nothing was done; the
  // answer is error `busy`. `not_available` is kept for "this firmware
  // cannot do it".
  virtual bool cancel(bool& available) = 0;
};

// What setup_home says about a board without an account on the home network.
struct HomeInfo {
  const char* network = "";  // the saved Wi-Fi; "" when there is none
  const char* name = "";     // "addone-xxxx.local"
  const char* address = "";  // "" while the board is not on that Wi-Fi
  char key[33] = "";         // lets one browser in without the code on the lights; "" with no address
};

class Home {
public:
  virtual ~Home() {}
  // False: this firmware or this board has no home network part. Whoever holds
  // the cable holds the board, so an answer with an address carries a new key.
  virtual bool readHome(HomeInfo& out) = 0;
};

class Output {
public:
  virtual ~Output() {}
  // One complete answer: called once per line, never with part of one.
  virtual void writeLine(const char* data, size_t length) = 0;
};

class Clock {
public:
  virtual ~Clock() {}
  virtual uint32_t nowMs() = 0;
};

class Dispatcher {
public:
  enum class Route : uint8_t {
    None = 0,  // mid-line, an empty line, or a setup line (already answered)
    Qa,        // a bench/QA line: qaLine() holds it
  };

  // scanEnabled false: setup_scan answers not_available and the Scanner is
  // never called. A setup_scan, in order: one already running answers it
  // (the latest id); inside the cooldown the last result is sent again; a
  // scanRefusal() code refuses it; otherwise a scan starts.
  Dispatcher(Board& board, Scanner& scanner, Output& output, Clock& clock, bool scanEnabled);

  // setup_provision / setup_cancel go here; nullptr: not_available.
  void setProvisioner(Provisioner* provisioner) { provisioner_ = provisioner; }

  // setup_local goes here; nullptr: not_available.
  void setLocalSetup(LocalSetup::Port* port) { localSetup_ = port; }

  // setup_home goes here; nullptr: not_available.
  void setHome(Home* home) { home_ = home; }

  Route push(uint8_t byte);
  // Valid after push() returned Route::Qa, until the next push().
  const char* qaLine() const { return qa_; }

  // Call every loop: answers a finished scan. Never blocks.
  void tick();
  bool scanPending() const { return scanPending_; }
  // For tests: true when no byte of the last line is left in memory.
  bool lineBuffersClear() const;

private:
  void handleSetupLine_(ProvisioningCodec::LineFramer::Status status, const ProvisioningCodec::Envelope& envelope);
  void answerInfo_(const char* id, size_t rxLength, uint32_t rxCrc);
  void answerProvision_(const char* id, size_t rxLength, uint32_t rxCrc);
  void answerCancel_(const char* id, size_t rxLength, uint32_t rxCrc);
  void answerLocal_(const char* id, size_t rxLength, uint32_t rxCrc);
  void answerHome_(const char* id, size_t rxLength, uint32_t rxCrc);
  void answerError_(const char* id, const char* cmd, const char* code, const char* message, size_t rxLength,
                    uint32_t rxCrc);
  void collectNetworks_(int count);
  void writeScanAnswer_();
  void startScan_(const char* id, size_t rxLength, uint32_t rxCrc);
  void wipeLine_();

  Board& board_;
  Scanner& scanner_;
  Output& output_;
  Clock& clock_;
  bool scanEnabled_;
  Provisioner* provisioner_ = nullptr;
  LocalSetup::Port* localSetup_ = nullptr;
  Home* home_ = nullptr;
  ProvisioningCodec::ProvisionRequest request_;  // wiped after every use

  ProvisioningCodec::LineFramer framer_;
  char qa_[kQaLineMaxChars + 1];
  size_t qaLength_ = 0;

  bool scanPending_ = false;
  uint32_t scanStartedMs_ = 0;
  char scanId_[ProvisioningCodec::kRequestIdMaxChars + 1];
  size_t scanRxLength_ = 0;
  uint32_t scanRxCrc_ = 0;
  ScanEntry networks_[kMaxScanNetworks];
  size_t networkCount_ = 0;
  bool haveLastScan_ = false;
  uint32_t lastScanAtMs_ = 0;

  char answer_[kAnswerBytes];
};

// One `setup_event` line, "\n{...}\n", for Output::writeLine. `reason` and
// `message` may be "" (left out); `wifiReason` 0 is left out; `hasFinal`
// false leaves `final` out. Returns the length, 0 if it does not fit. Never
// given a secret: every value is a fixed word, a server reason code or a
// static message.
size_t writeEvent(char* out, size_t capacity, const char* event, const char* reason, bool hasFinal, bool final,
                  uint8_t wifiReason, const char* message);

// Exposed for the host tests.
// True when a line that could not be read as a command was meant as a setup
// command: it starts as the host writes one, or carries the setup check.
bool looksLikeSetupLine(const char* line, size_t length);
// The request id of a line that could not be parsed, when one can be read
// safely (1 to 40 id characters). "" otherwise.
void bestEffortId(const char* line, size_t length, char out[ProvisioningCodec::kRequestIdMaxChars + 1]);

} // namespace SerialSetup
