#pragma once

#include <Arduino.h>
#include <ArduinoJson.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <freertos/task.h>

#include <memory>

#include "after_checkin.h"
#include "ambient_light.h"
#include "ap_server.h"
#include "board_renderer.h"
#include "boot_hold.h"
#include "button_input.h"
#include "board_page.h"
#include "cloud_client.h"
#include "local_update_flash.h"
#include "nudge.h"
#include "cloud_poll.h"
#include "cloud_timing.h"
#include "day_log.h"
#include "device_settings.h"
#include "device_identity.h"
#include "habit_tracker.h"
#include "home_page.h"
#include "ota_client.h"
#include "pairing_core.h"
#include "pairing_crypto_mbedtls.h"
#include "pairing_boot_flags.h"
#include "pairing_http.h"
#include "pairing_wiring.h"
#include "provisioning_ports.h"
#include "provisioning_service.h"
#include "provisioning_store.h"
#include "realtime_client.h"
#include "serial_setup.h"
#include "start_show.h"
#include "time_service.h"

enum class FirmwareState : uint8_t {
  SetupRecovery = 0,
  Tracking = 1,
  Reward = 2,
  TimeInvalid = 3,
  FriendCelebration = 4,
};

class FirmwareApp {
public:
  void begin();
  void loop();

  FirmwareState state() const { return state_; }

private:
  struct IncomingCommand {
    CloudClient::DeviceCommand command{};
    unsigned long queuedAtMs = 0;
    bool occupied = false;
  };

  struct PendingCommandAck {
    String commandId{};
    String failureReason{};
    CloudClient::CommandAckStatus status = CloudClient::CommandAckStatus::Applied;
  };

  struct RecentlyHandledCommand {
    String commandId{};
    CloudClient::CommandAckStatus status = CloudClient::CommandAckStatus::Applied;
  };

  struct FactoryQaState {
    bool active = false;
    bool apSuppressed = false;
    bool available = false;
    bool buttonEventsEnabled = false;
    bool resetRequested = false;
    bool wipeRequested = false;
    QaLedPattern ledPattern = QaLedPattern::Off;
  };

  // USB setup_scan is ON (S5). Its rules: refused (SerialSetup::scanRefusal)
  // during an update check / reset / bench QA, a setup attempt, a Wi-Fi
  // join, a pairing, or while the radio already scans; an asynchronous scan
  // polled from the loop through the radio's done/scanning flags, so the
  // core's ~6 s give-up in scanComplete() never cuts a 7 s scan short;
  // results freed only after the done flag, never after a failure or the
  // 12 s timeout (then the scan is stopped and left alone). The hotspot's
  // GET /networks does not scan while the radio scans. 10 s cooldown in
  // SerialSetup::Dispatcher.
  static constexpr bool kUsbScanEnabled = true;

  // The board side of the USB setup commands (serial_setup.h): reads facts
  // for setup_info, runs the asynchronous Wi-Fi scan, writes answer lines.
  class SerialSetupPorts : public SerialSetup::Board,
                           public BoardPage::Board,
                           public SerialSetup::Scanner,
                           public SerialSetup::Output,
                           public SerialSetup::Clock {
  public:
    explicit SerialSetupPorts(FirmwareApp& app) : app_(app) {}
    void prepareForInfo() override;
    void readInfo(SerialSetup::BoardInfo& out) override;
    void setUpLocally(const LocalSetup::Request& request, LocalSetup::Reply& reply) override;
    void readPageInfo(BoardPage::Info& out) override;
    const char* updateRefusal() override;
    uint32_t pageNowMs() override { return millis(); }
    void conditions(SerialSetup::ScanConditions& out) override;
    bool start() override;
    int poll() override;
    bool entry(int index, SerialSetup::ScanEntry& out) override;
    void release() override;
    void abandon() override;
    void writeLine(const char* data, size_t length) override;
    uint32_t nowMs() override;
    void readLocal(LocalSetup::Current& out);

  private:
    FirmwareApp& app_;
    String hardwareUid_{};
  };

