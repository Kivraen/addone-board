#include "pairing_http.h"

#include <stdio.h>
#include <string.h>

namespace PairingHttp {

namespace {

using PairingCore::Error;

// --- A small JSON writer into a fixed buffer ----------------------------------------

class Writer {
public:
  Writer(char* out, size_t capacity) : out_(out), capacity_(capacity) { put_('{'); }

  void str(const char* key, const char* value) { strN(key, value, value ? strlen(value) : 0); }
  void strN(const char* key, const char* value, size_t length) {
    key_(key);
    putString_(value, length);
  }
  void boolean(const char* key, bool value) {
    key_(key);
    putRaw_(value ? "true" : "false");
  }
  void number(const char* key, int value) {
    key_(key);
    char text[16];
    snprintf(text, sizeof(text), "%d", value);
    putRaw_(text);
  }
  // Binary as base64url.
  void bytes(const char* key, const uint8_t* data, size_t length) {
    char text[128];
    if (PairingCore::base64urlEncodedLength(length) + 1 > sizeof(text) ||
        !PairingCore::base64urlEncode(data, length, text, sizeof(text))) {
      ok_ = false;
      return;
    }
    str(key, text);
    PairingCore::wipe(text, sizeof(text));
  }
  bool finish(size_t& length) {
    put_('}');
    if (!ok_ || used_ >= capacity_) {
      length = 0;
      return false;
    }
    out_[used_] = '\0';
    length = used_;
    return true;
  }

private:
  void put_(char c) {
    if (used_ + 1 >= capacity_) {
      ok_ = false;
      return;
    }
    out_[used_++] = c;
  }
  void putRaw_(const char* text) {
    while (*text) put_(*text++);
  }
  void putString_(const char* text, size_t length) {
    static const char kHex[] = "0123456789abcdef";
    put_('"');
    for (size_t i = 0; i < length; ++i) {
      const unsigned char c = static_cast<unsigned char>(text[i]);
      if (c == '"' || c == '\\') {
        put_('\\');
        put_(static_cast<char>(c));
      } else if (c < 0x20) {
        put_('\\');
        put_('u');
        put_('0');
        put_('0');
        put_(kHex[c >> 4]);
        put_(kHex[c & 0x0f]);
      } else {
        put_(static_cast<char>(c));
      }
    }
    put_('"');
  }
  void key_(const char* key) {
    if (!first_) put_(',');
    first_ = false;
    putString_(key, strlen(key));
    put_(':');
  }

