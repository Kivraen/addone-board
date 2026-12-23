#include "cloud_client.h"

#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>

#include <utility>

#include "cloud_config.h"
#include "cloud_timing.h"
#include "config.h"
#include "identity_proof.h"
#include "ota_client.h"

struct CloudClient::Connection {
  WiFiClientSecure client;
  HTTPClient http;  // last, so it goes before the client it uses
};

CloudClient::CloudClient() = default;
CloudClient::~CloudClient() = default;

namespace {
constexpr const char* kCloudPrefsNamespace = "ao_cloud";
constexpr const char* kDeviceAuthTokenKey = "deviceAuth";
constexpr const char* kMqttPasswordKey = "mqttPass";
constexpr const char* kMqttUsernameKey = "mqttUser";
// Design 3.1: a self-built board gets no broker login yet; ask again no
// sooner than an hour after the server says so.
constexpr unsigned long kBrokerLoginRetryAfterUnavailableMs = 3600000UL;
// Design 3.11: enrolment errors retry at most once per hour.
constexpr unsigned long kEnrollRetryMs = 3600000UL;
// A backend without the heartbeat storage fields is asked again this often.
constexpr unsigned long kHeartbeatStorageFieldsRetryMs = 6UL * 3600000UL;
// A fingerprint board whose identity could not be read or created this boot
// keeps its pending claim and looks again this often.
constexpr uint32_t kClaimWaitForIdentityMs = 30000;

String escapeJson(const String& input) {
  String output;
  output.reserve(input.length() + 8);

  for (size_t index = 0; index < input.length(); ++index) {
    const char c = input[index];
    switch (c) {
      case '"':
        output += "\\\"";
        break;
      case '\\':
        output += "\\\\";
        break;
      case '\n':
        output += "\\n";
        break;
      case '\r':
        output += "\\r";
        break;
      case '\t':
        output += "\\t";
        break;
      default:
        output += c;
        break;
    }
  }

  return output;
}

String buildRpcUrl(const char* rpcName) {
  String base = CloudConfig::kSupabaseProjectUrl;
  while (base.endsWith("/")) {
    base.remove(base.length() - 1);
  }

  base += "/rest/v1/rpc/";
  base += rpcName;
  return base;
}

// issue_device_mqtt_credentials raises exception 'broker_login_unavailable'
// (supabase/migrations/20261213107000_r2_broker_login_and_bench_tool.sql);
// PostgREST answers {"code":"P0001","message":"broker_login_unavailable",...}.
bool isBrokerLoginUnavailableError(const String& body) {
  if (body.isEmpty() || body.length() > 2048) {
    return false;
  }
  StaticJsonDocument<768> doc;
  if (deserializeJson(doc, body) != DeserializationError::Ok || !doc.is<JsonObject>()) {
    return false;
  }
  const char* code = doc["code"] | "";
  const char* message = doc["message"] | "";
  return strcmp(code, "P0001") == 0 && strcmp(message, "broker_login_unavailable") == 0;
}

bool isFunctionMissingResponse(int httpCode, const String& body) {
  return httpCode == 404 || body.indexOf("PGRST202") >= 0;
}

String generateDeviceAuthToken() {
  char token[65];
  uint32_t parts[4];
  // Only reached from cloud calls, so the radio is on and the draw is random.
  esp_fill_random(parts, sizeof(parts));
  snprintf(token,
           sizeof(token),
           "%08lx%08lx%08lx%08lx",
           static_cast<unsigned long>(parts[0]),
           static_cast<unsigned long>(parts[1]),
           static_cast<unsigned long>(parts[2]),
           static_cast<unsigned long>(parts[3]));
  return String(token);
}
} // namespace

void CloudClient::begin(DeviceIdentity& identity) {
  identity_ = &identity;
  authTokenProvisioningSuspended_ = false;
}

void CloudClient::clearPersistedDeviceAuthToken() {
  deviceAuthToken_ = "";
  authTokenProvisioningSuspended_ = true;

  Preferences prefs;
  prefs.begin(kCloudPrefsNamespace, false);
  prefs.remove(kDeviceAuthTokenKey);
  prefs.end();
}

void CloudClient::clearPersistedMqttTransportCredentials() {
  mqttBrokerUsername_ = "";
  mqttBrokerPassword_ = "";

  Preferences prefs;
  prefs.begin(kCloudPrefsNamespace, false);
  prefs.remove(kMqttUsernameKey);
  prefs.remove(kMqttPasswordKey);
  prefs.end();
}

const String& CloudClient::deviceAuthToken() {
  ensureDeviceAuthToken_();
  return deviceAuthToken_;
}

bool CloudClient::ensureMqttTransportCredentials() {
  if (!mqttBrokerUsername_.isEmpty() && !mqttBrokerPassword_.isEmpty()) {
    return true;
  }

  if (loadPersistedMqttTransportCredentials_()) {
    return true;
  }

  if (isBrokerLoginDeferred()) {
    return false;
  }

  if (!identity_ || !isConfigured() || WiFi.status() != WL_CONNECTED || !ensureDeviceAuthToken_()) {
    return false;
  }

  String payload = "{";
  payload += "\"p_hardware_uid\":\"";
  payload += escapeJson(identity_->hardwareUid());
  payload += "\",\"p_device_auth_token\":\"";
  payload += escapeJson(deviceAuthToken_);
  payload += "\"}";

  String response;
  if (!postRpc_("issue_device_mqtt_credentials", payload, response)) {
    if (isBrokerLoginUnavailableError(response)) {
      // The board stays on the 5-second HTTP command poll meanwhile.
      brokerLoginDeferred_ = true;
      brokerLoginDeferredSinceMs_ = millis();
      Serial.println("Broker login unavailable for this board; using HTTP polling, asking again in an hour.");
    }
    return false;
  }

  const size_t responseCapacity = response.length() * 2U + 1024U;
  DynamicJsonDocument doc(responseCapacity < 4096U ? 4096U : responseCapacity);
  DeserializationError error = deserializeJson(doc, response);
  if (error) {
    Serial.printf("Failed to parse MQTT credential payload: %s\n", error.c_str());
    return false;
  }

  JsonObjectConst credential;
  if (doc.is<JsonArrayConst>()) {
    JsonArrayConst entries = doc.as<JsonArrayConst>();
    if (entries.isNull() || entries.size() == 0) {
      Serial.println("MQTT credential payload was empty.");
      return false;
    }
    credential = entries[0].as<JsonObjectConst>();
  } else {
    credential = doc.as<JsonObjectConst>();
  }

  if (credential.isNull()) {
    Serial.println("MQTT credential payload was not a JSON object.");
    return false;
  }

  const String username = credential["mqtt_username"] | "";
  const String password = credential["mqtt_password"] | "";
  if (username.isEmpty() || password.isEmpty()) {
    Serial.println("MQTT credential payload was missing username or password.");
    return false;
  }

  Preferences prefs;
  prefs.begin(kCloudPrefsNamespace, false);
  prefs.putString(kMqttUsernameKey, username);
  prefs.putString(kMqttPasswordKey, password);
  prefs.end();

  mqttBrokerUsername_ = username;
  mqttBrokerPassword_ = password;
  Serial.printf("Provisioned device MQTT credentials for %s\n", identity_->hardwareUid().c_str());
  return true;
}

