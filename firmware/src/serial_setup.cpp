#include "serial_setup.h"

#include <stdio.h>
#include <string.h>

namespace SerialSetup {
namespace {

using ProvisioningCodec::Command;
using ProvisioningCodec::Envelope;
using ProvisioningCodec::Integrity;
using ProvisioningCodec::LineFramer;

// Room kept free for the end of an answer (result close, rx echo, newline)
// when the network list is cut short.
constexpr size_t kTailReserve = 160;

// Appends to a fixed buffer; once something does not fit, the writer is
// marked as overflowed and every later append is ignored.
class Writer {
public:
  Writer(char* buffer, size_t capacity) : buffer_(buffer), capacity_(capacity) { buffer_[0] = '\0'; }

  void raw(const char* text) { bytes(text, strlen(text)); }

  void bytes(const char* data, size_t length) {
    if (overflow_ || length >= capacity_ - length_) {
      overflow_ = true;
      return;
    }
    memcpy(buffer_ + length_, data, length);
    length_ += length;
    buffer_[length_] = '\0';
  }

  // A JSON string. Escapes '"', '\\' and every control character; other
  // bytes pass as they are.
  void str(const char* text) {
    raw("\"");
    for (const char* p = text ? text : ""; *p; ++p) {
      const unsigned char ch = static_cast<unsigned char>(*p);
      char escaped[8];
      if (ch == '"') {
        raw("\\\"");
      } else if (ch == '\\') {
        raw("\\\\");
      } else if (ch == '\n') {
        raw("\\n");
      } else if (ch == '\r') {
        raw("\\r");
      } else if (ch == '\t') {
        raw("\\t");
      } else if (ch < 0x20 || ch == 0x7F) {
        snprintf(escaped, sizeof(escaped), "\\u%04x", ch);
        raw(escaped);
      } else {
        bytes(reinterpret_cast<const char*>(&ch), 1);
      }
    }
    raw("\"");
  }

  void key(const char* name) {
    str(name);
    raw(":");
  }

  void boolean(bool value) { raw(value ? "true" : "false"); }

  void integer(long value) {
    char digits[24];
    snprintf(digits, sizeof(digits), "%ld", value);
    raw(digits);
  }

