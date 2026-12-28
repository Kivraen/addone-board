#pragma once

// The one provisioning path (Docs/plans/r5-browser-setup-design.md 2.4-2.5,
// stage S3). The hotspot `POST /session` and the USB `setup_provision` /
// `setup_cancel` both end here. Pure C++ (host-tested): the board's storage,
// radio, ESP-IDF Wi-Fi store and claim call are ports, filled in by
// provisioning_ports.* on the board and by fakes in the host tests.
//
// It wraps ProvisioningCore (the commit rule) and adds:
//   - the storage layout: ao_wifi/net (saved network, one blob),
//     ao_claim/cand (candidate, one blob), ao_claim/candMinutes, and the
//     claim keys older firmware already uses (claimToken, sessionId, hwProfile);
//   - the upgrade copy: on the first boot of this firmware the saved network
//     is read from the ESP-IDF store (nvs.net80211, sta.ssid / sta.pswd);
//   - the mirror of every commit into that store (for a rollback);
//   - the claim loop: the claim is called only while the attempt's network is
//     up, and its answer is applied to the attempt it was asked for;
//   - steady-state reconnects by name.

#include <stddef.h>
#include <stdint.h>

#include "provisioning_codec.h"
#include "provisioning_core.h"

namespace ProvisioningService {

using ProvisioningCodec::ProvisionRequest;
using ProvisioningCore::Network;

// Zeroes memory in a way the compiler may not drop.
void secureZero(void* data, size_t length);

// --- Ports -----------------------------------------------------------------------

enum class Space : uint8_t {
  Wifi = 0,   // ao_wifi
  Claim = 1,  // ao_claim
};

enum class KvRead : uint8_t {
  Ok = 0,
  Absent,  // no such key (or namespace)
  Error,   // there, but it could not be read or does not fit
};

// nvs on the board. Every put is one nvs write plus commit: after a power cut
// the key holds the old or the new value, whole.
class KeyValue {
public:
  virtual ~KeyValue() {}
  // False when absent or when the value does not fit `capacity` (with NUL).
  virtual bool getString(Space space, const char* key, char* out, size_t capacity) = 0;
  virtual bool putString(Space space, const char* key, const char* value) = 0;  // "" is a value
  virtual bool getU32(Space space, const char* key, uint32_t& out) = 0;
  virtual bool putU32(Space space, const char* key, uint32_t value) = 0;
  // Absent only when the key is not there; anything else that fails is Error.
  virtual KvRead getBlob(Space space, const char* key, uint8_t* out, size_t capacity, size_t& length) = 0;
  virtual bool putBlob(Space space, const char* key, const uint8_t* data, size_t length) = 0;
  // True when the key is gone afterwards (also when it was never there).
  virtual bool remove(Space space, const char* key) = 0;
};

// The ESP-IDF Wi-Fi store (namespace nvs.net80211), the one older firmware
// reconnects from with a bare WiFi.begin().
class SystemWifiStore {
public:
  enum class Read : uint8_t { Ok = 0, Absent, Error };
  virtual ~SystemWifiStore() {}
  virtual Read readSsidBlob(uint8_t* out, size_t capacity, size_t& length) = 0;      // sta.ssid
  virtual Read readPasswordBlob(uint8_t* out, size_t capacity, size_t& length) = 0;  // sta.pswd
  // Both report whether the config reached flash. The driver refuses a
  // config while the station connects: clear() stops the station first,
  // write() stops it only if it is connecting, not when it is connected.
  virtual bool write(const Network& network) = 0;  // the mirror
  virtual bool clear() = 0;                        // factory reset
};

class Wifi {
public:
  virtual ~Wifi() {}
  // Join this network. If the station is connected to anything, it is
  // disconnected first, so a "connected" afterwards is a new association.
  virtual void join(const char* ssid, const char* pass) = 0;
  // The network in the radio's own flash config, as older firmware joined
  // it. Only when no network is saved in ao_wifi (an upgrade whose copy did
  // not parse). Must restore that config even after a join by name.
  virtual void joinStored() = 0;
  virtual bool linked() { return false; }  // associated, with or without an address
  virtual bool connected() = 0;
  // The driver could not be put back to RAM storage after a copy into the
  // ESP-IDF store: a join by name would write that network to flash. No new
  // setup attempt is taken until the board restarts.
  virtual bool writesToFlash() = 0;
};

struct ClaimResult {
  enum class Kind : uint8_t { Claimed = 0, RetryLater, Final };
  Kind kind = Kind::RetryLater;
  uint32_t retryAfterMs = 3000;
  // The server's reason (R2 3.11), e.g. "owned_by_other_account". Never a secret.
  const char* reason = "";
};

class Claimer {
public:
  virtual ~Claimer() {}
  // One claim call for this request (blocking on the board).
  virtual ClaimResult redeem(const ProvisionRequest& request) = 0;
};

class Listener {
public:
  virtual ~Listener() {}
  // claimReason: the server's reason for a refused claim, "" otherwise.
  virtual void onEvent(const ProvisioningCore::Event& event, const char* claimReason) = 0;
  virtual void onClaimRetry(const char* reason) = 0;
  // The core asks for the hotspot (the attempt ended and no network works).
  virtual void onHotspotRequested() = 0;
};

// --- Pure parts, exposed for the tests ------------------------------------------

constexpr uint8_t kNetworkBlobVersion = 1;
constexpr size_t kNetworkBlobBytes = 1 + sizeof(Network::ssid) + sizeof(Network::pass);

// ao_wifi/net and ao_claim/cand: version byte, ssid (NUL-padded), pass (NUL-padded).
void encodeNetwork(const Network& network, uint8_t out[kNetworkBlobBytes]);
bool decodeNetwork(const uint8_t* data, size_t length, Network& out);

enum class Parse : uint8_t { Ok = 0, Empty, Bad };
// sta.ssid as the ESP-IDF store keeps it (assumed layout, design 2.5; bench
// check B6 captures a real blob): uint32 little-endian length, then 32 bytes.
Parse parseSystemSsid(const uint8_t* data, size_t length, char out[sizeof(Network::ssid)]);
// sta.pswd: 64 (or 65) bytes, the password up to the first NUL. A 64-character
// key does not fit a Network and is Bad.
Parse parseSystemPassword(const uint8_t* data, size_t length, char out[sizeof(Network::pass)]);

// Notices that the ESP-IDF store changed. A hash, not a copy.
uint32_t fingerprintNetwork(const Network& network);

// Putting the radio's flash config back after a join by name (the board's
// ArduinoWifi::joinStored). Each step reports what the driver said.
class StoredConfigSteps {
public:
  virtual ~StoredConfigSteps() {}
  virtual void stopStation() = 0;          // esp_wifi_disconnect, always
  virtual bool setSnapshot() = 0;          // esp_wifi_set_config(STA, snapshot)
  virtual void wait(uint32_t ms) = 0;
  virtual bool hotspotUp() = 0;
  virtual bool reloadFromFlash() = 0;      // radio off and on: the driver reads its flash config
  virtual void begin() = 0;                // WiFi.begin()
};
// Unrestored: nothing was joined (the RAM config still holds the failed
// candidate); every other answer ends with begin().
enum class StoredRestore : uint8_t { Snapshot = 0, SnapshotRetried, Reloaded, Unrestored };
StoredRestore restoreStoredConfig(StoredConfigSteps& steps, bool haveSnapshot);

// Switching the driver back to RAM storage after one flash write
// (EspSystemWifiStore). Stuck: still on flash storage; the board then takes
// no setup attempt until it restarts (Wifi::writesToFlash).
class RamStorageSteps {
public:
  virtual ~RamStorageSteps() {}
  virtual bool setRamStorage() = 0;    // esp_wifi_set_storage(WIFI_STORAGE_RAM)
  virtual bool hotspotUp() = 0;
  virtual bool reloadRadio() = 0;      // radio off and on: init sets RAM storage again
};
enum class RamStorage : uint8_t { Back = 0, BackRetried, Reloaded, Stuck };
RamStorage backToRamStorage(RamStorageSteps& steps);

// A set-up board left in setup with the hotspot after an attempt ended
// (FirmwareApp): back to tracking, whose reconnect policy retries the saved
// network for ever (ReconnectPolicy), once nobody has used it for this long.
// A hotspot the owner opened waits longer, and closes after half an hour even
// with a phone still joined; an attempt starts both waits again.
constexpr uint32_t kHotspotIdleReturnMs = 5UL * 60UL * 1000UL;
constexpr uint32_t kOwnerHotspotIdleReturnMs = 10UL * 60UL * 1000UL;
constexpr uint32_t kOwnerHotspotMaxMs = 30UL * 60UL * 1000UL;
class HotspotSession {
public:
  // The hotspot opened; byOwner: the button or the app. Sticks for the session.
  void opened(bool byOwner, uint32_t nowMs);
  // An attempt ended and the board stays in setup.
  void attemptEnded(bool boardSetUp, uint32_t nowMs);
  // A phone on the hotspot, or an attempt running: not idle.
  void busy(uint32_t nowMs) { idleSinceMs_ = nowMs; }
  // Leaving setup: the session is over.
  void closed();
  // True once: the board should stop the hotspot and go back to tracking.
  bool shouldReturn(bool boardSetUp, bool attemptPending, bool clientConnected, uint32_t nowMs);
  bool armed() const { return armed_; }
  bool ownerRequested() const { return ownerRequested_; }

private:
  bool ownerRequested_ = false;
  bool armed_ = false;
  uint32_t idleSinceMs_ = 0;
  uint32_t startedAtMs_ = 0;
};

// The steady-state reconnect policy (FirmwareApp: Tracking, TimeInvalid,
// Reward, FriendCelebration). Three quick tries (each 15 s, then 5 / 15 s
// apart), then one try every 2 minutes for ever; the hotspot never opens.
constexpr uint32_t kReconnectTryMs = 15000;
constexpr uint32_t kReconnectSlowMs = 2UL * 60UL * 1000UL;
constexpr uint8_t kReconnectQuickTries = 3;
class ReconnectPolicy {
public:
  enum class Action : uint8_t {
    None = 0,
    Begin,      // join the saved network now
    GiveUp,     // the try timed out: stop the station (WiFi.disconnect)
    Exhausted,  // as GiveUp, and the quick tries are used up (logged once)
  };
  Action tick(bool connected, uint32_t nowMs);
  void reset();
  uint8_t tries() const { return tries_; }

private:
  bool active_ = false;
  uint32_t startedAtMs_ = 0;
  uint32_t nextAtMs_ = 0;
  bool waiting_ = false;
  uint8_t tries_ = 0;
};

// How long after the n-th failed copy into the ESP-IDF store the next is
// tried (n from 1); 0: not before the next boot.
uint32_t mirrorRetryDelayMs(uint8_t failures);

// What the firmware does once an attempt ended (FirmwareApp).
enum class AfterAttempt : uint8_t {
  StayInSetup = 0,   // the hotspot stays, or reopens
  ReturnToTracking,  // a set-up board changed over USB: back once on its network
  KeepState,         // ended at boot on a tracking board: nothing to do
};
AfterAttempt afterAttemptEnded(bool inSetupRecovery, bool boardSetUp, bool attemptStartedWithHotspot);
struct TrackingReturn {
  bool enter = false;
  bool stopHotspot = false;
};
TrackingReturn trackingReturn(bool returnWaiting, bool attemptPending, ProvisioningCore::Phase phase,
                              bool hotspotRunning);

// One `setup_event` as the setup page reads it (lib/setup/types.ts
// BoardEvent): `reason` is what the page acts on, `final` only on
// wifi_failed and claim_failed, `message` a short static text. `wifi_reason`
// (the radio's last disconnect reason) is extra; the page ignores it.
struct WireEvent {
  const char* event = "";
  const char* reason = "";
  bool hasFinal = false;
  bool isFinal = false;
  uint8_t wifiReason = 0;
  const char* message = "";
};
// claimReason: the server's reason for a refused claim (R2 3.11), "" otherwise.
WireEvent wireEvent(const ProvisioningCore::Event& event, const char* claimReason);
WireEvent wireClaimRetry(const char* serverReason);
// Text the page's describeSessionRefusal() recognises, per server reason.
const char* claimRefusalMessage(const char* serverReason);

// --- The service -----------------------------------------------------------------

enum class UpgradeCopy : uint8_t {
  AlreadySaved = 0,  // ao_wifi holds a network and the ESP-IDF store did not change
  Copied,            // first boot: copied from the ESP-IDF store
  SavedUnreadable,   // ao_wifi/net is there but unreadable: left alone, radio config used
  EraseResumed,      // a factory reset was cut short: its Wi-Fi part was finished now
  NothingStored,     // nothing in ao_wifi, nothing in the ESP-IDF store
  Unreadable,        // nothing in ao_wifi; the store holds what this firmware cannot read
  CopyFailed,        // nothing in ao_wifi; the copy could not be written
  Recopied,          // the store changed under older firmware (a rollback): copied again
  StoreCleared,      // older firmware's factory reset (store empty, reset epoch grew)
};

class Service {
public:
  Service(KeyValue& kv, SystemWifiStore& systemStore, Wifi& wifi, Claimer& claimer, ProvisioningCore::Clock& clock,
          Listener& listener);

