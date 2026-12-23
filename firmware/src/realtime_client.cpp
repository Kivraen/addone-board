#include "realtime_client.h"

#include <ArduinoJson.h>
#include <WiFi.h>

#include "cloud_config.h"
#include "cloud_timing.h"
#include "config.h"

namespace {
// Boards that lose the broker together come back spread over this long.
constexpr uint32_t kReconnectJitterMs = 5000;
constexpr size_t kCommandJsonCapacityFloor = 12288;
constexpr size_t kCommandJsonCapacityHeadroom = 2048;
constexpr uint16_t kMqttBufferSize = 12288;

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
}

void RealtimeClient::begin(const DeviceIdentity& identity, CloudClient& cloudClient) {
  identity_ = &identity;
  cloudClient_ = &cloudClient;

  if (CloudConfig::kMqttUseTls) {
    mqttClient_.setClient(secureClient_);
  } else {
    mqttClient_.setClient(wifiClient_);
  }

  mqttClient_.setServer(CloudConfig::kMqttBrokerHost, CloudConfig::kMqttBrokerPort);
  mqttClient_.setBufferSize(kMqttBufferSize);
  mqttClient_.setCallback([this](char* topic, uint8_t* payload, unsigned int length) {
    handleMessage_(topic, payload, length);
  });
}

bool RealtimeClient::isConfigured() const {
  if (!identity_ || strlen(CloudConfig::kMqttBrokerHost) == 0 || strlen(CloudConfig::kMqttTopicPrefix) == 0) {
    return false;
  }

  if (CloudConfig::kMqttUseTls && strlen(CloudConfig::kMqttBrokerCaPem) == 0) {
    return false;
  }

  return true;
}

bool RealtimeClient::isConnected() {
  return mqttClient_.connected();
}

bool RealtimeClient::close() {
  if (!mqttClient_.connected()) {
    return false;
  }
  mqttClient_.disconnect();
  secureClient_.stop();
  return true;
}

void RealtimeClient::loop() {
  if (!isConfigured() || WiFi.status() != WL_CONNECTED) {
    return;
  }

  if (!mqttClient_.connected()) {
    if (wasConnected_) {
      wasConnected_ = false;
      reconnect_.waitFor(millis(), kFirstReconnectMs, kReconnectJitterMs, esp_random());
    }
    if (!reconnect_.due(millis())) {
      return;
    }

    // No ID yet (a self-built board before its identity exists): try later.
    if (identity_->hardwareUid().isEmpty()) {
      return;
    }

    // No broker login for this board for now (design 3.1): stay on the HTTP
    // command poll and do not ask for a login more than once an hour.
    if (CloudConfig::kMqttUseTls && cloudClient_ && cloudClient_->isBrokerLoginDeferred()) {
      return;
    }

    wasConnected_ = connect_();
    if (!wasConnected_) {
      reconnect_.failed(millis(), esp_random());
    }
    return;
  }

  mqttClient_.loop();
}

bool RealtimeClient::publishAck(const String& deviceAuthToken,
                                const String& commandId,
                                CloudClient::CommandAckStatus status,
                                const String& lastError) {
  if (deviceAuthToken.isEmpty() || commandId.isEmpty()) {
    return false;
  }

  String payload = "{";
  payload += "\"command_id\":\"";
  payload += escapeJson(commandId);
  payload += "\",\"device_auth_token\":\"";
  payload += escapeJson(deviceAuthToken);
  payload += "\",\"status\":\"";
  payload += ackStatusName_(status);
  payload += "\"";

  if (!lastError.isEmpty()) {
    payload += ",\"last_error\":\"";
    payload += escapeJson(lastError);
    payload += "\"";
  }

  payload += "}";
  return publishJson_(ackTopic_(), payload);
}

bool RealtimeClient::publishPresence(const String& deviceAuthToken,
                                     const String& firmwareVersion,
                                     const String& hardwareProfile,
                                     const String& lastSyncAt) {
  if (deviceAuthToken.isEmpty()) {
    return false;
  }

  String payload = "{";
  payload += "\"device_auth_token\":\"";
  payload += escapeJson(deviceAuthToken);
  payload += "\"";

  if (!firmwareVersion.isEmpty()) {
    payload += ",\"firmware_version\":\"";
    payload += escapeJson(firmwareVersion);
    payload += "\"";
  }

  if (!hardwareProfile.isEmpty()) {
    payload += ",\"hardware_profile\":\"";
    payload += escapeJson(hardwareProfile);
    payload += "\"";
  }

  if (!lastSyncAt.isEmpty()) {
    payload += ",\"last_sync_at\":\"";
    payload += escapeJson(lastSyncAt);
    payload += "\"";
  }

  payload += "}";
  return publishJson_(presenceTopic_(), payload);
}