bool CloudClient::isBrokerLoginDeferred() const {
  return brokerLoginDeferred_ && millis() - brokerLoginDeferredSinceMs_ < kBrokerLoginRetryAfterUnavailableMs;
}

bool CloudClient::ackCommand(const String& commandId, CommandAckStatus status, const String& lastError) {
  if (!identity_ || !isConfigured() || WiFi.status() != WL_CONNECTED || !ensureDeviceAuthToken_() || commandId.isEmpty()) {
    return false;
  }

  String payload = "{";
  payload += "\"p_hardware_uid\":\"";
  payload += escapeJson(identity_->hardwareUid());
  payload += "\",\"p_device_auth_token\":\"";
  payload += escapeJson(deviceAuthToken_);
  payload += "\",\"p_command_id\":\"";
  payload += escapeJson(commandId);
  payload += "\",\"p_status\":\"";
  payload += ackStatusName_(status);
  payload += "\"";

  if (!lastError.isEmpty()) {
    payload += ",\"p_last_error\":\"";
    payload += escapeJson(lastError);
    payload += "\"";
  }

  payload += "}";

  String response;
  return postRpc_("ack_device_command", payload, response);
}

bool CloudClient::isConfigured() const {
  return strlen(CloudConfig::kSupabaseProjectUrl) > 0 && strlen(CloudConfig::kSupabaseAnonKey) > 0;
}

bool CloudClient::heartbeat() {
  if (!identity_ || !isConfigured() || WiFi.status() != WL_CONNECTED || !ensureDeviceAuthToken_()) {
    return false;
  }

  String payload = "{";
  payload += "\"p_hardware_uid\":\"";
  payload += escapeJson(identity_->hardwareUid());
  payload += "\",\"p_device_auth_token\":\"";
  payload += escapeJson(deviceAuthToken_);
  payload += "\",\"p_firmware_version\":\"";
  payload += escapeJson(Config::kFirmwareVersion);
  payload += "\",\"p_hardware_profile\":\"";
  payload += escapeJson(Config::kHardwareProfile);
  payload += "\"";
  const String basePayload = payload + "}";
  if (heartbeatStorageFieldsUnsupported_ &&
      millis() - heartbeatStorageFieldsUnsupportedAtMs_ >= kHeartbeatStorageFieldsRetryMs) {
    // The backend may have been updated meanwhile: try the fields again.
    heartbeatStorageFieldsUnsupported_ = false;
  }
  if (!heartbeatStorageFieldsUnsupported_) {
    appendStorageUsage_(payload);
  }
  payload += "}";

  String response;
  int httpCode = 0;
  bool ok = postRpc_("device_heartbeat", payload, response, &httpCode);
  if (!ok && !heartbeatStorageFieldsUnsupported_ && isFunctionMissingResponse(httpCode, response)) {
    // Backend without the storage-usage fields yet: keep heartbeating without them.
    heartbeatStorageFieldsUnsupported_ = true;
    heartbeatStorageFieldsUnsupportedAtMs_ = millis();
    Serial.println("Heartbeat storage fields unsupported by backend; sending without them for 6 hours.");
    ok = postRpc_("device_heartbeat", basePayload, response);
  }
  if (ok) {
    Serial.println("Cloud heartbeat OK");
  }
  return ok;
}

void CloudClient::appendStorageUsage_(String& payload) const {
  uint32_t usedEntries = 0;
  uint32_t freeEntries = 0;
  if (!DeviceIdentity::readStorageUsage(usedEntries, freeEntries)) {
    return;
  }
  payload += ",\"p_nvs_used_entries\":";
  payload += String(usedEntries);
  payload += ",\"p_nvs_free_entries\":";
  payload += String(freeEntries);
}

bool CloudClient::checkFirmwareRelease(OtaReleaseCheckResult& outResult, const String& currentConfirmedReleaseId) {
  outResult = OtaReleaseCheckResult{};
  if (!identity_ || !isConfigured() || WiFi.status() != WL_CONNECTED || !ensureDeviceAuthToken_()) {
    return false;
  }

  String payload = "{";
  payload += "\"p_hardware_uid\":\"";
  payload += escapeJson(identity_->hardwareUid());
  payload += "\",\"p_device_auth_token\":\"";
  payload += escapeJson(deviceAuthToken_);
  payload += "\",\"p_current_firmware_version\":\"";
  payload += escapeJson(Config::kFirmwareVersion);
  payload += "\",\"p_current_partition_layout\":\"";
  payload += escapeJson(runningOtaLayout());
  payload += "\"";

  if (!currentConfirmedReleaseId.isEmpty()) {
    payload += ",\"p_current_confirmed_release_id\":\"";
    payload += escapeJson(currentConfirmedReleaseId);
    payload += "\"";
  }

  payload += "}";

  String response;
  if (!postRpc_("check_device_firmware_release", payload, response)) {
    return false;
  }

  const size_t responseCapacity = response.length() * 2U + 2048U;
  DynamicJsonDocument doc(responseCapacity < 6144U ? 6144U : responseCapacity);
  JsonObjectConst resultObject;
  if (!extractRpcObject_(response, doc, resultObject)) {
    Serial.println("Failed to parse firmware release check payload.");
    return false;
  }

  outResult.decision = resultObject["decision"] | "";
  outResult.reason = resultObject["reason"] | "";
  outResult.targetReleaseId = resultObject["target_release_id"] | "";
  outResult.requestId = resultObject["request_id"] | "";
  outResult.commandId = resultObject["command_id"] | "";
  outResult.requestedAt = resultObject["requested_at"] | "";
  outResult.installAuthorized =
      resultObject["install_authorized"].isNull() ? false : resultObject["install_authorized"].as<bool>();

  JsonVariantConst releaseVariant = resultObject["release"];
  if (!releaseVariant.isNull() && releaseVariant.is<JsonObjectConst>()) {
    outResult.hasRelease = parseOtaReleaseEnvelope_(releaseVariant, outResult.release);
  }

  if (outResult.targetReleaseId.isEmpty() && outResult.hasRelease) {
    outResult.targetReleaseId = outResult.release.releaseId;
  }

  return !outResult.decision.isEmpty();
}

bool CloudClient::hasPersistedDeviceAuthToken() const {
  Preferences prefs;
  prefs.begin(kCloudPrefsNamespace, true);
  const bool hasToken = prefs.isKey(kDeviceAuthTokenKey);
  prefs.end();
  return hasToken;
}

const String& CloudClient::mqttTransportPassword() const {
  return mqttBrokerPassword_;
}

const String& CloudClient::mqttTransportUsername() const {
  return mqttBrokerUsername_;
}