  size_t length() const { return length_; }
  bool overflow() const { return overflow_; }
  void rewind(size_t length) {
    if (length <= length_) {
      length_ = length;
      buffer_[length_] = '\0';
      overflow_ = false;
    }
  }

private:
  char* buffer_;
  size_t capacity_;
  size_t length_ = 0;
  bool overflow_ = false;
};

void beginAnswer(Writer& w, const char* id, const char* cmd, bool ok) {
  w.raw("\n{\"type\":\"setup_response\",\"id\":");
  w.str(id);
  if (cmd) {
    w.raw(",\"cmd\":");
    w.str(cmd);
  }
  w.raw(ok ? ",\"ok\":true" : ",\"ok\":false");
}

// Closes the answer with the rx echo and the line end. False when the answer
// did not fit (then nothing should be sent but a short error).
bool endAnswer(Writer& w, size_t rxLength, uint32_t rxCrc) {
  char echo[48];
  if (ProvisioningCodec::writeRxEcho(echo, sizeof(echo), rxLength, rxCrc) == 0) {
    return false;
  }
  w.raw(",\"rx\":");
  w.raw(echo);
  w.raw("}\n");
  return !w.overflow();
}

const char* commandName(Command command) {
  switch (command) {
    case Command::Info: return "setup_info";
    case Command::Scan: return "setup_scan";
    case Command::Provision: return "setup_provision";
    case Command::Cancel: return "setup_cancel";
    case Command::Local: return "setup_local";
    case Command::Home: return "setup_home";
    default: return nullptr;
  }
}

// The settings of a board without an account, in setup_local's own terms.
void writeLocal(Writer& w, const LocalSetup::Current& local) {
  char dayReset[6];
  snprintf(dayReset, sizeof(dayReset), "%.5s", local.dayReset);
  w.raw("{");
  w.key("habit_name");
  w.str(local.habitName);
  w.raw(",");
  w.key("timezone");
  w.str(local.timezone);
  w.raw(",");
  w.key("day_reset");
  w.str(dayReset);
  w.raw(",");
  w.key("recipe");
  w.str(local.weeklyGoal ? "weekly_goal" : "simple");
  w.raw(",");
  w.key("weekly_target");
  if (local.weeklyGoal) {
    w.integer(local.weeklyTarget);
  } else {
    w.raw("null");
  }
  w.raw("}");
}

bool isIdCharacter(char ch) {
  return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-' ||
         ch == '.' || ch == ':';
}

void secureWipe(void* data, size_t length) {
  volatile uint8_t* bytes = static_cast<volatile uint8_t*>(data);
  while (length--) *bytes++ = 0;
}

bool contains(const char* line, size_t length, const char* needle) {
  const size_t n = strlen(needle);
  if (n == 0 || length < n) return false;
  for (size_t i = 0; i + n <= length; ++i) {
    if (memcmp(line + i, needle, n) == 0) return true;
  }
  return false;
}

} // namespace

bool looksLikeSetupLine(const char* line, size_t length) {
  static const char kSetupStart[] = "{\"cmd\":\"setup_";
  const size_t startLength = sizeof(kSetupStart) - 1;
  if (length >= startLength && memcmp(line, kSetupStart, startLength) == 0) return true;
  return contains(line, length, ",\"tx\":{\"len\":");
}

void bestEffortId(const char* line, size_t length, char out[ProvisioningCodec::kRequestIdMaxChars + 1]) {
  out[0] = '\0';
  static const char kIdKey[] = "\"id\":\"";
  const size_t keyLength = sizeof(kIdKey) - 1;
  for (size_t i = 0; i + keyLength <= length; ++i) {
    if (memcmp(line + i, kIdKey, keyLength) != 0) continue;
    size_t n = 0;
    size_t at = i + keyLength;
    while (at < length && n < ProvisioningCodec::kRequestIdMaxChars && isIdCharacter(line[at])) {
      out[n++] = line[at++];
    }
    if (n > 0 && at < length && line[at] == '"') {
      out[n] = '\0';
      return;
    }
    out[0] = '\0';
    return;  // only the first "id" counts
  }
}

Dispatcher::Dispatcher(Board& board, Scanner& scanner, Output& output, Clock& clock, bool scanEnabled)
    : board_(board), scanner_(scanner), output_(output), clock_(clock), scanEnabled_(scanEnabled) {
  qa_[0] = '\0';
  scanId_[0] = '\0';
  answer_[0] = '\0';
  memset(networks_, 0, sizeof(networks_));
  memset(&request_, 0, sizeof(request_));
}

Dispatcher::Route Dispatcher::push(uint8_t byte) {
  const LineFramer::Status status = framer_.push(byte);
  if (status == LineFramer::Status::Pending) {
    // The bench reader's rules, unchanged: drop '\r', keep 512 characters.
    if (byte != '\r' && qaLength_ < kQaLineMaxChars) {
      qa_[qaLength_++] = static_cast<char>(byte);
      qa_[qaLength_] = '\0';
    }
    return Route::None;
  }

  // A line ended. Decide whose it is.
  bool setup = false;
  Envelope envelope;
  if (status == LineFramer::Status::Overflow) {
    setup = looksLikeSetupLine(qa_, qaLength_);
  } else {
    envelope = ProvisioningCodec::parseEnvelope(framer_.line(), framer_.length());
    switch (envelope.command) {
      case Command::NotSetup:
        // An intact non-setup command is the bench's. One whose setup check
        // fails was a setup command damaged in transit.
        setup = envelope.integrity == Integrity::Mismatch;
        break;
      case Command::Invalid:
        setup = looksLikeSetupLine(framer_.line(), framer_.length());
        break;
      default:
        setup = true;
        break;
    }
  }

  if (setup) {
    handleSetupLine_(status, envelope);
    wipeLine_();
    return Route::None;
  }

  // qa_ stays readable (NUL-terminated) until the next push overwrites it.
  const bool empty = qaLength_ == 0;
  qaLength_ = 0;
  return empty ? Route::None : Route::Qa;
}

bool Dispatcher::lineBuffersClear() const {
  for (size_t i = 0; i < sizeof(qa_); ++i) {
    if (qa_[i] != '\0') return false;
  }
  const char* line = framer_.line();
  for (size_t i = 0; i <= ProvisioningCodec::kMaxLineBytes; ++i) {
    if (line[i] != '\0') return false;
  }
  const uint8_t* request = reinterpret_cast<const uint8_t*>(&request_);
  for (size_t i = 0; i < sizeof(request_); ++i) {
    if (request[i] != 0) return false;
  }
  return true;
}

void Dispatcher::wipeLine_() {
  // The line may have held a Wi-Fi password or a claim token.
  memset(qa_, 0, sizeof(qa_));
  qaLength_ = 0;
  framer_.wipe();
}

void Dispatcher::handleSetupLine_(LineFramer::Status status, const Envelope& envelope) {
  const size_t rxLength = framer_.length();
  const uint32_t rxCrc = framer_.crc();
  char id[ProvisioningCodec::kRequestIdMaxChars + 1];

  if (status == LineFramer::Status::Overflow) {
    bestEffortId(qa_, qaLength_, id);
    answerError_(id, nullptr, "line_too_long", "Setup command too long.", rxLength, rxCrc);
    return;
  }

  const char* rejection = ProvisioningCodec::rejectionCode(status, envelope);
  if (envelope.idValid) {
    memcpy(id, envelope.id, sizeof(id));
  } else if (envelope.command == Command::Invalid) {
    bestEffortId(framer_.line(), framer_.length(), id);
  } else {
    id[0] = '\0';
  }

  if (rejection) {
    // Nothing from the line is applied.
    answerError_(id, commandName(envelope.command), rejection, "Setup command damaged in transit; send it again.",
                 rxLength, rxCrc);
    return;
  }

  switch (envelope.command) {
    case Command::Info:
      board_.prepareForInfo();
      answerInfo_(id, rxLength, rxCrc);
      return;
    case Command::Scan:
      if (!scanEnabled_) {
        answerError_(id, "setup_scan", "not_available", "This firmware cannot scan for Wi-Fi over USB yet.", rxLength,
                     rxCrc);
        return;
      }
      startScan_(id, rxLength, rxCrc);
      return;
    case Command::Provision:
    case Command::Cancel:
      if (!provisioner_) {
        // Not even parsed: it would be stored only through the commit rule.
        answerError_(id, commandName(envelope.command), "not_available",
                     "This firmware cannot set up Wi-Fi over USB yet. Use the AddOne app.", rxLength, rxCrc);
        return;
      }
      if (envelope.command == Command::Provision) {
        answerProvision_(id, rxLength, rxCrc);
      } else {
        answerCancel_(id, rxLength, rxCrc);
      }
      return;
    case Command::Local:
      answerLocal_(id, rxLength, rxCrc);
      return;
    case Command::Home:
      answerHome_(id, rxLength, rxCrc);
      return;
    default:
      answerError_(id, nullptr, "unknown_command", "Unknown setup command.", rxLength, rxCrc);
      return;
  }
}

void Dispatcher::answerError_(const char* id, const char* cmd, const char* code, const char* message,
                              size_t rxLength, uint32_t rxCrc) {
  Writer w(answer_, sizeof(answer_));
  beginAnswer(w, id, cmd, false);
  w.raw(",\"error\":");
  w.str(code);
  w.raw(",\"message\":");
  w.str(message);
  if (endAnswer(w, rxLength, rxCrc)) {
    output_.writeLine(answer_, w.length());
  }
}

void Dispatcher::answerProvision_(const char* id, size_t rxLength, uint32_t rxCrc) {
  // The same v1 body as the hotspot's POST /session (the cmd, id and tx
  // members are unknown fields to the codec).
  const ProvisioningCodec::Error error = ProvisioningCodec::parseProvision(framer_.line(), framer_.length(), request_);
  if (error != ProvisioningCodec::Error::None) {
    secureWipe(&request_, sizeof(request_));
    answerError_(id, "setup_provision", "invalid_payload", ProvisioningCodec::errorMessage(error), rxLength, rxCrc);
    return;
  }
  const ProvisionReply reply = provisioner_->provision(request_);
  secureWipe(&request_, sizeof(request_));
  if (reply.error) {
    answerError_(id, "setup_provision", reply.error, reply.message ? reply.message : "", rxLength, rxCrc);
    return;
  }
  Writer w(answer_, sizeof(answer_));
  beginAnswer(w, id, "setup_provision", true);
  w.raw(",\"result\":{\"accepted\":");
  w.boolean(reply.accepted);
  w.raw(",\"next_step\":");
  w.str(reply.nextStep ? reply.nextStep : "retry");
  w.raw(",\"message\":");
  w.str(reply.message ? reply.message : "");
  w.raw("}");
  if (endAnswer(w, rxLength, rxCrc)) {
    output_.writeLine(answer_, w.length());
  }
}

void Dispatcher::answerCancel_(const char* id, size_t rxLength, uint32_t rxCrc) {
  bool available = true;
  const bool cancelled = provisioner_->cancel(available);
  if (!available) {
    answerError_(id, "setup_cancel", "busy", "The board is busy right now. Try again in a minute.", rxLength, rxCrc);
    return;
  }
  Writer w(answer_, sizeof(answer_));
  beginAnswer(w, id, "setup_cancel", true);
  w.raw(",\"result\":{\"cancelled\":");
  w.boolean(cancelled);
  w.raw("}");
  if (endAnswer(w, rxLength, rxCrc)) {
    output_.writeLine(answer_, w.length());
  }
}

void Dispatcher::answerLocal_(const char* id, size_t rxLength, uint32_t rxCrc) {
  if (!localSetup_) {
    answerError_(id, "setup_local", "not_available", "This firmware needs an account.", rxLength, rxCrc);
    return;
  }
  LocalSetup::Request request;
  const char* invalid = LocalSetup::parse(framer_.line(), framer_.length(), request);
  if (invalid) {
    answerError_(id, "setup_local", "invalid_payload", invalid, rxLength, rxCrc);
    return;
  }
  LocalSetup::Reply reply;
  localSetup_->setUpLocally(request, reply);
  if (reply.error) {
    answerError_(id, "setup_local", reply.error, reply.message, rxLength, rxCrc);
    return;
  }
  Writer w(answer_, sizeof(answer_));
  beginAnswer(w, id, "setup_local", true);
  w.raw(",\"result\":{\"keeps_time\":");
  w.boolean(reply.keepsTime);
  w.raw(",\"today\":");
  w.str(reply.today);
  w.raw("}");
  if (endAnswer(w, rxLength, rxCrc)) {
    output_.writeLine(answer_, w.length());
  }
}

void Dispatcher::answerHome_(const char* id, size_t rxLength, uint32_t rxCrc) {
  HomeInfo home;
  if (!home_ || !home_->readHome(home)) {
    answerError_(id, "setup_home", "not_available", "This board does not use the home network.", rxLength, rxCrc);
    return;
  }
  Writer w(answer_, sizeof(answer_));
  beginAnswer(w, id, "setup_home", true);
  w.raw(",\"result\":{\"network\":");
  w.str(home.network);
  w.raw(",\"name\":");
  w.str(home.name);
  w.raw(",\"address\":");
  w.str(home.address);
  w.raw(",\"key\":");
  w.str(home.key);
  w.raw("}");
  if (endAnswer(w, rxLength, rxCrc)) {
    output_.writeLine(answer_, w.length());
  }
  secureWipe(answer_, sizeof(answer_));
  secureWipe(home.key, sizeof(home.key));
}

size_t writeEvent(char* out, size_t capacity, const char* event, const char* reason, bool hasFinal, bool final,
                  uint8_t wifiReason, const char* message) {
  if (!out || capacity < 2) return 0;
  Writer w(out, capacity);
  w.raw("\n{\"type\":\"setup_event\",\"event\":");
  w.str(event);
  if (reason && reason[0] != '\0') {
    w.raw(",\"reason\":");
    w.str(reason);
  }
  if (hasFinal) {
    w.raw(",\"final\":");
    w.boolean(final);
  }
  if (wifiReason != 0) {
    w.raw(",\"wifi_reason\":");
    w.integer(wifiReason);
  }
  if (message && message[0] != '\0') {
    w.raw(",\"message\":");
    w.str(message);
  }
  w.raw("}\n");
  if (w.overflow()) {
    out[0] = '\0';
    return 0;
  }
  return w.length();
}

void Dispatcher::answerInfo_(const char* id, size_t rxLength, uint32_t rxCrc) {
  BoardInfo info;
  board_.readInfo(info);
  Writer w(answer_, sizeof(answer_));
  beginAnswer(w, id, "setup_info", true);
  w.raw(",\"result\":{");
  w.key("hardware_uid");
  w.str(info.hardwareUid);
  w.raw(",");
  w.key("identity_state");
  w.str(info.identityState);
  w.raw(",");
  w.key("identity_scheme");
  w.str(info.identityScheme);
  w.raw(",");
  w.key("identity_env");
  w.str(info.identityEnv);
  w.raw(",");
  w.key("registered");
  w.boolean(info.registered);
  w.raw(",");
  w.key("firmware_version");
  w.str(info.firmwareVersion);
  w.raw(",");
  w.key("identity_min_firmware_version");
  w.str(info.identityMinFirmwareVersion);
  w.raw(",");
  w.key("hardware_profile");
  w.str(info.hardwareProfile);
  w.raw(",");
  w.key("state");
  w.str(info.state);
  w.raw(",");
  w.key("provisioning_state");
  w.str(info.provisioningState);
  w.raw(",");
  w.key("pending_claim");
  w.boolean(info.pendingClaim);
  w.raw(",");
  w.key("ready_for_tracking");
  w.boolean(info.readyForTracking);
  w.raw(",");
  w.key("has_operating_token");
  w.boolean(info.hasOperatingToken);
  w.raw(",");
  w.key("wifi_connected");
  w.boolean(info.wifiConnected);
  w.raw(",");
  w.key("last_failure_reason");
  if (info.lastFailureReason && info.lastFailureReason[0] != '\0') {
    w.str(info.lastFailureReason);
  } else {
    w.raw("null");
  }
  w.raw(",");
  w.key("time_set");
  w.boolean(info.timeSet);
  w.raw(",");
  w.key("rtc_present");
  w.boolean(info.rtcPresent);
  w.raw(",");
  w.key("standalone");
  w.boolean(info.standalone);
  w.raw(",");
  w.key("local");
  if (info.standalone) {
    writeLocal(w, info.local);
  } else {
    w.raw("null");
  }
  w.raw(",");
  w.key("protocol");
  w.integer(kProtocolVersion);
  w.raw("}");
  if (endAnswer(w, rxLength, rxCrc)) {
    output_.writeLine(answer_, w.length());
  } else {
    answerError_(id, "setup_info", "answer_too_long", "Board information did not fit one line.", rxLength, rxCrc);
  }
}

const char* scanRefusal(const ScanConditions& c, bool finishing) {
  if (finishing) {
    if (c.provisioning) return "provisioning_busy";
    if (c.wifiJoining) return "wifi_joining";
    return nullptr;
  }
  if (c.boardBusy) return "busy";
  if (c.provisioning) return "provisioning_busy";
  if (c.wifiJoining) return "wifi_joining";
  if (c.pairing) return "pairing_active";
  if (c.radioScanning) return "scan_busy";
  return nullptr;
}

const char* scanRefusalMessage(const char* code) {
  if (!code) return "";
  if (strcmp(code, "provisioning_busy") == 0) return "The board is joining a Wi-Fi network now.";
  if (strcmp(code, "wifi_joining") == 0) return "The board is connecting to Wi-Fi now.";
  if (strcmp(code, "pairing_active") == 0) return "A phone is pairing with the board now.";
  if (strcmp(code, "scan_busy") == 0) return "The board is already scanning for Wi-Fi.";
  return "The board is busy right now. Try again in a minute.";
}

void Dispatcher::startScan_(const char* id, size_t rxLength, uint32_t rxCrc) {
  // One scan at a time. A new request while one runs is answered by that
  // scan (the host waits only for its latest id).
  memcpy(scanId_, id, sizeof(scanId_));
  scanRxLength_ = rxLength;
  scanRxCrc_ = rxCrc;
  if (scanPending_) {
    return;
  }
  if (haveLastScan_ && clock_.nowMs() - lastScanAtMs_ < kScanCooldownMs) {
    // Inside the cooldown: the last result again, no new radio scan.
    writeScanAnswer_();
    return;
  }
  ScanConditions conditions;
  scanner_.conditions(conditions);
  const char* refusal = scanRefusal(conditions, false);
  if (refusal) {
    answerError_(scanId_, "setup_scan", refusal, scanRefusalMessage(refusal), rxLength, rxCrc);
    return;
  }
  if (!scanner_.start()) {
    answerError_(scanId_, "setup_scan", "scan_failed", "The board could not scan for Wi-Fi; try again.", rxLength,
                 rxCrc);
    return;
  }
  scanPending_ = true;
  scanStartedMs_ = clock_.nowMs();
}

void Dispatcher::tick() {
  if (!scanPending_) {
    return;
  }
  const int result = scanner_.poll();
  if (result == Scanner::kRunning && clock_.nowMs() - scanStartedMs_ < kScanTimeoutMs) {
    return;
  }
  scanPending_ = false;
  if (result < 0) {
    // No release(): after a failure or a timeout the radio may still be
    // scanning, and its results must not be freed under it. The next start()
    // clears old results itself.
    if (result == Scanner::kRunning) {
      scanner_.abandon();  // the timeout
    }
    answerError_(scanId_, "setup_scan", "scan_failed", "The board could not scan for Wi-Fi; try again.",
                 scanRxLength_, scanRxCrc_);
    return;
  }
  ScanConditions conditions;
  scanner_.conditions(conditions);
  const char* overlap = scanRefusal(conditions, true);
  if (overlap) {
    // A Wi-Fi join began during the scan and aborted it: the list may be
    // short or empty, so it is neither sent nor kept.
    scanner_.release();
    answerError_(scanId_, "setup_scan", overlap, scanRefusalMessage(overlap), scanRxLength_, scanRxCrc_);
    return;
  }
  collectNetworks_(result);
  scanner_.release();
  // An empty list is mostly a scan that a join cut short (seen on a real board
  // in the first seconds after a start): the next request scans again.
  haveLastScan_ = networkCount_ > 0;
  lastScanAtMs_ = clock_.nowMs();
  writeScanAnswer_();
}

void Dispatcher::collectNetworks_(int count) {
  // Keep the strongest entry per name, and the strongest kMaxScanNetworks names.
  memset(networks_, 0, sizeof(networks_));
  size_t kept = 0;
  ScanEntry entry;
  for (int index = 0; index < count; ++index) {
    memset(&entry, 0, sizeof(entry));
    if (!scanner_.entry(index, entry)) continue;
    entry.ssid[sizeof(entry.ssid) - 1] = '\0';
    if (entry.ssid[0] == '\0') continue;  // hidden network
    if (!entry.authMode) entry.authMode = "unknown";
    size_t same = kept;
    size_t weakest = 0;
    for (size_t i = 0; i < kept; ++i) {
      if (strcmp(networks_[i].ssid, entry.ssid) == 0) same = i;
      if (networks_[i].rssi < networks_[weakest].rssi) weakest = i;
    }
    if (same < kept) {
      if (entry.rssi > networks_[same].rssi) networks_[same] = entry;
    } else if (kept < kMaxScanNetworks) {
      networks_[kept++] = entry;
    } else if (entry.rssi > networks_[weakest].rssi) {
      networks_[weakest] = entry;
    }
  }
  // Strongest first (insertion sort; equal signals keep their scan order).
  for (size_t i = 1; i < kept; ++i) {
    const ScanEntry moving = networks_[i];
    size_t at = i;
    while (at > 0 && networks_[at - 1].rssi < moving.rssi) {
      networks_[at] = networks_[at - 1];
      --at;
    }
    networks_[at] = moving;
  }

  networkCount_ = kept;
}

void Dispatcher::writeScanAnswer_() {
  const size_t kept = networkCount_;
  Writer w(answer_, sizeof(answer_));
  beginAnswer(w, scanId_, "setup_scan", true);
  w.raw(",\"result\":{\"schema_version\":1,\"networks\":[");
  bool truncated = false;
  for (size_t i = 0; i < kept; ++i) {
    const size_t before = w.length();
    if (i > 0) w.raw(",");
    w.raw("{\"ssid\":");
    w.str(networks_[i].ssid);
    w.raw(",\"rssi\":");
    w.integer(networks_[i].rssi);
    w.raw(",\"secure\":");
    w.boolean(networks_[i].secure);
    w.raw(",\"auth_mode\":");
    w.str(networks_[i].authMode);
    w.raw("}");
    if (w.overflow() || w.length() + kTailReserve > sizeof(answer_)) {
      w.rewind(before);
      truncated = true;
      break;
    }
  }
  w.raw("],\"truncated\":");
  w.boolean(truncated);
  w.raw("}");
  if (endAnswer(w, scanRxLength_, scanRxCrc_)) {
    output_.writeLine(answer_, w.length());
  } else {
    answerError_(scanId_, "setup_scan", "answer_too_long", "Network list did not fit one line.", scanRxLength_,
                 scanRxCrc_);
  }
}

} // namespace SerialSetup
