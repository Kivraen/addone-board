#include "provisioning_service.h"

#include <string.h>

namespace ProvisioningService {

using ProvisioningCore::Boot;
using ProvisioningCore::ClaimAnswer;
using ProvisioningCore::ClaimAnswerResult;
using ProvisioningCore::Key;
using ProvisioningCore::Source;
using ProvisioningCore::Submit;

namespace {

constexpr size_t kSystemSsidBlobBytes = 4 + 32;  // assumed: uint32 length + ssid[32]
constexpr size_t kSystemPasswordBytes = 64;      // wifi_sta_config_t.password[64]
constexpr uint32_t kClaimRetryMs = 3000;         // ClaimAnswer::kRetryMs
constexpr uint8_t kReasonAssocLeave = 8;          // WIFI_REASON_ASSOC_LEAVE
// ao_wifi: what the ESP-IDF store is known to hold, and a copy under way.
constexpr const char* kSystemFpKey = "sysFp";
constexpr const char* kSystemNextKey = "sysNext";
constexpr const char* kSystemEpochKey = "sysEpoch";   // reset epoch when sysFp was written
constexpr const char* kErasingKey = "erasing";        // a factory reset under way (its target epoch)
constexpr const char* kEraseStoreKey = "eraseStore";  // the ESP-IDF store still to be emptied

struct KeyName {
  Space space;
  const char* name;
};

// The claim keys are the ones older firmware reads (provisioning_store.h), so
// a rollback mid-setup still finds its claim.
KeyName keyName(Key key) {
  switch (key) {
    case Key::SavedNetwork: return {Space::Wifi, "net"};
    case Key::Candidate: return {Space::Claim, "cand"};
    case Key::CandMinutes: return {Space::Claim, "candMinutes"};
    case Key::ProfileHint: return {Space::Claim, "hwProfile"};
    case Key::SessionId: return {Space::Claim, "sessionId"};
    case Key::ClaimToken: return {Space::Claim, "claimToken"};
  }
  return {Space::Claim, "?"};
}

bool terminatedWithin(const char* text, size_t capacity) {
  return memchr(text, '\0', capacity) != nullptr;
}

// A server reason code is passed on only if it is all [a-z0-9_] and fits:
// it goes onto the serial line as it is. Anything else becomes "".
bool plainReason(const char* reason, size_t capacity) {
  if (!reason || reason[0] == '\0') return false;
  size_t n = 0;
  for (; reason[n] != '\0'; ++n) {
    const char ch = reason[n];
    const bool plain = (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '_';
    if (!plain || n + 1 >= capacity) return false;
  }
  return true;
}

void copyReason(char* out, size_t capacity, const char* reason) {
  out[0] = '\0';
  if (plainReason(reason, capacity)) {
    memcpy(out, reason, strlen(reason) + 1);
  }
}

} // namespace

void secureZero(void* data, size_t length) {
  volatile uint8_t* bytes = static_cast<volatile uint8_t*>(data);
  while (length--) {
    *bytes++ = 0;
  }
}

void encodeNetwork(const Network& network, uint8_t out[kNetworkBlobBytes]) {
  memset(out, 0, kNetworkBlobBytes);
  out[0] = kNetworkBlobVersion;
  memcpy(out + 1, network.ssid, sizeof(network.ssid));
  memcpy(out + 1 + sizeof(network.ssid), network.pass, sizeof(network.pass));
  // Each field ends in NUL whatever the input held.
  out[sizeof(network.ssid)] = 0;
  out[kNetworkBlobBytes - 1] = 0;
}

bool decodeNetwork(const uint8_t* data, size_t length, Network& out) {
  memset(&out, 0, sizeof(out));
  if (!data || length != kNetworkBlobBytes || data[0] != kNetworkBlobVersion) {
    return false;
  }
  const char* ssid = reinterpret_cast<const char*>(data + 1);
  const char* pass = reinterpret_cast<const char*>(data + 1 + sizeof(out.ssid));
  if (!terminatedWithin(ssid, sizeof(out.ssid)) || !terminatedWithin(pass, sizeof(out.pass)) || ssid[0] == '\0') {
    return false;
  }
  memcpy(out.ssid, ssid, sizeof(out.ssid));
  memcpy(out.pass, pass, sizeof(out.pass));
  return true;
}

Parse parseSystemSsid(const uint8_t* data, size_t length, char out[sizeof(Network::ssid)]) {
  memset(out, 0, sizeof(Network::ssid));
  if (!data || length != kSystemSsidBlobBytes) {
    return Parse::Bad;
  }
  const uint32_t ssidLength = static_cast<uint32_t>(data[0]) | (static_cast<uint32_t>(data[1]) << 8) |
                              (static_cast<uint32_t>(data[2]) << 16) | (static_cast<uint32_t>(data[3]) << 24);
  if (ssidLength == 0) {
    return Parse::Empty;
  }
  if (ssidLength > 32 || memchr(data + 4, '\0', ssidLength) != nullptr) {
    return Parse::Bad;
  }
  memcpy(out, data + 4, ssidLength);
  out[ssidLength] = '\0';
  return Parse::Ok;
}

Parse parseSystemPassword(const uint8_t* data, size_t length, char out[sizeof(Network::pass)]) {
  memset(out, 0, sizeof(Network::pass));
  if (!data || (length != kSystemPasswordBytes && length != kSystemPasswordBytes + 1)) {
    return Parse::Bad;
  }
  const void* end = memchr(data, '\0', kSystemPasswordBytes);
  if (!end) {
    return Parse::Bad;  // 64 characters: a raw key, does not fit a Network
  }
  const size_t passLength = static_cast<size_t>(static_cast<const uint8_t*>(end) - data);
  if (passLength == 0) {
    return Parse::Empty;
  }
  memcpy(out, data, passLength);
  out[passLength] = '\0';
  return Parse::Ok;
}

uint32_t fingerprintNetwork(const Network& network) {
  // FNV-1a over a tag, the name and the password. Only to notice that the
  // ESP-IDF store changed; never stored next to anything it would reveal
  // (the password is in ao_wifi/net already).
  uint32_t hash = 2166136261u;
  const char* parts[3] = {"ao-wifi-fp1", network.ssid, network.pass};
  for (const char* part : parts) {
    const size_t limit = part == network.ssid ? sizeof(network.ssid) : sizeof(network.pass);
    for (size_t i = 0; i < limit && part[i] != '\0'; ++i) {
      hash ^= static_cast<uint8_t>(part[i]);
      hash *= 16777619u;
    }
    hash ^= 0xffu;  // separator
    hash *= 16777619u;
  }
  return hash;
}

namespace {
uint32_t emptyFingerprint() {
  Network none;
  memset(&none, 0, sizeof(none));
  return fingerprintNetwork(none);
}
} // namespace

AfterAttempt afterAttemptEnded(bool inSetupRecovery, bool boardSetUp, bool attemptStartedWithHotspot) {
  if (!inSetupRecovery) {
    return AfterAttempt::KeepState;  // ended at boot on a tracking board
  }
  if (!boardSetUp || attemptStartedWithHotspot) {
    return AfterAttempt::StayInSetup;
  }
  return AfterAttempt::ReturnToTracking;
}

TrackingReturn trackingReturn(bool returnWaiting, bool attemptPending, ProvisioningCore::Phase phase,
                              bool hotspotRunning) {
  TrackingReturn out;
  // Hotspot: no network is left to go back to. A board that still waits to
  // return then is one without an account, which needs none.
  out.enter = returnWaiting && !attemptPending &&
              (phase == ProvisioningCore::Phase::Idle || phase == ProvisioningCore::Phase::Hotspot);
  // Tracking never runs with the hotspot up: its reconnect policy would
  // stand aside forever.
  out.stopHotspot = out.enter && hotspotRunning;
  return out;
}

const char* claimRefusalMessage(const char* serverReason) {
  const char* r = serverReason ? serverReason : "";
  if (strcmp(r, "owned_by_other_account") == 0) return "This board belongs to another account.";
  if (strcmp(r, "account_registration_limit") == 0) {
    return "This account has added the maximum number of new boards for now.";
  }
  if (strcmp(r, "registration_limit") == 0 || strcmp(r, "claim_limit") == 0) {
    return "Too many new boards are being added right now.";
  }
  if (strcmp(r, "registration_closed") == 0) return "New boards cannot be added right now.";
  if (strcmp(r, "legacy_claim_closed") == 0 || strcmp(r, "firmware_too_old") == 0) {
    return "This board needs current firmware.";
  }
  return "AddOne did not accept this board.";
}

WireEvent wireEvent(const ProvisioningCore::Event& event, const char* claimReason) {
  using ProvisioningCore::Cause;
  using ProvisioningCore::EventKind;
  WireEvent out;
  out.event = ProvisioningCore::eventWireName(event.kind);
  out.reason = ProvisioningCore::causeWireName(event.cause);
  out.wifiReason = event.wifiReason;
  switch (event.kind) {
    case EventKind::WifiFailed:
      out.hasFinal = true;
      out.isFinal = event.isFinal;
      if (event.cause == Cause::WrongPassword) {
        out.message = "The router refused the password.";
      } else if (event.cause == Cause::Deadline) {
        out.message = "The board could not join the network in 20 minutes.";
      } else if (event.cause == Cause::StorageFailed) {
        out.message = "The board could not save the setup.";
      } else if (event.wifiReason == 201) {  // WIFI_REASON_NO_AP_FOUND
        out.message = "Network not found.";
      } else if (ProvisioningCore::isHandshakeFailure(event.wifiReason)) {
        out.message = "The router refused the password.";
      } else {
        out.message = "The board could not join the network yet.";
      }
      break;
    case EventKind::ClaimFailed:
      out.hasFinal = true;
      out.isFinal = true;
      if (event.cause == Cause::Deadline) {
        // On the network, but AddOne never confirmed it: the page's claim
        // failure (it reads the session's last_error for the detail).
        out.reason = "claim_failed";
        out.message = "AddOne did not confirm the board within 20 minutes.";
      } else {
        out.message = claimRefusalMessage(claimReason);
      }
      break;
    default:
      break;  // wifi_connecting, wifi_connected, claimed, reverted, hotspot_reopened: no final
  }
  return out;
}

WireEvent wireClaimRetry(const char* serverReason) {
  WireEvent out;
  out.event = "claim_retry";
  out.reason = plainReason(serverReason, 48) ? serverReason : "";
  return out;
}

StoredRestore restoreStoredConfig(StoredConfigSteps& steps, bool haveSnapshot) {
  StoredRestore result = StoredRestore::Snapshot;
  if (haveSnapshot) {
    // The driver refuses a new config while the station connects: stop it
    // first, every time, and check what it said.
    steps.stopStation();
    if (!steps.setSnapshot()) {
      steps.wait(200);
      steps.stopStation();
      if (steps.setSnapshot()) {
        result = StoredRestore::SnapshotRetried;
      } else if (!steps.hotspotUp() && steps.reloadFromFlash()) {
        // Radio off and on: it reads its own flash config again. Not while
        // the hotspot runs (it would drop); the firmware reconnects later.
        result = StoredRestore::Reloaded;
      } else {
        // The RAM config is still the failed candidate: do not join it.
        // The next reconnect tries again.
        return StoredRestore::Unrestored;
      }
    }
  }
  steps.begin();
  return result;
}

RamStorage backToRamStorage(RamStorageSteps& steps) {
  if (steps.setRamStorage()) return RamStorage::Back;
  if (steps.setRamStorage()) return RamStorage::BackRetried;
  // Re-initialising the driver sets RAM storage again (WiFiGeneric.cpp
  // wifiLowLevelInit), but would drop the hotspot.
  if (!steps.hotspotUp() && steps.reloadRadio()) return RamStorage::Reloaded;
  return RamStorage::Stuck;
}

void HotspotSession::opened(bool byOwner, uint32_t nowMs) {
  if (byOwner) {
    ownerRequested_ = true;
    armed_ = false;
  }
  idleSinceMs_ = nowMs;
  startedAtMs_ = nowMs;
}

void HotspotSession::attemptEnded(bool boardSetUp, uint32_t nowMs) {
  if (boardSetUp && !ownerRequested_) {
    armed_ = true;
    idleSinceMs_ = nowMs;
  }
}

void HotspotSession::closed() {
  ownerRequested_ = false;
  armed_ = false;
}

bool HotspotSession::shouldReturn(bool boardSetUp, bool attemptPending, bool clientConnected, uint32_t nowMs) {
  if (attemptPending) {
    startedAtMs_ = nowMs;
  }
  const bool tooLong = ownerRequested_ && static_cast<uint32_t>(nowMs - startedAtMs_) >= kOwnerHotspotMaxMs;
  if (attemptPending || (clientConnected && !tooLong)) {
    idleSinceMs_ = nowMs;
    return false;
  }
  const uint32_t idleLimitMs = ownerRequested_ ? kOwnerHotspotIdleReturnMs : kHotspotIdleReturnMs;
  if (!(armed_ || ownerRequested_) || !boardSetUp ||
      (!tooLong && static_cast<uint32_t>(nowMs - idleSinceMs_) < idleLimitMs)) {
    return false;
  }
  closed();
  return true;
}

void ReconnectPolicy::reset() {
  active_ = false;
  waiting_ = false;
  tries_ = 0;
  startedAtMs_ = 0;
  nextAtMs_ = 0;
}

ReconnectPolicy::Action ReconnectPolicy::tick(bool connected, uint32_t nowMs) {
  if (connected) {
    reset();
    return Action::None;
  }
  if (active_) {
    if (static_cast<uint32_t>(nowMs - startedAtMs_) < kReconnectTryMs) {
      return Action::None;
    }
    active_ = false;
    waiting_ = true;
    uint32_t pause = kReconnectSlowMs;
    if (tries_ == 1) pause = 5000;
    if (tries_ == 2) pause = 15000;
    nextAtMs_ = nowMs + pause;
    return tries_ == kReconnectQuickTries ? Action::Exhausted : Action::GiveUp;
  }
  if (waiting_ && static_cast<int32_t>(nowMs - nextAtMs_) < 0) {
    return Action::None;
  }
  waiting_ = false;
  active_ = true;
  startedAtMs_ = nowMs;
  if (tries_ < 255) ++tries_;
  return Action::Begin;
}

uint32_t mirrorRetryDelayMs(uint8_t failures) {
  switch (failures) {
    case 1:
      return 60000;
    case 2:
      return 5UL * 60000UL;
    case 3:
      return 30UL * 60000UL;
    default:
      return 0;
  }
}

// --- Core ports ------------------------------------------------------------------

bool Service::CoreStorage::readString(Key key, char* out, size_t capacity) {
  const KeyName k = keyName(key);
  return s_.kv_.getString(k.space, k.name, out, capacity);
}

bool Service::CoreStorage::writeString(Key key, const char* value) {
  const KeyName k = keyName(key);
  return s_.kv_.putString(k.space, k.name, value ? value : "");
}

bool Service::CoreStorage::readU32(Key key, uint32_t& out) {
  const KeyName k = keyName(key);
  return s_.kv_.getU32(k.space, k.name, out);
}

bool Service::CoreStorage::writeU32(Key key, uint32_t value) {
  const KeyName k = keyName(key);
  return s_.kv_.putU32(k.space, k.name, value);
}

bool Service::CoreStorage::readNetwork(Key key, Network& out) {
  const KeyName k = keyName(key);
  uint8_t blob[kNetworkBlobBytes + 1];
  size_t length = 0;
  const bool ok = s_.kv_.getBlob(k.space, k.name, blob, sizeof(blob), length) == KvRead::Ok &&
                  decodeNetwork(blob, length, out);
  secureZero(blob, sizeof(blob));
  if (!ok) {
    secureZero(&out, sizeof(out));
  }
  return ok;
}

bool Service::CoreStorage::writeNetwork(Key key, const Network& value) {
  const KeyName k = keyName(key);
  uint8_t blob[kNetworkBlobBytes];
  encodeNetwork(value, blob);
  const bool ok = s_.kv_.putBlob(k.space, k.name, blob, sizeof(blob));
  secureZero(blob, sizeof(blob));
  if (ok && key == Key::SavedNetwork) {
    memcpy(&s_.saved_, &value, sizeof(s_.saved_));
    s_.hasSaved_ = s_.saved_.ssid[0] != '\0';
    s_.storedFallback_ = false;
  }
  return ok;
}

void Service::CoreStorage::remove(Key key) {
  const KeyName k = keyName(key);
  s_.kv_.remove(k.space, k.name);
  if (key == Key::SavedNetwork) {
    secureZero(&s_.saved_, sizeof(s_.saved_));
    s_.hasSaved_ = false;
  }
}

bool Service::CoreStorage::mirrorSavedNetwork(const Network& network) {
  return s_.mirror_(network);
}

void Service::CoreRadio::join(const char* ssid, const char* pass) {
  s_.join_(ssid, pass);
}

void Service::CoreRadio::joinStored() {
  if (s_.booting_) {
    return;  // at boot the firmware's reconnect policy joins
  }
  s_.wifi_.joinStored();
  s_.wasConnected_ = s_.wifi_.connected();
}

void Service::CoreRadio::openHotspot() {
  // At boot the caller decides (a set-up board never gets the hotspot just
  // because no network works).
  if (!s_.booting_) {
    s_.listener_.onHotspotRequested();
  }
}

void Service::CoreEvents::emit(const ProvisioningCore::Event& event) {
  const bool refused =
      event.kind == ProvisioningCore::EventKind::ClaimFailed && event.cause == ProvisioningCore::Cause::ClaimRefused;
  s_.listener_.onEvent(event, refused ? s_.claimReason_ : "");
}

// --- Service ---------------------------------------------------------------------

Service::Service(KeyValue& kv, SystemWifiStore& systemStore, Wifi& wifi, Claimer& claimer,
                 ProvisioningCore::Clock& clock, Listener& listener)
    : kv_(kv), system_(systemStore), wifi_(wifi), claimer_(claimer), clock_(clock), listener_(listener) {
  memset(&saved_, 0, sizeof(saved_));
  memset(&bootJoin_, 0, sizeof(bootJoin_));
  memset(&scratch_, 0, sizeof(scratch_));
  claimSession_[0] = '\0';
  claimReason_[0] = '\0';
}

Service::StoreRead Service::readSystemStore_(Network& out) {
  // Read only. Absent counts as empty; a read error or an unknown layout as
  // unreadable (the board then leaves the store alone).
  memset(&out, 0, sizeof(out));
  uint8_t blob[kSystemPasswordBytes + 8];
  size_t length = 0;
  StoreRead result = StoreRead::Unreadable;
  const SystemWifiStore::Read ssidRead = system_.readSsidBlob(blob, sizeof(blob), length);
  if (ssidRead == SystemWifiStore::Read::Absent) {
    result = StoreRead::Absent;
  } else if (ssidRead == SystemWifiStore::Read::Ok) {
    const Parse ssid = parseSystemSsid(blob, length, out.ssid);
    secureZero(blob, sizeof(blob));
    if (ssid == Parse::Empty) {
      result = StoreRead::Empty;
    } else if (ssid == Parse::Ok) {
      length = 0;
      const SystemWifiStore::Read passRead = system_.readPasswordBlob(blob, sizeof(blob), length);
      Parse pass = Parse::Bad;
      if (passRead == SystemWifiStore::Read::Absent) {
        pass = Parse::Empty;  // no sta.pswd at all: an open network
      } else if (passRead == SystemWifiStore::Read::Ok) {
        pass = parseSystemPassword(blob, length, out.pass);
      }
      // A read error is not an open network.
      if (pass != Parse::Bad) {
        result = StoreRead::Network;
      }
    }
  }
  secureZero(blob, sizeof(blob));
  if (result != StoreRead::Network) {
    secureZero(&out, sizeof(out));
  }
  return result;
}

void Service::rememberStore_(uint32_t fingerprint) {
  // What the store holds, and the reset epoch at the time: an older
  // firmware's factory reset raises the epoch (see begin()).
  kv_.putU32(Space::Wifi, kSystemFpKey, fingerprint);
  kv_.putU32(Space::Wifi, kSystemEpochKey, resetEpoch_);
}

bool Service::clearStore_() {
  // The port stops the station first; the driver may still refuse once.
  return system_.clear() || system_.clear();
}

bool Service::removeMark_(const char* key) {
  // The port logs a failure; one retry.
  return kv_.remove(Space::Wifi, key) || kv_.remove(Space::Wifi, key);
}

void Service::eraseWifi_() {
  // The claim token first: the attempt ends there (core write order). Then
  // the ESP-IDF store, then ao_wifi. Every step can run again.
  storage_.remove(Key::ClaimToken);
  storage_.remove(Key::SessionId);
  storage_.remove(Key::ProfileHint);
  storage_.remove(Key::Candidate);
  storage_.remove(Key::CandMinutes);
  storeClearPending_ = !clearStore_();
  storage_.remove(Key::SavedNetwork);
  removeMark_(kSystemFpKey);
  removeMark_(kSystemEpochKey);
  removeMark_(kSystemNextKey);
  mirrorPending_ = false;
  nextWritten_ = false;
  secureZero(&saved_, sizeof(saved_));
  secureZero(&scratch_, sizeof(scratch_));
  hasSaved_ = false;
  storedFallback_ = false;
}

bool Service::forgetSaved() {
  if (core_.hasPendingClaim()) return false;
  eraseWifi_();
  // The next boot tries again when the ESP-IDF store could not be emptied,
  // and never copies the network back from it.
  if (storeClearPending_) kv_.putU32(Space::Wifi, kEraseStoreKey, 1);
  return true;
}

UpgradeCopy Service::begin(uint32_t resetEpoch) {
  memset(&saved_, 0, sizeof(saved_));
  hasSaved_ = false;
  storedFallback_ = false;
  mirrorPending_ = false;
  mirrorFailures_ = 0;
  nextWritten_ = false;
  resetEpoch_ = resetEpoch;
  eraseResumed_ = false;
  eraseTarget_ = 0;

  // 1. A factory reset of this firmware that was cut short: finish it. The
  // caller repeats its part and calls eraseFinished().
  // Unless the mark is stale: it could not be removed, and the board has
  // been set up again since. The reset counter reaches the target only
  // after the Wi-Fi erase is complete, and a network is saved again only by
  // a new setup, so both together mean the reset had finished.
  uint32_t target = 0;
  bool resume = kv_.getU32(Space::Wifi, kErasingKey, target);
  if (resume && resetEpoch_ >= target) {
    uint8_t probe[kNetworkBlobBytes + 1];
    size_t probeLength = 0;
    const KvRead savedAgain = kv_.getBlob(Space::Wifi, "net", probe, sizeof(probe), probeLength);
    secureZero(probe, sizeof(probe));
    if (savedAgain != KvRead::Absent) {
      removeMark_(kErasingKey);
      resume = false;
    }
  }
  if (resume) {
    eraseWifi_();
    eraseResumed_ = true;
    eraseTarget_ = target;
    return UpgradeCopy::EraseResumed;
  }
  // 2. A reset whose store clear failed: try again. Until it works the old
  // network is never copied back from the store, nor joined from it.
  uint32_t marker = 0;
  storeClearPending_ = kv_.getU32(Space::Wifi, kEraseStoreKey, marker);
  if (storeClearPending_ && clearStore_()) {
    kv_.remove(Space::Wifi, kEraseStoreKey);
    storeClearPending_ = false;
  }

  Network system;
  const StoreRead store = readSystemStore_(system);
  const uint32_t storeFp = store == StoreRead::Network ? fingerprintNetwork(system) : emptyFingerprint();

  uint8_t blob[kNetworkBlobBytes + 1];
  size_t length = 0;
  KvRead netRead = kv_.getBlob(Space::Wifi, "net", blob, sizeof(blob), length);
  Network stored;
  memset(&stored, 0, sizeof(stored));
  if (netRead == KvRead::Ok && !(decodeNetwork(blob, length, stored) && stored.ssid[0] != '\0')) {
    netRead = KvRead::Error;  // wrong size or unknown version: not "nothing saved"
  }
  secureZero(blob, sizeof(blob));

  if (netRead == KvRead::Error) {
    // Ours, but unreadable: leave it (and any copy mark) alone, write nothing,
    // and reconnect from the radio's flash config as older firmware did.
    secureZero(&stored, sizeof(stored));
    secureZero(&system, sizeof(system));
    storedFallback_ = !storeClearPending_;
    return UpgradeCopy::SavedUnreadable;
  }

  if (netRead == KvRead::Absent) {
    UpgradeCopy result = UpgradeCopy::NothingStored;
    // First boot of this firmware (or nothing set up yet): copy the store.
    if (storeClearPending_ || store == StoreRead::Empty || store == StoreRead::Absent) {
      result = UpgradeCopy::NothingStored;
    } else if (store == StoreRead::Unreadable) {
      result = UpgradeCopy::Unreadable;
    } else if (storage_.writeNetwork(Key::SavedNetwork, system)) {
      rememberStore_(storeFp);
      kv_.remove(Space::Wifi, kSystemNextKey);
      result = UpgradeCopy::Copied;
    } else {
      result = UpgradeCopy::CopyFailed;
    }
    // Nothing of our own: the radio's flash config is what there is.
    storedFallback_ = result == UpgradeCopy::Unreadable || result == UpgradeCopy::CopyFailed;
    secureZero(&system, sizeof(system));
    return result;
  }

  memcpy(&saved_, &stored, sizeof(saved_));
  secureZero(&stored, sizeof(stored));
  hasSaved_ = true;
  UpgradeCopy result = UpgradeCopy::AlreadySaved;

  uint32_t known = 0;
  uint32_t next = 0;
  uint32_t knownEpoch = 0;
  const bool hasKnown = kv_.getU32(Space::Wifi, kSystemFpKey, known);
  const bool hasNext = kv_.getU32(Space::Wifi, kSystemNextKey, next);
  const bool hasEpoch = kv_.getU32(Space::Wifi, kSystemEpochKey, knownEpoch);
  const uint32_t savedFp = fingerprintNetwork(saved_);

  const bool olderFirmwareReset = store == StoreRead::Empty && hasKnown && known != emptyFingerprint() &&
                                  hasEpoch && resetEpoch_ > knownEpoch;
  // A store holding half of the saved network and half of another shares
  // its name or its password with the saved network.
  const bool shareHalf = store == StoreRead::Network && (memcmp(system.ssid, saved_.ssid, sizeof(saved_.ssid)) == 0 ||
                                                         memcmp(system.pass, saved_.pass, sizeof(saved_.pass)) == 0);

  if (hasNext && olderFirmwareReset) {
    // Older firmware's factory reset wins over a copy that was under way.
    removeMark_(kSystemNextKey);
    storage_.remove(Key::SavedNetwork);
    removeMark_(kSystemFpKey);
    removeMark_(kSystemEpochKey);
    secureZero(&saved_, sizeof(saved_));
    hasSaved_ = false;
    result = UpgradeCopy::StoreCleared;
  } else if (hasNext && store == StoreRead::Network && storeFp != next && hasKnown && storeFp != known &&
             !shareHalf) {
    // Neither the network being copied, nor the one before it, nor half of
    // either: the owner moved the board to another network under older
    // firmware. Newer truth.
    if (storage_.writeNetwork(Key::SavedNetwork, system)) {
      rememberStore_(storeFp);
      removeMark_(kSystemNextKey);
      result = UpgradeCopy::Recopied;
    } else {
      nextWritten_ = true;
      nextFp_ = next;
    }
  } else if (hasNext) {
    // A copy into the store was under way. Every copy writes this mark
    // first (mirror_), so a store holding half of two networks is only ever
    // seen here: the saved network wins and the copy is made again.
    nextWritten_ = true;
    nextFp_ = next;
    if (store == StoreRead::Network && storeFp == next && next == savedFp) {
      rememberStore_(storeFp);  // it had finished
      kv_.remove(Space::Wifi, kSystemNextKey);
      nextWritten_ = false;
    } else {
      mirrorPending_ = true;
    }
  } else if (store == StoreRead::Network && hasKnown && storeFp != known) {
    // The store holds a whole network this firmware never wrote: older
    // firmware ran (a rollback) and the owner changed the Wi-Fi. Newer truth.
    if (storage_.writeNetwork(Key::SavedNetwork, system)) {
      rememberStore_(storeFp);
      result = UpgradeCopy::Recopied;
    }
  } else if (olderFirmwareReset) {
    // Emptied, and the reset counter grew since this firmware last wrote the
    // store: older firmware's factory reset. Only then is the network forgotten.
    storage_.remove(Key::SavedNetwork);
    kv_.remove(Space::Wifi, kSystemFpKey);
    kv_.remove(Space::Wifi, kSystemEpochKey);
    secureZero(&saved_, sizeof(saved_));
    hasSaved_ = false;
    result = UpgradeCopy::StoreCleared;
  } else if (store == StoreRead::Network && storeFp == savedFp) {
    if (!hasKnown || known != storeFp || !hasEpoch) {
      rememberStore_(storeFp);
    }
  } else {
    // Absent, unreadable, emptied without a reset, or an earlier copy that
    // failed: keep the saved network and copy it again.
    mirrorPending_ = true;
  }
  secureZero(&system, sizeof(system));
  return result;
}

bool Service::mirror_(const Network& network) {
  // Order: "a copy is under way" mark, the copy, "the store holds this", mark
  // removed. Without the mark nothing touches the store: a cut inside the
  // copy must always be seen at the next boot (begin()).
  const uint32_t fp = fingerprintNetwork(network);
  lastMirrorAtMs_ = clock_.nowMs();
  if (!nextWritten_ || nextFp_ != fp) {
    if (!kv_.putU32(Space::Wifi, kSystemNextKey, fp)) {
      mirrorPending_ = true;
      if (mirrorFailures_ < 255) ++mirrorFailures_;
      return false;
    }
    nextWritten_ = true;
    nextFp_ = fp;
  }
  if (!system_.write(network)) {
    mirrorPending_ = true;
    if (mirrorFailures_ < 255) ++mirrorFailures_;
    return false;
  }
  mirrorFailures_ = 0;
  rememberStore_(fp);
  kv_.remove(Space::Wifi, kSystemNextKey);
  nextWritten_ = false;
  mirrorPending_ = false;
  if (storeClearPending_) {
    // The store holds the new network now, not the erased one.
    removeMark_(kEraseStoreKey);
    storeClearPending_ = false;
  }
  return true;
}

Boot Service::boot() {
  booting_ = true;
  bootJoinRecorded_ = false;
  core_.setStoredFallback(storedFallback_);
  const Boot outcome = core_.boot();
  booting_ = false;
  if (core_.hasPendingClaim() && bootJoinRecorded_) {
    join_(bootJoin_.ssid, bootJoin_.pass);
  }
  secureZero(&bootJoin_, sizeof(bootJoin_));
  bootJoinRecorded_ = false;
  claimDue_ = false;
  return outcome;
}

void Service::join_(const char* ssid, const char* pass) {
  if (booting_) {
    // Applied after boot only if an attempt is running (see boot()).
    memset(&bootJoin_, 0, sizeof(bootJoin_));
    strncpy(bootJoin_.ssid, ssid ? ssid : "", sizeof(bootJoin_.ssid) - 1);
    strncpy(bootJoin_.pass, pass ? pass : "", sizeof(bootJoin_.pass) - 1);
    bootJoinRecorded_ = true;
    return;
  }
  wifi_.join(ssid, pass);
  // Whatever was up before is gone; only a new association counts as connected.
  wasConnected_ = wifi_.connected();
}

Submit Service::submit(const ProvisionRequest& request, Source source, bool boardSetUp) {
  if (wifi_.writesToFlash()) {
    // The candidate would be written to flash by the join: refuse until the
    // board restarts (backToRamStorage).
    return Submit::StorageFailed;
  }
  const Submit result = core_.submit(request, source, boardSetUp);
  if (result == Submit::Accepted) {
    claimDue_ = false;
    claimRetryMs_ = kClaimRetryMs;
    claimReason_[0] = '\0';
  }
  return result;
}

bool Service::cancel() {
  const bool pending = core_.hasPendingClaim();
  core_.cancel();
  return pending;
}

void Service::onWifiDisconnected(uint8_t reason) {
  wasConnected_ = false;
  // ASSOC_LEAVE is the board leaving on its own (a join's disconnect, the
  // core's auto-reconnect doing WiFi.disconnect() before WiFi.begin()). It is
  // no verdict on the network and must not break a run of refused passwords.
  // On the attempt's network it still counts as a drop, so the join retries.
  if (reason == kReasonAssocLeave && core_.phase() != ProvisioningCore::Phase::Connected) {
    return;
  }
  core_.onWifiDisconnected(reason);
}

void Service::tick() {
  const bool connected = wifi_.connected();
  if (connected && !wasConnected_) {
    const bool before = core_.readyToClaim();
    core_.onWifiConnected();
    if (!before && core_.readyToClaim()) {
      claimDue_ = true;  // claim at once on a new connection
    }
  }
  wasConnected_ = connected;
  core_.tick();
  claimIfDue_();
  // The retry runs only on the saved network's live connection (never
  // during an attempt, never while a join is in progress: the port never
  // stops the station), and backs off: 1, 5, 30 minutes, then next boot.
  if (mirrorPending_ && hasSaved_ && connected && !core_.hasPendingClaim()) {
    const uint32_t wait = mirrorFailures_ == 0 ? 0 : mirrorRetryDelayMs(mirrorFailures_);
    const bool due = mirrorFailures_ == 0 || (wait != 0 && static_cast<uint32_t>(clock_.nowMs() - lastMirrorAtMs_) >= wait);
    if (due) {
      mirror_(saved_);
    }
  }
}

void Service::claimIfDue_() {
  if (!core_.readyToClaim() || !wasConnected_) {
    return;
  }
  const uint32_t now = clock_.nowMs();
  if (!claimDue_ && static_cast<uint32_t>(now - lastClaimAtMs_) < claimRetryMs_) {
    return;
  }
  claimDue_ = false;
  lastClaimAtMs_ = now;

  // The call gets its own copy; the answer is applied to the session it was
  // asked for, whatever happened to the attempt in the meantime.
  memcpy(&scratch_, &core_.pendingRequest(), sizeof(scratch_));
  memcpy(claimSession_, scratch_.onboardingSessionId, sizeof(claimSession_));
  const ClaimResult result = claimer_.redeem(scratch_);
  secureZero(&scratch_, sizeof(scratch_));

  switch (result.kind) {
    case ClaimResult::Kind::Claimed:
      claimRetryMs_ = kClaimRetryMs;
      if (core_.onClaimAnswer(claimSession_, ClaimAnswer::Claimed) == ClaimAnswerResult::CommitFailed) {
        // Kept: the redeem is idempotent, so the next answer commits again.
        listener_.onClaimRetry("commit_failed");
      }
      break;
    case ClaimResult::Kind::Final:
      copyReason(claimReason_, sizeof(claimReason_), result.reason);
      core_.onClaimAnswer(claimSession_, ClaimAnswer::Final);
      break;
    case ClaimResult::Kind::RetryLater:
    default:
      claimRetryMs_ = result.retryAfterMs > 0 ? result.retryAfterMs : kClaimRetryMs;
      if (core_.hasPendingClaim() && strcmp(claimSession_, core_.pendingRequest().onboardingSessionId) == 0) {
        copyReason(claimReason_, sizeof(claimReason_), result.reason);
        listener_.onClaimRetry(claimReason_);
      }
      break;
  }
  claimSession_[0] = '\0';
}

void Service::joinSaved() {
  if (hasSaved_) {
    join_(saved_.ssid, saved_.pass);
    return;
  }
  if (storeClearPending_) {
    return;  // the radio's config is the erased network: never join it
  }
  wifi_.joinStored();
  wasConnected_ = wifi_.connected();
}

bool Service::eraseAll(uint32_t targetResetEpoch) {
  const bool marked = kv_.putU32(Space::Wifi, kErasingKey, targetResetEpoch);
  eraseWifi_();
  return marked;
}

void Service::eraseFinished(uint32_t resetEpochNow) {
  if (storeClearPending_) {
    kv_.putU32(Space::Wifi, kEraseStoreKey, 1);  // before the erase mark goes
  }
  removeMark_(kErasingKey);  // if it stays, begin() sees it is stale
  eraseResumed_ = false;
  resetEpoch_ = resetEpochNow;  // a setup in this boot records the new counter
}

constexpr int kClearHabitAttempts = 5;

void finishFactoryReset(Service& service, FactoryResetSteps& steps, uint32_t targetResetEpoch) {
  if (steps.resetEpoch() < targetResetEpoch) {
    // Stored before the counter says so, or the old days come back, for the next
    // owner too. Flash that keeps refusing must not hang the reset.
    for (int attempt = 1; !steps.clearHabit() && attempt < kClearHabitAttempts; ++attempt) {
      steps.waitToRetry();
    }
    steps.raiseResetEpoch();
  }
  steps.clearUserState();
  steps.clearCloudKeys();
  service.eraseFinished(steps.resetEpoch());
}

bool Service::scratchClear() const {
  const uint8_t* bytes = reinterpret_cast<const uint8_t*>(&scratch_);
  for (size_t i = 0; i < sizeof(scratch_); ++i) {
    if (bytes[i] != 0) return false;
  }
  return true;
}

} // namespace ProvisioningService
