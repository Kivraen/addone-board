#pragma once

// "Keep the new Wi-Fi only after the claim succeeds"
// (Docs/plans/r5-browser-setup-design.md, 2.5). Pure C++ (host-tested).
//
// The board keeps its saved network until a claim made over the candidate
// network answers `claimed`. Storage, clock, radio and events are ports, so
// the shell (S3, provisioning_service.*) supplies NVS, millis() and WiFi, and
// the host tests supply fakes.
//
// A network (name + password) is always one value under one key, written in
// one atomic step (an NVS blob), so it is never half old and half new.
// The attempt's keys are written one at a time, so the order is the safety rule:
//   save:   candidate network, minutes = 0, profile hint, session id,
//           claim token LAST (the token marks the attempt);
//   clear:  claim token FIRST, then the rest;
//   commit: saved network, mirror into the ESP-IDF store, then clear.
//   boot:   candidate without token -> deleted; token without candidate -> the
//           attempt runs on the saved network; token + candidate -> resume.

#include <stddef.h>
#include <stdint.h>

#include "provisioning_codec.h"

namespace ProvisioningCore {

struct Network {
  char ssid[ProvisioningCodec::kSsidMaxBytes + 1];
  char pass[ProvisioningCodec::kPasswordMaxBytes + 1];
};

enum class Key : uint8_t {
  SavedNetwork = 0,  // ao_wifi/net (blob: one Network)
  Candidate,         // ao_claim/cand (blob: one Network)
  CandMinutes,       // ao_claim/candMinutes (U32)
  ProfileHint,       // ao_claim profile hint
  SessionId,         // ao_claim session id
  ClaimToken,        // ao_claim claim token
};

class Storage {
public:
  virtual ~Storage() {}
  // False when the key is absent or the value does not fit `capacity` (with NUL).
  virtual bool readString(Key key, char* out, size_t capacity) = 0;
  virtual bool writeString(Key key, const char* value) = 0;  // "" is a value, not a removal
  virtual bool readU32(Key key, uint32_t& out) = 0;
  virtual bool writeU32(Key key, uint32_t value) = 0;
  // One atomic write: afterwards the key holds either the old or the new
  // network, whole. False when absent or unreadable.
  virtual bool readNetwork(Key key, Network& out) = 0;
  virtual bool writeNetwork(Key key, const Network& value) = 0;
  virtual void remove(Key key) = 0;
  // Copies the saved network into the ESP-IDF Wi-Fi store, so older firmware
  // after a rollback (bare WiFi.begin()) still finds it. Best effort: the
  // saved network is the truth; the shell retries a failed copy later.
  virtual bool mirrorSavedNetwork(const Network& network) = 0;
};

class Clock {
public:
  virtual ~Clock() {}
  // Monotonic milliseconds (millis()); wraps, compared by difference only.
  virtual uint32_t nowMs() = 0;
};

class Radio {
public:
  virtual ~Radio() {}
  virtual void join(const char* ssid, const char* pass) = 0;  // always by name
  // The network the radio's own flash config holds. Used only when the saved
  // network could not be read from it (setStoredFallback).
  virtual void joinStored() = 0;
  // On the network but still without an address: a new join would only start
  // that wait again.
  virtual bool linked() { return false; }
  virtual void openHotspot() = 0;
};

enum class EventKind : uint8_t {
  WifiConnecting = 0,
  WifiConnected,
  WifiFailed,      // `isFinal` false: still trying until the deadline
  Claimed,
  ClaimFailed,
  Reverted,        // back on the saved network (or about to open the hotspot)
  HotspotReopened,
};

enum class Cause : uint8_t {
  None = 0,
  WrongPassword,  // 3 handshake failures in a row
  Deadline,       // 20 minutes with the claim pending
  ClaimRefused,   // a final claim answer (R2 3.11)
  Cancelled,      // setup_cancel
  NoNetwork,      // nothing saved to fall back to, or it did not connect
  StorageFailed,  // the attempt could not be recorded; ended rather than run unbounded
};
constexpr uint8_t kCauseCount = 7;

// The `reason` string each cause has on the wire (setup_event). The same
// table is in lib/setup/types.ts (BOARD_REASONS); a node test compares them.
const char* causeWireName(Cause cause);
// The `event` string of each kind on the wire.
const char* eventWireName(EventKind kind);

struct Event {
  EventKind kind = EventKind::WifiConnecting;
  Cause cause = Cause::None;
  uint8_t wifiReason = 0;  // the last disconnect reason, 0 if none
  bool isFinal = false;
};

class Events {
public:
  virtual ~Events() {}
  virtual void emit(const Event& event) = 0;
};

enum class Source : uint8_t {
  PlaintextHotspot = 0,  // old app, schema_version 1 over the hotspot; PairingHttp refuses it since 2.2.1
  PairedHotspot = 1,     // encrypted and button-confirmed
  Usb = 2,
};

enum class Submit : uint8_t {
  Accepted = 0,
  AcceptedRepeat,   // the same command again: nothing restarted
  Busy,             // plaintext replaces only its own attempt (same session and token)
  PairingRequired,  // plaintext on a board that is not set up (design 3.3)
  StorageFailed,
};

enum class Boot : uint8_t {
  ResumeCandidate = 0,  // claim + candidate: join the candidate
  ClaimOnSaved,         // claim from older firmware: join the saved network
  JoinSaved,            // no attempt: the saved network
  OpenHotspot,          // no attempt and nothing saved
};

enum class Phase : uint8_t {
  Idle = 0,       // no attempt
  Joining,        // attempt pending, not on its network yet
  Connected,      // attempt pending, on its network: the shell may claim
  Reverting,      // joining the saved network after a final failure
  Hotspot,        // the hotspot is open
};

enum class ClaimAnswer : uint8_t { Claimed = 0, Final = 1 };

enum class ClaimAnswerResult : uint8_t {
  Applied = 0,
  Stale,        // not the current attempt's session, or not claiming now: ignored
  CommitFailed, // `claimed`, but the new network could not be saved: attempt kept
                // (a failed mirror is not a failed commit)
};

constexpr uint32_t kJoinTimeoutMs = 60000;
// A join that hears nothing starts again after this long (scan, password and
// address normally take 2 to 8 s).
constexpr uint32_t kJoinRetryMs = 20000;
// The Wi-Fi library tries again by itself after most failures, but not after
// a refused password (202), so the board does that soon.
constexpr uint32_t kRefusedRetryMs = 3000;
constexpr uint32_t kMinuteMs = 60000;
constexpr uint32_t kDeadlineMinutes = 20;
constexpr uint8_t kHandshakeFailuresForWrongPassword = 3;
// ... and over at least this long: a router in a short bad spell refuses the
// right password too, and the tries come fast.
constexpr uint32_t kWrongPasswordMinMs = 30000;

// True for the reasons that mean "the router refused the password"
// (WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT 15, AUTH_FAIL 202, HANDSHAKE_TIMEOUT 204).
bool isHandshakeFailure(uint8_t reason);

// Same session and same claim token, compared in constant time.
bool sameSender(const ProvisioningCodec::ProvisionRequest& a, const ProvisioningCodec::ProvisionRequest& b);

class Core {
public:
  Core(Storage& storage, Clock& clock, Radio& radio, Events& events);