bool CloudClient::pullCommands(DeviceCommand* outCommands, size_t maxCommands, size_t& outCount) {
  outCount = 0;
  if (!outCommands || maxCommands == 0 || !identity_ || !isConfigured() || WiFi.status() != WL_CONNECTED || !ensureDeviceAuthToken_()) {
    return false;
  }

  String payload = "{";
  payload += "\"p_hardware_uid\":\"";
  payload += escapeJson(identity_->hardwareUid());
  payload += "\",\"p_device_auth_token\":\"";
  payload += escapeJson(deviceAuthToken_);
  payload += "\",\"p_limit\":";
  payload += String(maxCommands);
  payload += "}";

  String response;
  if (!postRpc_("pull_device_commands", payload, response)) {
    return false;
  }

  const size_t responseCapacity = response.length() * 2U + 2048U;
  DynamicJsonDocument doc(responseCapacity < 12288U ? 12288U : responseCapacity);
  DeserializationError error = deserializeJson(doc, response);
  if (error) {
    Serial.printf("Failed to parse command payload: %s\n", error.c_str());
    return false;
  }

  JsonArray commands = doc.as<JsonArray>();
  if (commands.isNull()) {
    Serial.println("Command payload was not a JSON array.");
    return false;
  }

  for (JsonObject entry : commands) {
    if (outCount >= maxCommands) {
      break;
    }

    DeviceCommand& command = outCommands[outCount++];
    command.id = entry["id"] | "";
    command.kind = entry["kind"] | "";
    command.requestedAt = entry["requested_at"] | "";

    JsonVariantConst payloadObject = entry["payload"];
    if (payloadObject.is<JsonObjectConst>()) {
      JsonObjectConst payloadJson = payloadObject.as<JsonObjectConst>();
      serializeJson(payloadJson, command.payloadJson);
      command.localDate = payloadJson["local_date"] | "";
      command.effectiveAt = payloadJson["effective_at"] | "";
      if (!payloadJson["is_done"].isNull()) {
        command.isDone = payloadJson["is_done"].as<bool>();
        command.hasSetDayStatePayload = !command.localDate.isEmpty();
      }
      command.hasHistoryDraftPayload = payloadJson["updates"].is<JsonArrayConst>();
      if (!payloadJson["base_revision"].isNull()) {
        command.baseRevision = payloadJson["base_revision"].as<uint32_t>();
        command.hasBaseRevision = true;
      }

      command.settingsSync.hasAmbientAuto = !payloadJson["ambient_auto"].isNull();
      command.settingsSync.hasRewardEnabled = !payloadJson["reward_enabled"].isNull();
      command.settingsSync.hasDayResetTime = !payloadJson["day_reset_time"].isNull();
      command.settingsSync.hasName = !payloadJson["name"].isNull();
      command.settingsSync.hasPaletteCustom = payloadJson.containsKey("palette_custom") && payloadJson["palette_custom"].is<JsonObjectConst>();
      command.settingsSync.hasPalettePreset = !payloadJson["palette_preset"].isNull();
      command.settingsSync.hasRewardTrigger = !payloadJson["reward_trigger"].isNull();
      command.settingsSync.hasRewardType = !payloadJson["reward_type"].isNull();
      command.settingsSync.hasTimezone = !payloadJson["timezone"].isNull();
      command.settingsSync.hasBrightness = !payloadJson["brightness"].isNull();
      command.settingsSync.hasWeeklyTarget = !payloadJson["weekly_target"].isNull();
      command.settingsSync.hasWeeklyTargetEffectiveWeekStart = !payloadJson["weekly_target_effective_week_start"].isNull();

      command.settingsSync.ambientAuto = command.settingsSync.hasAmbientAuto ? payloadJson["ambient_auto"].as<bool>() : true;
      command.settingsSync.rewardEnabled = command.settingsSync.hasRewardEnabled ? payloadJson["reward_enabled"].as<bool>() : false;
      command.settingsSync.dayResetTime = payloadJson["day_reset_time"] | "";
      command.settingsSync.name = payloadJson["name"] | "";
      if (command.settingsSync.hasPaletteCustom) {
        String paletteCustomJson;
        serializeJson(payloadJson["palette_custom"], paletteCustomJson);
        command.settingsSync.paletteCustomJson = paletteCustomJson;
      } else {
        command.settingsSync.paletteCustomJson = "";
      }
      command.settingsSync.palettePreset = payloadJson["palette_preset"] | "";
      command.settingsSync.rewardTrigger = payloadJson["reward_trigger"] | "";
      command.settingsSync.rewardType = payloadJson["reward_type"] | "";
      command.settingsSync.timezone = payloadJson["timezone"] | "";
      command.settingsSync.weeklyTargetEffectiveWeekStart = payloadJson["weekly_target_effective_week_start"] | "";
      command.settingsSync.brightness =
          command.settingsSync.hasBrightness ? payloadJson["brightness"].as<uint8_t>() : 70;
      command.settingsSync.weeklyTarget = command.settingsSync.hasWeeklyTarget
                                              ? payloadJson["weekly_target"].as<uint8_t>()
                                              : Config::kDefaultWeeklyMinimum;
      command.hasSyncSettingsPayload =
          command.settingsSync.hasAmbientAuto || command.settingsSync.hasRewardEnabled || command.settingsSync.hasDayResetTime ||
          command.settingsSync.hasName ||
          command.settingsSync.hasPaletteCustom ||
          command.settingsSync.hasPalettePreset || command.settingsSync.hasRewardTrigger || command.settingsSync.hasRewardType ||
          command.settingsSync.hasTimezone || command.settingsSync.hasBrightness || command.settingsSync.hasWeeklyTarget;
    }
  }

  // The server picks the oldest ones but does not return them in order.
  for (size_t index = 1; index < outCount; ++index) {
    for (size_t at = index; at > 0 && outCommands[at].requestedAt < outCommands[at - 1].requestedAt; --at) {
      std::swap(outCommands[at], outCommands[at - 1]);
    }
  }

  return true;
}