bool RealtimeClient::publishFriendCelebrationReady(const String& deviceAuthToken,
                                                   const String& sourceLocalDate,
                                                   const HabitTracker::WeekDate& currentWeekStart,
                                                   uint8_t todayRow,
                                                   uint8_t weeklyTarget,
                                                   const String& boardDaysJson,
                                                   const String& weekTargetsJson,
                                                   const String& palettePreset,
                                                   const String& paletteCustomJson,
                                                   const String& emittedAt,
                                                   const String& extraMembersJson) {
  if (deviceAuthToken.isEmpty() || sourceLocalDate.isEmpty() || boardDaysJson.isEmpty()) {
    return false;
  }

  String payload = "{";
  payload += "\"device_auth_token\":\"";
  payload += escapeJson(deviceAuthToken);
  payload += "\",\"source_local_date\":\"";
  payload += escapeJson(sourceLocalDate);
  payload += "\",\"current_week_start\":\"";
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
  payload += "\",\"today_row\":";
  payload += String(todayRow);
  payload += ",\"weekly_target\":";
  payload += String(weeklyTarget);
  payload += ",\"board_days\":";
  payload += boardDaysJson;
  if (!weekTargetsJson.isEmpty()) {
    payload += ",\"week_targets\":";
    payload += weekTargetsJson;
  }
  payload += ",\"palette_preset\":\"";
  payload += escapeJson(palettePreset.isEmpty() ? String("classic") : palettePreset);
  payload += "\",\"palette_custom\":";
  payload += paletteCustomJson.isEmpty() ? "{}" : paletteCustomJson;

  if (!emittedAt.isEmpty()) {
    payload += ",\"emitted_at\":\"";
    payload += escapeJson(emittedAt);
    payload += "\"";
  }

  payload += extraMembersJson;
  payload += "}";
  return publishJson_(friendCelebrationReadyTopic_(), payload);
}

bool RealtimeClient::publishRuntimeSnapshot(const String& deviceAuthToken,
                                            uint32_t revision,
                                            const HabitTracker::WeekDate& currentWeekStart,
                                            uint8_t todayRow,
                                            const String& boardDaysJson,
                                            const String& weekTargetsJson,
                                            const String& settingsJson,
                                            const String& generatedAt,
                                            const String& extraMembersJson) {
  if (deviceAuthToken.isEmpty() || boardDaysJson.isEmpty()) {
    return false;
  }

  String payload = "{";
  payload += "\"device_auth_token\":\"";
  payload += escapeJson(deviceAuthToken);
  payload += "\",\"revision\":";
  payload += String(revision);
  payload += ",\"current_week_start\":\"";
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
  payload += "\",\"today_row\":";
  payload += String(todayRow);
  payload += ",\"board_days\":";
  payload += boardDaysJson;
  if (!weekTargetsJson.isEmpty()) {
    payload += ",\"week_targets\":";
    payload += weekTargetsJson;
  }
  payload += ",\"settings\":";
  payload += settingsJson.isEmpty() ? "{}" : settingsJson;

  if (!generatedAt.isEmpty()) {
    payload += ",\"generated_at\":\"";
    payload += escapeJson(generatedAt);
    payload += "\"";
  }

  payload += extraMembersJson;
  payload += "}";
  return publishJson_(runtimeSnapshotTopic_(), payload);
}

bool RealtimeClient::popCommand(CloudClient::DeviceCommand& outCommand) {
  if (queueCount_ == 0) {
    return false;
  }

  outCommand = commandQueue_[0];
  for (size_t index = 1; index < queueCount_; ++index) {
    commandQueue_[index - 1] = commandQueue_[index];
  }
  commandQueue_[queueCount_ - 1] = CloudClient::DeviceCommand{};
  queueCount_--;
  return true;
}

bool RealtimeClient::configureSecureClient_() {
  if (strlen(CloudConfig::kMqttBrokerCaPem) == 0) {
    Serial.println("MQTT TLS trust missing: set CloudConfig::kMqttBrokerCaPem before shipping firmware.");
    return false;
  }

  secureClient_.setCACert(CloudConfig::kMqttBrokerCaPem);
  // Defaults are 30 s (TCP) and 120 s (handshake); the connect runs on the
  // sync task, ahead of the runtime snapshot (cloud_timing.h).
  secureClient_.setTimeout(CloudTiming::kTcpConnectTimeoutMs / 1000UL);  // seconds
  secureClient_.setHandshakeTimeout(CloudTiming::kTlsHandshakeTimeoutS);
  return true;
}

