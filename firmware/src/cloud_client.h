#pragma once

#include <Arduino.h>
#include <ArduinoJson.h>

#include <functional>
#include <memory>

#include "claim_answer.h"
#include "device_settings.h"
#include "device_identity.h"
#include "habit_tracker.h"
#include "provisioning_contract.h"

class WiFiClientSecure;

class CloudClient {
public:
  CloudClient();
  ~CloudClient();

  enum class CommandAckStatus : uint8_t {
    Applied = 0,
    Failed = 1,
    Cancelled = 2,
  };

  struct DeviceCommand {
    String payloadJson{};
    String effectiveAt{};
    String id{};
    String kind{};
    String localDate{};
    String requestedAt{};
    DeviceSettingsSyncPayload settingsSync{};
    uint32_t baseRevision = 0;
    bool hasBaseRevision = false;
    bool hasHistoryDraftPayload = false;
    bool hasSetDayStatePayload = false;
    bool hasSyncSettingsPayload = false;
    bool isDone = false;
  };

  struct OtaReleaseArtifact {
    String kind{};
    String sha256{};
    String url{};
    uint32_t sizeBytes = 0;
  };

  struct OtaReleaseCompatibility {
    String minimumConfirmedFirmwareVersion{};
    String minimumPartitionLayout{};
  };

  struct OtaReleaseRollback {
    String previousStableReleaseId{};
    bool allowDowngradeToPreviousStable = false;
  };

  struct OtaReleaseBootConfirmation {
    uint32_t confirmWindowSeconds = 0;
    bool requireCloudCheckIn = false;
    bool requireNormalRuntimeState = false;
  };

  struct OtaReleaseEnvelope {
    OtaReleaseArtifact artifact{};
    OtaReleaseCompatibility compatibility{};
    OtaReleaseRollback rollback{};
    OtaReleaseBootConfirmation bootConfirmation{};
    String channel{};
    String firmwareVersion{};
    String hardwareProfile{};
    String installPolicy{};
    String partitionLayout{};
    String releaseId{};
    String rolloutMode{};
    String status{};
    uint32_t schemaVersion = 0;
    bool valid = false;
  };

  struct OtaReleaseCheckResult {
    OtaReleaseEnvelope release{};
    String decision{};
    String reason{};
    String targetReleaseId{};
    String requestId{};
    String commandId{};
    String requestedAt{};
    bool hasRelease = false;
    bool installAuthorized = false;
  };

  struct OtaStatusSnapshot {
    String currentState{};
    String targetReleaseId{};
    String confirmedReleaseId{};
    String lastFailureCode{};
    String lastFailureDetail{};
    String otaStartedAt{};
    String otaCompletedAt{};
    bool valid = false;
  };

  // Result of one claim attempt (design 3.11).
  struct ClaimOutcome {
    enum class Result : uint8_t {
      Claimed = 0,     // final, success
      RetryLater = 1,  // keep the pending claim; ask again after retryAfterMs
      Final = 2,       // drop the pending claim, show failure, reopen the hotspot
    };
    Result result = Result::RetryLater;
    uint32_t retryAfterMs = 3000;
    bool switchedToFingerprint = false;
    String reason{};
  };