bool CloudClient::queueFriendCelebration(const String& sourceLocalDate,
                                         const HabitTracker::WeekDate& currentWeekStart,
                                         uint8_t todayRow,
                                         uint8_t weeklyTarget,
                                         const String& boardDaysJson,
                                         const String& weekTargetsJson,
                                         const String& palettePreset,
                                         const String& paletteCustomJson,
                                         const String& emittedAt,
                                         const String& recipeJson,
                                         const String& dayLogJson) {
  if (!identity_ || !isConfigured() || WiFi.status() != WL_CONNECTED || !ensureDeviceAuthToken_()) {
    return false;
  }

  if (sourceLocalDate.isEmpty() || boardDaysJson.isEmpty()) {
    return false;
  }

  String payload = "{";
  payload += "\"p_hardware_uid\":\"";
  payload += escapeJson(identity_->hardwareUid());
  payload += "\",\"p_device_auth_token\":\"";
  payload += escapeJson(deviceAuthToken_);
  payload += "\",\"p_source_local_date\":\"";
  payload += escapeJson(sourceLocalDate);
  payload += "\",\"p_current_week_start\":\"";
  payload += String(currentWeekStart.year);
  payload += "-";
  if (currentWeekStart.month < 10) {
    payload += "0";
  }
  payload += String(currentWeekStart.month);
  payload += "-";
  if (currentWeekStart.day < 10) {
    payload += "0";
  }
  payload += String(currentWeekStart.day);
  payload += "\",\"p_today_row\":";
  payload += String(todayRow);
  payload += ",\"p_weekly_target\":";
  payload += String(weeklyTarget);
  payload += ",\"p_board_days\":";
  payload += boardDaysJson;
  if (!weekTargetsJson.isEmpty()) {
    payload += ",\"p_week_targets\":";
    payload += weekTargetsJson;
  }
  payload += ",\"p_palette_preset\":\"";
  payload += escapeJson(palettePreset.isEmpty() ? String("classic") : palettePreset);
  payload += "\",\"p_palette_custom\":";
  payload += paletteCustomJson.isEmpty() ? "{}" : paletteCustomJson;

  if (!emittedAt.isEmpty()) {
    payload += ",\"p_emitted_at\":\"";
    payload += escapeJson(emittedAt);
    payload += "\"";
  }

  // Board recipes: same members the MQTT frame carries, so a flash sent over
  // this fallback draws in the source's mode too (RPC arguments from
  // migration 20261216106000; both default to null there).
  if (!recipeJson.isEmpty() && !dayLogJson.isEmpty()) {
    payload += ",\"p_recipe\":";
    payload += recipeJson;
    payload += ",\"p_day_log\":";
    payload += dayLogJson;
  }

  payload += "}";

  String response;
  return postRpc_("queue_friend_celebration_from_device", payload, response);
}

bool CloudClient::reportFactoryReset(uint32_t resetEpoch) {
  if (!identity_ || !isConfigured() || WiFi.status() != WL_CONNECTED || !ensureDeviceAuthToken_()) {
    return false;
  }

  String payload = "{";
  payload += "\"p_hardware_uid\":\"";
  payload += escapeJson(identity_->hardwareUid());
  payload += "\",\"p_device_auth_token\":\"";
  payload += escapeJson(deviceAuthToken_);
  payload += "\",\"p_reset_epoch\":";
  payload += String(resetEpoch);
  payload += "}";

  String response;
  return postRpc_("report_device_factory_reset", payload, response);
}

bool CloudClient::reportOtaProgress(const String& releaseId,
                                    const String& state,
                                    const String& failureCode,
                                    const String& failureDetail,
                                    OtaStatusSnapshot* outStatus) {
  if (outStatus) {
    *outStatus = OtaStatusSnapshot{};
  }

  if (!identity_ || !isConfigured() || WiFi.status() != WL_CONNECTED || !ensureDeviceAuthToken_() ||
      releaseId.isEmpty() || state.isEmpty()) {
    return false;
  }

  String payload = "{";
  payload += "\"p_hardware_uid\":\"";
  payload += escapeJson(identity_->hardwareUid());
  payload += "\",\"p_device_auth_token\":\"";
  payload += escapeJson(deviceAuthToken_);
  payload += "\",\"p_release_id\":\"";
  payload += escapeJson(releaseId);
  payload += "\",\"p_state\":\"";
  payload += escapeJson(state);
  payload += "\",\"p_firmware_version\":\"";
  payload += escapeJson(Config::kFirmwareVersion);
  payload += "\"";

  if (!failureCode.isEmpty()) {
    payload += ",\"p_failure_code\":\"";
    payload += escapeJson(failureCode);
    payload += "\"";
  }

  if (!failureDetail.isEmpty()) {
    payload += ",\"p_failure_detail\":\"";
    payload += escapeJson(failureDetail);
    payload += "\"";
  }

  payload += "}";

  String response;
  if (!postRpc_("report_device_ota_progress", payload, response)) {
    return false;
  }

  if (!outStatus) {
    return true;
  }

  const size_t responseCapacity = response.length() * 2U + 2048U;
  DynamicJsonDocument doc(responseCapacity < 6144U ? 6144U : responseCapacity);
  JsonObjectConst resultObject;
  if (!extractRpcObject_(response, doc, resultObject)) {
    Serial.println("Failed to parse OTA progress response payload.");
    return true;
  }

  outStatus->valid = parseOtaStatusSnapshot_(resultObject, *outStatus);
  return true;
}