  // The board side of the one provisioning path (provisioning_service.h):
  // the hotspot's POST /session and USB setup_provision / setup_cancel come
  // in here; the service's events go out as setup_event lines and into the
  // firmware state.
  class ProvisioningGlue : public PairingHttp::Board,
                           public SerialSetup::Provisioner,
                           public ProvisioningService::Listener,
                           public ProvisioningCore::Clock {
  public:
    explicit ProvisioningGlue(FirmwareApp& app) : app_(app) {}
    // The hotspot's POST /session (PairingHttp::Endpoint): the opened v2 body
    // of a confirmed pairing.
    size_t hardwareUid(char* out, size_t capacity) override;
    bool provisioningAvailable() override;
    PairingHttp::SubmitResult submit(const ProvisioningCodec::ProvisionRequest& request,
                                     ProvisioningCore::Source source) override;
    SerialSetup::ProvisionReply provision(const ProvisioningCodec::ProvisionRequest& request) override;
    bool cancel(bool& available) override;
    void onEvent(const ProvisioningCore::Event& event, const char* claimReason) override;
    void onClaimRetry(const char* reason) override;
    void onHotspotRequested() override;
    uint32_t nowMs() override;
    // setup_event lines wait here until the command's answer is out.
    void flushEvents();

  private:
    void queueEvent_(const ProvisioningService::WireEvent& event);
    static constexpr size_t kEventSlots = 6;
    static constexpr size_t kEventBytes = 192;
    FirmwareApp& app_;
    char events_[kEventSlots][kEventBytes]{};
    size_t eventLengths_[kEventSlots]{};
    size_t eventCount_ = 0;
  };

  struct FriendCelebrationSenderState {
    String lastEmittedLocalDate{};
    String observedLocalDate{};
    String pendingLocalDate{};
    uint32_t armedAtMs = 0;
    bool observedTodayDone = false;
    bool observationInitialized = false;
    bool pending = false;
  };

  struct FriendCelebrationPlaybackState {
    BoardFrame friendFrame{};
    BoardFrame ownerFrame{};
    BoardTransitionPlan transitionPlan{};
    BoardTransitionStyle transitionStyle = BoardTransitionStyle::ColumnWipe;
    unsigned long dwellDurationMs = 0;
    unsigned long dissolveDurationMs = 0;
    unsigned long startedAtMs = 0;
    bool active = false;
  };

  static constexpr size_t kPendingCommandAckQueueSize = 16;
  static constexpr size_t kIncomingCommandQueueSize = 16;
  static constexpr size_t kRecentlyHandledCommandCapacity = 12;