  // Once, early: an interrupted erase, the upgrade copy and the saved
  // network. `resetEpoch` is the board's factory-reset counter (older
  // firmware raises it too). Touches no radio, except to finish an erase.
  UpgradeCopy begin(uint32_t resetEpoch);
  // Once, after begin(): the pending attempt, if any (core boot rules). A
  // resumed attempt joins its network now; anything else is left to the
  // caller (steady-state reconnects, the hotspot), so boot never forces the
  // hotspot on a board that is set up.
  ProvisioningCore::Boot boot();

  ProvisioningCore::Submit submit(const ProvisionRequest& request, ProvisioningCore::Source source, bool boardSetUp);
  // True when an attempt was pending.
  bool cancel();

  // From the main loop. Disconnect reasons first, then tick().
  void onWifiDisconnected(uint8_t reason);
  void tick();

  // Steady state: join the saved network by name (bare WiFi.begin() only
  // when nothing is saved).
  void joinSaved();

  // Factory reset, resumable. eraseAll() marks ao_wifi/erasing (with the
  // reset epoch it leads to), erases the attempt (claim token first), the
  // ESP-IDF store, then ao_wifi. The caller then clears the user state and
  // calls eraseFinished(), which removes the mark last. A boot that finds
  // the mark finishes the Wi-Fi part (begin() answers EraseResumed) and the
  // caller repeats its part. False when the mark could not be written.
  bool eraseAll(uint32_t targetResetEpoch);
  // Forgets the saved network and leaves it. Refused while an attempt runs.
  bool forgetSaved();
  // `resetEpochNow` is the counter after the caller raised it.
  void eraseFinished(uint32_t resetEpochNow);
  bool eraseResumed(uint32_t& targetResetEpoch) const {
    targetResetEpoch = eraseTarget_;
    return eraseResumed_;
  }
  // The ESP-IDF store could not be emptied: retried at each boot, and the
  // old network is never copied back from it meanwhile.
  bool storeClearPending() const { return storeClearPending_; }