CloudClient::ClaimOutcome CloudClient::redeemPendingClaim(const ProvisioningContract::PendingClaim& claim,
                                                          uint32_t resetEpoch) {
  ClaimOutcome outcome;
  outcome.result = ClaimOutcome::Result::RetryLater;
  outcome.retryAfterMs = ClaimAnswer::kRetryMs;

  if (claim.claimToken[0] == '\0' || claim.onboardingSessionId[0] == '\0') {
    return outcome;
  }

  if (claimRetrySessionId_ != claim.onboardingSessionId) {
    claimRetrySessionId_ = claim.onboardingSessionId;
    claimRetryPolicy_.reset();
    legacyRefusalBound_.reset();
  }

  if (!identity_ || !isConfigured() || WiFi.status() != WL_CONNECTED || !ensureDeviceAuthToken_()) {
    return outcome;
  }

  // The radio is on here, so this creates the identity if it does not exist
  // yet (a board that booted with a claim pending never opened the hotspot).
  identity_->ensure();
  if (identity_->isStorageError()) {
    // The declared identity-error state (design 2, storage rules) is the only
    // one that refuses the claim: it needs a full wipe.
    Serial.println("Claim refused on the board: identity storage error, wipe required.");
    outcome.result = ClaimOutcome::Result::Final;
    outcome.reason = "identity_storage_error";
    claimRetryPolicy_.reset();
    return outcome;
  }
  if (!identity_->hasIdentity()) {
    if (identity_->isMacMode()) {
      // Unreadable this boot or creation failed: a MAC-mode board still claims
      // with its MAC ID through the old RPC (works against an old backend too).
      Serial.printf("Identity %s; claiming with the MAC ID through the legacy RPC.\n", identity_->stateName());
      if (redeemLegacyClaim_(claim, resetEpoch)) {
        claimRetryPolicy_.reset();
        legacyRefusalBound_.reset();
        if (identity_->isProvisionalMacMode()) {
          identity_->lockMacMode();
        }
        enrollStoppedUntilClaim_ = false;
        enrollAttempted_ = false;
        outcome.result = ClaimOutcome::Result::Claimed;
        outcome.retryAfterMs = 0;
      } else if (legacyRefusalBound_.noteRefusal(millis())) {
        // The server keeps refusing (it may hold an identity this board cannot
        // read now): end the attempt so setup can start again.
        Serial.println("Legacy claim refused for 15 minutes; ending this claim attempt.");
        claimRetryPolicy_.reset();
        legacyRefusalBound_.reset();
        outcome.result = ClaimOutcome::Result::Final;
        outcome.reason = "legacy_claim_refused";
        outcome.retryAfterMs = 0;
      }
      return outcome;
    }
    // A fingerprint board without its identity this boot (read error or a
    // failed creation): keep the pending claim; it is tried again later and
    // after a restart.
    Serial.printf("Claim waits: identity %s on this boot.\n", identity_->stateName());
    outcome.retryAfterMs = kClaimWaitForIdentityMs;
    return outcome;
  }

  bool keySent = false;
  bool keyRetried = false;
  ClaimAnswer::Decision decision;
  for (uint8_t attempt = 0; attempt < 2; ++attempt) {
    char uid[IdentityProof::kUidBufferBytes];
    char proof[IdentityProof::kHexDigestBufferBytes];
    if (!identity_->claimProof(claim.claimToken, deviceAuthToken_.c_str(), resetEpoch, uid, sizeof(uid), proof)) {
      // An input the encoding rules refuse (e.g. a claim token with spaces):
      // the server would refuse it too.
      Serial.println("Claim proof could not be computed for this claim.");
      outcome.result = ClaimOutcome::Result::Final;
      outcome.reason = "identity_proof_unavailable";
      claimRetryPolicy_.reset();
      return outcome;
    }

    // Send K while the server does not hold it for this environment, and
    // always while a conflict is recorded (the repair path, design 3.9).
    const bool sendKey = !identity_->isRegisteredWithServer() || identity_->hasConflict();
    char keyHex[IdentityProof::kHexDigestBufferBytes] = {0};
    if (sendKey && !identity_->proofKeyHex(keyHex)) {
      IdentityProof::secureZero(keyHex, sizeof(keyHex));
      return outcome;
    }

    // Reserved up front so the buffer holding K is never reallocated (which
    // would leave a copy in freed heap); it is zeroed after the call. Worst
    // case: a 256-char claim token fully escaped (512), plus fixed fields.
    String payload;
    payload.reserve(2048);
    payload += "{";
    payload += "\"p_claim_token\":\"";
    payload += escapeJson(String(claim.claimToken));
    payload += "\",\"p_hardware_uid\":\"";
    payload += escapeJson(String(uid));
    payload += "\",\"p_device_auth_token\":\"";
    payload += escapeJson(deviceAuthToken_);
    payload += "\",\"p_reset_epoch\":";
    payload += String(resetEpoch);
    payload += ",\"p_identity_alg\":\"";
    payload += IdentityProof::kScheme;
    payload += "\"";
    if (sendKey) {
      payload += ",\"p_identity_key\":\"";
      payload += keyHex;
      payload += "\"";
    }
    payload += ",\"p_identity_proof\":\"";
    payload += proof;
    payload += "\",\"p_hardware_profile\":\"";
    payload += escapeJson(claim.hardwareProfileHint[0] == '\0' ? String(Config::kHardwareProfile) : String(claim.hardwareProfileHint));
    payload += "\",\"p_firmware_version\":\"";
    payload += escapeJson(Config::kFirmwareVersion);
    payload += "\"}";
    IdentityProof::secureZero(keyHex, sizeof(keyHex));
    keySent = sendKey;

    String response;
    int httpCode = 0;
    postRpc_("redeem_device_claim_with_identity", payload, response, &httpCode);
    // The payload carried K; do not keep it around longer than needed.
    for (size_t index = 0; index < payload.length(); ++index) {
      payload.setCharAt(index, '\0');
    }
    payload = "";

    String status;
    String reason;
    if (httpCode >= 200 && httpCode < 300) {
      DynamicJsonDocument doc(response.length() * 2U + 1024U);
      JsonObjectConst resultObject;
      if (extractRpcObject_(response, doc, resultObject)) {
        status = resultObject["status"] | "";
        reason = resultObject["reason"] | "";
      }
    }
    decision = ClaimAnswer::classify(httpCode, status.isEmpty() ? nullptr : status.c_str(), reason.c_str());
    outcome.reason = reason;
    Serial.printf("Identity claim for session %s: HTTP %d, status=%s, reason=%s\n",
                  claim.onboardingSessionId,
                  httpCode,
                  status.isEmpty() ? "(none)" : status.c_str(),
                  reason.isEmpty() ? "(none)" : reason.c_str());

    if (decision.kind == ClaimAnswer::Kind::RetryWithKey && !keySent && !keyRetried) {
      // The server does not hold our key after all: forget `reg`, ask again at once.
      identity_->clearRegistered();
      keyRetried = true;
      continue;
    }
    break;
  }

  const bool macMode = identity_->isMacMode();
  const bool keyRetryRepeated = decision.kind == ClaimAnswer::Kind::RetryWithKey;
  const ClaimAnswer::Next next = claimRetryPolicy_.next(decision, macMode, keyRetryRepeated);

  switch (next.action) {
    case ClaimAnswer::Next::Action::Done: {
      Serial.printf("Cloud claim redeemed for session %s\n", claim.onboardingSessionId);
      if (ClaimAnswer::markRegisteredAfterClaim(identity_->isMacMode())) {
        // A fingerprint board is registered only with its key.
        identity_->markRegistered();
      }
      if (identity_->isProvisionalMacMode()) {
        identity_->lockMacMode();
      }
      if (keySent && identity_->hasConflict()) {
        // The key was accepted with this claim; enrolment re-checks it.
        identity_->clearConflict();
      }
      enrollStoppedUntilClaim_ = false;
      enrollAttempted_ = false;
      outcome.result = ClaimOutcome::Result::Claimed;
      outcome.retryAfterMs = 0;
      if (!ensureMqttTransportCredentials()) {
        Serial.println("Claim succeeded, but MQTT transport credentials are still unavailable.");
      }
      return outcome;
    }

    case ClaimAnswer::Next::Action::Final: {
      if (decision.setConflict) {
        identity_->markConflict();
        Serial.println("The server holds a different key for this board; conflict recorded.");
      }
      if (decision.switchToFingerprint && identity_->isProvisionalMacMode()) {
        outcome.switchedToFingerprint = identity_->switchToFingerprint();
        if (outcome.switchedToFingerprint) {
          Serial.printf("Board ID switched once to %s; set the board up again.\n", identity_->hardwareUid().c_str());
        }
      }
      if (outcome.reason.isEmpty()) {
        outcome.reason = keyRetryRepeated ? "identity_proof_invalid" : "final";
      }
      outcome.result = ClaimOutcome::Result::Final;
      outcome.retryAfterMs = 0;
      return outcome;
    }

    case ClaimAnswer::Next::Action::FallbackLegacy: {
      Serial.println("Identity claim RPC missing on backend; using the legacy claim RPC.");
      if (redeemLegacyClaim_(claim, resetEpoch)) {
        claimRetryPolicy_.reset();
        if (identity_->isProvisionalMacMode()) {
          identity_->lockMacMode();
        }
        enrollStoppedUntilClaim_ = false;
        enrollAttempted_ = false;
        outcome.result = ClaimOutcome::Result::Claimed;
        outcome.retryAfterMs = 0;
        return outcome;
      }
      // As shipped firmware does: anything but claimed retries every 3 s.
      outcome.result = ClaimOutcome::Result::RetryLater;
      outcome.retryAfterMs = ClaimAnswer::kRetryMs;
      return outcome;
    }

    case ClaimAnswer::Next::Action::RetryAfter:
    default:
      outcome.result = ClaimOutcome::Result::RetryLater;
      outcome.retryAfterMs = next.delayMs > 0 ? next.delayMs : ClaimAnswer::kRetryMs;
      return outcome;
  }
}

