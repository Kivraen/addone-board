#pragma once

// The board side of ProvisioningService's ports (provisioning_service.h):
// nvs, the ESP-IDF Wi-Fi store, the radio and the claim call. Thin on
// purpose: every decision is in the service or the core, which the host tests
// run.

#include <Arduino.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <esp_wifi_types.h>

#include "provisioning_service.h"

class CloudClient;
class ProvisioningStore;

namespace ProvisioningPorts {

// ao_wifi and ao_claim through the nvs C API (Preferences::putString reports
// an empty string as a failed write).
class NvsKeyValue : public ProvisioningService::KeyValue {
public:
  bool getString(ProvisioningService::Space space, const char* key, char* out, size_t capacity) override;
  bool putString(ProvisioningService::Space space, const char* key, const char* value) override;
  bool getU32(ProvisioningService::Space space, const char* key, uint32_t& out) override;
  bool putU32(ProvisioningService::Space space, const char* key, uint32_t value) override;
  ProvisioningService::KvRead getBlob(ProvisioningService::Space space, const char* key, uint8_t* out, size_t capacity,
               size_t& length) override;
  bool putBlob(ProvisioningService::Space space, const char* key, const uint8_t* data, size_t length) override;
  bool remove(ProvisioningService::Space space, const char* key) override;
};

// nvs.net80211: read directly for the upgrade copy (no esp_wifi_init needed);
// written only through esp_wifi_set_config with flash storage switched on
// around the one call.
class EspSystemWifiStore : public ProvisioningService::SystemWifiStore {
public:
  Read readSsidBlob(uint8_t* out, size_t capacity, size_t& length) override;
  Read readPasswordBlob(uint8_t* out, size_t capacity, size_t& length) override;
  bool write(const ProvisioningService::Network& network) override;
  bool clear() override;
};

class ArduinoWifi : public ProvisioningService::Wifi {
public:
  // Before the radio first starts: RAM-only Wi-Fi storage, the join settings
  // the hotspot always used, and the disconnect-reason queue.
  void begin();
  // The saved network exists only in the radio's flash config (an upgrade
  // this firmware could not read): keep a RAM copy of that config before the
  // first join by name, so joinStored() can put it back.
  void keepStoredConfig(bool keep) { keepStored_ = keep; }
  void join(const char* ssid, const char* pass) override;
  void joinStored() override;
  bool linked() override;
  bool connected() override;
  bool writesToFlash() override;
  // From the main loop: one disconnect reason the Wi-Fi task reported.
  bool popDisconnect(uint8_t& reason);

private:
  void snapshotStoredConfig_();
  QueueHandle_t reasons_ = nullptr;
  bool keepStored_ = false;
  bool snapshotTaken_ = false;
  wifi_config_t storedConfig_{};
};

class CloudClaimer : public ProvisioningService::Claimer {
public:
  CloudClaimer(CloudClient& cloud, ProvisioningStore& store) : cloud_(cloud), store_(store) {}
  ProvisioningService::ClaimResult redeem(const ProvisioningCodec::ProvisionRequest& request) override;
  // The attempt just "claimed" only joined the home network (HomePage::isHomeRequest).
  bool takeHomeJoined() {
    const bool joined = homeJoined_;
    homeJoined_ = false;
    return joined;
  }

private:
  CloudClient& cloud_;
  ProvisioningStore& store_;
  String reason_{};
  bool homeJoined_ = false;
};

} // namespace ProvisioningPorts