  bool hasPendingClaim() const { return core_.hasPendingClaim(); }
  ProvisioningCore::Phase phase() const { return core_.phase(); }
  bool hasSavedNetwork() const { return hasSaved_; }
  const char* savedSsid() const { return hasSaved_ ? saved_.ssid : ""; }
  bool usesStoredFallback() const { return storedFallback_; }
  bool mirrorPending() const { return mirrorPending_; }
  uint8_t mirrorFailures() const { return mirrorFailures_; }
  uint32_t pendingMinutes() const { return core_.pendingMinutes(); }
  // For tests: the claim call's copy of the request is gone.
  bool scratchClear() const;
  const ProvisioningCore::Core& core() const { return core_; }

private:
  class CoreStorage : public ProvisioningCore::Storage {
  public:
    explicit CoreStorage(Service& service) : s_(service) {}
    bool readString(ProvisioningCore::Key key, char* out, size_t capacity) override;
    bool writeString(ProvisioningCore::Key key, const char* value) override;
    bool readU32(ProvisioningCore::Key key, uint32_t& out) override;
    bool writeU32(ProvisioningCore::Key key, uint32_t value) override;
    bool readNetwork(ProvisioningCore::Key key, Network& out) override;
    bool writeNetwork(ProvisioningCore::Key key, const Network& value) override;
    void remove(ProvisioningCore::Key key) override;
    bool mirrorSavedNetwork(const Network& network) override;