  bool applyCloudCommand_(const CloudClient::DeviceCommand& command, String& failureReason);
  void beginWifiReconnect_();
  bool bootReadyForTracking_() const;
  // The start animation of a new board, in place of its resting picture (start_show.h).
  bool renderStartShow_(uint8_t brightness);
  BootHold::Result captureBootHoldWithFeedback_(bool pendingOtaBoot);
  void applyProvisioningOutcome_();
  bool boardSetUp_() const;
  bool canTrack_() const;
  const char* applyLocalSetup_(const LocalSetup::Request& request, char (&outToday)[11]);
  void leaveSetup_();
  bool tickLocalUpdate_();
  void onAttemptAccepted_();
  bool provisioningAvailable_() const;
  bool takesRequest_(const ProvisioningCodec::ProvisionRequest& request) const;
  PairingWiring::Entry takeSetupEntry_();
  static void onHotspotStopped_(void* context);
  void renderSetupVisual_(uint8_t brightness, bool recoveryFailureFlashActive);
  void runPairingSelfTest_(JsonObject result);
  void tickProvisioning_();
  void clearPendingFriendCelebrationSenderStateLocked_();
  void dismissOnboardingVisual_(bool playExitAnimation = false);
  // `grantNextBoot`: the boot hold or the owner's cloud command (review 6, B);
  // never for bench QA or anything remote over the hotspot.
  void performFactoryReset_(const char* reason, bool allowReconnectForCloudReport, bool grantNextBoot);
  void performWipe_(const char* reason, bool allowReconnectForCloudReport);
  bool clearHabit_();
  bool reportFactoryResetBestEffort_(uint32_t nextResetEpoch, bool allowReconnectForCloudReport);
  static void syncTaskEntry_(void* context);
  bool copyRuntimeSnapshotPayload_(String& boardDaysJson,
                                   String& weekTargetsJson,
                                   String& settingsJson,
                                   String& dayLogJson,
                                   HabitTracker::WeekDate& currentWeekStart,
                                   uint8_t& todayRow,
                                   uint32_t& revision,
                                   String& generatedAt);
  bool dequeueIncomingCommand_(CloudClient::DeviceCommand& outCommand);
  bool dequeuePendingAck_(PendingCommandAck& outAck);
  void drainIncomingCommands_();
  void enterWifiRecoveryMode_();
  bool enqueueIncomingCommand_(const CloudClient::DeviceCommand& command);
  bool enqueuePendingAck_(const String& commandId, CloudClient::CommandAckStatus status, const String& failureReason);
  void enterState_(FirmwareState nextState);
  void emitFactoryQaButtonEvent_(const char* kind);
  void emitFactoryQaError_(const String& id, const char* cmd, const char* error);
  // True when an answer went out.
  bool flushPendingCommandAcks_();
  bool flushRuntimeSnapshot_();
  void sendDueSnapshot_();
  bool handleFactoryQa_();
  bool hasAuthoritativeTime_() const;
  bool hasPendingAcks_();
  bool wantsWifiRecovery_();
  void restartItself_(const char* why);
  void restartForServer_();
  static void watchTasks_(void* context);
  bool wifiIsSilent_(bool connected);
  void migrateReadyForTrackingFlag_();
  bool pollCommands_();
  void processFactoryQaCommand_(const String& line);
  void processRealtimeCommands_();
  bool prepareTrackerForCurrentTime_();
  void clearRecoveryVisual_();
  bool renderOnboardingVisualIfActive_(uint8_t brightness);
  bool renderRecoveryVisualIfActive_(uint8_t brightness);
  void resetWifiReconnectPolicy_();
  void setRecoveryVisualStage_(RecoveryVisualStage stage);
  void startRecoveryVisualCompletion_();
  void syncTask_();
  void tickFriendCelebration_();
  void tickReward_();
  // firmware_art.cpp: the animation and the art after a check-in.
  void loadArt_();
  void forgetArt_();
  // What the board reports about its art. Taken under stateMutex_: the sync task writes it out.
  struct ArtReport {
    AfterCheckin::Settings settings;
    int32_t playingS;  // -1: nothing plays
    Nudge::State nudge;
    AfterCheckin::Older older;
  };
  ArtReport artReport_();
  static void describeArt_(const ArtReport& art, JsonObject settings);
  bool applyArtCommand_(const String& payloadJson, String& failureReason);
  bool startAfterCheckin_(int8_t successBefore);
  // All the days done, also those the log no longer holds. Under stateMutex_.
  void keepOlderDays_();
  bool storeOlderDays_();
  void forgetOlderDays_();  // a new habit, or a restored one
  uint32_t allDays_() const { return AfterCheckin::allDays(olderDays_, habitTracker_.core().log); }
  bool startArt_(uint8_t animation, bool checkIn);
  void showArtNow_();
  bool isTodayDone_() const;
  bool playArt_(const AfterCheckin::Settings& settings, uint8_t animation, uint32_t artMs, bool trial, bool checkIn,
                bool once = false);
  void drawArt_(uint32_t ms, BoardFrame& out);
  void endArt_();
  // A friend's nudge. All but applyNudge_ and loadNudge_ need stateMutex_ held.
  void loadNudge_();
  bool applyNudge_(JsonVariantConst wanted, String& failureReason);
  // A caller that raises the revision itself says so.
  void setNudge_(const Nudge::State& nudge, bool raiseRevision = true);
  void endNudgeWhenOver_(const tm& logicalNow);
  bool flashMustWait_() const;
  void tickSetupRecovery_();
  void tickTracking_();
  void tickTimeInvalid_();
  bool tickWifiReconnectPolicy_(bool allowRecoveryEscalation);
  bool tryEmitFriendCelebration_();
  bool tryReconnectForFactoryResetReport_(uint32_t nextResetEpoch);
  void updateFriendCelebrationSenderStateLocked_(const tm& logicalNow);
  void markRuntimeSnapshotDirty_();
  bool lookupHandledCommand_(const String& commandId, CloudClient::CommandAckStatus& outStatus) const;
  void rememberHandledCommand_(const String& commandId, CloudClient::CommandAckStatus status);

