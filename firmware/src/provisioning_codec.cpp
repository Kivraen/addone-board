#include "provisioning_codec.h"

#include <stdio.h>
#include <string.h>

namespace ProvisioningCodec {
namespace {

// --- A small strict JSON reader: walks the members of one top-level object.

constexpr int kMaxDepth = 8;
constexpr size_t kMaxKeyBytes = 32;

enum class ValueType : uint8_t { String, Number, Literal, Container };

struct Span {
  const char* begin;
  const char* end;
};

struct Cursor {
  const char* at;
  const char* end;
};

void skipSpace(Cursor& c) {
  while (c.at < c.end && (*c.at == ' ' || *c.at == '\t' || *c.at == '\n' || *c.at == '\r')) {
    ++c.at;
  }
}

bool isHex(char ch) {
  return (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F');
}

int hexValue(char ch) {
  if (ch >= '0' && ch <= '9') return ch - '0';
  if (ch >= 'a' && ch <= 'f') return ch - 'a' + 10;
  return ch - 'A' + 10;
}

// Leaves `c` after the closing quote; `raw` is the content between the quotes.
bool scanString(Cursor& c, Span& raw) {
  if (c.at >= c.end || *c.at != '"') return false;
  ++c.at;
  raw.begin = c.at;
  while (c.at < c.end) {
    const unsigned char ch = static_cast<unsigned char>(*c.at);
    if (ch == '"') {
      raw.end = c.at;
      ++c.at;
      return true;
    }
    if (ch < 0x20) return false;
    if (ch == '\\') {
      ++c.at;
      if (c.at >= c.end) return false;
      const char esc = *c.at;
      if (esc == 'u') {
        for (int i = 1; i <= 4; ++i) {
          if (c.at + i >= c.end || !isHex(c.at[i])) return false;
        }
        c.at += 4;
      } else if (!strchr("\"\\/bfnrt", esc) || esc == '\0') {
        return false;
      }
    }
    ++c.at;
  }
  return false;
}

bool scanNumber(Cursor& c) {
  const char* start = c.at;
  if (c.at < c.end && *c.at == '-') ++c.at;
  if (c.at >= c.end) return false;
  if (*c.at == '0') {
    ++c.at;
  } else if (*c.at >= '1' && *c.at <= '9') {
    while (c.at < c.end && *c.at >= '0' && *c.at <= '9') ++c.at;
  } else {
    return false;
  }
  if (c.at < c.end && *c.at == '.') {
    ++c.at;
    const char* digits = c.at;
    while (c.at < c.end && *c.at >= '0' && *c.at <= '9') ++c.at;
    if (c.at == digits) return false;
  }
  if (c.at < c.end && (*c.at == 'e' || *c.at == 'E')) {
    ++c.at;
    if (c.at < c.end && (*c.at == '+' || *c.at == '-')) ++c.at;
    const char* digits = c.at;
    while (c.at < c.end && *c.at >= '0' && *c.at <= '9') ++c.at;
    if (c.at == digits) return false;
  }
  return c.at > start;
}

bool scanLiteral(Cursor& c, const char* word) {
  const size_t n = strlen(word);
  if (static_cast<size_t>(c.end - c.at) < n || strncmp(c.at, word, n) != 0) return false;
  c.at += n;
  return true;
}

bool scanValue(Cursor& c, int depth, ValueType& type, Span& span);

bool scanContainer(Cursor& c, int depth) {
  if (depth > kMaxDepth) return false;
  const char open = *c.at;
  const char close = open == '{' ? '}' : ']';
  ++c.at;
  skipSpace(c);
  if (c.at < c.end && *c.at == close) {
    ++c.at;
    return true;
  }
  while (c.at < c.end) {
    if (open == '{') {
      Span key;
      if (!scanString(c, key)) return false;
      skipSpace(c);
      if (c.at >= c.end || *c.at != ':') return false;
      ++c.at;
      skipSpace(c);
    }
    ValueType type;
    Span span;
    if (!scanValue(c, depth + 1, type, span)) return false;
    skipSpace(c);
    if (c.at >= c.end) return false;
    if (*c.at == ',') {
      ++c.at;
      skipSpace(c);
      continue;
    }
    if (*c.at == close) {
      ++c.at;
      return true;
    }
    return false;
  }
  return false;
}

bool scanValue(Cursor& c, int depth, ValueType& type, Span& span) {
  if (c.at >= c.end) return false;
  span.begin = c.at;
  const char ch = *c.at;
  bool ok = false;
  if (ch == '"') {
    type = ValueType::String;
    ok = scanString(c, span);
    return ok;
  }
  if (ch == '{' || ch == '[') {
    type = ValueType::Container;
    ok = scanContainer(c, depth);
  } else if (ch == 't') {
    type = ValueType::Literal;
    ok = scanLiteral(c, "true");
  } else if (ch == 'f') {
    type = ValueType::Literal;
    ok = scanLiteral(c, "false");
  } else if (ch == 'n') {
    type = ValueType::Literal;
    ok = scanLiteral(c, "null");
  } else {
    type = ValueType::Number;
    ok = scanNumber(c);
  }
  span.end = c.at;
  return ok;
}

enum class Decode : uint8_t { Ok, TooLong, Invalid };

void putUtf8(uint32_t cp, char* out, size_t& n) {
  if (cp < 0x80) {
    out[n++] = static_cast<char>(cp);
  } else if (cp < 0x800) {
    out[n++] = static_cast<char>(0xC0 | (cp >> 6));
    out[n++] = static_cast<char>(0x80 | (cp & 0x3F));
  } else if (cp < 0x10000) {
    out[n++] = static_cast<char>(0xE0 | (cp >> 12));
    out[n++] = static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
    out[n++] = static_cast<char>(0x80 | (cp & 0x3F));
  } else {
    out[n++] = static_cast<char>(0xF0 | (cp >> 18));
    out[n++] = static_cast<char>(0x80 | ((cp >> 12) & 0x3F));
    out[n++] = static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
    out[n++] = static_cast<char>(0x80 | (cp & 0x3F));
  }
}

uint32_t read4Hex(const char* p) {
  return static_cast<uint32_t>((hexValue(p[0]) << 12) | (hexValue(p[1]) << 8) | (hexValue(p[2]) << 4) | hexValue(p[3]));
}

// Decodes an already scanned string into `out` (NUL-terminated, at most
// `maxBytes` bytes). A NUL character or a lone surrogate is Invalid.
Decode decodeString(const Span& raw, char* out, size_t maxBytes, size_t& outLength) {
  size_t n = 0;
  char scratch[4];
  for (const char* p = raw.begin; p < raw.end;) {
    size_t chunk = 0;
    if (*p != '\\') {
      scratch[chunk++] = *p++;
    } else {
      const char esc = p[1];
      p += 2;
      switch (esc) {
        case '"': scratch[chunk++] = '"'; break;
        case '\\': scratch[chunk++] = '\\'; break;
        case '/': scratch[chunk++] = '/'; break;
        case 'b': scratch[chunk++] = '\b'; break;
        case 'f': scratch[chunk++] = '\f'; break;
        case 'n': scratch[chunk++] = '\n'; break;
        case 'r': scratch[chunk++] = '\r'; break;
        case 't': scratch[chunk++] = '\t'; break;
        case 'u': {
          uint32_t cp = read4Hex(p);
          p += 4;
          if (cp >= 0xDC00 && cp <= 0xDFFF) return Decode::Invalid;
          if (cp >= 0xD800 && cp <= 0xDBFF) {
            if (raw.end - p < 6 || p[0] != '\\' || p[1] != 'u') return Decode::Invalid;
            const uint32_t low = read4Hex(p + 2);
            if (low < 0xDC00 || low > 0xDFFF) return Decode::Invalid;
            p += 6;
            cp = 0x10000 + ((cp - 0xD800) << 10) + (low - 0xDC00);
          }
          if (cp == 0) return Decode::Invalid;
          putUtf8(cp, scratch, chunk);
          break;
        }
        default:
          return Decode::Invalid;
      }
    }
    if (n + chunk > maxBytes) {
      out[0] = '\0';
      outLength = 0;
      return Decode::TooLong;
    }
    memcpy(out + n, scratch, chunk);
    n += chunk;
  }
  out[n] = '\0';
  outLength = n;
  return Decode::Ok;
}

typedef bool (*MemberFn)(void* context, const char* key, ValueType type, const Span& span);

// False when the input is not exactly one JSON object (whitespace around it
// allowed), or when `onMember` returns false.
bool forEachMember(const char* json, size_t length, MemberFn onMember, void* context) {
  if (!json) return false;
  Cursor c{json, json + length};
  skipSpace(c);
  if (c.at >= c.end || *c.at != '{') return false;
  ++c.at;
  skipSpace(c);
  bool closed = false;
  if (c.at < c.end && *c.at == '}') {
    ++c.at;
    closed = true;
  }
  while (!closed && c.at < c.end) {
    Span rawKey;
    if (!scanString(c, rawKey)) return false;
    char key[kMaxKeyBytes + 1];
    size_t keyLength = 0;
    const Decode keyStatus = decodeString(rawKey, key, kMaxKeyBytes, keyLength);
    if (keyStatus == Decode::Invalid) return false;
    if (keyStatus == Decode::TooLong) key[0] = '\0';  // longer than any key we read
    skipSpace(c);
    if (c.at >= c.end || *c.at != ':') return false;
    ++c.at;
    skipSpace(c);
    ValueType type;
    Span span;
    if (!scanValue(c, 1, type, span)) return false;
    if (key[0] != '\0' && !onMember(context, key, type, span)) return false;
    skipSpace(c);
    if (c.at >= c.end) return false;
    if (*c.at == ',') {
      ++c.at;
      skipSpace(c);
      continue;
    }
    if (*c.at == '}') {
      ++c.at;
      closed = true;
      break;
    }
    return false;
  }
  if (!closed) return false;
  skipSpace(c);
  return c.at == c.end;
}

// --- Field rules

bool isPrintableAscii(const char* text) {
  for (const char* p = text; *p; ++p) {
    const unsigned char ch = static_cast<unsigned char>(*p);
    if (ch < 0x20 || ch > 0x7E) return false;
  }
  return true;
}

bool hasControlCharacter(const char* text) {
  for (const char* p = text; *p; ++p) {
    const unsigned char ch = static_cast<unsigned char>(*p);
    if (ch < 0x20 || ch == 0x7F) return true;
  }
  return false;
}

bool isUuidShaped(const char* text, size_t length) {
  if (length != kSessionIdChars) return false;
  for (size_t i = 0; i < length; ++i) {
    const bool dash = i == 8 || i == 13 || i == 18 || i == 23;
    if (dash ? text[i] != '-' : !isHex(text[i])) return false;
  }
  return true;
}

enum Field : uint8_t {
  kSchema = 0,
  kClaimToken,
  kSessionId,
  kSsid,
  kPassword,
  kProfileHint,
  kFieldCount,
};

const char* const kFieldNames[kFieldCount] = {
    "schema_version", "claim_token", "onboarding_session_id", "wifi_ssid", "wifi_password", "hardware_profile_hint",
};

struct ProvisionContext {
  ProvisionRequest* out;
  bool seen[kFieldCount];
  Error fieldError[kFieldCount];
  size_t lengths[kFieldCount];
  bool duplicate;
};

bool onProvisionMember(void* raw, const char* key, ValueType type, const Span& span) {
  ProvisionContext& ctx = *static_cast<ProvisionContext*>(raw);
  int field = -1;
  for (int i = 0; i < kFieldCount; ++i) {
    if (strcmp(key, kFieldNames[i]) == 0) {
      field = i;
      break;
    }
  }
  if (field < 0) return true;
  if (ctx.seen[field]) {
    ctx.duplicate = true;
    return true;
  }
  ctx.seen[field] = true;

  if (field == kSchema) {
    const size_t n = static_cast<size_t>(span.end - span.begin);
    if (type != ValueType::Number || n != 1 || span.begin[0] != '1') {
      ctx.fieldError[field] = Error::BadSchemaVersion;
    }
    return true;
  }

  static const Error kInvalid[kFieldCount] = {
      Error::BadSchemaVersion, Error::ClaimTokenInvalid, Error::SessionIdInvalid,
      Error::SsidInvalid,      Error::PasswordInvalid,   Error::ProfileHintInvalid,
  };
  char* target = nullptr;
  size_t maxBytes = 0;
  switch (field) {
    case kClaimToken: target = ctx.out->claimToken; maxBytes = kClaimTokenMaxChars; break;
    case kSessionId: target = ctx.out->onboardingSessionId; maxBytes = kSessionIdChars; break;
    case kSsid: target = ctx.out->wifiSsid; maxBytes = kSsidMaxBytes; break;
    case kPassword: target = ctx.out->wifiPassword; maxBytes = kPasswordMaxBytes; break;
    default: target = ctx.out->hardwareProfileHint; maxBytes = kProfileHintMaxBytes; break;
  }
  if (type != ValueType::String) {
    // The shipped app sends "hardware_profile_hint": null; null is "not sent".
    const bool nullHint = field == kProfileHint && type == ValueType::Literal &&
                          static_cast<size_t>(span.end - span.begin) == 4 && strncmp(span.begin, "null", 4) == 0;
    if (!nullHint) {
      ctx.fieldError[field] = kInvalid[field];
    }
    return true;
  }
  size_t length = 0;
  if (decodeString(span, target, maxBytes, length) != Decode::Ok) {
    target[0] = '\0';
    ctx.fieldError[field] = kInvalid[field];
    return true;
  }
  ctx.lengths[field] = length;
  return true;
}

void clearRequest(ProvisionRequest& out) {
  memset(&out, 0, sizeof(out));
}

} // namespace

Error parseProvision(const char* json, size_t length, ProvisionRequest& out) {
  clearRequest(out);
  if (length > kMaxLineBytes) return Error::TooLong;

  ProvisionContext ctx;
  memset(&ctx, 0, sizeof(ctx));
  ctx.out = &out;
  if (!forEachMember(json, length, onProvisionMember, &ctx)) {
    clearRequest(out);
    return Error::NotJson;
  }

  Error result = Error::None;
  if (ctx.duplicate) {
    result = Error::DuplicateField;
  } else if (!ctx.seen[kSchema] || ctx.fieldError[kSchema] != Error::None) {
    result = Error::BadSchemaVersion;
  } else if (ctx.fieldError[kClaimToken] != Error::None) {
    result = ctx.fieldError[kClaimToken];
  } else if (!ctx.seen[kClaimToken] || ctx.lengths[kClaimToken] == 0) {
    result = Error::ClaimTokenMissing;
  } else if (!isPrintableAscii(out.claimToken) || out.claimToken[0] == ' ' ||
             out.claimToken[ctx.lengths[kClaimToken] - 1] == ' ') {
    result = Error::ClaimTokenInvalid;
  } else if (ctx.fieldError[kSessionId] != Error::None) {
    result = ctx.fieldError[kSessionId];
  } else if (!ctx.seen[kSessionId] || ctx.lengths[kSessionId] == 0) {
    result = Error::SessionIdMissing;
  } else if (!isUuidShaped(out.onboardingSessionId, ctx.lengths[kSessionId])) {
    result = Error::SessionIdInvalid;
  } else if (ctx.fieldError[kSsid] != Error::None) {
    result = ctx.fieldError[kSsid];
  } else if (!ctx.seen[kSsid] || ctx.lengths[kSsid] == 0) {
    result = Error::SsidMissing;
  } else if (hasControlCharacter(out.wifiSsid)) {
    result = Error::SsidInvalid;
  } else if (ctx.fieldError[kPassword] != Error::None) {
    result = ctx.fieldError[kPassword];
  } else if (ctx.lengths[kPassword] != 0 &&
             hasControlCharacter(out.wifiPassword)) {
    result = Error::PasswordInvalid;
  } else if (ctx.fieldError[kProfileHint] != Error::None || !isPrintableAscii(out.hardwareProfileHint)) {
    result = Error::ProfileHintInvalid;
  }

  if (result != Error::None) {
    clearRequest(out);  // never leave a half-read secret behind
  }
  return result;
}

const char* errorMessage(Error error) {
  switch (error) {
    case Error::None: return "Provisioning accepted.";
    case Error::TooLong: return "Provisioning payload too long.";
    case Error::NotJson: return "Provisioning payload is not valid JSON.";
    case Error::DuplicateField: return "Provisioning payload repeats a field.";
    case Error::BadSchemaVersion: return "Unsupported provisioning schema version.";
    case Error::ClaimTokenMissing: return "Claim token missing.";
    case Error::ClaimTokenInvalid: return "Claim token invalid.";
    case Error::SessionIdMissing: return "Onboarding session id missing.";
    case Error::SessionIdInvalid: return "Onboarding session id invalid.";
    case Error::SsidMissing: return "Wi-Fi network name missing.";
    case Error::SsidInvalid: return "Wi-Fi network name invalid.";
    case Error::PasswordInvalid: return "Wi-Fi password must be at most 63 characters.";
    case Error::ProfileHintInvalid: return "Hardware profile hint invalid.";
  }
  return "Provisioning payload invalid.";
}

// --- The JSON reader, for other pure modules

namespace {

struct VisitorAdapter {
  JsonMemberVisitor visitor;
  void* context;
};

bool adaptMember(void* raw, const char* key, ValueType type, const Span& span) {
  VisitorAdapter& adapter = *static_cast<VisitorAdapter*>(raw);
  JsonType publicType = JsonType::Container;
  switch (type) {
    case ValueType::String: publicType = JsonType::String; break;
    case ValueType::Number: publicType = JsonType::Number; break;
    case ValueType::Literal: publicType = JsonType::Literal; break;
    case ValueType::Container: publicType = JsonType::Container; break;
  }
  return adapter.visitor(adapter.context, key, publicType, span.begin, span.end);
}

} // namespace

bool forEachJsonMember(const char* json, size_t length, JsonMemberVisitor visitor, void* context) {
  if (visitor == nullptr) return false;
  VisitorAdapter adapter{visitor, context};
  return forEachMember(json, length, adaptMember, &adapter);
}

bool decodeJsonString(const char* rawBegin, const char* rawEnd, char* out, size_t maxBytes) {
  Span span;
  span.begin = rawBegin;
  span.end = rawEnd;
  size_t length = 0;
  if (decodeString(span, out, maxBytes, length) == Decode::Ok) return true;
  out[0] = '\0';
  return false;
}

bool sameCommand(const ProvisionRequest& left, const ProvisionRequest& right) {
  return strcmp(left.claimToken, right.claimToken) == 0 &&
         strcmp(left.onboardingSessionId, right.onboardingSessionId) == 0 &&
         strcmp(left.wifiSsid, right.wifiSsid) == 0 && strcmp(left.wifiPassword, right.wifiPassword) == 0;
}

// --- Serial framing

uint32_t crc32Update(uint32_t crc, const uint8_t* data, size_t length) {
  crc = ~crc;
  for (size_t i = 0; i < length; ++i) {
    crc ^= data[i];
    for (int bit = 0; bit < 8; ++bit) {
      crc = (crc >> 1) ^ (0xEDB88320u & (0u - (crc & 1u)));
    }
  }
  return ~crc;
}

uint32_t crc32(const uint8_t* data, size_t length) {
  return crc32Update(0, data, length);
}

void LineFramer::reset() {
  length_ = 0;
  total_ = 0;
  crc_ = 0;
  pendingCr_ = false;
  buffer_[0] = '\0';
}

void LineFramer::wipe() {
  memset(buffer_, 0, sizeof(buffer_));
  reset();
  reportedLength_ = 0;
  reportedCrc_ = 0;
}

void LineFramer::take_(uint8_t byte) {
  crc_ = crc32Update(crc_, &byte, 1);
  if (total_ < kMaxLineBytes) {
    buffer_[length_++] = static_cast<char>(byte);
  }
  ++total_;
}

LineFramer::Status LineFramer::push(uint8_t byte) {
  if (byte == '\n') {
    reportedLength_ = total_;
    reportedCrc_ = crc_;
    const bool overflow = total_ > kMaxLineBytes;
    buffer_[overflow ? 0 : length_] = '\0';
    length_ = 0;
    total_ = 0;
    crc_ = 0;
    pendingCr_ = false;
    return overflow ? Status::Overflow : Status::Line;
  }
  if (pendingCr_) {
    take_('\r');
    pendingCr_ = false;
  }
  if (byte == '\r') {
    pendingCr_ = true;
  } else {
    take_(byte);
  }
  return Status::Pending;
}

size_t writeRxEcho(char* out, size_t capacity, size_t length, uint32_t crc) {
  if (!out || capacity == 0) return 0;
  const int written = snprintf(out, capacity, "{\"len\":%lu,\"crc32\":\"%08lx\"}", static_cast<unsigned long>(length),
                               static_cast<unsigned long>(crc));
  if (written <= 0 || static_cast<size_t>(written) >= capacity) {
    out[0] = '\0';
    return 0;
  }
  return static_cast<size_t>(written);
}

namespace {

struct EnvelopeContext {
  Envelope* out;
  bool sawCmd;
  bool cmdIsString;
  char cmd[24];
  bool cmdTooLong;
  bool cmdIsSetup;
  bool sawId;
};

bool isIdCharacter(char ch) {
  return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-' ||
         ch == '.' || ch == ':';
}

bool onEnvelopeMember(void* raw, const char* key, ValueType type, const Span& span) {
  EnvelopeContext& ctx = *static_cast<EnvelopeContext*>(raw);
  if (strcmp(key, "cmd") == 0) {
    if (ctx.sawCmd) return false;  // ambiguous: treat the line as invalid
    ctx.sawCmd = true;
    if (type != ValueType::String) return true;
    ctx.cmdIsString = true;
    size_t length = 0;
    const Decode status = decodeString(span, ctx.cmd, sizeof(ctx.cmd) - 1, length);
    if (status == Decode::Invalid) return false;
    ctx.cmdTooLong = status == Decode::TooLong;
    ctx.cmdIsSetup = span.end - span.begin >= 6 && strncmp(span.begin, "setup_", 6) == 0;
    return true;
  }
  if (strcmp(key, "id") == 0) {
    if (ctx.sawId) return false;
    ctx.sawId = true;
    if (type != ValueType::String) return true;
    size_t length = 0;
    if (decodeString(span, ctx.out->id, kRequestIdMaxChars, length) != Decode::Ok || length == 0) {
      ctx.out->id[0] = '\0';
      return true;
    }
    for (size_t i = 0; i < length; ++i) {
      if (!isIdCharacter(ctx.out->id[i])) {
        ctx.out->id[0] = '\0';
        return true;
      }
    }
    ctx.out->idValid = true;
  }
  return true;
}

} // namespace

namespace {

const char kTxHead[] = ",\"tx\":{\"len\":";
const char kTxMid[] = ",\"crc32\":\"";
const char kTxTail[] = "\"}}";

// Reads the check at the end of the line (see Integrity in the header).
void readIntegrity(const char* line, size_t length, Envelope& envelope) {
  envelope.integrity = Integrity::Missing;
  const size_t headLength = sizeof(kTxHead) - 1;
  const size_t midLength = sizeof(kTxMid) - 1;
  const size_t tailLength = sizeof(kTxTail) - 1;
  // Allow trailing whitespace after the object.
  while (length > 0 && (line[length - 1] == ' ' || line[length - 1] == '\t')) --length;
  if (length < headLength + 1 + midLength + 8 + tailLength) return;
  if (memcmp(line + length - tailLength, kTxTail, tailLength) != 0) return;
  const char* hex = line + length - tailLength - 8;
  if (memcmp(hex - midLength, kTxMid, midLength) != 0) return;
  uint32_t crc = 0;
  for (int i = 0; i < 8; ++i) {
    const char ch = hex[i];
    if (!((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f'))) return;
    crc = (crc << 4) | static_cast<uint32_t>(hexValue(ch));
  }
  const char* digitsEnd = hex - midLength;
  const char* digits = digitsEnd;
  while (digits > line && digits[-1] >= '0' && digits[-1] <= '9' && digitsEnd - digits < 5) --digits;
  if (digits == digitsEnd || (digitsEnd - digits > 1 && digits[0] == '0')) return;
  if (static_cast<size_t>(digits - line) < headLength || memcmp(digits - headLength, kTxHead, headLength) != 0) return;
  size_t declared = 0;
  for (const char* p = digits; p < digitsEnd; ++p) declared = declared * 10 + static_cast<size_t>(*p - '0');
  const size_t covered = static_cast<size_t>(digits - headLength - line);
  envelope.txLength = declared;
  envelope.txCrc = crc;
  envelope.integrity = declared == covered && crc32(reinterpret_cast<const uint8_t*>(line), covered) == crc
                           ? Integrity::Ok
                           : Integrity::Mismatch;
}

} // namespace

const char* rejectionCode(LineFramer::Status status, const Envelope& envelope) {
  if (status == LineFramer::Status::Overflow) return "line_too_long";
  if (envelope.command == Command::Invalid || envelope.command == Command::NotSetup) return "invalid_command";
  if (!envelope.idValid) return "id_invalid";
  if (envelope.integrity == Integrity::Missing) return "check_missing";
  if (envelope.integrity == Integrity::Mismatch) return "check_mismatch";
  return nullptr;
}

bool CommandMemory::isRepeat(const Envelope& envelope) const {
  return valid_ && envelope.idValid && envelope.integrity == Integrity::Ok && strcmp(id_, envelope.id) == 0 &&
         length_ == envelope.txLength && crc_ == envelope.txCrc;
}

void CommandMemory::remember(const Envelope& envelope) {
  if (!envelope.idValid || envelope.integrity != Integrity::Ok) return;
  memcpy(id_, envelope.id, sizeof(id_));
  length_ = envelope.txLength;
  crc_ = envelope.txCrc;
  valid_ = true;
}

void CommandMemory::forget() {
  valid_ = false;
  id_[0] = '\0';
}

Envelope parseEnvelope(const char* line, size_t length) {
  Envelope envelope;
  if (length > kMaxLineBytes) return envelope;
  EnvelopeContext ctx;
  memset(&ctx, 0, sizeof(ctx));
  ctx.out = &envelope;
  if (!forEachMember(line, length, onEnvelopeMember, &ctx) || !ctx.cmdIsString) {
    envelope = Envelope();
    return envelope;
  }
  readIntegrity(line, length, envelope);  // for every line: a damaged name is still caught
  if (!ctx.cmdIsSetup) {
    envelope.command = Command::NotSetup;
    return envelope;
  }
  if (ctx.cmdTooLong) {
    envelope.command = Command::Unknown;
    return envelope;
  }
  if (strcmp(ctx.cmd, "setup_info") == 0) {
    envelope.command = Command::Info;
  } else if (strcmp(ctx.cmd, "setup_scan") == 0) {
    envelope.command = Command::Scan;
  } else if (strcmp(ctx.cmd, "setup_provision") == 0) {
    envelope.command = Command::Provision;
  } else if (strcmp(ctx.cmd, "setup_cancel") == 0) {
    envelope.command = Command::Cancel;
  } else if (strcmp(ctx.cmd, "setup_local") == 0) {
    envelope.command = Command::Local;
  } else if (strcmp(ctx.cmd, "setup_home") == 0) {
    envelope.command = Command::Home;
  } else {
    envelope.command = Command::Unknown;
  }
  return envelope;
}

} // namespace ProvisioningCodec
