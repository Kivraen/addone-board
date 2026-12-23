#pragma once

// The one setup payload shared by the hotspot (`POST /session`, v1 body) and
// USB (`setup_provision`), plus the serial line framing of
// `addone-setup-serial-v1` (Docs/plans/r5-browser-setup-design.md, 2.3-2.4).
// Pure C++ (host-tested): no Arduino includes, no heap.

#include <stddef.h>
#include <stdint.h>

namespace ProvisioningCodec {

constexpr size_t kMaxLineBytes = 1024;         // one serial line or one HTTP body
constexpr size_t kSsidMaxBytes = 32;
constexpr size_t kPasswordMaxBytes = 63;
constexpr size_t kClaimTokenMaxChars = 256;    // AP contract: 1 to 256 printable ASCII
constexpr size_t kSessionIdChars = 36;         // UUID, 8-4-4-4-12 hex
constexpr size_t kProfileHintMaxBytes = 31;
constexpr size_t kRequestIdMaxChars = 40;

struct ProvisionRequest {
  char claimToken[kClaimTokenMaxChars + 1];
  char onboardingSessionId[kSessionIdChars + 1];
  char wifiSsid[kSsidMaxBytes + 1];
  char wifiPassword[kPasswordMaxBytes + 1];
  char hardwareProfileHint[kProfileHintMaxBytes + 1];  // empty when not sent
};

enum class Error : uint8_t {
  None = 0,
  TooLong,             // the whole payload is over kMaxLineBytes
  NotJson,             // not one well-formed JSON object
  DuplicateField,      // a field this codec reads appears twice
  BadSchemaVersion,    // schema_version missing or not exactly 1
  ClaimTokenMissing,
  ClaimTokenInvalid,   // over 256 characters, not printable ASCII, or padded with spaces
  SessionIdMissing,
  SessionIdInvalid,    // not shaped as a UUID
  SsidMissing,
  SsidInvalid,         // over 32 bytes, or holds a control character
  PasswordInvalid,     // over 63 bytes, or holds a control character (empty: open network)
  ProfileHintInvalid,  // over 31 bytes or not printable ASCII
};

// Reads the v1 body. Never cuts a value short: anything over its limit is an
// error. Unknown fields are ignored (so a serial command's `cmd` and `id` pass).
Error parseProvision(const char* json, size_t length, ProvisionRequest& out);

// Short user-facing text. Never contains a value from the payload.
const char* errorMessage(Error error);

// True when both carry the same claim token, session and network: the same
// command repeated (design 2.3). The profile hint is only a hint and is ignored.
bool sameCommand(const ProvisionRequest& left, const ProvisionRequest& right);

// --- The strict JSON reader, shared with other pure modules (pairing_http) --

enum class JsonType : uint8_t { String = 0, Number, Literal, Container };
// One top-level member. For a String, [rawBegin, rawEnd) are the characters
// between the quotes with escapes NOT decoded; otherwise the value's text.
// Keys longer than 32 bytes are skipped. Return false to stop (the walk then
// returns false).
typedef bool (*JsonMemberVisitor)(void* context, const char* key, JsonType type, const char* rawBegin,
                                  const char* rawEnd);
// False unless `json` is exactly one well-formed JSON object (whitespace
// around it allowed) and the visitor accepted every member.
bool forEachJsonMember(const char* json, size_t length, JsonMemberVisitor visitor, void* context);
// Decodes a String member's text into `out` (maxBytes + 1 bytes, NUL-terminated).
// False, with `out` empty, when it is longer or holds a NUL or a lone surrogate.
bool decodeJsonString(const char* rawBegin, const char* rawEnd, char* out, size_t maxBytes);

// --- Serial framing -------------------------------------------------------

// CRC-32 (IEEE 802.3, as zlib): crc32("123456789") == 0xCBF43926.
uint32_t crc32(const uint8_t* data, size_t length);
uint32_t crc32Update(uint32_t crc, const uint8_t* data, size_t length);  // start with 0

// Collects one line at a time. The line is every byte before '\n'; one '\r'
// right before the '\n' is dropped. `length()` and `crc()` describe exactly
// those bytes, which the board echoes back as "rx":{"len":N,"crc32":"…"}.
// A line over kMaxLineBytes is reported as Overflow (with the length and CRC
// of every byte received). The board applies nothing from it and answers with
// an explicit `line_too_long` error.
class LineFramer {
public:
  enum class Status : uint8_t { Pending = 0, Line = 1, Overflow = 2 };

  LineFramer() { reset(); }
  void reset();
  // reset() and zero the whole buffer (a line may have held a password).
  void wipe();
  Status push(uint8_t byte);

  // Valid after push() returned Line (a NUL-terminated copy) until the next push.
  const char* line() const { return buffer_; }
  size_t length() const { return reportedLength_; }
  uint32_t crc() const { return reportedCrc_; }

private:
  void take_(uint8_t byte);

  char buffer_[kMaxLineBytes + 1];
  size_t length_ = 0;
  size_t total_ = 0;
  uint32_t crc_ = 0;
  bool pendingCr_ = false;
  size_t reportedLength_ = 0;
  uint32_t reportedCrc_ = 0;
};

// Writes {"len":N,"crc32":"xxxxxxxx"} (lower-case hex). Returns the length
// written, or 0 when `capacity` is too small.
size_t writeRxEcho(char* out, size_t capacity, size_t length, uint32_t crc);

enum class Command : uint8_t {
  NotSetup = 0,  // a JSON object whose cmd is not setup_* (the QA path's business)
  Info,
  Scan,
  Provision,
  Cancel,
  Local,         // set up without an account (local_setup.h)
  Home,          // how to open the board on the home network (home_page.h)
  Unknown,       // setup_* that this firmware does not know
  Invalid,       // not a JSON object, or no cmd string
};

// Every setup command carries its own check, so the board applies nothing
// that did not arrive intact. The host writes the command as one JSON object
// whose LAST member is the check over every byte before it:
//   P + ,"tx":{"len":N,"crc32":"xxxxxxxx"}}
// where P is the object up to (not including) that comma, N its byte length
// and xxxxxxxx its CRC-32 in lower-case hex. lib/setup/serial-protocol.ts
// writes the same bytes; both test suites share a vector.
enum class Integrity : uint8_t {
  Ok = 0,
  Missing,    // no check at the end of the line
  Mismatch,   // the check does not describe the bytes before it
};

struct Envelope {
  Command command = Command::Invalid;
  char id[kRequestIdMaxChars + 1] = {0};
  bool idValid = false;  // 1 to 40 characters of [A-Za-z0-9_.:-]
  Integrity integrity = Integrity::Missing;
  size_t txLength = 0;   // from the check, when present
  uint32_t txCrc = 0;
};

Envelope parseEnvelope(const char* line, size_t length);

// Whether a framed line may be applied. nullptr: apply it. Otherwise the
// explicit error code the board answers with (applying nothing):
// "line_too_long", "invalid_command", "id_invalid", "check_missing",
// "check_mismatch". Call only for Status::Line/Overflow and setup_* commands.
const char* rejectionCode(LineFramer::Status status, const Envelope& envelope);

// Remembers the last applied command: a resend with the same id AND the same
// check is the same command (answer again, apply nothing); the same id with a
// different check is a corrected command and is processed.
class CommandMemory {
public:
  bool isRepeat(const Envelope& envelope) const;
  void remember(const Envelope& envelope);
  void forget();

private:
  char id_[kRequestIdMaxChars + 1] = {0};
  size_t length_ = 0;
  uint32_t crc_ = 0;
  bool valid_ = false;
};

} // namespace ProvisioningCodec