const char* RealtimeClient::tlsServerName_() const {
  if (strlen(CloudConfig::kMqttBrokerTlsServerName) > 0) {
    return CloudConfig::kMqttBrokerTlsServerName;
  }

  return CloudConfig::kMqttBrokerHost;
}

bool RealtimeClient::connectSecureSocket_() {
  if (secureClient_.connected()) {
    return true;
  }

  IPAddress brokerIp;
  if (!brokerIp.fromString(CloudConfig::kMqttBrokerHost)) {
    return true;
  }

  if (strlen(CloudConfig::kMqttBrokerTlsServerName) == 0) {
    Serial.println(
        "MQTT TLS verification name missing: set ADDONE_MQTT_BROKER_TLS_SERVER_NAME when dialing a raw broker IP.");
    return false;
  }

  const bool connected = secureClient_.connect(brokerIp,
                                               CloudConfig::kMqttBrokerPort,
                                               tlsServerName_(),
                                               CloudConfig::kMqttBrokerCaPem,
                                               nullptr,
                                               nullptr);
  if (!connected) {
    char error[128] = {0};
    secureClient_.lastError(error, sizeof(error));
    Serial.printf("MQTT TLS socket connect failed: %s\n", error);
    secureClient_.stop();
    return false;
  }

  Serial.printf("MQTT TLS socket ready via %s with verification name %s\n",
                CloudConfig::kMqttBrokerHost,
                tlsServerName_());
  return true;
}

bool RealtimeClient::connect_() {
  if (!identity_) {
    return false;
  }

  const char* username = nullptr;
  const char* password = nullptr;
  if (CloudConfig::kMqttUseTls) {
    if (!configureSecureClient_()) {
      return false;
    }

    if (!cloudClient_ || !cloudClient_->ensureMqttTransportCredentials()) {
      Serial.println("MQTT connect skipped: device transport credentials are unavailable.");
      return false;
    }

    username = cloudClient_->mqttTransportUsername().c_str();
    password = cloudClient_->mqttTransportPassword().c_str();
    if (!username || !password || strlen(username) == 0 || strlen(password) == 0) {
      Serial.println("MQTT connect skipped: persisted device transport credentials are incomplete.");
      return false;
    }

    // The kept cloud connection would leave no memory for this one.
    cloudClient_->dropConnection();
    if (!connectSecureSocket_()) {
      return false;
    }
  } else {
    username = strlen(CloudConfig::kMqttBrokerUsername) > 0 ? CloudConfig::kMqttBrokerUsername : nullptr;
    password = strlen(CloudConfig::kMqttBrokerPassword) > 0 ? CloudConfig::kMqttBrokerPassword : nullptr;
  }

  const bool connected = mqttClient_.connect(clientId_().c_str(), username, password);
  if (!connected) {
    Serial.printf("MQTT connect failed, state=%d\n", mqttClient_.state());
    return false;
  }

  const String topic = commandTopic_();
  if (!mqttClient_.subscribe(topic.c_str(), 1)) {
    Serial.println("MQTT subscribe failed.");
    mqttClient_.disconnect();
    return false;
  }

  Serial.printf("MQTT connected, subscribed to %s\n", topic.c_str());
  return true;
}

const char* RealtimeClient::ackStatusName_(CloudClient::CommandAckStatus status) const {
  switch (status) {
    case CloudClient::CommandAckStatus::Applied:
      return "applied";
    case CloudClient::CommandAckStatus::Cancelled:
      return "cancelled";
    case CloudClient::CommandAckStatus::Failed:
    default:
      return "failed";
  }
}

bool RealtimeClient::enqueueCommand_(const CloudClient::DeviceCommand& command) {
  for (size_t index = 0; index < queueCount_; ++index) {
    if (commandQueue_[index].id == command.id) {
      return true;
    }
  }

  if (replaceExistingQueuedCommand_(command)) {
    return true;
  }

  if (queueCount_ >= kCommandQueueSize) {
    Serial.println("MQTT command queue full.");
    return false;
  }

  commandQueue_[queueCount_++] = command;
  return true;
}