  char* out_;
  size_t capacity_;
  size_t used_ = 0;
  bool first_ = true;
  bool ok_ = true;
};

void internalError(Response& out) {
  out.status = 500;
  static const char kBody[] = "{\"error\":\"pair_internal\"}";
  memcpy(out.body, kBody, sizeof(kBody));
  out.length = sizeof(kBody) - 1;
}

void finish(Writer& writer, int status, Response& out) {
  size_t length = 0;
  if (!writer.finish(length)) {
    internalError(out);
    return;
  }
  out.status = status;
  out.length = length;
}

void errorResponse(Error error, Response& out) {
  Writer writer(out.body, sizeof(out.body));
  writer.str("error", PairingCore::errorWireName(error));
  finish(writer, PairingCore::errorHttpStatus(error), out);
}

// The v1 /session answer the shipped app reads (AP contract), plus an
// optional `error` name.
void sessionResponse(int status,
                     bool accepted,
                     const char* nextStep,
                     bool rebootRequired,
                     const char* message,
                     const char* errorName,
                     Response& out) {
  Writer writer(out.body, sizeof(out.body));
  writer.number("schema_version", 1);
  writer.boolean("accepted", accepted);
  writer.str("next_step", nextStep);
  writer.boolean("reboot_required", rebootRequired);
  if (errorName) writer.str("error", errorName);
  writer.str("message", message);
  finish(writer, status, out);
}

void pairingRequired(Response& out) {
  sessionResponse(403, false, "retry", false, kPairingRequiredMessage, "pairing_required", out);
}

void notAvailable(Response& out) {
  sessionResponse(503, false, "retry", false, "The board is busy. Try again in a moment.", "not_available", out);
}

// --- Reading request members --------------------------------------------------------

struct Field {
  const char* name;
  ProvisioningCodec::JsonType type;
  const char* begin;
  const char* end;
  bool seen;
};

struct Fields {
  Field* items;
  size_t count;
  bool duplicate;
};

bool collectMember(void* raw, const char* key, ProvisioningCodec::JsonType type, const char* begin, const char* end) {
  Fields& fields = *static_cast<Fields*>(raw);
  for (size_t i = 0; i < fields.count; ++i) {
    Field& field = fields.items[i];
    if (strcmp(key, field.name) != 0) continue;
    if (field.seen) {
      fields.duplicate = true;
    } else {
      field.seen = true;
      field.type = type;
      field.begin = begin;
      field.end = end;
    }
    return true;
  }
  return true;  // unknown members are ignored
}

// False when the body is too long, not one JSON object, or repeats a field.
bool readFields(const char* body, size_t length, size_t maxLength, Field* items, size_t count) {
  for (size_t i = 0; i < count; ++i) {
    items[i].seen = false;
    items[i].begin = nullptr;
    items[i].end = nullptr;
  }
  if (body == nullptr || length == 0 || length > maxLength) return false;
  Fields fields{items, count, false};
  return ProvisioningCodec::forEachJsonMember(body, length, collectMember, &fields) && !fields.duplicate;
}

bool isString(const Field& field) { return field.seen && field.type == ProvisioningCodec::JsonType::String; }

size_t spanLength(const Field& field) { return static_cast<size_t>(field.end - field.begin); }

// A base64url string member (no escapes) into `out`. False when absent, not a
// string, not strict base64url, or longer than `capacity`.
bool decodeField(const Field& field, uint8_t* out, size_t capacity, size_t& outLength) {
  outLength = 0;
  if (!isString(field)) return false;
  return PairingCore::base64urlDecode(field.begin, spanLength(field), out, capacity, outLength);
}

void logError(Log& log, const char* prefix, Error error) {
  char text[64];
  snprintf(text, sizeof(text), "%s (%s)", prefix, PairingCore::errorWireName(error));
  log.line(text);
}

} // namespace

// --- Pure helpers ------------------------------------------------------------------

Schema sessionSchema(const char* body, size_t length) {
  Field schema{"schema_version", ProvisioningCodec::JsonType::Container, nullptr, nullptr, false};
  if (!readFields(body, length, kMaxScannedBodyBytes, &schema, 1)) return Schema::Other;
  if (!schema.seen || schema.type != ProvisioningCodec::JsonType::Number || spanLength(schema) != 1) {
    return Schema::Other;
  }
  if (schema.begin[0] == '1') return Schema::V1;
  if (schema.begin[0] == '2') return Schema::V2;
  return Schema::Other;
}

Release classifyRelease(uint32_t downMs, uint32_t upMs, uint32_t longHoldMs) {
  const uint32_t held = upMs - downMs;
  if (held <= PairingCore::kMaxShortPressMs) return Release::Short;
  if (held >= longHoldMs) return Release::Long;
  return Release::Medium;
}

bool codeDigits(uint32_t code, uint8_t digits[PairingCore::kCodeDigits]) {
  if (code >= PairingCore::kCodeModulus) return false;
  for (int i = PairingCore::kCodeDigits - 1; i >= 0; --i) {
    digits[i] = static_cast<uint8_t>(code % 10);
    code /= 10;
  }
  return true;
}

PairingCore::ResetReason resetReasonFromEsp(int espResetReason) {
  using PairingCore::ResetReason;
  // esp_system.h (ESP-IDF 4.4.7 in Arduino-ESP32 2.0.17): ESP_RST_UNKNOWN = 0,
  // POWERON, EXT, SW, PANIC, INT_WDT, TASK_WDT, WDT, DEEPSLEEP, BROWNOUT, SDIO.
  switch (espResetReason) {
    case 1: return ResetReason::PowerOn;
    case 2: return ResetReason::External;
    case 3: return ResetReason::Software;
    case 4: return ResetReason::Panic;
    case 5: return ResetReason::InterruptWatchdog;
    case 6: return ResetReason::TaskWatchdog;
    case 7: return ResetReason::OtherWatchdog;
    case 8: return ResetReason::DeepSleep;
    case 9: return ResetReason::Brownout;
    case 10: return ResetReason::Sdio;
    case 0:
    default: return ResetReason::Unknown;
  }
}

// --- Request limits ----------------------------------------------------------------

namespace {

char lower(char c) { return (c >= 'A' && c <= 'Z') ? static_cast<char>(c - 'A' + 'a') : c; }

bool equalsIgnoreCase(const char* text, size_t length, const char* word) {
  const size_t wordLength = strlen(word);
  if (length != wordLength) return false;
  for (size_t i = 0; i < length; ++i) {
    if (lower(text[i]) != lower(word[i])) return false;
  }
  return true;
}

bool startsWithIgnoreCase(const char* text, size_t length, const char* prefix) {
  const size_t prefixLength = strlen(prefix);
  if (length < prefixLength) return false;
  return equalsIgnoreCase(text, prefixLength, prefix);
}

bool equals(const char* text, size_t length, const char* word) {
  return strlen(word) == length && memcmp(text, word, length) == 0;
}

Route routeForPath(const char* path, size_t length) {
  if (equals(path, length, kRootPath)) return Route::Root;
  if (equals(path, length, kInfoPath)) return Route::Info;
  if (equals(path, length, kNetworksPath)) return Route::Networks;
  if (equals(path, length, kStatusPath)) return Route::Status;
  if (equals(path, length, kPairPath)) return Route::Pair;
  if (equals(path, length, kRevealPath)) return Route::Reveal;
  if (equals(path, length, kSessionPath)) return Route::Session;
  if (equals(path, length, kLocalInfoPath)) return Route::LocalInfo;
  if (equals(path, length, kLocalSetupPath)) return Route::LocalSetup;
  if (equals(path, length, kLocalUpdatePath)) return Route::LocalUpdate;
  if (equals(path, length, kLocalScriptPath)) return Route::LocalScript;
  if (equals(path, length, kLocalLeavePath)) return Route::LocalLeave;
  if (equals(path, length, kHomeInfoPath)) return Route::HomeInfo;
  if (equals(path, length, kHomeConnectPath)) return Route::HomeConnect;
  if (equals(path, length, kHomeCodePath)) return Route::HomeCode;
  if (equals(path, length, kHomeBoardPath)) return Route::HomeBoard;
  if (equals(path, length, kHomeDayPath)) return Route::HomeDay;
  if (equals(path, length, kHomeLookPath)) return Route::HomeLook;
  if (equals(path, length, kHomeSetupPath)) return Route::HomeSetup;
  if (equals(path, length, kHomeForgetPath)) return Route::HomeForget;
  return Route::None;
}

HeadScreen reject(int status, const char* error, Route route = Route::None) {
  HeadScreen screen;
  screen.verdict = HeadVerdict::Reject;
  screen.status = status;
  screen.error = error;
  screen.route = route;
  return screen;
}

// Index just past the CR LF CR LF that ends the head, 0 if not there.
size_t headEnd(const char* bytes, size_t length) {
  for (size_t i = 3; i < length; ++i) {
    if (bytes[i - 3] == '\r' && bytes[i - 2] == '\n' && bytes[i - 1] == '\r' && bytes[i] == '\n') return i + 1;
  }
  return 0;
}

const char* reasonPhrase(int status) {
  switch (status) {
    case 400: return "bad_request";
    case 404: return "not_found";
    case 405: return "method_not_allowed";
    case 408: return "request_timeout";
    case 413: return "request_too_large";
    case 415: return "unsupported_media_type";
    case 431: return "request_too_large";
    default: return "bad_request";
  }
}

}  // namespace

bool isHomeRoute(Route route) {
  return route >= Route::HomeInfo;
}

size_t routeBodyCap(Route route) {
  switch (route) {
    case Route::Pair: return kMaxPairBodyBytes;
    case Route::Reveal: return kMaxRevealBodyBytes;
    case Route::Session: return kMaxSessionBodyBytes;
    case Route::LocalSetup: return kMaxLocalSetupBodyBytes;
    case Route::LocalUpdate: return kMaxUpdateBytes;
    case Route::HomeSetup: return kMaxLocalSetupBodyBytes;
    case Route::LocalLeave:
    case Route::HomeConnect:
    case Route::HomeCode:
    case Route::HomeDay:
    case Route::HomeLook:
    case Route::HomeForget: return kMaxPairBodyBytes;
    default: return 0;
  }
}

bool routeIsPost(Route route) { return routeBodyCap(route) > 0; }

HeadScreen screenRequestHead(const char* bytes, size_t length, bool timedOut, const HomeHosts* home) {
  const size_t window = length < kMaxRequestHeadBytes ? length : kMaxRequestHeadBytes;
  const size_t end = bytes ? headEnd(bytes, window) : 0;
  if (end == 0) {
    if (length >= kMaxRequestHeadBytes) return reject(431, "request_too_large");
    if (timedOut) return reject(408, "request_timeout");
    HeadScreen wait;
    wait.verdict = HeadVerdict::Wait;
    return wait;
  }
  const size_t headLength = end - 2;  // up to and including the CR LF of the last header line
  for (size_t i = 0; i < headLength; ++i) {
    const unsigned char c = static_cast<unsigned char>(bytes[i]);
    if (c == 0 || (c < 0x20 && c != '\r' && c != '\n' && c != '\t') || c == 0x7f) return reject(400, "bad_request");
    if (c == '\n' && (i == 0 || bytes[i - 1] != '\r')) return reject(400, "bad_request");  // bare LF
    if (c == '\r' && (i + 1 >= end || bytes[i + 1] != '\n')) return reject(400, "bad_request");  // bare CR
  }

  // Request line: METHOD SP target SP HTTP/1.x CR LF
  const char* line = bytes;
  const char* lineEnd = static_cast<const char*>(memchr(line, '\r', headLength));
  const size_t lineLength = static_cast<size_t>(lineEnd - line);
  const char* firstSpace = static_cast<const char*>(memchr(line, ' ', lineLength));
  if (!firstSpace) return reject(400, "bad_request");
  const char* target = firstSpace + 1;
  const char* secondSpace = static_cast<const char*>(memchr(target, ' ', static_cast<size_t>(lineEnd - target)));
  if (!secondSpace || secondSpace == target) return reject(400, "bad_request");
  const char* version = secondSpace + 1;
  const size_t versionLength = static_cast<size_t>(lineEnd - version);
  if (!equals(version, versionLength, "HTTP/1.1") && !equals(version, versionLength, "HTTP/1.0")) {
    return reject(400, "bad_request");
  }
  const size_t methodLength = static_cast<size_t>(firstSpace - line);
  const bool isGet = equals(line, methodLength, "GET");
  const bool isPost = equals(line, methodLength, "POST");
  const size_t targetLength = static_cast<size_t>(secondSpace - target);
  const char* query = static_cast<const char*>(memchr(target, '?', targetLength));
  const size_t pathLength = query ? static_cast<size_t>(query - target) : targetLength;
  const Route route = routeForPath(target, pathLength);
  if (route == Route::None || (route != Route::Root && isHomeRoute(route) != (home != nullptr))) {
    return reject(404, "not_found");
  }
  if (!isGet && !isPost) return reject(405, "method_not_allowed", route);
  if (isPost != routeIsPost(route)) return reject(405, "method_not_allowed", route);
  // N6: a POST body is never mixed with query arguments (`?plain=`).
  if (isPost && query) return reject(400, "bad_request", route);

  // Header lines: Name: value CR LF
  bool sawLength = false;
  bool expectContinue = false;
  const bool isLocal = route == Route::LocalInfo || route == Route::LocalSetup || route == Route::LocalUpdate ||
                       route == Route::LocalLeave;
  const char* wantedType = route == Route::LocalUpdate ? "application/octet-stream"
                           : isPost && (isLocal || home) ? "application/json"
                                                         : nullptr;
  bool hostOk = !isLocal && !home;
  const char* key = nullptr;
  size_t keyLength = 0;
  bool typeOk = !wantedType;
  long contentLength = 0;
  const char* cursor = lineEnd + 2;
  const char* headStop = bytes + headLength;
  while (cursor < headStop) {
    const char* crlf = static_cast<const char*>(memchr(cursor, '\r', static_cast<size_t>(headStop - cursor)));
    if (!crlf) return reject(400, "bad_request", route);
    const size_t length = static_cast<size_t>(crlf - cursor);
    const char* colon = static_cast<const char*>(memchr(cursor, ':', length));
    if (!colon || colon == cursor) return reject(400, "bad_request", route);
    const size_t nameLength = static_cast<size_t>(colon - cursor);
    for (size_t i = 0; i < nameLength; ++i) {
      if (cursor[i] == ' ' || cursor[i] == '\t') return reject(400, "bad_request", route);
    }
    const char* value = colon + 1;
    const char* valueEnd = crlf;
    while (value < valueEnd && (*value == ' ' || *value == '\t')) ++value;
    while (valueEnd > value && (valueEnd[-1] == ' ' || valueEnd[-1] == '\t')) --valueEnd;
    const size_t valueLength = static_cast<size_t>(valueEnd - value);
    if (equalsIgnoreCase(cursor, nameLength, "Content-Length")) {
      if (sawLength || valueLength == 0 || valueLength > 7) return reject(400, "bad_request", route);
      long parsed = 0;
      for (size_t i = 0; i < valueLength; ++i) {
        if (value[i] < '0' || value[i] > '9') return reject(400, "bad_request", route);
        parsed = parsed * 10 + (value[i] - '0');
      }
      sawLength = true;
      contentLength = parsed;
    } else if (equalsIgnoreCase(cursor, nameLength, "Transfer-Encoding")) {
      return reject(400, "bad_request", route);  // no chunked bodies
    } else if (equalsIgnoreCase(cursor, nameLength, "Expect")) {
      if (!equalsIgnoreCase(value, valueLength, "100-continue")) return reject(400, "bad_request", route);
      expectContinue = true;
    } else if (equalsIgnoreCase(cursor, nameLength, "Content-Type")) {
      if (startsWithIgnoreCase(value, valueLength, "multipart/")) return reject(415, "unsupported_media_type", route);
      if (wantedType) typeOk = equalsIgnoreCase(value, valueLength, wantedType);
    } else if (home && equalsIgnoreCase(cursor, nameLength, "Host")) {
      hostOk = equalsIgnoreCase(value, valueLength, home->name) || equals(value, valueLength, home->address);
    } else if (isLocal && equalsIgnoreCase(cursor, nameLength, "Host")) {
      hostOk = equals(value, valueLength, kHotspotHost);
    } else if (home && equalsIgnoreCase(cursor, nameLength, "X-AddOne-Key")) {
      key = value;
      keyLength = valueLength;
    }
    cursor = crlf + 2;
  }
  if (!hostOk) return reject(403, "wrong_host", route);
  if (!typeOk) return reject(415, "unsupported_media_type", route);
  if (isGet && contentLength != 0) return reject(400, "bad_request", route);
  if (isPost && contentLength > static_cast<long>(routeBodyCap(route))) {
    return reject(413, "request_too_large", route);
  }
  HeadScreen pass;
  pass.verdict = HeadVerdict::Pass;
  pass.route = route;
  pass.contentLength = contentLength;
  pass.headBytes = end;
  if (key && keyLength > 0) {
    pass.keyOffset = static_cast<size_t>(key - bytes);
    pass.keyLength = keyLength;
  }
  if (query) {
    pass.queryOffset = static_cast<size_t>(query + 1 - bytes);
    pass.queryLength = targetLength - pathLength - 1;
  }
  pass.expectContinue = expectContinue && isPost && contentLength > 0;
  return pass;
}

void BodyBuffer::start(long declaredLength, size_t cap, uint32_t nowMs) {
  wipe();
  startedMs_ = nowMs;
  if (declaredLength <= 0) {
    state_ = State::Complete;
    return;
  }
  if (cap > kMaxBodyBytes) cap = kMaxBodyBytes;
  if (static_cast<unsigned long>(declaredLength) > cap) {
    state_ = State::TooLarge;
    return;
  }
  expected_ = static_cast<size_t>(declaredLength);
  state_ = State::Reading;
}

size_t BodyBuffer::wanted() const { return state_ == State::Reading ? expected_ - length_ : 0; }

void BodyBuffer::commit(size_t length) {
  if (state_ != State::Reading) return;
  if (length > expected_ - length_) {
    state_ = State::TooLarge;  // never more than asked for; refuse rather than guess
    return;
  }
  length_ += length;
  if (length_ == expected_) {
    data_[length_] = '\0';
    state_ = State::Complete;
  }
}

void BodyBuffer::abandon() {
  if (state_ == State::Reading) state_ = State::Incomplete;
}

bool BodyBuffer::deadlinePassed(uint32_t nowMs) const {
  return static_cast<uint32_t>(nowMs - startedMs_) >= kBodyDeadlineMs;
}

void BodyBuffer::wipe() {
  PairingCore::wipe(data_, sizeof(data_));
  length_ = 0;
  expected_ = 0;
  state_ = State::Idle;
}

bool BodyBuffer::clear() const {
  uint8_t any = 0;
  for (size_t i = 0; i < sizeof(data_); ++i) any |= static_cast<uint8_t>(data_[i]);
  return any == 0;
}

// --- Exchange ---------------------------------------------------------------------

void Exchange::begin(uint32_t nowMs, const HomeHosts* home) {
  end();
  home_ = home;
  pickedUpMs_ = nowMs;
  phase_ = Phase::Head;
}

char* Exchange::space() {
  if (phase_ == Phase::Head) return head_ + headLength_;
  if (phase_ == Phase::Body) return body_.tail();
  return nullptr;
}

size_t Exchange::spaceLength() const {
  if (phase_ == Phase::Head) return sizeof(head_) - headLength_;
  if (phase_ == Phase::Body) return body_.wanted();
  return 0;
}

void Exchange::refuse_(int status, const char* error) {
  refuseStatus_ = status;
  refuseError_ = error;
  phase_ = Phase::Refused;
  // Nothing of the request is needed any more.
  PairingCore::wipe(head_, sizeof(head_));
  headLength_ = 0;
  body_.wipe();
}

void Exchange::received(size_t length, uint32_t nowMs) {
  if (length > spaceLength()) {
    refuse_(400, "bad_request");  // the caller wrote past space(): never trust it
    return;
  }
  if (phase_ == Phase::Head) {
    headLength_ += length;
    headArrived_(nowMs);
  } else if (phase_ == Phase::Body) {
    continueDue_ = false;  // the body is coming anyway
    body_.commit(length);
    if (body_.state() == BodyBuffer::State::Complete) phase_ = Phase::Ready;
  }
}

void Exchange::headArrived_(uint32_t nowMs) {
  const HeadScreen screen = screenRequestHead(head_, headLength_, false, home_);
  if (screen.verdict == HeadVerdict::Wait) return;
  if (screen.verdict == HeadVerdict::Reject) {
    screen_.route = screen.route;
    refuse_(screen.status, screen.error);
    return;
  }
  screen_ = screen;
  if (!routeIsPost(screen.route)) {
    phase_ = Phase::Ready;
    return;
  }
  (void)nowMs;
  // Bytes read past the head are the start of the body.
  size_t extra = headLength_ - screen.headBytes;
  const bool stream = screen.route == Route::LocalUpdate;
  const long length = stream && static_cast<long>(extra) < screen.contentLength ? static_cast<long>(extra)
                                                                                : screen.contentLength;
  body_.start(length, routeBodyCap(screen.route), pickedUpMs_);  // one deadline from pickup
  if (body_.state() == BodyBuffer::State::Reading && extra > 0) {
    const size_t take = extra < body_.wanted() ? extra : body_.wanted();
    memcpy(body_.tail(), head_ + screen.headBytes, take);
    body_.commit(take);
    extra -= take;
  }
  // The body bytes no longer live in the head buffer (a v1 password), and
  // bytes past Content-Length are dropped: one request per connection.
  (void)extra;
  PairingCore::wipe(head_ + screen.headBytes, sizeof(head_) - screen.headBytes);
  headLength_ = screen.headBytes;
  switch (body_.state()) {
    case BodyBuffer::State::Complete:
      phase_ = stream ? Phase::Stream : Phase::Ready;
      continueDue_ = stream && screen.expectContinue && extra == 0 && body_.length() == 0;
      return;
    case BodyBuffer::State::Reading:
      phase_ = Phase::Body;
      continueDue_ = screen.expectContinue && body_.length() == 0;
      return;
    case BodyBuffer::State::TooLarge:
    default:
      refuse_(413, "request_too_large");
      return;
  }
}

void Exchange::tick(uint32_t nowMs) {
  if (phase_ == Phase::Head && static_cast<uint32_t>(nowMs - pickedUpMs_) >= kHeadDeadlineMs) {
    refuse_(408, "request_timeout");
  } else if (phase_ == Phase::Body && static_cast<uint32_t>(nowMs - pickedUpMs_) >= kRequestDeadlineMs) {
    refuse_(408, "request_timeout");
  }
}

bool Exchange::takeContinue() {
  const bool due = continueDue_ && (phase_ == Phase::Body || phase_ == Phase::Stream);
  continueDue_ = false;
  return due;
}

void Exchange::refusal(Response& out) const {
  refuseRequest(screen_.route, refuseStatus_ ? refuseStatus_ : 400, refuseError_, out);
}

void Exchange::end() {
  PairingCore::wipe(head_, sizeof(head_));
  headLength_ = 0;
  body_.wipe();
  screen_ = HeadScreen();
  phase_ = Phase::Idle;
  continueDue_ = false;
  refuseStatus_ = 0;
  refuseError_ = nullptr;
  pickedUpMs_ = 0;
  home_ = nullptr;
}

bool Exchange::clear() const {
  uint8_t any = 0;
  for (size_t i = 0; i < sizeof(head_); ++i) any |= static_cast<uint8_t>(head_[i]);
  return any == 0 && body_.clear();
}

bool Exchange::headHoldsNoBody() const {
  uint8_t any = 0;
  for (size_t i = headLength_; i < sizeof(head_); ++i) any |= static_cast<uint8_t>(head_[i]);
  return any == 0;
}

const char* statusText(int status) {
  switch (status) {
    case 100: return "Continue";
    case 200: return "OK";
    case 400: return "Bad Request";
    case 401: return "Unauthorized";
    case 403: return "Forbidden";
    case 404: return "Not Found";
    case 405: return "Method Not Allowed";
    case 408: return "Request Timeout";
    case 409: return "Conflict";
    case 410: return "Gone";
    case 413: return "Payload Too Large";
    case 415: return "Unsupported Media Type";
    case 429: return "Too Many Requests";
    case 431: return "Request Header Fields Too Large";
    case 500: return "Internal Server Error";
    case 503: return "Service Unavailable";
    default: return "Error";
  }
}

size_t formatResponseHead(char* out, size_t capacity, int status, const char* contentType, size_t contentLength,
                          bool gzip) {
  const int written = snprintf(out, capacity,
                               "HTTP/1.1 %d %s\r\nContent-Type: %s\r\n%sContent-Length: %u\r\nConnection: close\r\n\r\n",
                               status, statusText(status), contentType ? contentType : "application/json",
                               gzip ? "Content-Encoding: gzip\r\n" : "",
                               static_cast<unsigned>(contentLength));
  if (written <= 0 || static_cast<size_t>(written) >= capacity) {
    if (capacity > 0) out[0] = '\0';
    return 0;
  }
  return static_cast<size_t>(written);
}

bool parseStatusQuery(const char* query,
                      size_t length,
                      const char*& pairId,
                      size_t& pairIdLength,
                      const char*& nonce,
                      size_t& nonceLength) {
  pairId = nullptr;
  nonce = nullptr;
  pairIdLength = 0;
  nonceLength = 0;
  if (length == 0) return true;
  if (query == nullptr || length > kMaxStatusQueryBytes) return false;
  size_t parts = 0;
  size_t start = 0;
  while (start <= length) {
    const char* amp = static_cast<const char*>(memchr(query + start, '&', length - start));
    const size_t stop = amp ? static_cast<size_t>(amp - query) : length;
    if (++parts > kMaxStatusQueryParts) return false;
    const char* part = query + start;
    const size_t partLength = stop - start;
    const char* eq = static_cast<const char*>(memchr(part, '=', partLength));
    if (!eq) return false;  // also an empty part ("&&")
    for (size_t i = 0; i < partLength; ++i) {
      if (part[i] == '%' || part[i] == '+') return false;
    }
    const size_t keyLength = static_cast<size_t>(eq - part);
    const char* value = eq + 1;
    const size_t valueLength = partLength - keyLength - 1;
    if (equals(part, keyLength, "pair_id")) {
      if (pairId) return false;
      pairId = value;
      pairIdLength = valueLength;
    } else if (equals(part, keyLength, "nonce")) {
      if (nonce) return false;
      nonce = value;
      nonceLength = valueLength;
    }
    if (!amp) break;
    start = stop + 1;
  }
  return true;
}

NetworksAnswer networksAnswer(bool hasCache, uint32_t cacheAgeMs, bool pairingBusy) {
  if (pairingBusy) return hasCache ? NetworksAnswer::Cache : NetworksAnswer::Unavailable;
  return (hasCache && cacheAgeMs < kNetworksCacheMs) ? NetworksAnswer::Cache : NetworksAnswer::Scan;
}

bool appendJsonEscaped(char* out, size_t capacity, size_t& at, const char* text, size_t length) {
  static const char kHex[] = "0123456789abcdef";
  size_t pos = at;
  for (size_t i = 0; i < length; ++i) {
    const unsigned char c = static_cast<unsigned char>(text[i]);
    char escaped[7];
    size_t n = 0;
    if (c == '"' || c == '\\') {
      escaped[n++] = '\\';
      escaped[n++] = static_cast<char>(c);
    } else if (c == '\n') {
      escaped[n++] = '\\';
      escaped[n++] = 'n';
    } else if (c == '\r') {
      escaped[n++] = '\\';
      escaped[n++] = 'r';
    } else if (c == '\t') {
      escaped[n++] = '\\';
      escaped[n++] = 't';
    } else if (c < 0x20) {
      escaped[n++] = '\\';
      escaped[n++] = 'u';
      escaped[n++] = '0';
      escaped[n++] = '0';
      escaped[n++] = kHex[c >> 4];
      escaped[n++] = kHex[c & 0x0f];
    } else {
      escaped[n++] = static_cast<char>(c);
    }
    if (pos + n + 1 > capacity) return false;
    memcpy(out + pos, escaped, n);
    pos += n;
  }
  if (pos + 1 > capacity) return false;
  out[pos] = '\0';
  at = pos;
  return true;
}

namespace {
bool appendText(char* out, size_t capacity, size_t& at, const char* text) {
  const size_t n = strlen(text);
  if (at + n + 1 > capacity) return false;
  memcpy(out + at, text, n + 1);
  at += n;
  return true;
}
}  // namespace

size_t writeNetworksJson(ScannedNetwork* networks, size_t count, char* out, size_t capacity, size_t* listed) {
  if (listed) *listed = 0;
  if (capacity > kMaxNetworksJsonBytes + 1) capacity = kMaxNetworksJsonBytes + 1;
  // Strongest first (insertion sort: stable, scan sizes are small).
  for (size_t i = 1; i < count; ++i) {
    ScannedNetwork moving = networks[i];
    size_t j = i;
    while (j > 0 && networks[j - 1].rssi < moving.rssi) {
      networks[j] = networks[j - 1];
      --j;
    }
    networks[j] = moving;
  }
  static const char kOpen[] = "{\"schema_version\":1,\"networks\":[";
  static const char kClose[] = "]}";
  size_t at = 0;
  if (capacity < sizeof(kOpen) + sizeof(kClose) - 1 || !appendText(out, capacity, at, kOpen)) {
    if (capacity > 0) out[0] = '\0';
    return 0;
  }
  const size_t limit = capacity - (sizeof(kClose) - 1);  // room kept for "]}"
  size_t written = 0;
  for (size_t i = 0; i < count && written < kMaxListedNetworks; ++i) {
    const ScannedNetwork& net = networks[i];
    const size_t ssidLength = net.ssidLength < kMaxSsidBytes ? net.ssidLength : kMaxSsidBytes;
    if (ssidLength == 0) continue;
    bool duplicate = false;  // a stronger one with this name is already listed
    for (size_t k = 0; k < i && !duplicate; ++k) {
      const size_t other = networks[k].ssidLength < kMaxSsidBytes ? networks[k].ssidLength : kMaxSsidBytes;
      duplicate = other == ssidLength && memcmp(networks[k].ssid, net.ssid, ssidLength) == 0;
    }
    if (duplicate) continue;
    const size_t mark = at;
    char rssi[64];
    snprintf(rssi, sizeof(rssi), "\",\"rssi\":%d,\"secure\":%s,\"auth_mode\":\"", net.rssi,
             net.secure ? "true" : "false");
    const char* authMode = net.authMode ? net.authMode : "";
    const bool fits = (written == 0 || appendText(out, limit, at, ",")) && appendText(out, limit, at, "{\"ssid\":\"") &&
                      appendJsonEscaped(out, limit, at, net.ssid, ssidLength) && appendText(out, limit, at, rssi) &&
                      appendJsonEscaped(out, limit, at, authMode, strlen(authMode)) &&
                      appendText(out, limit, at, "\"}");
    if (!fits) {
      at = mark;  // this one does not fit: the list ends before it
      out[at] = '\0';
      break;
    }
    ++written;
  }
  appendText(out, capacity, at, kClose);  // room was kept
  if (listed) *listed = written;
  return at;
}

void refuseRequest(Route route, int status, const char* error, Response& out) {
  const char* name = error ? error : reasonPhrase(status);
  if (route == Route::Session) {
    sessionResponse(status, false, "retry", false, "The request was refused. Try again.", name, out);
    return;
  }
  Writer writer(out.body, sizeof(out.body));
  writer.str("error", name);
  finish(writer, status, out);
}

void refuseBody(Route route, BodyBuffer::State state, Response& out) {
  if (state == BodyBuffer::State::TooLarge) {
    refuseRequest(route, 413, "request_too_large", out);
  } else {
    refuseRequest(route, 408, "request_timeout", out);
  }
}

// --- Endpoint ----------------------------------------------------------------------

Endpoint::Endpoint(PairingCore::Core& core, Board& board, Log& log) : core_(core), board_(board), log_(log) {
  wipeScratch_();
}

Endpoint::~Endpoint() { wipeScratch_(); }

void Endpoint::wipeScratch_() {
  PairingCore::wipe(ct_, sizeof(ct_));
  PairingCore::wipe(plain_, sizeof(plain_));
  PairingCore::wipe(&request_, sizeof(request_));
}

bool Endpoint::scratchClear() const {
  uint8_t any = 0;
  for (size_t i = 0; i < sizeof(ct_); ++i) any |= ct_[i];
  for (size_t i = 0; i < sizeof(plain_); ++i) any |= plain_[i];
  const uint8_t* request = reinterpret_cast<const uint8_t*>(&request_);
  for (size_t i = 0; i < sizeof(request_); ++i) any |= request[i];
  return any == 0;
}

void Endpoint::syncUid_() {
  char uid[PairingCore::kMaxUidBytes + 1];
  const size_t length = board_.hardwareUid(uid, sizeof(uid));
  if (length > 0 && length <= PairingCore::kMaxUidBytes) {
    core_.setHardwareUid(uid, length);  // ends a pairing only if the ID changed
  }
}

bool Endpoint::pairingBusy() {
  const PairingCore::Display display = core_.display();
  return display != PairingCore::Display::Idle && display != PairingCore::Display::Ready;
}

size_t Endpoint::writeInfoFields(char* out, size_t capacity) {
  syncUid_();
  const int written = snprintf(out, capacity, ",\"pairing_scheme\":\"%s\",\"pair_ready\":%s", PairingCore::kScheme,
                               core_.pairReady() ? "true" : "false");
  if (written < 0 || static_cast<size_t>(written) >= capacity) {
    if (capacity > 0) out[0] = '\0';
    return 0;
  }
  return static_cast<size_t>(written);
}

void Endpoint::pair(const char* body, size_t length, Response& out) {
  syncUid_();
  Field commit{"commit", ProvisioningCodec::JsonType::Container, nullptr, nullptr, false};
  uint8_t commitBytes[PairingCore::kDigestBytes];
  size_t commitLength = 0;
  if (!readFields(body, length, kMaxPairBodyBytes, &commit, 1) ||
      !decodeField(commit, commitBytes, sizeof(commitBytes), commitLength)) {
    log_.line("pairing: pair request malformed");
    errorResponse(Error::BadRequest, out);
    return;
  }
  PairingCore::PairAnswer answer;
  const Error error = core_.pair(commitBytes, commitLength, answer);
  PairingCore::wipe(commitBytes, sizeof(commitBytes));
  if (error != Error::Ok) {
    logError(log_, "pairing: pair refused", error);
    errorResponse(error, out);
    return;
  }
  Writer writer(out.body, sizeof(out.body));
  writer.str("pair_id", answer.pairId);
  writer.bytes("board_pub", answer.boardPub, sizeof(answer.boardPub));
  writer.bytes("nb", answer.nb, sizeof(answer.nb));
  finish(writer, 200, out);
  PairingCore::wipe(&answer, sizeof(answer));
  log_.line("pairing: pair answered");
}

void Endpoint::reveal(const char* body, size_t length, Response& out) {
  Field fields[3] = {
      {"pair_id", ProvisioningCodec::JsonType::Container, nullptr, nullptr, false},
      {"app_pub", ProvisioningCodec::JsonType::Container, nullptr, nullptr, false},
      {"na", ProvisioningCodec::JsonType::Container, nullptr, nullptr, false},
  };
  // Wrong lengths go to the core (it refuses and ends the pairing); only what
  // cannot be represented is refused here, changing nothing.
  uint8_t appPub[PairingCore::kPointBytes + 31];
  uint8_t na[PairingCore::kNonceBytes + 16];
  size_t appPubLength = 0;
  size_t naLength = 0;
  if (!readFields(body, length, kMaxRevealBodyBytes, fields, 3) || !isString(fields[0]) ||
      !decodeField(fields[1], appPub, sizeof(appPub), appPubLength) ||
      !decodeField(fields[2], na, sizeof(na), naLength)) {
    log_.line("pairing: reveal malformed");
    errorResponse(Error::BadRequest, out);
    return;
  }
  const Error error =
      core_.reveal(fields[0].begin, spanLength(fields[0]), appPub, appPubLength, na, naLength);
  PairingCore::wipe(appPub, sizeof(appPub));
  PairingCore::wipe(na, sizeof(na));
  if (error != Error::Ok) {
    // Design 3.2: on a mismatch or a bad point only "pairing refused".
    if (error == Error::Refused) {
      log_.line("pairing refused");
    } else {
      logError(log_, "pairing: reveal refused", error);
    }
    errorResponse(error, out);
    return;
  }
  Writer writer(out.body, sizeof(out.body));
  writer.strN("pair_id", fields[0].begin, spanLength(fields[0]));  // the current pair_id: shaped
  writer.str("status", PairingCore::statusWireName(PairingCore::Status::Pending));
  finish(writer, 200, out);
  log_.line("pairing: reveal accepted");
}

void Endpoint::status(const char* pairId, size_t pairIdLength, const char* nonce, size_t nonceLength, Response& out) {
  uint8_t nonceBytes[PairingCore::kNonceBytes + 16];
  size_t nonceBytesLength = 0;
  // A pair_id that is not shaped is never echoed back (it is query text).
  if (pairId == nullptr || nonce == nullptr || !PairingCore::isPairIdShape(pairId, pairIdLength) ||
      !PairingCore::base64urlDecode(nonce, nonceLength, nonceBytes, sizeof(nonceBytes), nonceBytesLength)) {
    errorResponse(Error::BadRequest, out);
    return;
  }
  PairingCore::Status status = PairingCore::Status::None;
  uint8_t mac[PairingCore::kDigestBytes];
  bool hasMac = false;
  const Error error =
      core_.authenticatedStatus(pairId, pairIdLength, nonceBytes, nonceBytesLength, status, mac, hasMac);
  PairingCore::wipe(nonceBytes, sizeof(nonceBytes));
  if (error != Error::Ok) {
    PairingCore::wipe(mac, sizeof(mac));
    errorResponse(error, out);
    return;
  }
  Writer writer(out.body, sizeof(out.body));
  writer.strN("pair_id", pairId, pairIdLength);
  writer.str("status", PairingCore::statusWireName(status));
  if (hasMac) writer.bytes("mac", mac, sizeof(mac));
  PairingCore::wipe(mac, sizeof(mac));
  finish(writer, 200, out);
}

void Endpoint::session(const char* body, size_t length, Response& out) {
  if (body == nullptr || length == 0) {
    sessionResponse(400, false, "retry", false, "Provisioning payload missing.", nullptr, out);
    return;
  }
  if (sessionSchema(body, length) == Schema::V2) {
    sessionV2_(body, length, out);
    return;
  }
  // Design 3.3: anything but an encrypted body, on a board that is not set
  // up, is refused unread.
  if (!board_.boardSetUp()) {
    log_.line("setup over the hotspot: plaintext refused (pairing required)");
    pairingRequired(out);
    return;
  }
  sessionV1_(body, length, out);
}

void Endpoint::sessionV1_(const char* body, size_t length, Response& out) {
  const ProvisioningCodec::Error error = ProvisioningCodec::parseProvision(body, length, request_);
  if (error != ProvisioningCodec::Error::None) {
    PairingCore::wipe(&request_, sizeof(request_));
    sessionResponse(400, false, "retry", false, ProvisioningCodec::errorMessage(error), nullptr, out);
    return;
  }
  if (!board_.provisioningAvailable()) {
    PairingCore::wipe(&request_, sizeof(request_));
    notAvailable(out);
    return;
  }
  submit_(ProvisioningCore::Source::PlaintextHotspot, out);
}

void Endpoint::sessionV2_(const char* body, size_t length, Response& out) {
  Field fields[3] = {
      {"pair_id", ProvisioningCodec::JsonType::Container, nullptr, nullptr, false},
      {"nonce", ProvisioningCodec::JsonType::Container, nullptr, nullptr, false},
      {"ct", ProvisioningCodec::JsonType::Container, nullptr, nullptr, false},
  };
  uint8_t nonce[PairingCore::kGcmNonceBytes + 16];
  size_t nonceLength = 0;
  size_t ctLength = 0;
  if (!readFields(body, length, kMaxSessionV2BodyBytes, fields, 3) || !isString(fields[0]) ||
      !decodeField(fields[1], nonce, sizeof(nonce), nonceLength) ||
      !decodeField(fields[2], ct_, sizeof(ct_), ctLength)) {
    PairingCore::wipe(ct_, sizeof(ct_));
    log_.line("pairing: session malformed");
    errorResponse(Error::BadRequest, out);
    return;
  }
  // Not during an update check or a reset: answered before anything is
  // decrypted, so the confirmed pairing keeps its send window.
  if (!board_.provisioningAvailable()) {
    PairingCore::wipe(ct_, sizeof(ct_));
    notAvailable(out);
    return;
  }
  size_t plainLength = 0;
  const Error error = core_.openSession(fields[0].begin, spanLength(fields[0]), nonce, nonceLength, ct_, ctLength,
                                        plain_, sizeof(plain_), plainLength);
  PairingCore::wipe(ct_, sizeof(ct_));
  PairingCore::wipe(nonce, sizeof(nonce));
  if (error != Error::Ok) {
    PairingCore::wipe(plain_, sizeof(plain_));
    logError(log_, "pairing: session refused", error);
    errorResponse(error, out);
    return;
  }
  log_.line("pairing: session opened");
  // The same codec and the same path as a plaintext body or USB setup_provision.
  const ProvisioningCodec::Error codecError =
      ProvisioningCodec::parseProvision(reinterpret_cast<const char*>(plain_), plainLength, request_);
  PairingCore::wipe(plain_, sizeof(plain_));
  if (codecError != ProvisioningCodec::Error::None) {
    PairingCore::wipe(&request_, sizeof(request_));
    log_.line("pairing: session payload invalid");
    sessionResponse(400, false, "retry", false, ProvisioningCodec::errorMessage(codecError), "session_invalid", out);
    return;
  }
  submit_(ProvisioningCore::Source::PairedHotspot, out);
}

void Endpoint::submit_(ProvisioningCore::Source source, Response& out) {
  const SubmitResult result = board_.submit(request_, source);
  PairingCore::wipe(&request_, sizeof(request_));
  switch (result) {
    case SubmitResult::Accepted:
      sessionResponse(200, true, "connect_to_cloud", true, "Provisioning accepted.", nullptr, out);
      return;
    case SubmitResult::Busy:
      sessionResponse(409, false, "retry", false, "The board is being set up from another device. Try again later.",
                      "busy", out);
      return;
    case SubmitResult::PairingRequired:
      pairingRequired(out);
      return;
    case SubmitResult::StorageFailed:
      sessionResponse(500, false, "retry", false, "Failed to persist onboarding claim.", "storage_failed", out);
      return;
    case SubmitResult::NotAvailable:
    default:
      notAvailable(out);
      return;
  }
}

} // namespace PairingHttp
