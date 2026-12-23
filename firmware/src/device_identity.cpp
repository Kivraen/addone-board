#include "device_identity.h"

#include <WiFi.h>
#include <esp_random.h>
#include <mbedtls/md.h>
#include <nvs.h>
#include <nvs_flash.h>

#include "cloud_config.h"
#include "nvs_evidence.h"

namespace {

constexpr const char* kIdentityNamespace = "ao_ident";
// Namespaces and keys the ID mode table reads (owned by other modules).
constexpr const char* kClaimNamespace = "ao_claim";
constexpr const char* kReadyForTrackingKey = "readyTrack";
constexpr const char* kResetEpochKey = "resetEpoch";
constexpr const char* kCloudNamespace = "ao_cloud";
constexpr const char* kMqttUsernameKey = "mqttUser";
constexpr const char* kDeviceAuthTokenKey = "deviceAuth";

NvsEvidence::NvsResult toNvsResult(esp_err_t error) {
  switch (error) {
    case ESP_OK:
      return NvsEvidence::NvsResult::Ok;
    case ESP_ERR_NVS_NOT_FOUND:
      return NvsEvidence::NvsResult::NotFound;
    case ESP_ERR_NVS_TYPE_MISMATCH:
      return NvsEvidence::NvsResult::TypeMismatch;
    case ESP_ERR_NVS_INVALID_LENGTH:
      return NvsEvidence::NvsResult::InvalidLength;
    default:
      return NvsEvidence::NvsResult::OtherError;
  }
}

IdentityCore::ReadStatus mapReadError(esp_err_t error) {
  return NvsEvidence::readStatusFor(toNvsResult(error));
}

// Opens ao_ident read-only. A namespace that does not exist yet reads as
// "not found" for every key.
IdentityCore::ReadStatus openForRead(nvs_handle_t& handle) {
  return NvsEvidence::openStatusFor(toNvsResult(nvs_open(kIdentityNamespace, NVS_READONLY, &handle)));
}

// Whether a key exists in another namespace, whatever its type.
IdentityCore::Evidence keyPresence(const char* nameSpace, const char* key) {
  nvs_handle_t handle = 0;
  const NvsEvidence::NvsResult opened = toNvsResult(nvs_open(nameSpace, NVS_READONLY, &handle));
  if (opened != NvsEvidence::NvsResult::Ok) {
    return NvsEvidence::presenceFrom(opened, nullptr, 0);
  }
  uint8_t u8Value = 0;
  uint32_t u32Value = 0;
  size_t length = 0;
  const NvsEvidence::NvsResult attempts[] = {
      toNvsResult(nvs_get_u8(handle, key, &u8Value)),
      toNvsResult(nvs_get_u32(handle, key, &u32Value)),
      toNvsResult(nvs_get_str(handle, key, nullptr, &length)),
      toNvsResult(nvs_get_blob(handle, key, nullptr, &length)),
  };
  nvs_close(handle);
  return NvsEvidence::presenceFrom(opened, attempts, sizeof(attempts) / sizeof(attempts[0]));
}

// ao_claim/readyTrack is a Preferences bool (u8). Present only when true.
IdentityCore::Evidence readyForTrackingEvidence() {
  nvs_handle_t handle = 0;
  const NvsEvidence::NvsResult opened = toNvsResult(nvs_open(kClaimNamespace, NVS_READONLY, &handle));
  if (opened != NvsEvidence::NvsResult::Ok) {
    return NvsEvidence::readyForTrackingFrom(opened, NvsEvidence::NvsResult::OtherError, 0);
  }
  uint8_t value = 0;
  const NvsEvidence::NvsResult read = toNvsResult(nvs_get_u8(handle, kReadyForTrackingKey, &value));
  nvs_close(handle);
  return NvsEvidence::readyForTrackingFrom(opened, read, value);
}

void efuseMac(uint8_t out[6]) {
  const uint64_t chipid = ESP.getEfuseMac();
  for (int index = 0; index < 6; ++index) {
    out[index] = static_cast<uint8_t>((chipid >> (8 * index)) & 0xFF);
  }
}

} // namespace

// --- Store ------------------------------------------------------------------

IdentityCore::ReadStatus DeviceIdentity::NvsStore::readBlob(const char* key,
                                                           uint8_t* out,
                                                           size_t capacity,
                                                           size_t& outLength) {
  outLength = 0;
  nvs_handle_t handle = 0;
  const IdentityCore::ReadStatus opened = openForRead(handle);
  if (opened != IdentityCore::ReadStatus::Ok) {
    return opened;
  }
  size_t length = capacity;
  const esp_err_t error = nvs_get_blob(handle, key, out, &length);
  nvs_close(handle);
  if (error == ESP_OK) {
    outLength = length;
  }
  return mapReadError(error);
}