  private:
    Service& s_;
  };

  class CoreRadio : public ProvisioningCore::Radio {
  public:
    explicit CoreRadio(Service& service) : s_(service) {}
    void join(const char* ssid, const char* pass) override;
    void joinStored() override;
    bool linked() override { return s_.wifi_.linked(); }
    void openHotspot() override;

  private:
    Service& s_;
  };

  class CoreEvents : public ProvisioningCore::Events {
  public:
    explicit CoreEvents(Service& service) : s_(service) {}
    void emit(const ProvisioningCore::Event& event) override;

  private:
    Service& s_;
  };

  // Absent: no sta.ssid at all. Empty: there, and holds no network.
  enum class StoreRead : uint8_t { Network = 0, Empty, Absent, Unreadable };
  void join_(const char* ssid, const char* pass);
  void claimIfDue_();
  bool mirror_(const Network& network);
  bool clearStore_();
  bool removeMark_(const char* key);
  void eraseWifi_();
  void rememberStore_(uint32_t fingerprint);
  StoreRead readSystemStore_(Network& out);

  KeyValue& kv_;
  SystemWifiStore& system_;
  Wifi& wifi_;
  Claimer& claimer_;
  ProvisioningCore::Clock& clock_;
  Listener& listener_;
  CoreStorage storage_{*this};
  CoreRadio radio_{*this};
  CoreEvents events_{*this};
  ProvisioningCore::Core core_{storage_, clock_, radio_, events_};