  BoardRenderer boardRenderer_{};
  ButtonInput buttonInput_{};
  DeviceIdentity identity_{};
  volatile FirmwareState state_ = FirmwareState::SetupRecovery;
  ApServer apServer_{};
  AmbientLight ambientLight_{};
  CloudClient cloudClient_{};
  DeviceSettingsStore deviceSettings_{};
  HabitTracker habitTracker_{};
  OtaClient otaClient_{};
  ProvisioningStore provisioningStore_{};
  RealtimeClient realtimeClient_{};
  AfterCheckin::Settings artSettings_{};
  AfterCheckin::Older olderDays_{};
  bool olderDaysWait_ = false;  // not stored yet: tried again with the next report
  AfterCheckin::Player artPlayer_{};
  std::unique_ptr<uint8_t[]> artPiece_{};  // only while it shows
  std::unique_ptr<uint8_t[]> artKept_{};   // today's, while a try-out shows another
  uint32_t shownRevision_ = 0;  // of the days and settings the lights show
  AfterCheckin::Phase artPhase_ = AfterCheckin::Phase::Over;  // the one drawn last
  bool daysComeBack_ = false;  // after art or a cheer, until the days are all there
  bool artResumes_ = false;                // a try-out plays over today's art, which then comes back
  uint32_t artSinceMs_ = 0;                // when today's art began, try-outs or not
  bool artHour12_ = false;
  Nudge::State nudge_{};
  Nudge::Pulse nudgePulse_{};
  TimeService timeService_{};
  // Each fills itself; "{}" here would write that out one by one.
  IncomingCommand incomingCommands_[kIncomingCommandQueueSize];
  PendingCommandAck pendingCommandAcks_[kPendingCommandAckQueueSize];
  RecentlyHandledCommand recentlyHandledCommands_[kRecentlyHandledCommandCapacity];
  size_t pendingCommandAckCount_ = 0;
  size_t incomingCommandCount_ = 0;
  SemaphoreHandle_t queueMutex_ = nullptr;
  SemaphoreHandle_t stateMutex_ = nullptr;
  TaskHandle_t syncTaskHandle_ = nullptr;
  volatile bool syncStopRequested_ = false;
  volatile bool syncStopped_ = false;
  unsigned long enteredStateAtMs_ = 0;
  unsigned long lastIdentityErrorFlashAtMs_ = 0;
  // When the sync task calls the server next. Only that task uses the timers;
  // the main task leaves word in the two volatile values.
  CloudPoll::Timer commandPoll_{CloudPoll::kActivePollMs};
  CloudPoll::Timer httpHeartbeat_{60000};
  CloudPoll::Timer snapshotUpload_{CloudTiming::kRuntimeSnapshotRetryMs};
  static constexpr uint32_t kCelebrationRetryMs = 5000;
  CloudPoll::Timer celebrationCall_{kCelebrationRetryMs};
  CloudPoll::Timer commandAck_{1000};
  volatile uint32_t cloudActivityAtMs_ = 0;
  volatile bool snapshotUploadNow_ = false;
  unsigned long lastHeartbeatAtMs_ = 0;
  unsigned long lastLocalInteractionAtMs_ = 0;
  unsigned long ignoreRecoveryCommandsUntilMs_ = 0;
  FriendCelebrationSenderState friendCelebrationSender_{};
  FriendCelebrationPlaybackState friendCelebrationPlayback_{};
  bool recoveryRequestedAtBoot_ = false;
  bool factoryQaRequestedAtBoot_ = false;
  bool factoryResetRequestedAtBoot_ = false;
  bool wipeRequestedAtBoot_ = false;
  bool recoveryRequestedAtRuntime_ = false;
  bool pendingFactoryReset_ = false;
  // Set up over USB with no account: the board tracks with no Wi-Fi and no
  // cloud call. Its setup hotspot, opened with the button, closes by itself.
  volatile bool standalone_ = false;
  // The day a board without an account began, until the server has it.
  // The main loop beats this; a new version whose loop hangs is not kept.
  static constexpr unsigned long kLoopAliveMs = 10000;
  volatile unsigned long loopRanAtMs_ = 0;
  // The same for the network task, and when it last had the server.
  volatile uint32_t syncRanAtMs_ = 0;
  volatile uint32_t serverReachedAtMs_ = 0;
  volatile int32_t localStartDay_ = DayLog::kNoDate;
  unsigned long standaloneSetupIdleSinceMs_ = 0;
  volatile bool runtimeSnapshotDirty_ = true;
  bool lastWifiConnected_ = false;
  ProvisioningService::ReconnectPolicy reconnectPolicy_;
  BoardHealth::SilentWifi silentWifi_{};
  bool onboardingVisualActive_ = false;
  StartShow::Player startShow_;
  unsigned long onboardingVisualActivatedAtMs_ = 0;
  bool recoveryVisualActive_ = false;
  RecoveryVisualStage recoveryVisualStage_ = RecoveryVisualStage::PortalReady;
  unsigned long recoveryVisualUntilMs_ = 0;
  FactoryQaState factoryQa_{};
  // The one provisioning path. Ports first: the service holds references.
  ProvisioningPorts::NvsKeyValue provisioningKv_{};
  ProvisioningPorts::EspSystemWifiStore systemWifiStore_{};
  ProvisioningPorts::ArduinoWifi wifiPort_{};
  ProvisioningPorts::CloudClaimer claimer_{cloudClient_, provisioningStore_};
  ProvisioningGlue provisioningGlue_{*this};
  ProvisioningService::Service provisioning_{provisioningKv_, systemWifiStore_, wifiPort_, claimer_,
                                             provisioningGlue_, provisioningGlue_};
  // Set by the service's events, applied by applyProvisioningOutcome_().
  bool provisioningClaimed_ = false;
  bool provisioningEnded_ = false;
  bool homeAttempt_ = false;  // the attempt only joins the home network (home_page.h)
  bool dropAttempt_ = false;
  bool provisioningHotspotRequested_ = false;
  // The attempt started with the hotspot open (old app, or USB on a board
  // already in setup): when it ends, the hotspot stays or reopens.
  bool attemptKeepsHotspot_ = false;
  // A set-up board whose USB attempt ended: back to tracking once the
  // service is on the saved network again, without opening the hotspot.
  bool returnToTracking_ = false;
  // Armed when an attempt ends on a set-up board in setup (S6 review).
  ProvisioningService::HotspotSession hotspotSession_;