bool CloudClient::redeemLegacyClaim_(const ProvisioningContract::PendingClaim& claim, uint32_t resetEpoch) {
  String payload = "{";
  payload += "\"p_claim_token\":\"";
  payload += escapeJson(String(claim.claimToken));
  payload += "\",\"p_hardware_uid\":\"";
  payload += escapeJson(identity_->hardwareUid());
  payload += "\",\"p_hardware_profile\":\"";
  payload += escapeJson(claim.hardwareProfileHint[0] == '\0' ? String(Config::kHardwareProfile) : String(claim.hardwareProfileHint));
  payload += "\",\"p_firmware_version\":\"";
  payload += escapeJson(Config::kFirmwareVersion);
  payload += "\",\"p_device_auth_token\":\"";
  payload += escapeJson(deviceAuthToken_);
  payload += "\",\"p_reset_epoch\":";
  payload += String(resetEpoch);
  payload += "}";

  String response;
  bool ok = postRpc_("redeem_device_onboarding_claim", payload, response);
  if (!ok &&
      response.indexOf("redeem_device_onboarding_claim") >= 0 &&
      response.indexOf("p_reset_epoch") >= 0 &&
      response.indexOf("schema cache") >= 0) {
    Serial.println("Claim RPC missing p_reset_epoch on backend; retrying legacy signature.");

    String legacyPayload = "{";
    legacyPayload += "\"p_claim_token\":\"";
    legacyPayload += escapeJson(String(claim.claimToken));
    legacyPayload += "\",\"p_hardware_uid\":\"";
    legacyPayload += escapeJson(identity_->hardwareUid());
    legacyPayload += "\",\"p_hardware_profile\":\"";
    legacyPayload += escapeJson(claim.hardwareProfileHint[0] == '\0' ? String(Config::kHardwareProfile) : String(claim.hardwareProfileHint));
    legacyPayload += "\",\"p_firmware_version\":\"";
    legacyPayload += escapeJson(Config::kFirmwareVersion);
    legacyPayload += "\",\"p_device_auth_token\":\"";
    legacyPayload += escapeJson(deviceAuthToken_);
    legacyPayload += "\"}";

    ok = postRpc_("redeem_device_onboarding_claim", legacyPayload, response);
  }

  if (ok) {
    DynamicJsonDocument doc(response.length() * 2U + 2048U);
    JsonObjectConst resultObject;
    const bool parsed = extractRpcObject_(response, doc, resultObject);
    const String status = parsed ? String(resultObject["status"] | "") : "";
    if (status != "claimed") {
      Serial.printf("Cloud claim did not complete for session %s; status=%s\n",
                    claim.onboardingSessionId,
                    status.isEmpty() ? "unknown" : status.c_str());
      return false;
    }

    Serial.printf("Cloud claim redeemed for session %s\n", claim.onboardingSessionId);
    if (!ensureMqttTransportCredentials()) {
      Serial.println("Claim succeeded, but MQTT transport credentials are still unavailable.");
    }
  }
  return ok;
}

void CloudClient::enrollIdentityIfDue() {
  if (!identity_ || !isConfigured() || WiFi.status() != WL_CONNECTED || enrollStoppedUntilClaim_) {
    return;
  }
  if (enrollAttempted_ && millis() - lastEnrollAttemptAtMs_ < kEnrollRetryMs) {
    return;
  }
  identity_->ensure();
  if (!identity_->hasIdentity() || identity_->isRegisteredWithServer() || identity_->hasConflict()) {
    return;
  }
  if (!ensureDeviceAuthToken_()) {
    return;
  }

  enrollAttempted_ = true;
  lastEnrollAttemptAtMs_ = millis();

  char keyHex[IdentityProof::kHexDigestBufferBytes] = {0};
  if (!identity_->proofKeyHex(keyHex)) {
    return;
  }

  // Reserved up front so the buffer holding K is never reallocated; zeroed
  // after the call.
  String payload;
  payload.reserve(512);
  payload += "{";
  payload += "\"p_hardware_uid\":\"";
  payload += escapeJson(identity_->hardwareUid());
  payload += "\",\"p_device_auth_token\":\"";
  payload += escapeJson(deviceAuthToken_);
  payload += "\",\"p_identity_alg\":\"";
  payload += IdentityProof::kScheme;
  payload += "\",\"p_identity_key\":\"";
  payload += keyHex;
  payload += "\"}";
  IdentityProof::secureZero(keyHex, sizeof(keyHex));

  String response;
  int httpCode = 0;
  const bool ok = postRpc_("enroll_device_identity", payload, response, &httpCode);
  for (size_t index = 0; index < payload.length(); ++index) {
    payload.setCharAt(index, '\0');
  }
  payload = "";

  if (!ok) {
    Serial.printf("Identity enrolment did not complete (HTTP %d); next try in an hour.\n", httpCode);
    return;
  }

  DynamicJsonDocument doc(response.length() * 2U + 1024U);
  JsonObjectConst resultObject;
  String status;
  String reason;
  const bool parsed = extractRpcObject_(response, doc, resultObject);
  if (parsed) {
    status = resultObject["status"] | "";
    reason = resultObject["reason"] | "";
  }
  // Anything not recognised is "try again later" on the hourly schedule.
  const ClaimAnswer::EnrollDecision decision = ClaimAnswer::classifyEnroll(parsed, status.c_str(), reason.c_str());
  switch (decision.action) {
    case ClaimAnswer::EnrollAction::MarkRegistered:
      identity_->markRegistered();
      Serial.println("Identity enrolled.");
      break;
    case ClaimAnswer::EnrollAction::MarkConflict:
      identity_->markConflict();
      Serial.println("Identity enrolment: the server holds a different key; conflict recorded.");
      break;
    case ClaimAnswer::EnrollAction::StopUntilClaim:
      enrollStoppedUntilClaim_ = true;
      Serial.printf("Identity enrolment waits for the next claim (%s).\n", reason.c_str());
      break;
    case ClaimAnswer::EnrollAction::RetryLater:
    default:
      if (decision.log) {
        Serial.printf("Identity enrolment answered status=%s reason=%s; next try in an hour.\n",
                      status.isEmpty() ? "(none)" : status.c_str(),
                      reason.isEmpty() ? "(none)" : reason.c_str());
      }
      break;
  }
}