  // Before boot(): nothing is saved, but the radio's flash config holds a
  // network this firmware could not read (an upgrade). A revert goes there.
  void setStoredFallback(bool fallback) { storedFallback_ = fallback; }
  // Once, after the shell has filled the saved network (incl. the upgrade copy).
  Boot boot();

  // `boardSetUp`: ready for tracking and an operating token present.
  Submit submit(const ProvisioningCodec::ProvisionRequest& request, Source source, bool boardSetUp);
  void cancel();

  void onWifiConnected();
  void onWifiDisconnected(uint8_t reason);
  // `sessionId`: the session the claim call was made for. An answer for any
  // other session (a replaced attempt), or one arriving while the board is not
  // on the attempt's network, changes nothing.
  ClaimAnswerResult onClaimAnswer(const char* sessionId, ClaimAnswer answer);
  void tick();

  Phase phase() const { return phase_; }
  bool hasPendingClaim() const { return pending_; }
  bool readyToClaim() const { return pending_ && phase_ == Phase::Connected; }
  // The attempt's claim fields; meaningful while hasPendingClaim().
  const ProvisioningCodec::ProvisionRequest& pendingRequest() const { return request_; }
  bool hasSavedNetwork() const { return hasSaved_; }
  uint32_t pendingMinutes() const { return minutes_; }

private:
  bool writeAttempt_(const ProvisioningCodec::ProvisionRequest& request);
  void clearAttempt_();
  void startJoin_();
  void joinAgain_();
  void retryIn_(uint32_t ms);
  void finalFailure_(EventKind kind, Cause cause);
  void revert_(Cause cause);
  void reopenHotspot_(Cause cause);
  void emit_(EventKind kind, Cause cause, bool isFinal);

  Storage& storage_;
  Clock& clock_;
  Radio& radio_;
  Events& events_;

  Phase phase_ = Phase::Idle;
  bool pending_ = false;
  bool hasCandidate_ = false;
  ProvisioningCodec::ProvisionRequest request_;
  Network saved_;
  bool hasSaved_ = false;
  bool storedFallback_ = false;
  uint32_t minutes_ = 0;
  uint32_t minuteMarkMs_ = 0;
  uint32_t joinStartedMs_ = 0;
  uint32_t retryFromMs_ = 0;  // the next try is retryAfterMs_ after this
  uint32_t retryAfterMs_ = 0;
  uint8_t handshakeFailures_ = 0;
  uint32_t firstRefusalMs_ = 0;
  uint8_t lastReason_ = 0;
};

} // namespace ProvisioningCore