bool RealtimeClient::replaceExistingQueuedCommand_(const CloudClient::DeviceCommand& command) {
  for (size_t index = 0; index < queueCount_; ++index) {
    CloudClient::DeviceCommand& queued = commandQueue_[index];

    if (command.kind == "apply_device_settings" && queued.kind == "apply_device_settings") {
      queued = command;
      return true;
    }

    if (command.kind == "apply_history_draft" && queued.kind == "apply_history_draft") {
      queued = command;
      return true;
    }

    if (command.kind == "request_runtime_snapshot" && queued.kind == "request_runtime_snapshot") {
      queued = command;
      return true;
    }

    if (command.kind == "enter_wifi_recovery" && queued.kind == "enter_wifi_recovery") {
      queued = command;
      return true;
    }

    if (command.kind == "factory_reset" && queued.kind == "factory_reset") {
      queued = command;
      return true;
    }

    if (command.kind == "reset_history" && queued.kind == "reset_history") {
      queued = command;
      return true;
    }

    if (command.kind == "restore_board_backup" && queued.kind == "restore_board_backup") {
      queued = command;
      return true;
    }

    if (command.kind == "play_friend_celebration" && queued.kind == "play_friend_celebration") {
      queued = command;
      return true;
    }

    if (command.kind == "begin_firmware_update" && queued.kind == "begin_firmware_update") {
      queued = command;
      return true;
    }

    if (command.kind == "set_day_state" &&
        queued.kind == "set_day_state" &&
        !command.localDate.isEmpty() &&
        command.localDate == queued.localDate) {
      queued = command;
      return true;
    }
  }

  return false;
}

void RealtimeClient::handleMessage_(char* topic, uint8_t* payload, unsigned int length) {
  String body;
  body.reserve(length);
  for (unsigned int index = 0; index < length; ++index) {
    body += static_cast<char>(payload[index]);
  }

  CloudClient::DeviceCommand command;
  if (!parseCommand_(body, command)) {
    Serial.printf("MQTT command parse failed on %s\n", topic);
    return;
  }

  if (!enqueueCommand_(command)) {
    Serial.printf("MQTT command dropped on %s\n", topic);
    return;
  }

  Serial.printf("MQTT command queued: %s (%s)\n", command.id.c_str(), command.kind.c_str());
}

bool RealtimeClient::publishJson_(const String& topic, const String& payload) {
  if (!mqttClient_.connected()) {
    return false;
  }

  return mqttClient_.publish(topic.c_str(), payload.c_str());
}