IdentityCore::ReadStatus DeviceIdentity::NvsStore::readU8(const char* key, uint8_t& out) {
  nvs_handle_t handle = 0;
  const IdentityCore::ReadStatus opened = openForRead(handle);
  if (opened != IdentityCore::ReadStatus::Ok) {
    return opened;
  }
  const esp_err_t error = nvs_get_u8(handle, key, &out);
  nvs_close(handle);
  return mapReadError(error);
}

IdentityCore::ReadStatus DeviceIdentity::NvsStore::readString(const char* key, char* out, size_t capacity) {
  nvs_handle_t handle = 0;
  const IdentityCore::ReadStatus opened = openForRead(handle);
  if (opened != IdentityCore::ReadStatus::Ok) {
    return opened;
  }
  size_t length = capacity;
  const esp_err_t error = nvs_get_str(handle, key, out, &length);
  nvs_close(handle);
  return mapReadError(error);
}

bool DeviceIdentity::NvsStore::writeBlob(const char* key, const uint8_t* data, size_t length) {
  nvs_handle_t handle = 0;
  if (nvs_open(kIdentityNamespace, NVS_READWRITE, &handle) != ESP_OK) {
    return false;
  }
  const bool ok = nvs_set_blob(handle, key, data, length) == ESP_OK && nvs_commit(handle) == ESP_OK;
  nvs_close(handle);
  return ok;
}

bool DeviceIdentity::NvsStore::writeU8(const char* key, uint8_t value) {
  nvs_handle_t handle = 0;
  if (nvs_open(kIdentityNamespace, NVS_READWRITE, &handle) != ESP_OK) {
    return false;
  }
  const bool ok = nvs_set_u8(handle, key, value) == ESP_OK && nvs_commit(handle) == ESP_OK;
  nvs_close(handle);
  return ok;
}

bool DeviceIdentity::NvsStore::writeString(const char* key, const char* value) {
  nvs_handle_t handle = 0;
  if (nvs_open(kIdentityNamespace, NVS_READWRITE, &handle) != ESP_OK) {
    return false;
  }
  const bool ok = nvs_set_str(handle, key, value) == ESP_OK && nvs_commit(handle) == ESP_OK;
  nvs_close(handle);
  return ok;
}

bool DeviceIdentity::NvsStore::eraseKey(const char* key) {
  nvs_handle_t handle = 0;
  const esp_err_t openError = nvs_open(kIdentityNamespace, NVS_READWRITE, &handle);
  if (openError != ESP_OK) {
    return false;
  }
  const esp_err_t error = nvs_erase_key(handle, key);
  const bool ok = (error == ESP_OK || error == ESP_ERR_NVS_NOT_FOUND) && nvs_commit(handle) == ESP_OK;
  nvs_close(handle);
  return ok;
}

// --- Platform -----------------------------------------------------------------

void DeviceIdentity::EspPlatform::init() {
  if (!mutex_) {
    mutex_ = xSemaphoreCreateMutexStatic(&mutexBuffer_);
  }
}

bool DeviceIdentity::EspPlatform::radioOn() {
  // Never starts the radio: only reports it.
  return WiFi.getMode() != WIFI_MODE_NULL;
}

void DeviceIdentity::EspPlatform::fillRandom(uint8_t* out, size_t length) {
  esp_fill_random(out, length);
}

uint32_t DeviceIdentity::EspPlatform::microsNow() {
  return static_cast<uint32_t>(micros());
}

void DeviceIdentity::EspPlatform::lock() {
  if (mutex_) {
    xSemaphoreTake(mutex_, portMAX_DELAY);
  }
}

void DeviceIdentity::EspPlatform::unlock() {
  if (mutex_) {
    xSemaphoreGive(mutex_);
  }
}

// --- Crypto -------------------------------------------------------------------

bool DeviceIdentity::MbedCrypto::sha256(const uint8_t* data,
                                        size_t length,
                                        uint8_t out[IdentityProof::kDigestBytes]) const {
  const mbedtls_md_info_t* info = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  return info && mbedtls_md(info, data, length, out) == 0;
}

bool DeviceIdentity::MbedCrypto::hmacSha256(const uint8_t* key,
                                            size_t keyLength,
                                            const uint8_t* message,
                                            size_t messageLength,
                                            uint8_t out[IdentityProof::kDigestBytes]) const {
  const mbedtls_md_info_t* info = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  return info && mbedtls_md_hmac(info, key, keyLength, message, messageLength, out) == 0;
}