bool CloudClient::uploadRuntimeSnapshot(uint32_t revision,
                                        const HabitTracker::WeekDate& currentWeekStart,
                                        uint8_t todayRow,
                                        const String& boardDaysJson,
                                        const String& weekTargetsJson,
                                        const String& settingsJson,
                                        const String& dayLogJson,
                                        const String& generatedAt) {
  if (!identity_ || !isConfigured() || WiFi.status() != WL_CONNECTED || !ensureDeviceAuthToken_()) {
    return false;
  }

  if (boardDaysJson.isEmpty()) {
    return false;
  }

  String payload = "{";
  payload += "\"p_hardware_uid\":\"";
  payload += escapeJson(identity_->hardwareUid());
  payload += "\",\"p_device_auth_token\":\"";
  payload += escapeJson(deviceAuthToken_);
  payload += "\",\"p_revision\":";
  payload += String(revision);
  payload += ",\"p_current_week_start\":\"";
  payload += String(currentWeekStart.year);
  payload += "-";
  if (currentWeekStart.month < 10) {
    payload += "0";
  }
  payload += String(currentWeekStart.month);
  payload += "-";
  if (currentWeekStart.day < 10) {
    payload += "0";
  }
  payload += String(currentWeekStart.day);
  payload += "\",\"p_today_row\":";
  payload += String(todayRow);
  payload += ",\"p_board_days\":";
  payload += boardDaysJson;
  if (!weekTargetsJson.isEmpty()) {
    payload += ",\"p_week_targets\":";
    payload += weekTargetsJson;
  }
  payload += ",\"p_settings\":";
  payload += settingsJson.isEmpty() ? "{}" : settingsJson;
  // Board recipes: the RPC takes p_day_log (default null) from migration
  // 20261216102000; older schemas refuse the call.
  if (!dayLogJson.isEmpty()) {
    payload += ",\"p_day_log\":";
    payload += dayLogJson;
  }

  if (!generatedAt.isEmpty()) {
    payload += ",\"p_generated_at\":\"";
    payload += escapeJson(generatedAt);
    payload += "\"";
  }

  payload += "}";

  String response;
  return postRpc_("upload_device_runtime_snapshot", payload, response);
}

const char* CloudClient::ackStatusName_(CommandAckStatus status) const {
  switch (status) {
    case CommandAckStatus::Applied:
      return "applied";
    case CommandAckStatus::Cancelled:
      return "cancelled";
    case CommandAckStatus::Failed:
    default:
      return "failed";
  }
}

bool CloudClient::ensureDeviceAuthToken_() {
  if (!deviceAuthToken_.isEmpty()) {
    return true;
  }

  Preferences prefs;
  prefs.begin(kCloudPrefsNamespace, false);
  deviceAuthToken_ = prefs.getString(kDeviceAuthTokenKey, "");
  if (deviceAuthToken_.isEmpty()) {
    if (authTokenProvisioningSuspended_) {
      prefs.end();
      return false;
    }
    deviceAuthToken_ = generateDeviceAuthToken();
    prefs.putString(kDeviceAuthTokenKey, deviceAuthToken_);
  }
  prefs.end();

  return !deviceAuthToken_.isEmpty();
}

bool CloudClient::configureSecureHttpClient_(WiFiClientSecure& client) const {
  if (strlen(CloudConfig::kSupabaseRootCaPem) == 0) {
    Serial.println("Cloud TLS trust missing: set CloudConfig::kSupabaseRootCaPem before shipping firmware.");
    return false;
  }

  client.setCACert(CloudConfig::kSupabaseRootCaPem);
  // The framework default (120 s) let one stalled handshake hold every other
  // cloud call, a press's snapshot included, for two minutes (cloud_timing.h).
  client.setHandshakeTimeout(CloudTiming::kTlsHandshakeTimeoutS);
  return true;
}

bool CloudClient::loadPersistedMqttTransportCredentials_() {
  Preferences prefs;
  prefs.begin(kCloudPrefsNamespace, true);
  const String username = prefs.getString(kMqttUsernameKey, "");
  const String password = prefs.getString(kMqttPasswordKey, "");
  prefs.end();

  if (username.isEmpty() || password.isEmpty()) {
    return false;
  }

  mqttBrokerUsername_ = username;
  mqttBrokerPassword_ = password;
  return true;
}

bool CloudClient::extractRpcObject_(const String& responseBody,
                                    DynamicJsonDocument& document,
                                    JsonObjectConst& outObject) const {
  outObject = JsonObjectConst();
  if (responseBody.isEmpty()) {
    return false;
  }

  DeserializationError error = deserializeJson(document, responseBody);
  if (error) {
    Serial.printf("Failed to parse RPC payload: %s\n", error.c_str());
    return false;
  }

  if (document.is<JsonArrayConst>()) {
    JsonArrayConst entries = document.as<JsonArrayConst>();
    if (entries.isNull() || entries.size() == 0 || !entries[0].is<JsonObjectConst>()) {
      return false;
    }
    outObject = entries[0].as<JsonObjectConst>();
    return !outObject.isNull();
  }

  if (!document.is<JsonObjectConst>()) {
    return false;
  }

  outObject = document.as<JsonObjectConst>();
  return !outObject.isNull();
}

bool CloudClient::parseOtaReleaseEnvelope_(JsonVariantConst source, OtaReleaseEnvelope& outRelease) const {
  outRelease = OtaReleaseEnvelope{};
  JsonObjectConst releaseObject = source.as<JsonObjectConst>();
  if (releaseObject.isNull()) {
    return false;
  }

  JsonObjectConst artifact = releaseObject["artifact"].as<JsonObjectConst>();
  JsonObjectConst compatibility = releaseObject["compatibility"].as<JsonObjectConst>();
  JsonObjectConst rollback = releaseObject["rollback"].as<JsonObjectConst>();
  JsonObjectConst bootConfirmation = releaseObject["boot_confirmation"].as<JsonObjectConst>();

  outRelease.schemaVersion = releaseObject["schema_version"] | 0;
  outRelease.releaseId = releaseObject["release_id"] | "";
  outRelease.firmwareVersion = releaseObject["firmware_version"] | "";
  outRelease.hardwareProfile = releaseObject["hardware_profile"] | "";
  outRelease.partitionLayout = releaseObject["partition_layout"] | "";
  outRelease.channel = releaseObject["channel"] | "";
  outRelease.status = releaseObject["status"] | "";
  outRelease.installPolicy = releaseObject["install_policy"] | "";
  if (releaseObject["rollout"].is<JsonObjectConst>()) {
    outRelease.rolloutMode = releaseObject["rollout"]["mode"] | "";
  }

  outRelease.artifact.kind = artifact["kind"] | "";
  outRelease.artifact.url = artifact["url"] | "";
  outRelease.artifact.sha256 = artifact["sha256"] | "";
  outRelease.artifact.sizeBytes = artifact["size_bytes"] | 0;

  outRelease.compatibility.minimumPartitionLayout = compatibility["minimum_partition_layout"] | "";
  outRelease.compatibility.minimumConfirmedFirmwareVersion =
      compatibility["minimum_confirmed_firmware_version"] | "";

  outRelease.rollback.previousStableReleaseId = rollback["previous_stable_release_id"] | "";
  outRelease.rollback.allowDowngradeToPreviousStable =
      rollback["allow_downgrade_to_previous_stable"].isNull()
          ? false
          : rollback["allow_downgrade_to_previous_stable"].as<bool>();

  outRelease.bootConfirmation.confirmWindowSeconds = bootConfirmation["confirm_window_seconds"] | 0;
  outRelease.bootConfirmation.requireNormalRuntimeState =
      bootConfirmation["require_normal_runtime_state"].isNull()
          ? false
          : bootConfirmation["require_normal_runtime_state"].as<bool>();
  outRelease.bootConfirmation.requireCloudCheckIn =
      bootConfirmation["require_cloud_check_in"].isNull()
          ? false
          : bootConfirmation["require_cloud_check_in"].as<bool>();

  outRelease.valid =
      outRelease.schemaVersion == 1 &&
      !outRelease.releaseId.isEmpty() &&
      !outRelease.firmwareVersion.isEmpty() &&
      !outRelease.hardwareProfile.isEmpty() &&
      !outRelease.partitionLayout.isEmpty() &&
      !outRelease.artifact.kind.isEmpty() &&
      !outRelease.artifact.url.isEmpty() &&
      !outRelease.artifact.sha256.isEmpty() &&
      outRelease.artifact.sizeBytes > 0;
  return outRelease.valid;
}