  // Hotspot pairing p256-commit-sas-v1 (design 3.2). ONE task: the core is
  // called only from the Arduino loop task (HTTP handlers run inside
  // apServer_.loop(), the button is consumed in tickSetupRecovery_, grants
  // come from begin() and enterState_, the hotspot's stop from
  // ApServer::stop(), LEDs from the setup tick), so it needs no mutex. The
  // sync task never touches it. Every grant / exit / press / LED decision is
  // PairingWiring::Controller's (pure, host-tested).
  class PairingLog : public PairingHttp::Log {
  public:
    void line(const char* text) override { Serial.println(text); }
  };
  // Which physical or owner act asked for setup from tracking: the grant it
  // gives when the board enters setup (enterState_ -> takeSetupEntry_).
  enum class SetupGrant : uint8_t { None = 0, Hold, OwnerCommand };
  PairingMbedtls::Crypto pairingCrypto_{};
  PairingMbedtls::Random pairingRandom_{};
  PairingMbedtls::Clock pairingClock_{};
  PairingCore::Core pairing_{pairingCrypto_, pairingRandom_, pairingClock_};
  PairingLog pairingLog_{};
  PairingHttp::Endpoint pairingHttp_{pairing_, provisioningGlue_, pairingLog_};
  SetupGrant pendingSetupGrant_ = SetupGrant::None;
  PairingBootFlags pairingFlags_{};
  class PairingWiringPort : public PairingWiring::Port {
  public:
    explicit PairingWiringPort(FirmwareApp& app) : app_(app) {}
    bool takeTimedRelease(uint32_t& downMs, uint32_t& upMs) override {
      return app_.buttonInput_.consumeTimedRelease(downMs, upMs);
    }
    void dropShortPresses() override {
      while (app_.buttonInput_.consumeShortPress()) {
      }
    }
    void dropTimedReleases() override { app_.buttonInput_.clearTimedReleases(); }
    void ignoreHeldPress() override { app_.buttonInput_.ignoreHeldPress(); }
    void writeOwnerRecovery(bool open) override {
      if (!app_.pairingFlags_.writeOwnerRecovery(open)) {
        Serial.println("Pairing: could not write the owner-recovery flag.");
      }
    }
    void log(const char* text) override { Serial.println(text); }