  Network saved_;
  bool hasSaved_ = false;
  bool storedFallback_ = false;
  bool mirrorPending_ = false;
  uint8_t mirrorFailures_ = 0;  // since boot; see mirrorRetryDelayMs
  bool nextWritten_ = false;
  uint32_t nextFp_ = 0;
  uint32_t lastMirrorAtMs_ = 0;
  uint32_t resetEpoch_ = 0;
  bool storeClearPending_ = false;
  bool eraseResumed_ = false;
  uint32_t eraseTarget_ = 0;

  bool booting_ = false;
  bool bootJoinRecorded_ = false;
  Network bootJoin_;

  bool wasConnected_ = false;
  bool claimDue_ = false;
  uint32_t lastClaimAtMs_ = 0;
  uint32_t claimRetryMs_ = 3000;  // ClaimAnswer::kRetryMs
  char claimSession_[ProvisioningCodec::kSessionIdChars + 1];
  char claimReason_[48];
  ProvisionRequest scratch_;
};

// The rest of a factory reset after the Wi-Fi erase (FirmwareApp), both in
// the reset itself and when a boot resumes one: clear the days and settings
// (days are never cleared without the erase mark: a power cut would leave an
// empty board in its account), raise the reset counter to the target (never
// past it), clear the user state, then the cloud keys, then
// Service::eraseFinished() (the erase mark goes last).
class FactoryResetSteps {
public:
  virtual ~FactoryResetSteps() {}
  virtual uint32_t resetEpoch() = 0;
  virtual bool clearHabit() = 0;       // days and settings; false: not stored
  virtual void waitToRetry() = 0;
  virtual void raiseResetEpoch() = 0;  // by one
  virtual void clearUserState() = 0;   // claim keys, ready flag
  virtual void clearCloudKeys() = 0;   // device token, MQTT credentials
};
void finishFactoryReset(Service& service, FactoryResetSteps& steps, uint32_t targetResetEpoch);

} // namespace ProvisioningService