bool RealtimeClient::parseCommand_(const String& payload, CloudClient::DeviceCommand& outCommand) const {
  const size_t jsonCapacity = payload.length() * 2U + kCommandJsonCapacityHeadroom;
  DynamicJsonDocument doc(jsonCapacity > kCommandJsonCapacityFloor ? jsonCapacity : kCommandJsonCapacityFloor);
  DeserializationError error = deserializeJson(doc, payload);
  if (error) {
    Serial.printf("MQTT JSON parse error: %s\n", error.c_str());
    return false;
  }

  JsonObjectConst root = doc.as<JsonObjectConst>();
  if (root.isNull()) {
    return false;
  }

  outCommand.id = root["id"] | "";
  outCommand.kind = root["kind"] | "";

  JsonObjectConst payloadJson = root["payload"].as<JsonObjectConst>();
  if (payloadJson.isNull()) {
    return !outCommand.id.isEmpty() && !outCommand.kind.isEmpty();
  }

  serializeJson(payloadJson, outCommand.payloadJson);
  outCommand.localDate = payloadJson["local_date"] | "";
  outCommand.effectiveAt = payloadJson["effective_at"] | "";
  if (!payloadJson["is_done"].isNull()) {
    outCommand.isDone = payloadJson["is_done"].as<bool>();
    outCommand.hasSetDayStatePayload = !outCommand.localDate.isEmpty();
  }
  outCommand.hasHistoryDraftPayload = payloadJson["updates"].is<JsonArrayConst>();
  if (!payloadJson["base_revision"].isNull()) {
    outCommand.baseRevision = payloadJson["base_revision"].as<uint32_t>();
    outCommand.hasBaseRevision = true;
  }

  outCommand.settingsSync.hasAmbientAuto = !payloadJson["ambient_auto"].isNull();
  outCommand.settingsSync.hasRewardEnabled = !payloadJson["reward_enabled"].isNull();
  outCommand.settingsSync.hasDayResetTime = !payloadJson["day_reset_time"].isNull();
  outCommand.settingsSync.hasName = !payloadJson["name"].isNull();
  outCommand.settingsSync.hasPaletteCustom = payloadJson.containsKey("palette_custom") && payloadJson["palette_custom"].is<JsonObjectConst>();
  outCommand.settingsSync.hasPalettePreset = !payloadJson["palette_preset"].isNull();
  outCommand.settingsSync.hasRewardTrigger = !payloadJson["reward_trigger"].isNull();
  outCommand.settingsSync.hasRewardType = !payloadJson["reward_type"].isNull();
  outCommand.settingsSync.hasTimezone = !payloadJson["timezone"].isNull();
  outCommand.settingsSync.hasBrightness = !payloadJson["brightness"].isNull();
  outCommand.settingsSync.hasWeeklyTarget = !payloadJson["weekly_target"].isNull();
  outCommand.settingsSync.hasWeeklyTargetEffectiveWeekStart = !payloadJson["weekly_target_effective_week_start"].isNull();
  outCommand.settingsSync.ambientAuto = outCommand.settingsSync.hasAmbientAuto ? payloadJson["ambient_auto"].as<bool>() : true;
  outCommand.settingsSync.rewardEnabled = outCommand.settingsSync.hasRewardEnabled ? payloadJson["reward_enabled"].as<bool>() : false;
  outCommand.settingsSync.dayResetTime = payloadJson["day_reset_time"] | "";
  outCommand.settingsSync.name = payloadJson["name"] | "";
  if (outCommand.settingsSync.hasPaletteCustom) {
    String paletteCustomJson;
    serializeJson(payloadJson["palette_custom"], paletteCustomJson);
    outCommand.settingsSync.paletteCustomJson = paletteCustomJson;
  } else {
    outCommand.settingsSync.paletteCustomJson = "";
  }
  outCommand.settingsSync.palettePreset = payloadJson["palette_preset"] | "";
  outCommand.settingsSync.rewardTrigger = payloadJson["reward_trigger"] | "";
  outCommand.settingsSync.rewardType = payloadJson["reward_type"] | "";
  outCommand.settingsSync.timezone = payloadJson["timezone"] | "";
  outCommand.settingsSync.weeklyTargetEffectiveWeekStart = payloadJson["weekly_target_effective_week_start"] | "";
  outCommand.settingsSync.brightness = outCommand.settingsSync.hasBrightness ? payloadJson["brightness"].as<uint8_t>() : 70;
  outCommand.settingsSync.weeklyTarget =
      outCommand.settingsSync.hasWeeklyTarget ? payloadJson["weekly_target"].as<uint8_t>() : Config::kDefaultWeeklyMinimum;
  outCommand.hasSyncSettingsPayload =
      outCommand.settingsSync.hasAmbientAuto || outCommand.settingsSync.hasRewardEnabled || outCommand.settingsSync.hasDayResetTime ||
      outCommand.settingsSync.hasName ||
      outCommand.settingsSync.hasPaletteCustom ||
      outCommand.settingsSync.hasPalettePreset || outCommand.settingsSync.hasRewardTrigger || outCommand.settingsSync.hasRewardType ||
      outCommand.settingsSync.hasTimezone || outCommand.settingsSync.hasBrightness || outCommand.settingsSync.hasWeeklyTarget;

  return !outCommand.id.isEmpty() && !outCommand.kind.isEmpty();
}

String RealtimeClient::commandTopic_() const {
  String topic = CloudConfig::kMqttTopicPrefix;
  topic += "/device/";
  topic += identity_ ? identity_->hardwareUid() : String("unknown");
  topic += "/command";
  return topic;
}

String RealtimeClient::ackTopic_() const {
  String topic = CloudConfig::kMqttTopicPrefix;
  topic += "/device/";
  topic += identity_ ? identity_->hardwareUid() : String("unknown");
  topic += "/ack";
  return topic;
}

String RealtimeClient::presenceTopic_() const {
  String topic = CloudConfig::kMqttTopicPrefix;
  topic += "/device/";
  topic += identity_ ? identity_->hardwareUid() : String("unknown");
  topic += "/presence";
  return topic;
}

String RealtimeClient::friendCelebrationReadyTopic_() const {
  String topic = CloudConfig::kMqttTopicPrefix;
  topic += "/device/";
  topic += identity_ ? identity_->hardwareUid() : String("unknown");
  topic += "/event/friend-celebration-ready";
  return topic;
}

String RealtimeClient::runtimeSnapshotTopic_() const {
  String topic = CloudConfig::kMqttTopicPrefix;
  topic += "/device/";
  topic += identity_ ? identity_->hardwareUid() : String("unknown");
  topic += "/snapshot/runtime";
  return topic;
}

String RealtimeClient::clientId_() const {
  String clientId = "addone-";
  clientId += identity_ ? identity_->hardwareUid() : String("device");
  return clientId;
}