  void begin(DeviceIdentity& identity);
  bool ackCommand(const String& commandId, CommandAckStatus status, const String& lastError = "");
  void clearPersistedDeviceAuthToken();
  void clearPersistedMqttTransportCredentials();
  const String& deviceAuthToken();
  bool ensureMqttTransportCredentials();
  bool heartbeat();
  bool hasPersistedDeviceAuthToken() const;
  bool isConfigured() const;
  const String& mqttTransportPassword() const;
  const String& mqttTransportUsername() const;
  bool checkFirmwareRelease(OtaReleaseCheckResult& outResult, const String& currentConfirmedReleaseId);
  bool pullCommands(DeviceCommand* outCommands, size_t maxCommands, size_t& outCount);
  // What the last answer to pullCommands asked for, in seconds; 0 if nothing.
  uint32_t retryAfterSeconds() const { return retryAfterSeconds_; }
  // When the server last answered a call, whatever it said.
  uint32_t answeredAtMs() const { return answeredAtMs_; }
  // How many calls in a row got no answer at all.
  uint8_t failedCalls() const { return failedCalls_; }
  // For the log beside a failure: how the Wi-Fi and the memory are.
  static void logLink();
  // Calls from this task share one connection until dropConnection(), which
  // only that task may call. Other tasks connect for each call.
  void keepConnectionFor(TaskHandle_t task);
  void dropConnection();
  // A second TLS connection does not always fit in memory beside the broker's.
  // `closeOther` closes that one and says whether it was open; it comes back by
  // itself. Used from the kept task only.
  void makeRoomWith(std::function<bool()> closeOther);
  bool makeRoom();
  bool queueFriendCelebration(const String& sourceLocalDate,
                              const HabitTracker::WeekDate& currentWeekStart,
                              uint8_t todayRow,
                              uint8_t weeklyTarget,
                              const String& boardDaysJson,
                              const String& weekTargetsJson,
                              const String& palettePreset,
                              const String& paletteCustomJson,
                              const String& emittedAt,
                              const String& recipeJson = String(),
                              const String& dayLogJson = String());
  bool reportFactoryReset(uint32_t resetEpoch);
  bool reportOtaProgress(const String& releaseId,
                         const String& state,
                         const String& failureCode,
                         const String& failureDetail,
                         OtaStatusSnapshot* outStatus = nullptr);
  ClaimOutcome redeemPendingClaim(const ProvisioningContract::PendingClaim& claim, uint32_t resetEpoch);
  // Enrols this board's key with the server when it does not hold it yet
  // (design 3.9). Call only after a good heartbeat and never while an update
  // awaits boot confirmation. Rate-limited internally.
  void enrollIdentityIfDue();
  // True while a broker login is not worth asking for (broker_login_unavailable).
  bool isBrokerLoginDeferred() const;
  bool uploadRuntimeSnapshot(uint32_t revision,
                             const HabitTracker::WeekDate& currentWeekStart,
                             uint8_t todayRow,
                             const String& boardDaysJson,
                             const String& weekTargetsJson,
                             const String& settingsJson,
                             const String& dayLogJson,
                             const String& generatedAt);

private:
  struct Connection;

  const char* ackStatusName_(CommandAckStatus status) const;
  bool configureSecureHttpClient_(WiFiClientSecure& client) const;
  bool ensureDeviceAuthToken_();
  bool extractRpcObject_(const String& responseBody, DynamicJsonDocument& document, JsonObjectConst& outObject) const;
  bool loadPersistedMqttTransportCredentials_();
  bool parseOtaReleaseEnvelope_(JsonVariantConst source, OtaReleaseEnvelope& outRelease) const;
  bool parseOtaStatusSnapshot_(JsonObjectConst source, OtaStatusSnapshot& outStatus) const;
  bool postRpc_(const char* rpcName, const String& payload, String& responseBody, int* outHttpCode = nullptr);
  bool redeemLegacyClaim_(const ProvisioningContract::PendingClaim& claim, uint32_t resetEpoch);
  void appendStorageUsage_(String& payload) const;

  String deviceAuthToken_{};
  String mqttBrokerPassword_{};
  String mqttBrokerUsername_{};
  DeviceIdentity* identity_ = nullptr;
  bool authTokenProvisioningSuspended_ = false;
  ClaimAnswer::RetryPolicy claimRetryPolicy_{};
  ClaimAnswer::LegacyRefusalBound legacyRefusalBound_{};
  String claimRetrySessionId_{};
  unsigned long brokerLoginDeferredSinceMs_ = 0;
  bool brokerLoginDeferred_ = false;
  uint32_t retryAfterSeconds_ = 0;
  volatile uint32_t answeredAtMs_ = 0;
  volatile uint8_t failedCalls_ = 0;
  std::unique_ptr<Connection> kept_;
  TaskHandle_t keptTask_ = nullptr;
  std::function<bool()> closeOther_;
  unsigned long lastEnrollAttemptAtMs_ = 0;
  bool enrollAttempted_ = false;
  bool enrollStoppedUntilClaim_ = false;
  bool heartbeatStorageFieldsUnsupported_ = false;
  unsigned long heartbeatStorageFieldsUnsupportedAtMs_ = 0;
};