// --- DeviceIdentity -------------------------------------------------------------

DeviceIdentity::DeviceIdentity() : core_(store_, platform_, crypto_) {}

void DeviceIdentity::begin() {
  platform_.init();

  IdentityCore::BootEvidence evidence;
  evidence.readyForTracking = readyForTrackingEvidence();
  evidence.mqttUsername = keyPresence(kCloudNamespace, kMqttUsernameKey);
  evidence.deviceAuthToken = keyPresence(kCloudNamespace, kDeviceAuthTokenKey);
  evidence.resetEpoch = keyPresence(kClaimNamespace, kResetEpochKey);

  uint8_t mac[6];
  efuseMac(mac);
  core_.begin(mac, CloudConfig::kIdentityEnvLabel, evidence);
}

bool DeviceIdentity::ensure() {
  return core_.ensure();
}

bool DeviceIdentity::hasIdentity() const {
  return core_.hasIdentity();
}

String DeviceIdentity::hardwareUid() const {
  char uid[IdentityProof::kUidBufferBytes];
  core_.hardwareUid(uid, sizeof(uid));
  return String(uid);
}

String DeviceIdentity::apSsid() const {
  String uid = hardwareUid();
  if (uid.length() < 4) {
    // No ID yet: name the hotspot after the MAC so setup mode still shows up.
    uint8_t mac[6];
    efuseMac(mac);
    char suffix[5];
    snprintf(suffix, sizeof(suffix), "%02X%02X", mac[4], mac[5]);
    return String("AddOne-") + suffix;
  }
  return "AddOne-" + uid.substring(uid.length() - 4);
}

bool DeviceIdentity::isMacMode() const {
  return core_.isMacMode();
}

bool DeviceIdentity::isProvisionalMacMode() const {
  return core_.mode() == IdentityCore::IdMode::MacProvisional;
}

bool DeviceIdentity::isStorageError() const {
  return core_.state() == IdentityCore::State::StorageError;
}

bool DeviceIdentity::isUnusable() const {
  const IdentityCore::State state = core_.state();
  return state == IdentityCore::State::StorageError || state == IdentityCore::State::Unavailable ||
         state == IdentityCore::State::CreateFailed;
}

const char* DeviceIdentity::stateName() const {
  return IdentityCore::stateName(core_.state());
}

const char* DeviceIdentity::modeName() const {
  return IdentityCore::modeName(core_.mode());
}

const char* DeviceIdentity::identityScheme() const {
  return core_.hasIdentity() ? IdentityProof::kScheme : "none";
}

bool DeviceIdentity::proofKeyHex(char out[IdentityProof::kHexDigestBufferBytes]) const {
  return core_.proofKeyHex(out);
}

bool DeviceIdentity::claimProof(const char* claimToken,
                                const char* deviceAuthToken,
                                uint32_t resetEpoch,
                                char* outUid,
                                size_t outUidSize,
                                char outProof[IdentityProof::kHexDigestBufferBytes]) const {
  return core_.claimProof(claimToken, deviceAuthToken, resetEpoch, outUid, outUidSize, outProof);
}

bool DeviceIdentity::isRegisteredWithServer() const {
  return core_.isRegistered();
}

bool DeviceIdentity::markRegistered() {
  return core_.markRegistered();
}

void DeviceIdentity::clearRegistered() {
  core_.clearRegistered();
}

bool DeviceIdentity::hasConflict() const {
  return core_.hasConflict();
}

void DeviceIdentity::markConflict() {
  core_.markConflict();
}

bool DeviceIdentity::clearConflict() {
  return core_.clearConflict();
}

bool DeviceIdentity::lockMacMode() {
  return core_.lockMacMode();
}

bool DeviceIdentity::switchToFingerprint() {
  return core_.switchToFingerprint();
}

bool DeviceIdentity::readStorageUsage(uint32_t& usedEntries, uint32_t& freeEntries) {
  nvs_stats_t stats{};
  if (nvs_get_stats(nullptr, &stats) != ESP_OK) {
    return false;
  }
  usedEntries = static_cast<uint32_t>(stats.used_entries);
  freeEntries = static_cast<uint32_t>(stats.free_entries);
  return true;
}

bool DeviceIdentity::wipeAllStorage() {
  // nvs_flash_erase de-initialises the default partition first, then erases it.
  return nvs_flash_erase() == ESP_OK;
}
