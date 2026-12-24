#include "provisioning_ports.h"

#include "home_page.h"

#include <WiFi.h>
#include <esp_wifi.h>
#include <nvs.h>

#include "cloud_client.h"
#include "provisioning_store.h"

namespace ProvisioningPorts {

using ProvisioningService::Space;

namespace {

constexpr const char* kSystemWifiNamespace = "nvs.net80211";
constexpr unsigned long kDisconnectWaitMs = 1000;

const char* namespaceFor(Space space) {
  return space == Space::Wifi ? "ao_wifi" : "ao_claim";
}

class Handle {
public:
  Handle(const char* nameSpace, bool write) {
    opened_ = nvs_open(nameSpace, write ? NVS_READWRITE : NVS_READONLY, &handle_);
  }
  ~Handle() {
    if (opened_ == ESP_OK) nvs_close(handle_);
  }
  esp_err_t opened() const { return opened_; }
  nvs_handle_t get() const { return handle_; }

private:
  nvs_handle_t handle_ = 0;
  esp_err_t opened_ = ESP_FAIL;
};

bool commit(const Handle& handle, esp_err_t written) {
  return written == ESP_OK && nvs_commit(handle.get()) == ESP_OK;
}

// A network saved with a password is joined only when it asks for one: an open
// copy of its name, put up by somebody nearby, is left alone. Same rule as
// WiFi.setMinSecurity below, which counts only for joins with a password.
constexpr wifi_auth_mode_t kLowestSecurity = WIFI_AUTH_WPA_PSK;

void refuseOpenCopy(wifi_config_t& conf) {
  if (conf.sta.password[0] != '\0' && conf.sta.threshold.authmode < kLowestSecurity) {
    conf.sta.threshold.authmode = kLowestSecurity;
  }
}

// What WiFi.begin(ssid, pass) sets with the hotspot's settings (all-channel
// scan, lowest security), so the mirror equals the running config.
void staConfigFor(const ProvisioningService::Network& network, wifi_config_t& conf) {
  memset(&conf, 0, sizeof(conf));
  strncpy(reinterpret_cast<char*>(conf.sta.ssid), network.ssid, sizeof(conf.sta.ssid));
  strncpy(reinterpret_cast<char*>(conf.sta.password), network.pass, sizeof(conf.sta.password));
  conf.sta.scan_method = WIFI_ALL_CHANNEL_SCAN;
  conf.sta.sort_method = WIFI_CONNECT_AP_BY_SIGNAL;
  conf.sta.threshold.rssi = -127;
  conf.sta.threshold.authmode = WIFI_AUTH_OPEN;
  refuseOpenCopy(conf);
  conf.sta.pmf_cfg.capable = true;
  conf.sta.pmf_cfg.required = false;
}

// One esp_wifi_set_config with the ESP-IDF store switched to flash, then back
// to RAM. Needs the Wi-Fi driver started (it is, after any join).
// Set when the driver could not be put back to RAM storage: joins by name
// would then write to flash, so no setup attempt is taken (writesToFlash).
bool gFlashStorageStuck = false;

class EspRamStorageSteps : public ProvisioningService::RamStorageSteps {
public:
  bool setRamStorage() override { return esp_wifi_set_storage(WIFI_STORAGE_RAM) == ESP_OK; }
  bool hotspotUp() override { return (WiFi.getMode() & WIFI_MODE_AP) != 0; }
  bool reloadRadio() override {
    const wifi_mode_t mode = WiFi.getMode();
    WiFi.mode(WIFI_OFF);
    return WiFi.mode(mode == WIFI_MODE_NULL ? WIFI_STA : mode);
  }
};

bool setConfigInFlash(wifi_config_t& conf) {
  if (WiFi.getMode() == WIFI_MODE_NULL || gFlashStorageStuck) {
    return false;
  }
  if (esp_wifi_set_storage(WIFI_STORAGE_FLASH) != ESP_OK) {
    return false;
  }
  const esp_err_t written = esp_wifi_set_config(WIFI_IF_STA, &conf);
  EspRamStorageSteps steps;
  const ProvisioningService::RamStorage back = ProvisioningService::backToRamStorage(steps);
  if (back == ProvisioningService::RamStorage::Stuck) {
    gFlashStorageStuck = true;
    Serial.println("Setup: the radio stays on flash storage; no new setup until the board restarts.");
  }
  // After a reload the driver re-read its flash config, which holds what was
  // just written, so the write still counts.
  return written == ESP_OK && back != ProvisioningService::RamStorage::Stuck;
}

ProvisioningService::SystemWifiStore::Read readSystemBlob(const char* key, uint8_t* out, size_t capacity,
                                                         size_t& length) {
  length = 0;
  Handle handle(kSystemWifiNamespace, false);
  if (handle.opened() == ESP_ERR_NVS_NOT_FOUND) {
    return ProvisioningService::SystemWifiStore::Read::Absent;
  }
  if (handle.opened() != ESP_OK) {
    return ProvisioningService::SystemWifiStore::Read::Error;
  }
  size_t size = capacity;
  const esp_err_t err = nvs_get_blob(handle.get(), key, out, &size);
  if (err == ESP_ERR_NVS_NOT_FOUND) {
    return ProvisioningService::SystemWifiStore::Read::Absent;
  }
  if (err != ESP_OK) {
    return ProvisioningService::SystemWifiStore::Read::Error;
  }
  length = size;
  return ProvisioningService::SystemWifiStore::Read::Ok;
}

} // namespace

// --- NvsKeyValue -------------------------------------------------------------------

bool NvsKeyValue::getString(Space space, const char* key, char* out, size_t capacity) {
  Handle handle(namespaceFor(space), false);
  size_t size = capacity;
  const bool ok = handle.opened() == ESP_OK && nvs_get_str(handle.get(), key, out, &size) == ESP_OK;
  if (!ok && capacity > 0) {
    ProvisioningService::secureZero(out, capacity);
  }
  return ok;
}

bool NvsKeyValue::putString(Space space, const char* key, const char* value) {
  Handle handle(namespaceFor(space), true);
  return handle.opened() == ESP_OK && commit(handle, nvs_set_str(handle.get(), key, value));
}

bool NvsKeyValue::getU32(Space space, const char* key, uint32_t& out) {
  Handle handle(namespaceFor(space), false);
  return handle.opened() == ESP_OK && nvs_get_u32(handle.get(), key, &out) == ESP_OK;
}

bool NvsKeyValue::putU32(Space space, const char* key, uint32_t value) {
  Handle handle(namespaceFor(space), true);
  return handle.opened() == ESP_OK && commit(handle, nvs_set_u32(handle.get(), key, value));
}

ProvisioningService::KvRead NvsKeyValue::getBlob(Space space, const char* key, uint8_t* out, size_t capacity,
                                                 size_t& length) {
  using ProvisioningService::KvRead;
  length = 0;
  Handle handle(namespaceFor(space), false);
  if (handle.opened() == ESP_ERR_NVS_NOT_FOUND) {
    return KvRead::Absent;  // the namespace was never written
  }
  if (handle.opened() != ESP_OK) {
    return KvRead::Error;
  }
  size_t size = capacity;
  const esp_err_t err = nvs_get_blob(handle.get(), key, out, &size);
  if (err == ESP_ERR_NVS_NOT_FOUND) {
    return KvRead::Absent;
  }
  if (err != ESP_OK) {
    return KvRead::Error;  // includes ESP_ERR_NVS_INVALID_LENGTH (too large)
  }
  length = size;
  return KvRead::Ok;
}

bool NvsKeyValue::putBlob(Space space, const char* key, const uint8_t* data, size_t length) {
  Handle handle(namespaceFor(space), true);
  return handle.opened() == ESP_OK && commit(handle, nvs_set_blob(handle.get(), key, data, length));
}

bool NvsKeyValue::remove(Space space, const char* key) {
  Handle handle(namespaceFor(space), true);
  if (handle.opened() != ESP_OK) {
    Serial.printf("Setup: could not open storage to remove '%s'.\n", key);
    return false;
  }
  const esp_err_t erased = nvs_erase_key(handle.get(), key);
  if (erased == ESP_ERR_NVS_NOT_FOUND) {
    return true;  // nothing to remove
  }
  if (erased != ESP_OK || nvs_commit(handle.get()) != ESP_OK) {
    Serial.printf("Setup: could not remove '%s'.\n", key);
    return false;
  }
  return true;
}

// --- EspSystemWifiStore ------------------------------------------------------------

ProvisioningService::SystemWifiStore::Read EspSystemWifiStore::readSsidBlob(uint8_t* out, size_t capacity,
                                                                            size_t& length) {
  return readSystemBlob("sta.ssid", out, capacity, length);
}

ProvisioningService::SystemWifiStore::Read EspSystemWifiStore::readPasswordBlob(uint8_t* out, size_t capacity,
                                                                                size_t& length) {
  return readSystemBlob("sta.pswd", out, capacity, length);
}

bool EspSystemWifiStore::write(const ProvisioningService::Network& network) {
  wifi_config_t conf;
  staConfigFor(network, conf);
  // Never stops the station: a copy refused while a join runs is retried
  // later on a live connection (Service::tick).
  const bool ok = setConfigInFlash(conf);
  ProvisioningService::secureZero(&conf, sizeof(conf));
  if (!ok) {
    // ao_wifi already holds the network; the copy is tried again later.
    Serial.println("Setup: copying the saved Wi-Fi into the ESP-IDF store failed; will retry.");
  }
  return ok;
}

bool EspSystemWifiStore::clear() {
  // Today's factory reset (WiFi.disconnect(true, true)) wrote an empty config
  // to flash; with RAM storage it no longer reaches flash, so do it here.
  if (WiFi.getMode() == WIFI_MODE_NULL) {
    WiFi.mode(WIFI_STA);
  }
  // The driver refuses a config while the station connects: stop it first.
  esp_wifi_disconnect();
  wifi_config_t conf;
  memset(&conf, 0, sizeof(conf));
  const bool ok = setConfigInFlash(conf);
  if (!ok) {
    Serial.println("Setup: emptying the ESP-IDF Wi-Fi store failed.");
  }
  return ok;
}

// --- ArduinoWifi -----------------------------------------------------------------------

void ArduinoWifi::begin() {
  // Must run before the radio first starts: the storage mode is applied once,
  // when the driver initialises (WiFiGeneric.cpp wifiLowLevelInit).
  WiFi.persistent(false);
  WiFi.setScanMethod(WIFI_ALL_CHANNEL_SCAN);
  WiFi.setMinSecurity(kLowestSecurity);
  if (!reasons_) {
    reasons_ = xQueueCreate(16, sizeof(uint8_t));
    WiFi.onEvent(
        [this](arduino_event_id_t, arduino_event_info_t info) {
          const uint8_t reason = info.wifi_sta_disconnected.reason;
          if (reasons_) {
            xQueueSend(reasons_, &reason, 0);  // dropped when full: the next ones count
          }
        },
        ARDUINO_EVENT_WIFI_STA_DISCONNECTED);
  }
}

void ArduinoWifi::snapshotStoredConfig_() {
  if (!keepStored_ || snapshotTaken_) {
    return;
  }
  // Before any join by name the driver's STA config is the one it loaded
  // from flash at init (RAM storage: joins never change flash).
  if (WiFi.getMode() == WIFI_MODE_NULL) {
    WiFi.mode(WIFI_STA);
  }
  snapshotTaken_ = esp_wifi_get_config(WIFI_IF_STA, &storedConfig_) == ESP_OK;
}

void ArduinoWifi::join(const char* ssid, const char* pass) {
  snapshotStoredConfig_();
  if (WiFi.isConnected()) {
    // A new association, so "connected" afterwards proves this network.
    WiFi.disconnect(false, false);
    const unsigned long startedAtMs = millis();
    while (WiFi.isConnected() && millis() - startedAtMs < kDisconnectWaitMs) {
      delay(10);
    }
  }
  WiFi.begin(ssid, (pass && pass[0] != '\0') ? pass : nullptr);
}

namespace {
class ArduinoStoredSteps : public ProvisioningService::StoredConfigSteps {
public:
  explicit ArduinoStoredSteps(wifi_config_t& snapshot) : snapshot_(snapshot) {}
  void stopStation() override { esp_wifi_disconnect(); }
  bool setSnapshot() override { return esp_wifi_set_config(WIFI_IF_STA, &snapshot_) == ESP_OK; }
  void wait(uint32_t ms) override { delay(ms); }
  bool hotspotUp() override { return (WiFi.getMode() & WIFI_MODE_AP) != 0; }
  bool reloadFromFlash() override {
    // WIFI_OFF deinitialises the driver; the next mode() initialises it,
    // and init reads the STA config from flash (WiFiGeneric.cpp
    // wifiLowLevelInit, then RAM storage again).
    const wifi_mode_t mode = WiFi.getMode();
    WiFi.mode(WIFI_OFF);
    return WiFi.mode(mode == WIFI_MODE_NULL ? WIFI_STA : mode);
  }
  void begin() override {
    // Firmware before 2.2.1 stored this config with no lowest security. Only
    // the running copy changes: storage is RAM.
    wifi_config_t conf;
    if (WiFi.enableSTA(true) && esp_wifi_get_config(WIFI_IF_STA, &conf) == ESP_OK &&
        conf.sta.password[0] != '\0' && conf.sta.threshold.authmode < kLowestSecurity) {
      refuseOpenCopy(conf);
      esp_wifi_disconnect();
      if (esp_wifi_set_config(WIFI_IF_STA, &conf) != ESP_OK) {
        Serial.println("Setup: could not set the lowest Wi-Fi security for the stored network.");
      }
    }
    ProvisioningService::secureZero(&conf, sizeof(conf));
    WiFi.begin();
  }

private:
  wifi_config_t& snapshot_;
};
} // namespace

void ArduinoWifi::joinStored() {
  // A join by name replaced the RAM config: put the flash one back first.
  ArduinoStoredSteps steps(storedConfig_);
  const ProvisioningService::StoredRestore restored = ProvisioningService::restoreStoredConfig(steps, snapshotTaken_);
  if (restored == ProvisioningService::StoredRestore::Unrestored) {
    Serial.println("Setup: could not put the radio's own Wi-Fi config back; will try again.");
  }
}

bool ArduinoWifi::linked() {
  wifi_ap_record_t record;
  return esp_wifi_sta_get_ap_info(&record) == ESP_OK;
}

bool ArduinoWifi::connected() {
  return WiFi.status() == WL_CONNECTED;
}

bool ArduinoWifi::writesToFlash() {
  return gFlashStorageStuck;
}

bool ArduinoWifi::popDisconnect(uint8_t& reason) {
  if (!reasons_ || xQueueReceive(reasons_, &reason, 0) != pdTRUE) {
    return false;
  }
  if (reason == WIFI_REASON_NO_AP_FOUND) {
    // The driver gives the same reason for both.
    Serial.println("Wi-Fi: network not found, or it asks for no password (or only WEP) although one is saved.");
  }
  return true;
}

// --- CloudClaimer -------------------------------------------------------------------

ProvisioningService::ClaimResult CloudClaimer::redeem(const ProvisioningCodec::ProvisionRequest& request) {
  if (HomePage::isHomeRequest(request)) {
    // Nothing to claim: the board is on the network it was asked to join.
    ProvisioningService::ClaimResult joined;
    joined.kind = ProvisioningService::ClaimResult::Kind::Claimed;
    homeJoined_ = true;
    return joined;
  }
  if (!cloud_.isConfigured()) {
    // As before: the claim waits; the attempt's deadline still runs.
    ProvisioningService::ClaimResult later;
    later.reason = "cloud_not_configured";
    return later;
  }
  ProvisioningContract::PendingClaim claim;
  static_assert(sizeof(claim.claimToken) >= sizeof(request.claimToken), "claim token buffer");
  static_assert(sizeof(claim.onboardingSessionId) >= sizeof(request.onboardingSessionId), "session buffer");
  static_assert(sizeof(claim.hardwareProfileHint) >= sizeof(request.hardwareProfileHint), "hint buffer");
  memcpy(claim.claimToken, request.claimToken, sizeof(request.claimToken));
  memcpy(claim.onboardingSessionId, request.onboardingSessionId, sizeof(request.onboardingSessionId));
  memcpy(claim.hardwareProfileHint, request.hardwareProfileHint, sizeof(request.hardwareProfileHint));

  const CloudClient::ClaimOutcome outcome = cloud_.redeemPendingClaim(claim, store_.resetEpoch());
  ProvisioningService::secureZero(&claim, sizeof(claim));

  reason_ = outcome.reason;
  ProvisioningService::ClaimResult result;
  result.retryAfterMs = outcome.retryAfterMs;
  result.reason = reason_.c_str();
  switch (outcome.result) {
    case CloudClient::ClaimOutcome::Result::Claimed:
      result.kind = ProvisioningService::ClaimResult::Kind::Claimed;
      break;
    case CloudClient::ClaimOutcome::Result::Final:
      result.kind = ProvisioningService::ClaimResult::Kind::Final;
      break;
    case CloudClient::ClaimOutcome::Result::RetryLater:
    default:
      result.kind = ProvisioningService::ClaimResult::Kind::RetryLater;
      break;
  }
  return result;
}

} // namespace ProvisioningPorts
