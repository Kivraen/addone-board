#pragma once

#include <Arduino.h>

#include "board_health.h"
#include "cloud_client.h"
#include "cloud_poll.h"
#include "device_identity.h"

enum class FirmwareState : uint8_t;
class WiFiClientSecure;

// The flash layout this board really has (OtaLayout), from its partition table.
const char* runningOtaLayout();

class OtaClient {
public:
  void begin(const DeviceIdentity& identity, CloudClient& cloudClient);
  const String& confirmedReleaseId() const;
  bool handleBeginUpdateCommand(const CloudClient::DeviceCommand& command, String& failureReason);
  bool isPendingBootVerification() const;
  // A new version is being fetched, which can take long over a poor line.
  bool isDownloading() const { return downloading_; }
  // The app or the server asked for an update and the board has not looked yet.
  bool updateRequested() const { return releaseCheckRequested_; }
  // A board without an account got this firmware through its own page
  // (local_update.h): keep it once it has shown the habit, or asked for the
  // time, for half a minute. Until then a restart brings the old one back.
  void confirmWithoutAccount(FirmwareState state, bool loopRuns);
  void service(FirmwareState state,
               bool bootReadyForTracking,
               bool recoveryRequested,
               bool pendingFactoryReset,
               bool wifiConnected,
               bool loopRuns);

private:
  bool configureArtifactClient_(WiFiClientSecure& client) const;
  void clearAnnouncedDecision_();
  void clearSession_();
  bool downloadAndStageRelease_(const CloudClient::OtaReleaseEnvelope& release,
                                String& failureCode,
                                String& failureDetail,
                                const String& progressFailureCode = "",
                                const String& progressFailureDetail = "");
  void failPendingBoot_(const String& failureCode, const String& failureDetail, bool wifiConnected);
  bool handlePendingConfirmation_(FirmwareState state,
                                  bool bootReadyForTracking,
                                  bool recoveryRequested,
                                  bool pendingFactoryReset,
                                  bool wifiConnected,
                                  bool loopRuns);
  bool handleRollbackRecovery_(bool wifiConnected);
  bool isHealthyRuntimeState_(FirmwareState state,
                              bool bootReadyForTracking,
                              bool recoveryRequested,
                              bool pendingFactoryReset) const;
  bool isSupportedBootConfirmation_(const CloudClient::OtaReleaseBootConfirmation& bootConfirmation) const;
  bool isRunningPendingVerify_() const;
  void loadPersistedState_();
  bool maybeCheckForRelease_(FirmwareState state,
                             bool bootReadyForTracking,
                             bool recoveryRequested,
                             bool pendingFactoryReset,
                             bool wifiConnected);
  void clearPendingProgressReport_();
  bool flushPendingProgressReport_(bool wifiConnected);
  void persistConfirmedReleaseId_(const String& releaseId);
  void persistSession_(const String& phase, const String& targetReleaseId);
  void queuePendingProgressReport_(const String& releaseId,
                                   const String& state,
                                   const String& failureCode,
                                   const String& failureDetail,
                                   bool clearSessionOnSuccess);
  bool reportDecisionState_(const CloudClient::OtaReleaseCheckResult& result);
  bool reportProgressBestEffort_(const String& releaseId,
                                 const String& state,
                                 const String& failureCode = "",
                                 const String& failureDetail = "");
  bool reportWaiting_(const String& releaseId,
                                 const String& state,
                                 const String& failureCode = "",
                                 const String& failureDetail = "");
  bool shouldAnnounceDecision_(const String& decision,
                               const String& releaseId,
                               const String& reason) const;
  bool startAuthorizedInstall_(const CloudClient::OtaReleaseCheckResult& result,
                               FirmwareState state,
                               bool bootReadyForTracking,
                               bool recoveryRequested,
                               bool pendingFactoryReset);

  CloudClient* cloudClient_ = nullptr;
  const DeviceIdentity* identity_ = nullptr;
  String confirmedReleaseId_{};
  String sessionPhase_{};
  String sessionTargetReleaseId_{};
  String lastAnnouncedDecision_{};
  String lastAnnouncedReason_{};
  String lastAnnouncedReleaseId_{};
  String pendingReportFailureCode_{};
  String pendingReportFailureDetail_{};
  String pendingReportReleaseId_{};
  String pendingReportState_{};
  unsigned long lastReleaseCheckAtMs_ = 0;
  CloudPoll::Timer releaseCheckRetry_{5000};
  CloudPoll::Timer reportRetry_{5000};
  unsigned long pendingConfirmStartedAtMs_ = 0;
  bool pendingReportClearSession_ = false;
  bool pendingConfirmAccepted_ = false;  // the server took a report from this version
  volatile bool downloading_ = false;
  enum class OnTrial : uint8_t { NotAsked, Yes, No };
  mutable volatile OnTrial onTrial_ = OnTrial::NotAsked;
  bool releaseCheckPrimed_ = false;
  bool releaseCheckRequested_ = false;
};