  private:
    FirmwareApp& app_;
  };
  PairingWiringPort pairingWiringPort_{*this};
  PairingWiring::Controller pairingWiring_{pairing_, pairingWiringPort_};

  // The rest of a factory reset after the Wi-Fi erase (finishFactoryReset).
  class ResetSteps : public ProvisioningService::FactoryResetSteps {
  public:
    explicit ResetSteps(FirmwareApp& app) : app_(app) {}
    uint32_t resetEpoch() override { return app_.provisioningStore_.resetEpoch(); }
    bool clearHabit() override { return app_.clearHabit_(); }
    void waitToRetry() override { delay(200); }
    void raiseResetEpoch() override { app_.provisioningStore_.incrementResetEpoch(); }
    void clearUserState() override {
      app_.provisioningStore_.clearAllUserState();
      app_.forgetArt_();
    }
    void clearCloudKeys() override {
      app_.cloudClient_.clearPersistedDeviceAuthToken();
      app_.cloudClient_.clearPersistedMqttTransportCredentials();
    }

  private:
    FirmwareApp& app_;
  };
  SerialSetupPorts serialSetupPorts_{*this};
  // The board's own page on the hotspot, and a firmware file sent to it.
  LocalUpdateFlash localUpdateFlash_{};
  LocalUpdate::Upload localUpdate_{localUpdateFlash_, Config::kHardwareProfile, Config::kFirmwareVersion};
  BoardPage::Endpoint boardPage_{serialSetupPorts_, localUpdate_};
  bool leaveSetupAfterAnswer_ = false;

  // The web app on the home network (home_page.h), Config::kHomeNetwork only.
  class HomePorts : public HomePage::Board, public HomeAccess::Port, public SerialSetup::Home {
  public:
    explicit HomePorts(FirmwareApp& app) : app_(app) {}
    void load(HomeAccess::Access& access);
    bool readState(HomePage::State& out) override;
    const char* setDay(int32_t day, bool done) override;
    const char* setLook(const HomePage::Look& look) override;
    void setUpLocally(const LocalSetup::Request& request, LocalSetup::Reply& reply) override;
    bool forgetNetwork() override;
    uint32_t homeNowMs() override { return millis(); }
    uint32_t random() override { return esp_random(); }
    bool save(const HomeAccess::Keys& keys) override;
    bool readHome(SerialSetup::HomeInfo& out) override;

  private:
    FirmwareApp& app_;
  };
  // True while the board's lights show the code for a browser.
  bool tickHome_();
  void nameHome_();
  bool homeLoaded_ = false;
  HomePorts homePorts_{*this};
  HomeAccess::Access homeAccess_{homePorts_};
  HomePage::Endpoint homePage_{homePorts_, homeAccess_};
  String homeName_{};
  String homeAddress_{};
  IPAddress homeIp_{};
  // Reads every byte on Serial: answers setup_* lines, hands the rest to the
  // QA channel exactly as the old line reader did.
  SerialSetup::Dispatcher serialSetup_{serialSetupPorts_, serialSetupPorts_, serialSetupPorts_, serialSetupPorts_,
                                     kUsbScanEnabled};
};