bool CloudClient::parseOtaStatusSnapshot_(JsonObjectConst source, OtaStatusSnapshot& outStatus) const {
  outStatus = OtaStatusSnapshot{};
  if (source.isNull()) {
    return false;
  }

  outStatus.currentState = source["current_state"] | "";
  outStatus.targetReleaseId = source["target_release_id"] | "";
  outStatus.confirmedReleaseId = source["confirmed_release_id"] | "";
  outStatus.lastFailureCode = source["last_failure_code"] | "";
  outStatus.lastFailureDetail = source["last_failure_detail"] | "";
  outStatus.otaStartedAt = source["ota_started_at"] | "";
  outStatus.otaCompletedAt = source["ota_completed_at"] | "";
  outStatus.valid = !outStatus.currentState.isEmpty() || !outStatus.targetReleaseId.isEmpty();
  return outStatus.valid;
}

void CloudClient::keepConnectionFor(TaskHandle_t task) { keptTask_ = task; }

void CloudClient::makeRoomWith(std::function<bool()> closeOther) { closeOther_ = std::move(closeOther); }

bool CloudClient::makeRoom() {
  if (!closeOther_ || keptTask_ == nullptr || xTaskGetCurrentTaskHandle() != keptTask_) {
    return false;
  }
  const uint32_t freeBefore = ESP.getFreeHeap();
  const uint32_t blockBefore = ESP.getMaxAllocHeap();
  if (!closeOther_()) {
    return false;
  }
  Serial.printf("Live connection closed for a cloud call: free %u -> %u bytes, largest block %u -> %u\n",
                static_cast<unsigned>(freeBefore), static_cast<unsigned>(ESP.getFreeHeap()),
                static_cast<unsigned>(blockBefore), static_cast<unsigned>(ESP.getMaxAllocHeap()));
  return true;
}

void CloudClient::dropConnection() {
  if (kept_) {
    kept_->client.stop();
    kept_.reset();
  }
}

bool CloudClient::postRpc_(const char* rpcName, const String& payload, String& responseBody, int* outHttpCode) {
  responseBody = "";
  if (outHttpCode) {
    *outHttpCode = 0;
  }
  if (!rpcName || !identity_ || !isConfigured()) {
    return false;
  }

  // Every cloud call passes here with the radio on: create the identity if it
  // does not exist yet (design 2, "ensure()").
  identity_->ensure();
  if (payload.indexOf("\"p_hardware_uid\":\"\"") >= 0) {
    // Built before the ID existed; the caller's normal retry carries the ID.
    return false;
  }

  // The sync task keeps its connection between calls: a new TLS handshake takes
  // 1 to 3 s, and a board without a broker login makes several calls for one
  // change. Not around an update: its download needs that memory.
  const bool keep = keptTask_ != nullptr && xTaskGetCurrentTaskHandle() == keptTask_ && strstr(rpcName, "ota") == nullptr &&
                    strstr(rpcName, "firmware") == nullptr;
  if (!keep && keptTask_ != nullptr && xTaskGetCurrentTaskHandle() == keptTask_) {
    dropConnection();
  }

  Connection once;
  Connection* connection = &once;
  if (keep) {
    if (!kept_) {
      kept_.reset(new Connection());
    }
    connection = kept_.get();
  }

  int code = 0;
  for (bool again = true; again;) {
    const bool reused = keep && connection->client.connected();
    if (!reused && !CloudTiming::roomForTls(ESP.getFreeHeap(), ESP.getMaxAllocHeap())) {
      makeRoom();
    }
    if (!reused && !configureSecureHttpClient_(connection->client)) {
      return false;
    }

    HTTPClient& http = connection->http;
    if (!http.begin(connection->client, buildRpcUrl(rpcName))) {
      Serial.printf("Cloud RPC begin failed: %s\n", rpcName);
      return false;
    }

    http.setReuse(keep);
    http.setConnectTimeout(CloudTiming::kTcpConnectTimeoutMs);
    http.setTimeout(CloudTiming::kHttpReadTimeoutMs);
    http.addHeader("Content-Type", "application/json");
    http.addHeader("apikey", CloudConfig::kSupabaseAnonKey);
    http.addHeader("Authorization", String("Bearer ") + CloudConfig::kSupabaseAnonKey);

    const char* answerHeaders[] = {"Retry-After"};
    http.collectHeaders(answerHeaders, 1);

    // POST(String) takes a copy that is freed without being zeroed; send the
    // caller's buffer directly (some payloads carry K).
    code = http.POST(reinterpret_cast<uint8_t*>(const_cast<char*>(payload.c_str())), payload.length());
    responseBody = http.getString();
    const long retryAfter = http.header("Retry-After").toInt();
    retryAfterSeconds_ = retryAfter > 0 ? static_cast<uint32_t>(retryAfter) : 0;
    http.end();
    if (code <= 0) {
      connection->client.stop();
    }
    // The server had closed the kept connection: once more on a new one. No
    // answer in time is different, the server may have done the call.
    again = reused && code <= 0 && code != HTTPC_ERROR_READ_TIMEOUT;
    // No connection at all: perhaps the memory ran out during the handshake.
    if (!reused && code == HTTPC_ERROR_CONNECTION_REFUSED && makeRoom()) {
      again = true;
    }
  }
  if (outHttpCode) {
    *outHttpCode = code;
  }

  Serial.printf("Cloud RPC %s -> HTTP %d\n", rpcName, code);
#if ADDONE_DEBUG_LOG_RPC_BODIES
  if (responseBody.length() > 0) {
    Serial.printf("Cloud RPC %s response: %s\n", rpcName, responseBody.c_str());
  }
#endif

  const bool authFailed =
      code >= 400 &&
      (responseBody.indexOf("Device authentication failed.") >= 0 ||
       responseBody.indexOf("Device auth token is not registered.") >= 0);
  if (authFailed) {
    Serial.println("Cloud RPC auth failed. Runtime self-reregistration is disabled; re-onboard or reprovision securely.");
  }

  return code >= 200 && code < 300;
}
