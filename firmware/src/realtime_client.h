#pragma once

#include <Arduino.h>
#include <PubSubClient.h>
#include <WiFiClient.h>
#include <WiFiClientSecure.h>

#include "cloud_client.h"
#include "cloud_poll.h"
#include "device_identity.h"

class RealtimeClient {
public:
  void begin(const DeviceIdentity& identity, CloudClient& cloudClient);
  bool isConfigured() const;
  bool isConnected();
  void loop();
  // Closes the connection to free its memory; loop() opens it again. False
  // when it was not open.
  bool close();
  bool publishAck(const String& deviceAuthToken,
                  const String& commandId,
                  CloudClient::CommandAckStatus status,
                  const String& lastError = "");
  bool publishPresence(const String& deviceAuthToken,
                       const String& firmwareVersion,
                       const String& hardwareProfile,
                       const String& lastSyncAt);
  // extraMembersJson: more top-level members, each led by a comma (board
  // recipes: `,"day_log":{...}`). Sent over MQTT only; the gateway picks the
  // fields it knows.
  bool publishFriendCelebrationReady(const String& deviceAuthToken,
                                     const String& sourceLocalDate,
                                     const HabitTracker::WeekDate& currentWeekStart,
                                     uint8_t todayRow,
                                     uint8_t weeklyTarget,
                                     const String& boardDaysJson,
                                     const String& weekTargetsJson,
                                     const String& palettePreset,
                                     const String& paletteCustomJson,
                                     const String& emittedAt,
                                     const String& extraMembersJson);
  bool publishRuntimeSnapshot(const String& deviceAuthToken,
                              uint32_t revision,
                              const HabitTracker::WeekDate& currentWeekStart,
                              uint8_t todayRow,
                              const String& boardDaysJson,
                              const String& weekTargetsJson,
                              const String& settingsJson,
                              const String& generatedAt,
                              const String& extraMembersJson);
  bool popCommand(CloudClient::DeviceCommand& outCommand);

private:
  static constexpr size_t kCommandQueueSize = 16;

  const char* ackStatusName_(CloudClient::CommandAckStatus status) const;
  bool connectSecureSocket_();
  bool configureSecureClient_();
  bool connect_();
  bool enqueueCommand_(const CloudClient::DeviceCommand& command);
  bool publishJson_(const String& topic, const String& payload);
  bool replaceExistingQueuedCommand_(const CloudClient::DeviceCommand& command);
  void handleMessage_(char* topic, uint8_t* payload, unsigned int length);
  bool parseCommand_(const String& payload, CloudClient::DeviceCommand& outCommand) const;

  String ackTopic_() const;
  String commandTopic_() const;
  String clientId_() const;
  String friendCelebrationReadyTopic_() const;
  String presenceTopic_() const;
  String runtimeSnapshotTopic_() const;
  const char* tlsServerName_() const;

  CloudClient* cloudClient_ = nullptr;
  const DeviceIdentity* identity_ = nullptr;
  WiFiClient wifiClient_{};
  WiFiClientSecure secureClient_{};
  PubSubClient mqttClient_{};
  CloudClient::DeviceCommand commandQueue_[kCommandQueueSize]{};
  size_t queueCount_ = 0;
  static constexpr uint32_t kFirstReconnectMs = 3000;
  CloudPoll::Timer reconnect_{kFirstReconnectMs};
  bool wasConnected_ = false;
};
