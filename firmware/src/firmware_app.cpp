#include "firmware_app.h"

#include "bench.h"

#include <ArduinoJson.h>
#include <WiFi.h>
#include <esp_system.h>
#include <esp_timer.h>
#include <esp_wifi.h>
#include <freertos/task.h>

#include <algorithm>

#include "board_animation.h"
#include "board_health.h"
#include "cloud_config.h"
#include "cloud_timing.h"
#include "config.h"
#include "led_reboot_guard.h"
#include "pairing_selftest.h"
#include "uptime.h"

namespace {
void clearStuckScanFlag();  // with the USB scan code below
constexpr unsigned long kHeartbeatIntervalMs = 60000;
constexpr unsigned long kStandaloneSetupMaxMs = 30UL * 60UL * 1000UL;
constexpr unsigned long kCloudFallbackQuietPeriodMs = 1500;
constexpr unsigned long kRecoveryCommandCooldownMs = 15000;
constexpr unsigned long kRecoveryVisualCompletionMs = 1800;
constexpr unsigned long kRecoveryVisualFailureMs = 1100;
constexpr unsigned long kOnboardingVisualAutoDismissMs = 2200;
constexpr unsigned long kPendingOtaStartupBlackHoldMs = 320;
constexpr unsigned long kFactoryResetReconnectTimeoutMs = 6000;
constexpr unsigned long kFactoryResetReconnectPollMs = 100;
// How often setup mode flashes the failure pattern while identity storage is faulty.
constexpr unsigned long kIdentityErrorFlashIntervalMs = 4000;
// Longest wait for the sync task to park before a full wipe (covers one
// in-flight HTTPS call).
constexpr unsigned long kWipeSyncStopTimeoutMs = 30000;
// The HTTP heartbeat carries storage usage: once at boot, then every 6 hours.
// In between, MQTT presence or the command poll shows that the board is there.
constexpr uint32_t kHttpHeartbeatWithStorageIntervalMs = 6UL * 3600000UL;
constexpr uint32_t kHttpHeartbeatJitterMs = 600000;
constexpr uint8_t kWifiReconnectMaxAttempts = 3;
constexpr size_t kFactoryQaCommandCapacity = 768;

// Kept over a restart, not over a power cut: this outage had its restart
// (board_health.h). Any other value is what the memory held at power-on.
constexpr uint32_t kRestartedForServer = 0x5e44e200;
RTC_NOINIT_ATTR uint32_t restartedForServer;

constexpr uint64_t kWatchEveryUs = 60ULL * 1000000ULL;

enum class FriendCelebrationSpeed : uint8_t {
  VeryFast = 0,
  Fast = 1,
  Balanced = 2,
  Slow = 3,
  EvenSlower = 4,
};

unsigned long friendCelebrationTransitionDuration(FriendCelebrationSpeed speed, const BoardTransitionPlan& plan) {
  if (plan.changedPixelCount == 0) {
    return 0;
  }

  switch (speed) {
    case FriendCelebrationSpeed::VeryFast:
      return 500;
    case FriendCelebrationSpeed::Fast:
      return 1000;
    case FriendCelebrationSpeed::Balanced:
      return 2000;
    case FriendCelebrationSpeed::Slow:
      return 4600;
    case FriendCelebrationSpeed::EvenSlower:
      return 12200;
  }

  return 2000;
}

FriendCelebrationSpeed parseFriendCelebrationSpeed(const String& value) {
  if (value == "very_fast") {
    return FriendCelebrationSpeed::VeryFast;
  }

  if (value == "fast") {
    return FriendCelebrationSpeed::Fast;
  }

  if (value == "slow") {
    return FriendCelebrationSpeed::Slow;
  }

  if (value == "even_slower") {
    return FriendCelebrationSpeed::EvenSlower;
  }

  return FriendCelebrationSpeed::Balanced;
}

const char* friendCelebrationSpeedLabel(FriendCelebrationSpeed speed) {
  switch (speed) {
    case FriendCelebrationSpeed::VeryFast:
      return "very_fast";
    case FriendCelebrationSpeed::Fast:
      return "fast";
    case FriendCelebrationSpeed::Balanced:
      return "balanced";
    case FriendCelebrationSpeed::Slow:
      return "slow";
    case FriendCelebrationSpeed::EvenSlower:
      return "even_slower";
  }

  return "balanced";
}

BoardTransitionStyle parseFriendCelebrationTransitionStyle(const String& value) {
  if (value == "reverse_wipe") {
    return BoardTransitionStyle::ReverseWipe;
  }

  if (value == "center_split") {
    return BoardTransitionStyle::CenterSplit;
  }

  if (value == "top_drop") {
    return BoardTransitionStyle::TopDrop;
  }

  if (value == "diagonal_wave") {
    return BoardTransitionStyle::DiagonalWave;
  }

  if (value == "constellation") {
    return BoardTransitionStyle::Constellation;
  }

  if (value == "bottom_rise") {
    return BoardTransitionStyle::BottomRise;
  }

  if (value == "edge_close") {
    return BoardTransitionStyle::EdgeClose;
  }

  if (value == "reverse_diagonal") {
    return BoardTransitionStyle::ReverseDiagonal;
  }

  if (value == "matrix_rain") {
    return BoardTransitionStyle::MatrixRain;
  }

  if (value == "venetian") {
    return BoardTransitionStyle::Venetian;
  }

  if (value == "pulse_ring") {
    return BoardTransitionStyle::PulseRing;
  }

  if (value == "laser_scan") {
    return BoardTransitionStyle::LaserScan;
  }

  if (value == "spiral_collapse") {
    return BoardTransitionStyle::SpiralCollapse;
  }

  if (value == "glitch_overwrite") {
    return BoardTransitionStyle::GlitchOverwrite;
  }

  if (value == "comet_overwrite") {
    return BoardTransitionStyle::CometOverwrite;
  }

  const uint8_t animation = BoardAnimation::find(value.c_str());
  if (animation < BoardAnimation::kCount) {
    return static_cast<BoardTransitionStyle>(static_cast<uint8_t>(BoardTransitionStyle::FirstAnimation) + animation);
  }

  return BoardTransitionStyle::ColumnWipe;
}

unsigned long parseFriendCelebrationDwellMs(JsonDocument& doc) {
  const int dwellSeconds = doc["dwell_seconds"] | static_cast<int>(Config::kFriendCelebrationDwellMs / 1000);
  const int clampedSeconds = dwellSeconds < 1 ? 1 : (dwellSeconds > 60 ? 60 : dwellSeconds);
  return static_cast<unsigned long>(clampedSeconds) * 1000UL;
}

bool parseWeekDateString(const String& input, HabitTracker::WeekDate& outDate) {
  int year = 0;
  int month = 0;
  int day = 0;
  if (sscanf(input.c_str(), "%d-%d-%d", &year, &month, &day) != 3) {
    return false;
  }

  outDate.year = year;
  outDate.month = month;
  outDate.day = day;
  return true;
}

const char* wifiCopyName(ProvisioningService::UpgradeCopy copy, bool hasSaved) {
  switch (copy) {
    case ProvisioningService::UpgradeCopy::AlreadySaved:
      return "saved";
    case ProvisioningService::UpgradeCopy::Copied:
      return "copied from the ESP-IDF store";
    case ProvisioningService::UpgradeCopy::Unreadable:
      return "ESP-IDF store not readable; using it as it is";
    case ProvisioningService::UpgradeCopy::CopyFailed:
      return "copy from the ESP-IDF store failed; using it as it is";
    case ProvisioningService::UpgradeCopy::Recopied:
      return "copied again: older firmware changed it";
    case ProvisioningService::UpgradeCopy::StoreCleared:
      return "none: older firmware's factory reset erased it";
    case ProvisioningService::UpgradeCopy::SavedUnreadable:
      return "saved network unreadable; left as it is, using the radio's own config";
    case ProvisioningService::UpgradeCopy::EraseResumed:
      return "none: an interrupted factory reset was finished";
    case ProvisioningService::UpgradeCopy::NothingStored:
    default:
      return hasSaved ? "saved" : "none";
  }
}

const char* provisioningBootName(ProvisioningCore::Boot boot) {
  switch (boot) {
    case ProvisioningCore::Boot::ResumeCandidate:
      return "resumed";
    case ProvisioningCore::Boot::ClaimOnSaved:
      return "claim on the saved Wi-Fi";
    case ProvisioningCore::Boot::JoinSaved:
      return "none";
    case ProvisioningCore::Boot::OpenHotspot:
    default:
      return "none (nothing saved)";
  }
}

// What the hotspot's /info last_failure_reason says when an attempt ends
// (the old app shows it). Static text only (ApServer keeps the pointer).
const char* hotspotFailureText(ProvisioningCore::Cause cause) {
  switch (cause) {
    case ProvisioningCore::Cause::WrongPassword:
      return "The password was rejected by that Wi\u2011Fi network.";
    case ProvisioningCore::Cause::Deadline:
    case ProvisioningCore::Cause::NoNetwork:
      return "The device could not join that Wi\u2011Fi in time. Check the password and try again.";
    default:
      return nullptr;
  }
}

const char* stateName(FirmwareState state) {
  switch (state) {
    case FirmwareState::SetupRecovery:
      return "SetupRecovery";
    case FirmwareState::Tracking:
      return "Tracking";
    case FirmwareState::Reward:
      return "Reward";
    case FirmwareState::TimeInvalid:
      return "TimeInvalid";
    case FirmwareState::FriendCelebration:
      return "FriendCelebration";
    default:
      return "Unknown";
  }
}

const char* recoveryVisualStageName(RecoveryVisualStage stage) {
  switch (stage) {
    case RecoveryVisualStage::PortalReady:
      return "PortalReady";
    case RecoveryVisualStage::CredentialsReceived:
      return "CredentialsReceived";
    case RecoveryVisualStage::WifiConnected:
      return "WifiConnected";
    case RecoveryVisualStage::CloudConnected:
      return "CloudConnected";
    case RecoveryVisualStage::RestoreApplied:
      return "RestoreApplied";
    case RecoveryVisualStage::Failed:
      return "Failed";
    default:
      return "Unknown";
  }
}

String buildBoardDaysJson(const HabitTracker::WeeklyGrid& grid) {
  DynamicJsonDocument doc(4096);
  JsonArray weeks = doc.to<JsonArray>();

  for (uint8_t week = 0; week < Config::kWeeks; ++week) {
    JsonArray weekDays = weeks.createNestedArray();
    for (uint8_t day = 0; day < Config::kDaysPerWeek; ++day) {
      weekDays.add(grid.days[day][week]);
    }
  }

  String json;
  serializeJson(weeks, json);
  return json;
}

String buildWeekTargetsJson(const uint8_t* weekTargets) {
  DynamicJsonDocument doc(1024);
  JsonArray targets = doc.to<JsonArray>();

  for (uint8_t week = 0; week < Config::kWeeks; ++week) {
    targets.add(weekTargets ? weekTargets[week] : Config::kDefaultWeeklyMinimum);
  }

  String json;
  serializeJson(targets, json);
  return json;
}

// Board recipes: the board's recipe, era start and capability ride in the
// settings object of the snapshot (contract v1).
template <typename DescribeArt>
String buildSettingsJson(const DeviceSettingsState& settings, BoardRecipe::Id recipe, int32_t anchor, bool recipeFallback,
                         int32_t localStartDay, DescribeArt describeArt) {
  DynamicJsonDocument doc(1792);
  doc["ambient_auto"] = settings.ambientAuto;
  doc["brightness"] = settings.brightness;
  doc["day_reset_time"] = settings.dayResetTime;
  doc["name"] = settings.name;
  doc["palette_preset"] = settings.palettePreset;
  doc["reward_enabled"] = settings.rewardEnabled;
  doc["reward_trigger"] = settings.rewardTrigger == RewardTrigger::Weekly ? "weekly" : "daily";
  doc["reward_type"] = settings.rewardType == RewardType::Clock ? "clock" : "paint";
  doc["timezone"] = settings.timezone;
  doc["tz_table"] = TimeZone::tableVersion();
  doc["weekly_target"] = settings.weeklyTarget;
  doc["recipe"] = serialized(BoardRecipe::toJson(recipe));
  if (anchor != DayLog::kNoDate) {
    char anchorDate[11];
    DayLog::formatDate(anchor, anchorDate);
    doc["anchor_date"] = anchorDate;
  }
  if (localStartDay != DayLog::kNoDate) {
    char startDate[11];
    DayLog::formatDate(localStartDay, startDate);
    doc["local_start_date"] = startDate;
  }
  doc["recipe_caps"] = BoardRecipe::kCaps;
  doc["animation_caps"] = BoardAnimation::kCaps;
  doc["art_caps"] = AfterCheckin::kCaps;
  describeArt(doc.as<JsonObject>());
  if (recipeFallback) {
    doc["recipe_fallback"] = true;
  }
  DynamicJsonDocument paletteCustomDoc(384);
  if (deserializeJson(paletteCustomDoc, settings.paletteCustomJson) == DeserializationError::Ok && paletteCustomDoc.is<JsonObject>()) {
    doc["palette_custom"] = paletteCustomDoc.as<JsonObject>();
  } else {
    doc.createNestedObject("palette_custom");
  }

  String json;
  serializeJson(doc, json);
  return json;
}

// `{"end":"YYYY-MM-DD","n":168,"bits":"..."}` (n 1..256) into a log.
bool parseDayLogObject(JsonVariantConst value, DayLog::Log& outLog) {
  if (!value.is<JsonObjectConst>()) {
    return false;
  }
  int32_t end = DayLog::kNoDate;
  const int n = value["n"] | 0;
  return DayLog::parseDate(value["end"] | "", end) && n >= 1 && n <= static_cast<int>(DayLog::kDays) &&
         DayLog::decodeWindow(value["bits"] | "", end, static_cast<uint16_t>(n), outLog);
}

// `,"recipe":{...},"anchor_date":"...","day_log":{...}` for a friend frame.
String buildRecipeMembersJson(const HabitTracker& tracker) {
  String json = ",\"recipe\":";
  json += BoardRecipe::toJson(tracker.core().recipe);
  // The start the board draws from (heldStart while its clock is before
  // the start), so the friend's board shows the same picture.
  const int32_t frameAnchor = tracker.core().judgingStart();
  if (frameAnchor != DayLog::kNoDate) {
    char anchorDate[11];
    DayLog::formatDate(frameAnchor, anchorDate);
    json += ",\"anchor_date\":\"";
    json += anchorDate;
    json += "\"";
  }
  json += ",\"day_log\":";
  json += tracker.buildDayLogJson();
  return json;
}
} // namespace

void FirmwareApp::migrateReadyForTrackingFlag_() {
  // Without an account a token is only the leftover of a claim that failed.
  if (!standalone_ &&
      !provisioningStore_.hasPendingClaim() &&
      !provisioningStore_.isReadyForTracking() &&
      cloudClient_.hasPersistedDeviceAuthToken()) {
    provisioningStore_.markReadyForTracking();
    Serial.println("Migrated device into ready-for-tracking state.");
  }
}

bool FirmwareApp::bootReadyForTracking_() const {
  return provisioningStore_.isReadyForTracking() && !provisioningStore_.hasPendingClaim();
}

bool FirmwareApp::hasAuthoritativeTime_() const {
  if (!timeService_.hasAuthoritativeTime()) {
    return false;
  }
  // Without an account nobody but the owner can say which is right, a clock
  // days behind or the days on the board: ask for the time, change nothing.
  tm logicalNow{};
  // With an account the time servers settle it; until one has answered, a clock
  // chip with an old date must not push the newest days off the board.
  return (!standalone_ && timeService_.fromServer()) ||
         (timeService_.nowLogical(logicalNow) && !habitTracker_.clockIsBehind(logicalNow));
}

bool FirmwareApp::prepareTrackerForCurrentTime_() {
  tm logicalNow{};
  if (!timeService_.nowLogical(logicalNow)) {
    return false;
  }

  return habitTracker_.checkWeekBoundary(logicalNow);
}

void FirmwareApp::resetWifiReconnectPolicy_() {
  reconnectPolicy_.reset();
}

bool FirmwareApp::tickWifiReconnectPolicy_(bool allowRecoveryEscalation) {
  const bool hasNetwork = standalone_ ? Config::kHomeNetwork && provisioning_.hasSavedNetwork() : cloudClient_.isConfigured();
  if (apServer_.isRunning() || !hasNetwork) {
    return false;
  }

  const bool wifiConnected = WiFi.status() == WL_CONNECTED;
  if (wifiConnected && !lastWifiConnected_) {
    Serial.println("Wi-Fi connected.");
    markRuntimeSnapshotDirty_();
  }
  lastWifiConnected_ = wifiConnected;

  if (wifiIsSilent_(wifiConnected)) {
    Serial.println("Wi-Fi is joined but nothing answers; joining again.");
    WiFi.disconnect(false, false);
    return false;
  }

  // Three quick tries, then one every 2 minutes for ever (ReconnectPolicy).
  // Shipped firmware stopped after the third try until a state change.
  switch (reconnectPolicy_.tick(wifiConnected, millis())) {
    case ProvisioningService::ReconnectPolicy::Action::Begin:
      beginWifiReconnect_();
      return false;
    case ProvisioningService::ReconnectPolicy::Action::Exhausted:
      WiFi.disconnect(false, false);
      Serial.println("Wi-Fi reconnect: quick tries used up; trying every 2 minutes.");
      return allowRecoveryEscalation;
    case ProvisioningService::ReconnectPolicy::Action::GiveUp:
      WiFi.disconnect(false, false);
      return false;
    case ProvisioningService::ReconnectPolicy::Action::None:
    default:
      return false;
  }
}

bool FirmwareApp::wifiIsSilent_(bool connected) {
  // Each before millis(): the network task runs on the other core.
  const uint32_t answeredAt = standalone_ ? timeService_.serverAnsweredAtMs() : cloudClient_.answeredAtMs();
  const uint32_t reachedAt = standalone_ ? answeredAt : serverReachedAtMs_;
  const uint32_t nowMs = millis();
  uint32_t heardForMs = std::min(nowMs - answeredAt, nowMs - reachedAt);
  // Not in the middle of an update or a join. A board without an account that
  // knows the time misses no time server that never answered: that home has no
  // internet, or keeps the board from it.
  if (otaClient_.isDownloading() || provisioning_.hasPendingClaim() ||
      (standalone_ && answeredAt == 0 && timeService_.hasValidTime())) {
    heardForMs = 0;
  }
  return silentWifi_.rejoin(connected, !standalone_, otaClient_.isPendingBootVerification(), nowMs, heardForMs,
                            cloudClient_.failedCalls());
}

BootHold::Result FirmwareApp::captureBootHoldWithFeedback_(bool pendingOtaBoot) {
  pinMode(Config::kButtonPin, INPUT_PULLUP);
  if (!Bench::buttonDown()) {
    return BootHold::Result{};
  }

  BootHold::Timings timings;
  timings.qaArmMs = Config::kFactoryQaArmHoldMs;
  timings.recoveryMs = Config::kRecoveryHoldMs;
  timings.factoryResetMs = Config::kFactoryResetHoldMs;
  timings.wipeMs = Config::kWipeHoldMs;
  timings.stuckMs = Config::kStuckButtonHoldMs;
  timings.ignoreAfterReleaseMs = Config::kWipeConfirmIgnoreMs;
  timings.confirmWindowMs = Config::kWipeConfirmWindowMs;
  timings.confirmHoldMs = Config::kWipeConfirmHoldMs;
  timings.releaseDebounceMs = Config::kBootHoldReleaseDebounceMs;

  BootHold::Machine machine(timings);
  machine.start(millis(), pendingOtaBoot);
  for (;;) {
    const bool pressed = Bench::buttonDown();
    const BootHold::Result result = machine.step(pressed, millis());

    ResetHoldVisualStage stage = ResetHoldVisualStage::Holding;
    uint8_t progress = 0;
    switch (result.stage) {
      case BootHold::Stage::Holding:
        stage = ResetHoldVisualStage::Holding;
        break;
      case BootHold::Stage::RecoveryReady:
        stage = ResetHoldVisualStage::RecoveryReady;
        break;
      case BootHold::Stage::FactoryResetReady:
        stage = ResetHoldVisualStage::FactoryResetReady;
        break;
      case BootHold::Stage::WipeReady:
        stage = ResetHoldVisualStage::WipeReady;
        break;
      case BootHold::Stage::WipeConfirmPrompt:
        stage = ResetHoldVisualStage::WipeConfirmPrompt;
        break;
      case BootHold::Stage::WipeConfirmHolding:
        stage = ResetHoldVisualStage::WipeConfirmHolding;
        progress = static_cast<uint8_t>(
            result.confirmHeldMs >= timings.confirmHoldMs ? 255 : (result.confirmHeldMs * 255UL) / timings.confirmHoldMs);
        break;
    }

    if (result.done) {
      if (result.outcome == BootHold::Outcome::StuckButton) {
        Serial.println("Boot hold past the stuck-button limit; ignoring the button and booting normally.");
      }
      return result;
    }

    boardRenderer_.renderResetHoldState(stage, Config::kDefaultBrightness, progress);
    delay(16);
  }
}

void FirmwareApp::begin() {
  boardRenderer_.begin();
  // Before anything starts the radio: the ESP-IDF Wi-Fi store is written
  // only by the commit mirror (design 2.5), never by a join.
  wifiPort_.begin();
  serialSetup_.setProvisioner(&provisioningGlue_);
  serialSetup_.setLocalSetup(&serialSetupPorts_);
  serialSetup_.setHome(&homePorts_);
  // Board identity: work out the ID mode and load an existing identity before
  // anything else touches storage. Reads only; it never creates an identity
  // here (the radio is off; creation happens at the first cloud call, when
  // the setup hotspot starts, or at a USB setup_info).
  identity_.begin();
  const bool pendingOtaBoot = otaClient_.isPendingBootVerification();
  const BootHold::Result bootHold = captureBootHoldWithFeedback_(pendingOtaBoot);
  const unsigned long bootHoldDurationMs = bootHold.heldMs;
  factoryQaRequestedAtBoot_ = !pendingOtaBoot && bootHold.outcome == BootHold::Outcome::FactoryQaArm;
  recoveryRequestedAtBoot_ = !pendingOtaBoot && bootHold.outcome == BootHold::Outcome::Recovery;
  factoryResetRequestedAtBoot_ = !pendingOtaBoot && bootHold.outcome == BootHold::Outcome::FactoryReset;
  wipeRequestedAtBoot_ = !pendingOtaBoot && bootHold.outcome == BootHold::Outcome::Wipe;
  buttonInput_.begin();
  deviceSettings_.begin(provisioningStore_.isReadyForTracking());
  ambientLight_.begin();
  habitTracker_.begin();
  const bool daysRead = habitTracker_.isInitialized();  // the stored days could be read
  habitTracker_.setMinimum(deviceSettings_.current().weeklyTarget);
  provisioningStore_.begin();
  // The saved network (ao_wifi); on the first boot of this firmware it is
  // copied from the ESP-IDF store. Before the reset branches, which may
  // reconnect to report.
  const ProvisioningService::UpgradeCopy wifiCopy = provisioning_.begin(provisioningStore_.resetEpoch());
  wifiPort_.keepStoredConfig(provisioning_.usesStoredFallback());
  // cloudClient_ first, so a resumed reset can clear its keys.
  cloudClient_.begin(identity_);
  uint32_t resumedResetEpoch = 0;
  if (provisioning_.eraseResumed(resumedResetEpoch)) {
    // A factory reset was cut short after it began erasing: finish the part
    // that follows the Wi-Fi erase, in the same order as the reset itself.
    Serial.println("Finishing an interrupted factory reset.");
    ResetSteps steps(*this);
    ProvisioningService::finishFactoryReset(provisioning_, steps, resumedResetEpoch);
  }
  standalone_ = provisioningStore_.isStandalone();
  localStartDay_ = provisioningStore_.localStartDay();
  if (standalone_ && provisioningStore_.isReadyForTracking()) {
    // The power went between a claim and its last write.
    provisioningStore_.endStandalone();
    standalone_ = false;
  }
  // Pairing grants at boot (review 6, A and B), before anything can open the
  // hotspot: the one-shot factory-reset flag is deleted (and committed) first;
  // PairingWiring decides after the state decision below.
  apServer_.setStopListener(&FirmwareApp::onHotspotStopped_, this);
  pairingFlags_.load();
  PairingWiring::BootFacts pairingBoot;
  pairingBoot.reason = PairingHttp::resetReasonFromEsp(static_cast<int>(esp_reset_reason()));
  pairingBoot.pendingOtaBoot = pendingOtaBoot;
  pairingBoot.ownerRecoveryOpen = pairingFlags_.ownerRecoveryOpen();
  pairingFlags_.takeFactoryGrant(pairingBoot.factoryGrantPresent, pairingBoot.factoryGrantEpoch,
                                 pairingBoot.factoryGrantDeleted);
  pairingBoot.resetEpoch = provisioningStore_.resetEpoch();
  if (pairingBoot.factoryGrantPresent && !pairingBoot.factoryGrantDeleted) {
    Serial.println("Pairing: the factory-reset grant flag could not be removed; no grant from it.");
  }
  const bool freshFactoryBoard = !standalone_ && !provisioningStore_.hasPendingClaim() && !provisioningStore_.isReadyForTracking();
  factoryQa_.available = factoryQaRequestedAtBoot_ || freshFactoryBoard;
  otaClient_.begin(identity_, cloudClient_);
  timeService_.begin();
  timeService_.applySettings(deviceSettings_.current());
  if (wipeRequestedAtBoot_) {
    performWipe_("Boot-time full wipe confirmed.", true);
    return;
  }
  if (factoryResetRequestedAtBoot_) {
    performFactoryReset_("Boot-time factory reset requested.", true, true);
    return;
  }
  migrateReadyForTrackingFlag_();
  // A pending attempt resumes (and joins its network) here; leftovers of an
  // interrupted save or clear are removed.
  const ProvisioningCore::Boot provisioningBoot = provisioning_.boot();
  realtimeClient_.begin(identity_, cloudClient_);
  cloudClient_.makeRoomWith([this]() { return realtimeClient_.close(); });
  loadArt_();
  loadNudge_();

  const bool trackerShiftedAtBoot =
      (standalone_ || bootReadyForTracking_()) && hasAuthoritativeTime_() && prepareTrackerForCurrentTime_();
  if (trackerShiftedAtBoot) {
    runtimeSnapshotDirty_ = true;
  }

  queueMutex_ = xSemaphoreCreateMutex();
  stateMutex_ = xSemaphoreCreateMutex();
  if (!queueMutex_ || !stateMutex_) {
    Serial.println("Failed to create firmware mutexes.");
  }

  Serial.printf("AddOne firmware %s\n", Config::kFirmwareVersion);
  Serial.println(Config::kFirmwareMark);
  const String bootHardwareUid = identity_.hardwareUid();
  Serial.printf("Hardware UID: %s\n", bootHardwareUid.isEmpty() ? "(not created yet)" : bootHardwareUid.c_str());
  Serial.printf("Identity: %s, ID mode %s, scheme %s\n",
                identity_.stateName(),
                identity_.modeName(),
                identity_.identityScheme());
  if (identity_.isStorageError()) {
    Serial.println("Identity storage error, wipe required.");
  }
  Serial.printf("AP SSID: %s\n", identity_.apSsid().c_str());
  Serial.printf("Saved Wi-Fi: %s\n", wifiCopyName(wifiCopy, provisioning_.hasSavedNetwork()));
  Serial.printf("Setup attempt at boot: %s\n", provisioningBootName(provisioningBoot));
  Serial.printf("Pending claim present: %s\n", provisioning_.hasPendingClaim() ? "yes" : "no");
  Serial.printf("Ready for tracking: %s\n", provisioningStore_.isReadyForTracking() ? "yes" : "no");
  Serial.printf("Without an account: %s\n", standalone_ ? "yes" : "no");
  Serial.printf("Authoritative time available: %s\n", hasAuthoritativeTime_() ? "yes" : "no");
  Serial.printf("Factory QA available: %s\n", factoryQa_.available ? "yes" : "no");
  Serial.printf("Factory QA armed at boot: %s\n", factoryQaRequestedAtBoot_ ? "yes" : "no");
  Serial.printf("Recovery requested at boot: %s\n", recoveryRequestedAtBoot_ ? "yes" : "no");
  Serial.printf("Factory reset requested at boot: %s\n", factoryResetRequestedAtBoot_ ? "yes" : "no");
  Serial.printf("Boot hold: %lu ms\n", bootHoldDurationMs);
  Serial.printf("Current reset epoch: %lu\n", static_cast<unsigned long>(provisioningStore_.resetEpoch()));
  Serial.printf("Confirmed OTA release: %s\n",
                otaClient_.confirmedReleaseId().isEmpty() ? "(none)" : otaClient_.confirmedReleaseId().c_str());
  Serial.printf("Pending OTA boot verification: %s\n", pendingOtaBoot ? "yes" : "no");

  if (pendingOtaBoot && bootHoldDurationMs >= Config::kFactoryQaArmHoldMs) {
    Serial.println("Ignoring boot hold gestures until pending OTA boot verification completes.");
  }

  // (A) The owner opened Wi-Fi recovery (hold or app) and then unplugged the
  // board: a power-on boot goes straight back into setup, as the boot hold
  // does, and grants like a new board's first boot. A board without an account
  // goes back to its habit instead: it needs no Wi-Fi.
  pairingBoot.pendingClaim = provisioning_.hasPendingClaim();
  if (!standalone_ && PairingWiring::ownerRecoveryForcesSetup(pairingBoot)) {
    Serial.println("Pairing: owner recovery was open; back into setup.");
    recoveryRequestedAtBoot_ = true;
  }

  // Resolve the initial firmware state BEFORE the sync task spawns (otherwise
  // pending OTA images get evaluated against the default SetupRecovery state).
  if (recoveryRequestedAtBoot_ || provisioning_.hasPendingClaim() ||
      (!standalone_ && !bootReadyForTracking_())) {
    enterState_(FirmwareState::SetupRecovery);
  } else if (!hasAuthoritativeTime_()) {
    enterState_(FirmwareState::TimeInvalid);
  } else {
    enterState_(FirmwareState::Tracking);
  }
  // Pairing grant at boot (design 3.2, review 6): only for a boot straight
  // into setup, once: after a power-on or external reset (on the ESP32 the EN
  // button reports a power-on reset), or the one-shot grant after a factory
  // reset the owner started. Never after any other software, panic,
  // watchdog, deep-sleep, brownout or SDIO reset. A boot into setup that
  // grants nothing still opens setup in the core.
  Serial.printf("Pairing: reset reason %d\n", static_cast<int>(pairingBoot.reason));
  pairingWiring_.boot(pairingBoot, state_ == FirmwareState::SetupRecovery, boardSetUp_());

  // Spawn the sync task BEFORE the blocking startup animation so cloud
  // RPCs (heartbeat, OTA check, snapshot publish) overlap with the LEDs'
  // ~1s intro instead of running serially after it. Cuts boot-to-first-
  // publish wall time by roughly the animation duration.
  if (queueMutex_ && stateMutex_ && !syncTaskHandle_) {
    syncRanAtMs_ = loopRanAtMs_ = millis();  // watchTasks_ counts from here
    esp_timer_create_args_t watch{};
    watch.callback = watchTasks_;
    watch.arg = this;
    esp_timer_handle_t timer = nullptr;
    if (esp_timer_create(&watch, &timer) == ESP_OK) {
      esp_timer_start_periodic(timer, kWatchEveryUs);
    }
    xTaskCreatePinnedToCore(syncTaskEntry_, "addone_sync", 16384, this, 1, &syncTaskHandle_, 0);
  }

  boardRenderer_.playStartupAnimation(deviceSettings_.resolveBrightness(ambientLight_.normalized01()));
  if (pendingOtaBoot) {
    delay(kPendingOtaStartupBlackHoldMs);
  }

#if !defined(ADDONE_SMALL_SLOT)  // no room there, and its boards have days
  StartShow::Start start;
  start.powerOn = esp_reset_reason() == ESP_RST_POWERON;
  start.updateOnTrial = pendingOtaBoot;
  start.heldButton = recoveryRequestedAtBoot_ || factoryQaRequestedAtBoot_ || factoryResetRequestedAtBoot_ ||
                     provisioning_.hasPendingClaim();
  start.setUp = !freshFactoryBoard;
  start.daysRead = daysRead;
  start.hasDays = habitTracker_.hasDays();
  startShow_.start(start);
#endif
  // The start animation begins in the dark by itself.
  if (!startShow_.playing()) boardRenderer_.glide(AfterCheckin::kGlideMs);
}

bool FirmwareApp::renderStartShow_(uint8_t brightness) {
#if defined(ADDONE_SMALL_SLOT)
  (void)brightness;
  return false;
#else
  if (!startShow_.playing()) {
    return false;
  }
  BoardFrame frame;
  if (!startShow_.frame(millis(), habitTracker_.hasDays(), frame.pixels[0][0].raw)) {
    return false;
  }
  boardRenderer_.renderFrame(frame, brightness);
  return true;
#endif
}

void FirmwareApp::loop() {
  loopRanAtMs_ = millis();
  if (handleFactoryQa_()) {
    return;
  }

  tickProvisioning_();
  if (tickHome_()) {
    return;
  }

  switch (state_) {
    case FirmwareState::SetupRecovery:
      tickSetupRecovery_();
      break;
    case FirmwareState::Tracking:
      tickTracking_();
      break;
    case FirmwareState::Reward:
      tickReward_();
      break;
    case FirmwareState::TimeInvalid:
      tickTimeInvalid_();
      break;
    case FirmwareState::FriendCelebration:
      tickFriendCelebration_();
      break;
  }
}

void FirmwareApp::emitFactoryQaError_(const String& id, const char* cmd, const char* error) {
  DynamicJsonDocument responseDoc(256);
  responseDoc["type"] = "qa_response";
  responseDoc["id"] = id;
  responseDoc["cmd"] = cmd ? cmd : "";
  responseDoc["ok"] = false;
  responseDoc["error"] = error ? error : "Unknown QA error.";
  serializeJson(responseDoc, Serial);
  Serial.println();
}

void FirmwareApp::emitFactoryQaButtonEvent_(const char* kind) {
  DynamicJsonDocument eventDoc(256);
  eventDoc["type"] = "qa_event";
  eventDoc["event"] = "button";
  eventDoc["kind"] = kind ? kind : "unknown";
  eventDoc["at_ms"] = millis();
  serializeJson(eventDoc, Serial);
  Serial.println();
}

void FirmwareApp::processFactoryQaCommand_(const String& line) {
  DynamicJsonDocument commandDoc(kFactoryQaCommandCapacity);
  const DeserializationError error = deserializeJson(commandDoc, line);
  if (error || !commandDoc.is<JsonObjectConst>()) {
    emitFactoryQaError_("", "", "Invalid QA command.");
    return;
  }

  const String id = commandDoc["id"] | "";
  const char* cmd = commandDoc["cmd"] | "";
  if (!cmd || cmd[0] == '\0') {
    emitFactoryQaError_(id, cmd, "QA command name is required.");
    return;
  }

  DynamicJsonDocument responseDoc(kFactoryQaCommandCapacity);
  responseDoc["type"] = "qa_response";
  responseDoc["id"] = id;
  responseDoc["cmd"] = cmd;
  responseDoc["ok"] = true;
  JsonObject result = responseDoc.createNestedObject("result");

  if (strcmp(cmd, "qa_status") == 0) {
    result["available"] = factoryQa_.available;
    result["active"] = factoryQa_.active;
    result["required_hold_ms"] = Config::kFactoryQaArmHoldMs;
    result["state"] = stateName(state_);
    serializeJson(responseDoc, Serial);
    Serial.println();
    return;
  }

  if (!factoryQa_.available) {
    emitFactoryQaError_(id,
                        cmd,
                        "Factory QA access is unavailable on this boot.");
    return;
  }

  if (strcmp(cmd, "qa_exit") == 0) {
    factoryQa_.active = false;
    factoryQa_.buttonEventsEnabled = false;
    factoryQa_.ledPattern = QaLedPattern::Off;
    factoryQa_.apSuppressed = false;
    result["active"] = false;
    serializeJson(responseDoc, Serial);
    Serial.println();
    return;
  }

  factoryQa_.active = true;
  startShow_.stop();

  if (strcmp(cmd, "device_info") == 0) {
    // Empty until a self-built board has created its identity.
    result["hardware_uid"] = identity_.hardwareUid();
    result["identity_state"] = identity_.stateName();
    result["identity_mode"] = identity_.modeName();
    result["identity_scheme"] = identity_.identityScheme();
    result["ap_ssid"] = identity_.apSsid();
    result["firmware_version"] = Config::kFirmwareVersion;
    result["hardware_profile"] = Config::kHardwareProfile;
    result["state"] = stateName(state_);
    result["pending_claim"] = provisioningStore_.hasPendingClaim();
    result["ready_for_tracking"] = provisioningStore_.isReadyForTracking();
    result["reset_epoch"] = provisioningStore_.resetEpoch();
    result["rtc_present"] = timeService_.isRtcPresent();
    result["rtc_lost_power"] = timeService_.rtcLostPower();
    result["ambient_raw"] = ambientLight_.raw();
    result["ambient_filtered_raw"] = ambientLight_.filteredRaw();
    result["ambient_normalized"] = ambientLight_.normalized01();
  } else if (strcmp(cmd, "button_test") == 0) {
    const bool enabled = commandDoc["enabled"].isNull() ? true : commandDoc["enabled"].as<bool>();
    while (buttonInput_.consumeShortPress()) {
    }
    while (buttonInput_.consumeLongHold()) {
    }
    factoryQa_.buttonEventsEnabled = enabled;
    result["enabled"] = enabled;
  } else if (strcmp(cmd, "led_test") == 0) {
    const char* pattern = commandDoc["pattern"] | "";
    if (strcmp(pattern, "white") == 0) {
      factoryQa_.ledPattern = QaLedPattern::White;
    } else if (strcmp(pattern, "red") == 0) {
      factoryQa_.ledPattern = QaLedPattern::Red;
    } else if (strcmp(pattern, "green") == 0) {
      factoryQa_.ledPattern = QaLedPattern::Green;
    } else if (strcmp(pattern, "blue") == 0) {
      factoryQa_.ledPattern = QaLedPattern::Blue;
    } else if (strcmp(pattern, "mapping") == 0) {
      factoryQa_.ledPattern = QaLedPattern::Mapping;
    } else if (strcmp(pattern, "off") == 0 || pattern[0] == '\0') {
      factoryQa_.ledPattern = QaLedPattern::Off;
    } else {
      emitFactoryQaError_(id, cmd, "Unsupported LED QA pattern.");
      return;
    }
    result["pattern"] = pattern[0] == '\0' ? "off" : pattern;
  } else if (strcmp(cmd, "ambient_sample") == 0) {
    result["raw"] = ambientLight_.raw();
    result["filtered_raw"] = ambientLight_.filteredRaw();
    result["normalized"] = ambientLight_.normalized01();
  } else if (strcmp(cmd, "rtc_status") == 0) {
    result["present"] = timeService_.isRtcPresent();
    result["lost_power"] = timeService_.rtcLostPower();
    time_t rtcUtc = 0;
    if (timeService_.readRtcUtc(rtcUtc)) {
      result["rtc_epoch"] = static_cast<int64_t>(rtcUtc);
    } else {
      result["rtc_epoch"] = nullptr;
    }
    result["system_utc"] = static_cast<int64_t>(timeService_.currentUtc());
  } else if (strcmp(cmd, "rtc_set") == 0) {
    if (commandDoc["epoch"].isNull()) {
      emitFactoryQaError_(id, cmd, "RTC epoch is required.");
      return;
    }
    const int64_t epoch = commandDoc["epoch"].as<int64_t>();
    if (epoch <= 0) {
      emitFactoryQaError_(id, cmd, "RTC epoch must be positive.");
      return;
    }
    if (!timeService_.setRtcUtc(static_cast<time_t>(epoch))) {
      emitFactoryQaError_(id, cmd, "RTC time could not be written.");
      return;
    }
    result["rtc_epoch"] = epoch;
  } else if (strcmp(cmd, "rtc_read") == 0) {
    time_t rtcUtc = 0;
    if (!timeService_.readRtcUtc(rtcUtc)) {
      emitFactoryQaError_(id, cmd, "RTC time is not available.");
      return;
    }
    result["rtc_epoch"] = static_cast<int64_t>(rtcUtc);
    result["lost_power"] = timeService_.rtcLostPower();
  } else if (strcmp(cmd, "pairing_self_test") == 0) {
    // Design 3.2 "device self-test": known answers from the vectors, timing
    // and the loop task's stack. On the loop task, which runs the core.
    runPairingSelfTest_(result);
  } else if (strcmp(cmd, "factory_reset") == 0) {
    factoryQa_.resetRequested = true;
    result["accepted"] = true;
  } else if (strcmp(cmd, "wipe") == 0) {
    // Full wipe over USB (design 3.12): erases all storage, including the
    // identity. Needs an explicit confirm field.
    const char* confirm = commandDoc["confirm"] | "";
    if (strcmp(confirm, "wipe") != 0) {
      emitFactoryQaError_(id, cmd, "Full wipe needs \"confirm\":\"wipe\".");
      return;
    }
    if (otaClient_.isPendingBootVerification()) {
      emitFactoryQaError_(id, cmd, "Full wipe unavailable during pending OTA boot verification.");
      return;
    }
    factoryQa_.wipeRequested = true;
    result["accepted"] = true;
  } else {
    emitFactoryQaError_(id, cmd, "Unsupported QA command.");
    return;
  }

  serializeJson(responseDoc, Serial);
  Serial.println();
}

bool FirmwareApp::handleFactoryQa_() {
  // One reader for the port. setup_* lines are answered by serialSetup_
  // before the QA gate (they never switch QA mode on or stop the hotspot);
  // every other line reaches processFactoryQaCommand_ as it did before
  // ('\r' dropped, 512 characters kept, empty lines skipped).
  while (Serial.available() > 0) {
    const uint8_t next = static_cast<uint8_t>(Serial.read());
    if (serialSetup_.push(next) == SerialSetup::Dispatcher::Route::Qa) {
      const String commandLine(serialSetup_.qaLine());
      if (!Bench::handle(commandLine)) {
#if !defined(ADDONE_SMALL_SLOT)  // the factory test needs USB, and USB brings the full build
        processFactoryQaCommand_(commandLine);
#endif
      }
    }
  }
  serialSetup_.tick();
  clearStuckScanFlag();

  if (!factoryQa_.active) {
    return false;
  }

  buttonInput_.loop();
  ambientLight_.loop();
  timeService_.update(WiFi.status() == WL_CONNECTED);

  if (!factoryQa_.apSuppressed && apServer_.isRunning()) {
    apServer_.stop();
    factoryQa_.apSuppressed = true;
  }

  if (factoryQa_.buttonEventsEnabled) {
    while (buttonInput_.consumeShortPress()) {
      emitFactoryQaButtonEvent_("short_press");
    }
    while (buttonInput_.consumeLongHold()) {
      emitFactoryQaButtonEvent_("long_hold");
    }
  } else {
    while (buttonInput_.consumeShortPress()) {
    }
    while (buttonInput_.consumeLongHold()) {
    }
  }

  boardRenderer_.renderQaPattern(factoryQa_.ledPattern, Config::kSafeMaxBrightness, millis());

  if (factoryQa_.resetRequested) {
    factoryQa_.active = false;
    factoryQa_.available = false;
    factoryQa_.buttonEventsEnabled = false;
    factoryQa_.ledPattern = QaLedPattern::Off;
    factoryQa_.resetRequested = false;
    factoryQa_.apSuppressed = false;
    performFactoryReset_("Factory QA requested reset.", false, false);
    return true;
  }

  if (factoryQa_.wipeRequested) {
    factoryQa_.wipeRequested = false;
    factoryQa_.active = false;
    performWipe_("Factory QA requested full wipe.", false);
    return true;
  }

  return true;
}

// --- USB setup commands (serial_setup.h) ------------------------------------

void FirmwareApp::SerialSetupPorts::prepareForInfo() {
  // Design 2.3: the radio on (station mode) if it is off, then the identity.
  // Both are one-time costs: the radio starts once, the identity is created
  // once per board.
  if (WiFi.getMode() == WIFI_MODE_NULL) {
    WiFi.mode(WIFI_STA);
  }
  if (!app_.identity_.ensure() && !app_.identity_.isMacMode()) {
    Serial.printf("Board identity not available (%s).\n", app_.identity_.stateName());
  }
}

void FirmwareApp::SerialSetupPorts::readInfo(SerialSetup::BoardInfo& out) {
  hardwareUid_ = app_.identity_.hardwareUid();
  out.hardwareUid = hardwareUid_.c_str();
  out.identityState = app_.identity_.stateName();
  out.identityScheme = app_.identity_.identityScheme();
  out.identityEnv = CloudConfig::kIdentityEnvLabel;
  out.registered = app_.identity_.isRegisteredWithServer();
  out.firmwareVersion = Config::kFirmwareVersion;
  out.identityMinFirmwareVersion = Config::kIdentityMinFirmwareVersion;
  out.hardwareProfile = Config::kHardwareProfile;
  out.state = stateName(app_.state_);
  switch (app_.apServer_.provisioningState()) {
    case ProvisioningContract::ProvisioningState::Busy:
      out.provisioningState = "busy";
      break;
    case ProvisioningContract::ProvisioningState::Provisioned:
      out.provisioningState = "provisioned";
      break;
    default:
      out.provisioningState = "ready";
      break;
  }
  out.pendingClaim = app_.provisioning_.hasPendingClaim();
  if (out.pendingClaim) {
    out.provisioningState = "busy";  // an attempt runs, over USB or the hotspot
  }
  out.readyForTracking = app_.provisioningStore_.isReadyForTracking();
  out.hasOperatingToken = app_.cloudClient_.hasPersistedDeviceAuthToken();
  out.wifiConnected = WiFi.status() == WL_CONNECTED;
  out.lastFailureReason = app_.apServer_.lastFailureReason();
  out.timeSet = app_.hasAuthoritativeTime_();
  out.rtcPresent = app_.timeService_.isRtcPresent();
  out.standalone = app_.standalone_;
  readLocal(out.local);
}

void FirmwareApp::SerialSetupPorts::readLocal(LocalSetup::Current& out) {
  const DeviceSettingsState& settings = app_.deviceSettings_.current();
  out.habitName = settings.name;
  out.timezone = settings.timezone;
  out.dayReset = settings.dayResetTime;
  out.weeklyGoal = !app_.habitTracker_.isSimple();
  out.weeklyTarget = settings.weeklyTarget;
}

void FirmwareApp::SerialSetupPorts::setUpLocally(const LocalSetup::Request& request, LocalSetup::Reply& reply) {
  static const char kTimeInvalid[] = "The board could not set its clock. Check the date and time of the computer or phone.";
  TimeZone::Rule zone;
  // On the home network the time servers are right, not the phone.
  const bool clockIsRight = app_.timeService_.fromServer();
  const int64_t utc = clockIsRight ? static_cast<int64_t>(app_.timeService_.currentUtc()) : request.utc;
  if (app_.provisioningStore_.isReadyForTracking()) {
    reply.error = "has_account";
    reply.message = "This board is connected to an account. Remove it in the AddOne app first.";
  } else if (!app_.provisioningAvailable_() || app_.provisioning_.hasPendingClaim()) {
    reply.error = "busy";
    reply.message = "The board is busy right now. Try again in a minute.";
  } else if (!TimeZone::find(request.timezone, zone)) {
    reply.error = "timezone_unknown";
    reply.message = "The board does not know this time zone.";
  } else if (utc < LocalSetup::kEarliestUtc) {
    reply.error = "time_invalid";
    reply.message = kTimeInvalid;
  } else if (app_.standalone_ && !request.confirmDate &&
             app_.habitTracker_.dayWouldDropDays(
                 TimeZone::habitDayAt(zone, utc, LocalSetup::minutesOfDay(request.dayReset)).day)) {
    reply.error = "date_check";
    reply.message = "This date is far from the board's own, and days on the board could be lost. "
                    "Check the date of this phone or computer. If it is right, save again.";
  } else if (!clockIsRight && !app_.timeService_.setUtc(static_cast<time_t>(utc))) {
    reply.error = "time_invalid";
    reply.message = kTimeInvalid;
  } else if (const char* failure = app_.applyLocalSetup_(request, reply.today)) {
    reply.error = "storage_failed";
    reply.message = failure;
  }
  reply.keepsTime = app_.timeService_.isRtcPresent();
  Serial.printf("Setup without an account: %s\n", reply.error ? reply.error : "done");
  if (!reply.error) {
    if (app_.apServer_.isRunning() && app_.apServer_.hasConnection()) {
      app_.leaveSetupAfterAnswer_ = true;  // the hotspot stops once the answer is out
    } else {
      app_.leaveSetup_();
    }
  }
}

void FirmwareApp::SerialSetupPorts::readPageInfo(BoardPage::Info& out) {
  out.firmwareVersion = Config::kFirmwareVersion;
  out.hasAccount = app_.provisioningStore_.isReadyForTracking();
  out.standalone = app_.standalone_;
  readLocal(out.local);
  if (Config::kHomeNetwork && app_.standalone_) {
    app_.nameHome_();
    out.homeName = app_.homeName_.c_str();
    out.homeNetwork = app_.provisioning_.savedSsid();
    out.homeAddress = app_.homeAddress_.c_str();
  }
}

const char* FirmwareApp::SerialSetupPorts::updateRefusal() {
  if (app_.provisioningStore_.isReadyForTracking()) return "has_account";
  if (!app_.standalone_) return "not_set_up";  // nothing would confirm the new version
  return app_.provisioningAvailable_() && !app_.provisioning_.hasPendingClaim() && !app_.pairingHttp_.pairingBusy()
             ? nullptr
             : "busy";
}

namespace {
// The core's own scan flags (WiFiGeneric.h). SCANNING is set by
// scanNetworks() and cleared by the scan-done event, after DONE is set.
bool radioScanning() {
  return (WiFiGenericClass::getStatusBits() & WIFI_SCANNING_BIT) != 0;
}

// Nothing in the core clears SCANNING except the scan-done event and
// scanComplete()'s own give-up, and the event is not promised after
// esp_wifi_scan_stop(), a driver stop or a mode change mid-scan. A flag left
// set would refuse every later scan until reboot (USB scan_busy, GET /networks
// stale or 503). No scan lasts this long, so past it the flag is cleared, as
// the core's give-up does.
constexpr uint32_t kScanFlagStuckMs = 20000;
// clearStatusBits() is protected in the core; a derived type may call it.
struct ScanFlagAccess : WiFiGenericClass {
  static void clearScanning() { clearStatusBits(WIFI_SCANNING_BIT); }
};
void clearStuckScanFlag() {
  static uint32_t sinceMs = 0;
  static bool seen = false;
  if (!radioScanning()) {
    seen = false;
    return;
  }
  const uint32_t now = millis();
  if (!seen) {
    seen = true;
    sinceMs = now;
    return;
  }
  if (now - sinceMs >= kScanFlagStuckMs) {
    ScanFlagAccess::clearScanning();
    seen = false;
    Serial.println("Wi-Fi scan flag was stuck; cleared.");
  }
}
}  // namespace

void FirmwareApp::SerialSetupPorts::conditions(SerialSetup::ScanConditions& out) {
  const ProvisioningCore::Phase phase = app_.provisioning_.phase();
  out.boardBusy = !app_.provisioningAvailable_();
  out.provisioning = app_.provisioning_.hasPendingClaim() ||
                     app_.apServer_.provisioningState() == ProvisioningContract::ProvisioningState::Busy;
  // A set-up board that lost its network (a new router, a move) may scan:
  // that is when the list is needed most. Its reconnect tries come minutes
  // apart; a scan that meets one fails at start or is aborted by the join,
  // and both end as scan_failed.
  out.wifiJoining = phase == ProvisioningCore::Phase::Joining || phase == ProvisioningCore::Phase::Reverting;
  out.pairing = app_.pairingHttp_.pairingBusy();
  out.radioScanning = radioScanning();
}

bool FirmwareApp::SerialSetupPorts::start() {
  if (!kUsbScanEnabled || radioScanning()) {
    // scanNetworks() answers WIFI_SCAN_RUNNING for a scan already running
    // too; that one is not ours (conditions() refuses it first).
    return false;
  }
  // Asynchronous: the main loop keeps running while the radio scans. Only
  // reached with no scan running, so the scanDelete() inside frees nothing
  // the radio still writes.
  return WiFi.scanNetworks(true, false) == WIFI_SCAN_RUNNING;
}

int FirmwareApp::SerialSetupPorts::poll() {
  if (!kUsbScanEnabled) {
    return SerialSetup::Scanner::kFailed;
  }
  // The flags, not scanComplete() alone: scanComplete() gives up on an
  // async scan after 20 x 300 ms = 6 s and clears SCANNING while the radio
  // may still scan (a bench scan takes ~7 s). Once DONE is set the scan has
  // ended and scanComplete() returns its count.
  const int bits = WiFiGenericClass::getStatusBits();
  if (bits & WIFI_SCAN_DONE_BIT) {
    const int16_t count = WiFi.scanComplete();
    if (count >= 0) {
      Serial.printf("USB Wi-Fi scan: %d networks.\n", static_cast<int>(count));
      return count;
    }
    return SerialSetup::Scanner::kFailed;
  }
  if (bits & WIFI_SCANNING_BIT) {
    return SerialSetup::Scanner::kRunning;
  }
  return SerialSetup::Scanner::kFailed;
}

void FirmwareApp::SerialSetupPorts::abandon() {
  if (!kUsbScanEnabled) {
    return;
  }
  // Results are left alone: the next scanNetworks() frees them once no scan
  // runs. Until the radio reports done, USB scans answer scan_busy.
  esp_wifi_scan_stop();
  Serial.println("USB Wi-Fi scan: no result in time; scan stopped.");
}

bool FirmwareApp::SerialSetupPorts::entry(int index, SerialSetup::ScanEntry& out) {
  if (!kUsbScanEnabled) {
    return false;
  }
  const String ssid = WiFi.SSID(index);
  if (ssid.length() > ProvisioningCodec::kSsidMaxBytes) {
    return false;
  }
  memcpy(out.ssid, ssid.c_str(), ssid.length());
  out.ssid[ssid.length()] = '\0';
  out.rssi = WiFi.RSSI(index);
  const wifi_auth_mode_t authMode = WiFi.encryptionType(index);
  out.secure = authMode != WIFI_AUTH_OPEN;
  // The names GET /networks uses (ApServer::describeAuthMode_).
  switch (authMode) {
    case WIFI_AUTH_OPEN: out.authMode = "open"; break;
    case WIFI_AUTH_WEP: out.authMode = "wep"; break;
    case WIFI_AUTH_WPA_PSK: out.authMode = "wpa"; break;
    case WIFI_AUTH_WPA2_PSK: out.authMode = "wpa2"; break;
    case WIFI_AUTH_WPA_WPA2_PSK: out.authMode = "wpa_wpa2"; break;
    case WIFI_AUTH_WPA2_ENTERPRISE: out.authMode = "enterprise"; break;
    case WIFI_AUTH_WPA3_PSK: out.authMode = "wpa3"; break;
    case WIFI_AUTH_WPA2_WPA3_PSK: out.authMode = "wpa2_wpa3"; break;
    case WIFI_AUTH_WAPI_PSK: out.authMode = "wapi"; break;
    default: out.authMode = "unknown"; break;
  }
  return true;
}

void FirmwareApp::SerialSetupPorts::release() {
  if (!kUsbScanEnabled || radioScanning()) {
    return;  // never under a running scan
  }
  WiFi.scanDelete();
}

void FirmwareApp::SerialSetupPorts::writeLine(const char* data, size_t length) {
  // One write call: the core holds the UART lock for the whole buffer, so no
  // other task's print can land inside the line.
  Serial.write(reinterpret_cast<const uint8_t*>(data), length);
}

uint32_t FirmwareApp::SerialSetupPorts::nowMs() {
  return millis();
}

// --- The one provisioning path (provisioning_service.h) ---------------------

bool FirmwareApp::boardSetUp_() const {
  // Design 3.3: "set up" is ready for tracking with an operating token.
  return provisioningStore_.isReadyForTracking() && cloudClient_.hasPersistedDeviceAuthToken();
}

bool FirmwareApp::canTrack_() const {
  return standalone_ || boardSetUp_();
}

// Null when everything is saved. The flag is written last, so a board cut off
// halfway is still a new board and the page sends the setup again.
const char* FirmwareApp::applyLocalSetup_(const LocalSetup::Request& request, char (&outToday)[11]) {
  static const char kNotSaved[] = "The board could not save the setup. Try again.";
  if (!stateMutex_ || xSemaphoreTake(stateMutex_, pdMS_TO_TICKS(1000)) != pdTRUE) {
    return kNotSaved;
  }
  DeviceSettingsSyncPayload settings;
  settings.hasName = true;
  settings.name = request.habitName;
  settings.hasTimezone = true;
  settings.timezone = request.timezone;
  settings.hasDayResetTime = true;
  settings.dayResetTime = request.dayReset;
  settings.hasWeeklyTarget = request.weeklyGoal;
  settings.weeklyTarget = request.weeklyTarget;

  String failure;
  tm logicalNow{};
  bool saved = deviceSettings_.applySync(settings, failure);
  timeService_.applySettings(deviceSettings_.current());
  saved = saved && timeService_.nowLogical(logicalNow);
  if (saved) {
    const int32_t today = HabitTracker::dayNumber(logicalNow);
    if (!standalone_) {
      saved = habitTracker_.clearToDefaults(logicalNow);
    }
    const bool hasDays = standalone_ && habitTracker_.hasDays();
    const int32_t savedStart = habitTracker_.core().anchor;
    const int32_t start = LocalSetup::startDay(savedStart == DayLog::kNoDate ? today : savedStart, today, hasDays);
    char startDate[11];
    char weekStart[11];
    DayLog::formatDate(start, startDate);
    DayLog::formatDate(DayLog::mondayOf(today), weekStart);
    DayLog::formatDate(today, outToday);
    const BoardRecipe::Id recipe = request.weeklyGoal ? BoardRecipe::Id::WeeklyGoal : BoardRecipe::Id::Simple;
    saved = saved && habitTracker_.applyBoardRecipe(BoardRecipe::toJson(recipe), startDate,
                                                    deviceSettings_.current().weeklyTarget, weekStart, logicalNow,
                                                    failure);
    saved = saved && provisioningStore_.markStandalone(start);
    localStartDay_ = start;
  }
  xSemaphoreGive(stateMutex_);
  if (!saved) {
    if (!failure.isEmpty()) Serial.println(failure);
    return kNotSaved;
  }
  standalone_ = true;
  factoryQa_.available = factoryQaRequestedAtBoot_;
  return nullptr;
}

// From the setup hotspot back to the habit.
void FirmwareApp::leaveSetup_() {
  leaveSetupAfterAnswer_ = false;
  if (state_ != FirmwareState::SetupRecovery) {
    return;  // TimeInvalid goes on by itself once the time is set
  }
  if (apServer_.isRunning()) {
    apServer_.stop();
  }
  returnToTracking_ = false;
  recoveryRequestedAtRuntime_ = false;
  recoveryRequestedAtBoot_ = false;
  pendingSetupGrant_ = SetupGrant::None;
  enterState_(hasAuthoritativeTime_() ? FirmwareState::Tracking : FirmwareState::TimeInvalid);
}

// Joining the home network with no account is for a board that runs without one.
bool FirmwareApp::takesRequest_(const ProvisioningCodec::ProvisionRequest& request) const {
  return !HomePage::isHomeRequest(request) || (Config::kHomeNetwork && standalone_);
}

bool FirmwareApp::provisioningAvailable_() const {
  // Design 2.3: not during an update's boot check, a factory reset or a wipe.
  return !otaClient_.isPendingBootVerification() && !pendingFactoryReset_ && !factoryQa_.active &&
         !factoryQa_.resetRequested && !factoryQa_.wipeRequested;
}

void FirmwareApp::onAttemptAccepted_() {
  attemptKeepsHotspot_ = apServer_.isRunning();
  returnToTracking_ = false;
  provisioningClaimed_ = false;
  provisioningEnded_ = false;
  provisioningHotspotRequested_ = false;
  if (state_ != FirmwareState::SetupRecovery) {
    // The sync task stands down in SetupRecovery, so nothing else uses the
    // network while the board tries the candidate.
    enterState_(FirmwareState::SetupRecovery);
  }
  setRecoveryVisualStage_(RecoveryVisualStage::CredentialsReceived);
}

void FirmwareApp::tickProvisioning_() {
  uint8_t reason = 0;
  while (wifiPort_.popDisconnect(reason)) {
    provisioning_.onWifiDisconnected(reason);
  }
  if (dropAttempt_) {
    dropAttempt_ = false;
    provisioning_.cancel();
  }
  provisioning_.tick();
  provisioningGlue_.flushEvents();
  applyProvisioningOutcome_();
}

void FirmwareApp::applyProvisioningOutcome_() {
  if (provisioningClaimed_) {
    provisioningClaimed_ = false;
    provisioningEnded_ = false;
    provisioningHotspotRequested_ = false;
    returnToTracking_ = false;
    const bool home = claimer_.takeHomeJoined();
    Serial.println(home ? "Setup: on the home network, no account." : "Setup: claimed; the new Wi-Fi is saved.");
    if (!home) {
      provisioningStore_.markReadyForTracking();
    }
    if (standalone_ && !home) {
      provisioningStore_.endStandalone();
      standalone_ = false;
    }
    if (apServer_.isRunning()) {
      apServer_.stop();
    }
    recoveryRequestedAtRuntime_ = false;
    pendingSetupGrant_ = SetupGrant::None;
    recoveryRequestedAtBoot_ = false;
    markRuntimeSnapshotDirty_();
    ignoreRecoveryCommandsUntilMs_ = millis() + kRecoveryCommandCooldownMs;
    if (hasAuthoritativeTime_()) {
      if (prepareTrackerForCurrentTime_()) {
        markRuntimeSnapshotDirty_();
      }
      enterState_(FirmwareState::Tracking);
      startRecoveryVisualCompletion_();  // after enterState_, which clears it
    } else {
      enterState_(FirmwareState::TimeInvalid);
    }
    return;
  }

  if (provisioningEnded_) {
    provisioningEnded_ = false;
    setRecoveryVisualStage_(RecoveryVisualStage::Failed);
    recoveryVisualUntilMs_ = millis() + kRecoveryVisualFailureMs;
    switch (ProvisioningService::afterAttemptEnded(state_ == FirmwareState::SetupRecovery, canTrack_(),
                                                   attemptKeepsHotspot_)) {
      case ProvisioningService::AfterAttempt::StayInSetup:
        // As before: the hotspot stays (or reopens, under the new name after
        // a one-time ID switch) so the user can run setup again. A set-up
        // board goes back to tracking if nobody uses it, unless the owner
        // opened this hotspot (HotspotSession).
        returnToTracking_ = false;
        hotspotSession_.attemptEnded(boardSetUp_(), millis());
        if (!apServer_.isRunning()) {
          apServer_.resetForRecovery();
        }
        break;
      case ProvisioningService::AfterAttempt::ReturnToTracking:
        returnToTracking_ = true;
        hotspotSession_.attemptEnded(boardSetUp_(), millis());  // if the hotspot opens instead
        break;
      case ProvisioningService::AfterAttempt::KeepState:
      default:
        returnToTracking_ = false;  // its own reconnect policy runs
        break;
    }
  }

  if (provisioningHotspotRequested_) {
    provisioningHotspotRequested_ = false;
    // Nothing works, not even the saved network: setup mode with the hotspot.
    // A board that is tracking keeps its own reconnect policy, and one without
    // an account needs no network to go back to its habit.
    if (state_ == FirmwareState::SetupRecovery && !standalone_) {
      returnToTracking_ = false;
    }
  }
}

size_t FirmwareApp::ProvisioningGlue::hardwareUid(char* out, size_t capacity) {
  const String uid = app_.identity_.hardwareUid();  // the string /info reports
  if (uid.isEmpty() || uid.length() >= capacity) {
    return 0;
  }
  memcpy(out, uid.c_str(), uid.length());
  out[uid.length()] = '\0';
  return uid.length();
}

bool FirmwareApp::ProvisioningGlue::provisioningAvailable() { return app_.provisioningAvailable_(); }

PairingHttp::SubmitResult FirmwareApp::ProvisioningGlue::submit(const ProvisioningCodec::ProvisionRequest& request,
                                                                ProvisioningCore::Source source) {
  if (!app_.provisioningAvailable_() || !app_.takesRequest_(request)) {
    return PairingHttp::SubmitResult::NotAvailable;
  }
  const ProvisioningCore::Submit result = app_.provisioning_.submit(request, source, app_.boardSetUp_());
  const char* outcome = result == ProvisioningCore::Submit::Accepted         ? "accepted"
                        : result == ProvisioningCore::Submit::AcceptedRepeat ? "accepted (same command)"
                        : result == ProvisioningCore::Submit::Busy           ? "busy"
                        : result == ProvisioningCore::Submit::PairingRequired ? "pairing required"
                                                                             : "storage failed";
  if (source == ProvisioningCore::Source::PairedHotspot) {
    // Nothing from the decrypted payload is logged.
    Serial.printf("Setup over the paired hotspot: %s\n", outcome);
  } else {
    Serial.printf("Setup over the hotspot, session %s: %s\n", request.onboardingSessionId, outcome);
  }
  switch (result) {
    case ProvisioningCore::Submit::Accepted:
      app_.homeAttempt_ = HomePage::isHomeRequest(request);
      app_.onAttemptAccepted_();
      app_.apServer_.noteAttemptAccepted();
      app_.pairingWiring_.provisioningAccepted();  // N10: the pair budget is spent
      return PairingHttp::SubmitResult::Accepted;
    case ProvisioningCore::Submit::AcceptedRepeat:
      // The old app's retry: /info shows busy again, not the last failure.
      app_.apServer_.noteAttemptAccepted();
      app_.pairingWiring_.provisioningAccepted();
      return PairingHttp::SubmitResult::Accepted;
    case ProvisioningCore::Submit::Busy:
      return PairingHttp::SubmitResult::Busy;
    case ProvisioningCore::Submit::PairingRequired:
      return PairingHttp::SubmitResult::PairingRequired;
    case ProvisioningCore::Submit::StorageFailed:
    default:
      return PairingHttp::SubmitResult::StorageFailed;
  }
}

SerialSetup::ProvisionReply FirmwareApp::ProvisioningGlue::provision(const ProvisioningCodec::ProvisionRequest& request) {
  SerialSetup::ProvisionReply reply;
  if (!app_.takesRequest_(request)) {
    reply.error = "not_available";
    reply.message = "Set the board up without an account first.";
    return reply;
  }
  if (!app_.provisioningAvailable_()) {
    // Busy for now (update check, reset, bench QA): try again later.
    // `not_available` means this firmware cannot do it at all.
    reply.error = "busy";
    reply.message = "The board is busy right now. Try again in a minute.";
    return reply;
  }
  const ProvisioningCore::Submit result =
      app_.provisioning_.submit(request, ProvisioningCore::Source::Usb, app_.boardSetUp_());
  Serial.printf("Setup over USB, session %s: %s\n", request.onboardingSessionId,
                result == ProvisioningCore::Submit::Accepted         ? "accepted"
                : result == ProvisioningCore::Submit::AcceptedRepeat ? "accepted (same command)"
                                                                     : "refused");
  switch (result) {
    case ProvisioningCore::Submit::Accepted:
      app_.homeAttempt_ = HomePage::isHomeRequest(request);
      app_.onAttemptAccepted_();
      // fall through
    case ProvisioningCore::Submit::AcceptedRepeat:
      app_.pairingWiring_.provisioningAccepted();  // N10: the pair budget is spent
      reply.accepted = true;
      reply.nextStep = "connect_to_cloud";
      reply.message = "Provisioning accepted.";
      return reply;
    case ProvisioningCore::Submit::Busy:  // not reached: USB replaces any attempt
      reply.error = "busy";
      reply.message = "The board is being set up from another device.";
      return reply;
    // PairingRequired is only for the plaintext hotspot (Core::submit); a
    // USB request never gets it, so it falls to the default below.
    case ProvisioningCore::Submit::StorageFailed:
    default:
      reply.error = "storage_failed";
      reply.message = "The board could not save the setup. Try again.";
      return reply;
  }
}

bool FirmwareApp::ProvisioningGlue::cancel(bool& available) {
  available = app_.provisioningAvailable_();
  if (!available) {
    return false;
  }
  const bool cancelled = app_.provisioning_.cancel();
  Serial.printf("Setup over USB: cancel (%s).\n", cancelled ? "attempt dropped" : "nothing pending");
  return cancelled;
}

void FirmwareApp::ProvisioningGlue::onEvent(const ProvisioningCore::Event& event, const char* claimReason) {
  using ProvisioningCore::EventKind;
  const char* reason = ProvisioningCore::causeWireName(event.cause);
  Serial.printf("Setup: %s%s%s\n", ProvisioningCore::eventWireName(event.kind), reason[0] ? " " : "", reason);
  queueEvent_(ProvisioningService::wireEvent(event, claimReason));

  switch (event.kind) {
    case EventKind::WifiConnected:
      if (app_.provisioning_.hasPendingClaim()) {
        // On the candidate: the hotspot stops (as before), then the claim.
        if (app_.apServer_.provisioningState() == ProvisioningContract::ProvisioningState::Busy) {
          app_.apServer_.noteCandidateConnected();
        } else if (app_.apServer_.isRunning()) {
          app_.apServer_.stop();
        }
        app_.setRecoveryVisualStage_(RecoveryVisualStage::WifiConnected);
        // Drawn now and whole: the claim that follows keeps this task busy for seconds.
        app_.boardRenderer_.glide(0);
        app_.boardRenderer_.renderRecoveryState(
            RecoveryVisualStage::WifiConnected,
            app_.deviceSettings_.resolveBrightness(app_.ambientLight_.normalized01()));
      }
      break;
    case EventKind::WifiFailed:
      app_.apServer_.noteJoinFailed(hotspotFailureText(event.cause));
      if (event.isFinal) {
        app_.provisioningEnded_ = true;
      } else if (app_.homeAttempt_) {
        // Someone is at the board's page and types the password again: no
        // minutes of retries, and the button works.
        app_.dropAttempt_ = true;
      }
      break;
    case EventKind::Claimed:
      app_.provisioningClaimed_ = true;
      break;
    case EventKind::ClaimFailed:
    case EventKind::Reverted:
    case EventKind::HotspotReopened:
      app_.apServer_.noteJoinFailed(hotspotFailureText(event.cause));
      app_.provisioningEnded_ = true;
      break;
    case EventKind::WifiConnecting:
    default:
      break;
  }
}

void FirmwareApp::ProvisioningGlue::onClaimRetry(const char* reason) {
  queueEvent_(ProvisioningService::wireClaimRetry(reason));
}

void FirmwareApp::ProvisioningGlue::onHotspotRequested() {
  app_.provisioningHotspotRequested_ = true;
}

uint32_t FirmwareApp::ProvisioningGlue::nowMs() {
  return millis();
}

void FirmwareApp::ProvisioningGlue::queueEvent_(const ProvisioningService::WireEvent& event) {
  if (eventCount_ >= kEventSlots) {
    flushEvents();  // only when one call emits more than the slots hold
  }
  const size_t length = SerialSetup::writeEvent(events_[eventCount_], kEventBytes, event.event, event.reason,
                                                event.hasFinal, event.isFinal, event.wifiReason, event.message);
  if (length > 0) {
    eventLengths_[eventCount_] = length;
    ++eventCount_;
  }
}

void FirmwareApp::ProvisioningGlue::flushEvents() {
  for (size_t i = 0; i < eventCount_; ++i) {
    Serial.write(reinterpret_cast<const uint8_t*>(events_[i]), eventLengths_[i]);
  }
  eventCount_ = 0;
}

void FirmwareApp::enterState_(FirmwareState nextState) {
  const FirmwareState previousState = state_;
  // A friend's flash and a check-in begin with the picture that is there.
  if (nextState != FirmwareState::FriendCelebration &&
      (nextState != FirmwareState::Reward || previousState == FirmwareState::FriendCelebration)) {
    boardRenderer_.glide(buttonInput_.hasShortPress() ? AfterCheckin::kPressGlideMs : AfterCheckin::kGlideMs);
    shownRevision_ = habitTracker_.runtimeRevision();
  }
  if (previousState == FirmwareState::SetupRecovery && nextState != FirmwareState::SetupRecovery) {
    // Back to tracking: any pairing ends and the budget is spent, so the next
    // entry into setup gives its own grant (design 3.2). Presses made in
    // setup (the confirm press, or one still held) never reach tracking as a
    // habit toggle; the owner-recovery flag is cleared.
    pairingWiring_.leftSetup();
  }
  if (nextState == FirmwareState::SetupRecovery && previousState != FirmwareState::SetupRecovery) {
    // The hold or the owner's command grants; every other entry opens setup
    // without a grant. A release from before setup never reaches the core.
    pairingWiring_.enteredSetup(takeSetupEntry_());
  }
  daysComeBack_ = previousState == FirmwareState::Reward && nextState == FirmwareState::Tracking;
  if (daysComeBack_ && isTodayDone_()) {
    // A press that came as the art ended, or is still held, meant the art: it must not take today back.
    // While today is open there is nothing to take back, and the press is a check-in.
    buttonInput_.ignoreHeldPress();
  }
  state_ = nextState;
  enteredStateAtMs_ = millis();
  standaloneSetupIdleSinceMs_ = enteredStateAtMs_;
  cloudActivityAtMs_ = enteredStateAtMs_;
  snapshotUploadNow_ = true;
  lastHeartbeatAtMs_ = 0;
  lastLocalInteractionAtMs_ = 0;
  // Art coming or going in daily use must not start a running Wi-Fi search over.
  if (previousState != FirmwareState::Reward && nextState != FirmwareState::Reward) {
    resetWifiReconnectPolicy_();
  }
  if (nextState != FirmwareState::SetupRecovery) {
    hotspotSession_.closed();
  }
  if (nextState == FirmwareState::Tracking) {
    runtimeSnapshotDirty_ = true;
  }
  if (nextState != FirmwareState::Tracking && nextState != FirmwareState::TimeInvalid) {
    onboardingVisualActive_ = false;
    onboardingVisualActivatedAtMs_ = 0;
  }
  if (nextState != FirmwareState::SetupRecovery) {
    recoveryVisualActive_ = false;
    recoveryVisualUntilMs_ = 0;
  }
  if (nextState == FirmwareState::SetupRecovery) {
    onboardingVisualActive_ = false;
    onboardingVisualActivatedAtMs_ = 0;
    recoveryVisualActive_ = true;
    recoveryVisualStage_ = RecoveryVisualStage::PortalReady;
    recoveryVisualUntilMs_ = 0;
  }
  if (nextState == FirmwareState::FriendCelebration) {
    friendCelebrationPlayback_.active = true;
  } else {
    friendCelebrationPlayback_.active = false;
  }
  if (nextState != FirmwareState::Reward && nextState != FirmwareState::FriendCelebration) {
    endArt_();
  }
  Serial.printf("State -> %s\n", stateName(nextState));
}

void FirmwareApp::markRuntimeSnapshotDirty_() {
  runtimeSnapshotDirty_ = true;
  cloudActivityAtMs_ = millis();
  snapshotUploadNow_ = true;
}

void FirmwareApp::clearRecoveryVisual_() {
  if (recoveryVisualActive_) boardRenderer_.glide(AfterCheckin::kPressGlideMs);
  recoveryVisualActive_ = false;
  recoveryVisualUntilMs_ = 0;
}

void FirmwareApp::dismissOnboardingVisual_(bool playExitAnimation) {
  if (!onboardingVisualActive_) {
    return;
  }

  if (playExitAnimation) {
    boardRenderer_.playStartupAnimation(deviceSettings_.resolveBrightness(ambientLight_.normalized01()));
  }

  const unsigned long visibleForMs =
      onboardingVisualActivatedAtMs_ > 0 ? millis() - onboardingVisualActivatedAtMs_ : 0;
  onboardingVisualActive_ = false;
  onboardingVisualActivatedAtMs_ = 0;
  boardRenderer_.glide(AfterCheckin::kPressGlideMs);
  Serial.printf("Onboarding visual dismissed after %lu ms.\n", visibleForMs);
}

void FirmwareApp::clearPendingFriendCelebrationSenderStateLocked_() {
  friendCelebrationSender_.pending = false;
  friendCelebrationSender_.pendingLocalDate = "";
}

void FirmwareApp::updateFriendCelebrationSenderStateLocked_(const tm& logicalNow) {
  const String logicalDate = timeService_.currentLogicalDate();
  if (logicalDate.isEmpty()) {
    clearPendingFriendCelebrationSenderStateLocked_();
    friendCelebrationSender_.observedLocalDate = "";
    friendCelebrationSender_.observationInitialized = false;
    friendCelebrationSender_.observedTodayDone = false;
    return;
  }

  if (friendCelebrationSender_.observedLocalDate != logicalDate) {
    clearPendingFriendCelebrationSenderStateLocked_();
    friendCelebrationSender_.observedLocalDate = logicalDate;
    friendCelebrationSender_.observationInitialized = false;
    friendCelebrationSender_.observedTodayDone = false;
  }

  if (friendCelebrationSender_.pending && friendCelebrationSender_.pendingLocalDate != logicalDate) {
    clearPendingFriendCelebrationSenderStateLocked_();
  }

  const bool todayDone = habitTracker_.isDoneOn(logicalNow);

  if (!friendCelebrationSender_.observationInitialized) {
    friendCelebrationSender_.observationInitialized = true;
    friendCelebrationSender_.observedTodayDone = todayDone;
    return;
  }

  if (!todayDone) {
    friendCelebrationSender_.observedTodayDone = false;
    clearPendingFriendCelebrationSenderStateLocked_();
    return;
  }

  const bool turnedOnToday = !friendCelebrationSender_.observedTodayDone && todayDone;
  friendCelebrationSender_.observedTodayDone = true;
  if (!turnedOnToday) {
    return;
  }

  if (Config::kFriendCelebrationDailyDedupeEnabled && friendCelebrationSender_.lastEmittedLocalDate == logicalDate) {
    clearPendingFriendCelebrationSenderStateLocked_();
    return;
  }

  if (!friendCelebrationSender_.pending) {
    friendCelebrationSender_.pending = true;
    friendCelebrationSender_.pendingLocalDate = logicalDate;
    friendCelebrationSender_.armedAtMs = millis();
    Serial.printf("Friend celebration armed for %s\n", logicalDate.c_str());
  }
}

void FirmwareApp::setRecoveryVisualStage_(RecoveryVisualStage stage) {
  if (recoveryVisualActive_ && recoveryVisualStage_ == stage) {
    return;
  }

  boardRenderer_.glide(AfterCheckin::kPressGlideMs);
  recoveryVisualActive_ = true;
  recoveryVisualStage_ = stage;
  if (stage != RecoveryVisualStage::RestoreApplied) {
    recoveryVisualUntilMs_ = 0;
  }
  Serial.printf("Recovery visual -> %s\n", recoveryVisualStageName(stage));
}

void FirmwareApp::startRecoveryVisualCompletion_() {
  recoveryVisualActive_ = true;
  recoveryVisualStage_ = RecoveryVisualStage::RestoreApplied;
  recoveryVisualUntilMs_ = millis() + kRecoveryVisualCompletionMs;
  Serial.printf("Recovery visual -> %s\n", recoveryVisualStageName(recoveryVisualStage_));
}

bool FirmwareApp::renderOnboardingVisualIfActive_(uint8_t brightness) {
  if (!onboardingVisualActive_) {
    return false;
  }

  if (onboardingVisualActivatedAtMs_ > 0 && millis() - onboardingVisualActivatedAtMs_ >= kOnboardingVisualAutoDismissMs) {
    dismissOnboardingVisual_(false);
    return false;
  }

  boardRenderer_.renderOnboardingHoldState(WiFi.status() == WL_CONNECTED, brightness);
  return true;
}

bool FirmwareApp::renderRecoveryVisualIfActive_(uint8_t brightness) {
  if (!recoveryVisualActive_) {
    return false;
  }

  if ((recoveryVisualStage_ == RecoveryVisualStage::CloudConnected ||
       recoveryVisualStage_ == RecoveryVisualStage::RestoreApplied) &&
      !Uptime::stillWaits(millis(), recoveryVisualUntilMs_, kRecoveryVisualCompletionMs)) {
    recoveryVisualActive_ = false;
    recoveryVisualUntilMs_ = 0;
    return false;
  }

  boardRenderer_.renderRecoveryState(recoveryVisualStage_, brightness);
  return true;
}

bool FirmwareApp::tryEmitFriendCelebration_() {
  if (!hasAuthoritativeTime_() || !celebrationCall_.due(millis())) {
    return false;
  }

  String boardDaysJson;
  String emittedAt;
  String paletteCustomJson;
  String palettePreset;
  String sourceLocalDate;
  String weekTargetsJson;
  String recipeMembersJson;
  String recipeJson;
  String dayLogJson;
  HabitTracker::WeekDate currentWeekStart{};
  uint8_t todayRow = 0;
  uint8_t weeklyTarget = Config::kDefaultWeeklyMinimum;

  if (stateMutex_ && xSemaphoreTake(stateMutex_, pdMS_TO_TICKS(25)) != pdTRUE) {
    return false;
  }

  bool readyToPublish = false;
  tm logicalNow{};
  if (timeService_.nowLogical(logicalNow)) {
    updateFriendCelebrationSenderStateLocked_(logicalNow);
    if (friendCelebrationSender_.pending) {
      const uint32_t armedForMs = millis() - friendCelebrationSender_.armedAtMs;
      if (armedForMs > Config::kFriendCelebrationStableMs + Config::kFriendCelebrationEmitWindowMs) {
        Serial.println("Friend celebration expired before delivery.");
        clearPendingFriendCelebrationSenderStateLocked_();
      } else if (armedForMs >= Config::kFriendCelebrationStableMs) {
        DeviceSettingsState settings = deviceSettings_.current();
        HabitTracker::WeekDate weekStart{};
        if (habitTracker_.currentWeekStart(weekStart)) {
          boardDaysJson = buildBoardDaysJson(habitTracker_.grid());
          uint8_t weekTargets[Config::kWeeks]{};
          for (uint8_t week = 0; week < Config::kWeeks; ++week) {
            weekTargets[week] = habitTracker_.weekTarget(week);
          }
          weekTargetsJson = buildWeekTargetsJson(weekTargets);
          recipeMembersJson = buildRecipeMembersJson(habitTracker_);
          recipeJson = BoardRecipe::toJson(habitTracker_.core().recipe);
          dayLogJson = habitTracker_.buildDayLogJson();
          emittedAt = timeService_.currentUtcIsoTimestamp();
          paletteCustomJson = settings.paletteCustomJson;
          palettePreset = settings.palettePreset;
          sourceLocalDate = friendCelebrationSender_.pendingLocalDate;
          currentWeekStart = weekStart;
          todayRow = habitTracker_.todayRow(logicalNow);
          weeklyTarget = settings.weeklyTarget;
          readyToPublish = !emittedAt.isEmpty() && !sourceLocalDate.isEmpty();
        }
      }
    }
  } else {
    clearPendingFriendCelebrationSenderStateLocked_();
  }

  if (stateMutex_) {
    xSemaphoreGive(stateMutex_);
  }

  if (!readyToPublish) {
    return false;
  }

  bool published = false;
  if (realtimeClient_.isConnected()) {
    published = realtimeClient_.publishFriendCelebrationReady(
        cloudClient_.deviceAuthToken(),
        sourceLocalDate,
        currentWeekStart,
        todayRow,
        weeklyTarget,
        boardDaysJson,
        weekTargetsJson,
        palettePreset,
        paletteCustomJson,
        emittedAt,
        recipeMembersJson);
  }

  if (!published) {
    published = cloudClient_.queueFriendCelebration(
        sourceLocalDate,
        currentWeekStart,
        todayRow,
        weeklyTarget,
        boardDaysJson,
        weekTargetsJson,
        palettePreset,
        paletteCustomJson,
        emittedAt,
        recipeJson,
        dayLogJson);
  }
  if (!published) {
    celebrationCall_.waitFor(millis(), kCelebrationRetryMs, 0, 0);  // a server that refuses is not asked without a pause
    return false;
  }

  if (stateMutex_ && xSemaphoreTake(stateMutex_, pdMS_TO_TICKS(25)) == pdTRUE) {
    if (friendCelebrationSender_.pending && friendCelebrationSender_.pendingLocalDate == sourceLocalDate) {
      friendCelebrationSender_.lastEmittedLocalDate = sourceLocalDate;
      clearPendingFriendCelebrationSenderStateLocked_();
    }
    xSemaphoreGive(stateMutex_);
  }

  Serial.printf("Published friend celebration for %s\n", sourceLocalDate.c_str());
  return true;
}

bool FirmwareApp::tryReconnectForFactoryResetReport_(uint32_t nextResetEpoch) {
  if (!cloudClient_.isConfigured() || !cloudClient_.hasPersistedDeviceAuthToken()) {
    Serial.println("Skipping boot-time reset report: cloud auth is unavailable.");
    return false;
  }

  WiFi.mode(WIFI_STA);
  provisioning_.joinSaved();
  Serial.println("Attempting Wi-Fi reconnect for boot-time reset report.");

  const unsigned long startedAtMs = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - startedAtMs < kFactoryResetReconnectTimeoutMs) {
    delay(kFactoryResetReconnectPollMs);
  }

  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("Boot-time reset report skipped: Wi-Fi did not reconnect in time.");
    return false;
  }

  const bool reported = cloudClient_.reportFactoryReset(nextResetEpoch);
  Serial.printf("Boot-time reset report %s.\n", reported ? "sent" : "failed");
  return reported;
}

bool FirmwareApp::clearHabit_() {
  tm resetBaseline{};
  bool haveLogicalNow = timeService_.nowLogical(resetBaseline);
  if (!haveLogicalNow) {
    resetBaseline.tm_year = 126;
    resetBaseline.tm_mon = 0;
    resetBaseline.tm_mday = 5;
    resetBaseline.tm_hour = 12;
    resetBaseline.tm_isdst = -1;
    mktime(&resetBaseline);
  }

  const bool locked = stateMutex_ && xSemaphoreTake(stateMutex_, pdMS_TO_TICKS(25)) == pdTRUE;
  const bool settingsCleared = deviceSettings_.clearToDefaults();
  const bool daysCleared = habitTracker_.clearToDefaults(resetBaseline);
  if (locked) xSemaphoreGive(stateMutex_);
  if (!settingsCleared || !daysCleared) Serial.println("The board could not store that its days and settings are cleared.");
  return settingsCleared && daysCleared;
}

void FirmwareApp::performFactoryReset_(const char* reason, bool allowReconnectForCloudReport, bool grantNextBoot) {
  Serial.printf("%s\n", reason);
  const uint32_t nextResetEpoch = provisioningStore_.resetEpoch() + 1;

  // A factory reset never touches ao_ident: the board keeps its identity.
  const bool reportedReset = reportFactoryResetBestEffort_(nextResetEpoch, allowReconnectForCloudReport);
  if (!reportedReset) {
    Serial.println("Factory reset proceeding without cloud reset report.");
  }

  // The Wi-Fi first (the attempt, ao_wifi, the ESP-IDF store), then the days
  // and settings, the claim keys and the ready flag. The store is written with
  // flash storage on for that one call: with RAM storage
  // WiFi.disconnect(true, true) no longer reaches it.
  // ao_wifi/erasing is written first and removed last: a cut anywhere in
  // between is finished at the next boot (begin()).
  WiFi.mode(WIFI_STA);
  if (!provisioning_.eraseAll(nextResetEpoch)) {
    Serial.println("Factory reset: could not mark the erase as under way; continuing.");
  }
  {
    ResetSteps steps(*this);
    ProvisioningService::finishFactoryReset(provisioning_, steps, nextResetEpoch);
  }
  homeAccess_.forgetAll();
  pendingFactoryReset_ = false;
  recoveryRequestedAtRuntime_ = false;
  pendingSetupGrant_ = SetupGrant::None;
  recoveryRequestedAtBoot_ = false;
  factoryResetRequestedAtBoot_ = false;

  apServer_.stop();
  timeService_.applySettings(deviceSettings_.current());

  WiFi.disconnect(true, true);
  delay(150);
  LedRebootGuard::prepareForSoftwareReset();
  pairingFlags_.writeOwnerRecovery(false);
  if (grantNextBoot) {
    // (B) One-shot: the reboot below is a software reset, which never grants
    // by itself. Written after finishFactoryReset removed the erasing marker,
    // immediately before the restart; the next boot deletes it first.
    const bool written = pairingFlags_.writeFactoryGrant(provisioningStore_.resetEpoch());
    Serial.println(written ? "Pairing: the next boot may grant (factory reset)."
                           : "Pairing: could not write the factory-reset grant flag.");
  }
  LedRebootGuard::prepareForSoftwareReset();
  ESP.restart();
}

bool FirmwareApp::reportFactoryResetBestEffort_(uint32_t nextResetEpoch, bool allowReconnectForCloudReport) {
  if (standalone_) {
    return false;  // no server knows this board
  }
  if (WiFi.status() == WL_CONNECTED && cloudClient_.isConfigured()) {
    markRuntimeSnapshotDirty_();
    flushRuntimeSnapshot_();
    return cloudClient_.reportFactoryReset(nextResetEpoch);
  }
  if (allowReconnectForCloudReport) {
    return tryReconnectForFactoryResetReport_(nextResetEpoch);
  }
  return false;
}

void FirmwareApp::performWipe_(const char* reason, bool allowReconnectForCloudReport) {
  Serial.printf("%s\n", reason);

  // Nothing else may use storage while the partition is erased: park the sync
  // task at the top of its loop first. At the boot hold it does not exist yet.
  if (syncTaskHandle_) {
    syncStopRequested_ = true;
    const unsigned long stopRequestedAtMs = millis();
    while (!syncStopped_ && millis() - stopRequestedAtMs < kWipeSyncStopTimeoutMs) {
      delay(20);
    }
    if (!syncStopped_) {
      // Fail closed: no erase while another task may be inside nvs.
      Serial.println("Full wipe aborted: background sync did not stop. Restarting without erasing.");
      LedRebootGuard::prepareForSoftwareReset();
      ESP.restart();
    }
  }
  // The record being abandoned loses its token and broker password, as with a
  // factory reset. If the report fails, the wipe goes ahead anyway.
  const uint32_t nextResetEpoch = provisioningStore_.resetEpoch() + 1;
  if (!reportFactoryResetBestEffort_(nextResetEpoch, allowReconnectForCloudReport)) {
    Serial.println("Full wipe proceeding without cloud reset report.");
  }

  apServer_.stop();
  WiFi.disconnect(true, true);
  WiFi.mode(WIFI_OFF);
  delay(150);
  if (DeviceIdentity::wipeAllStorage()) {
    Serial.println("Full wipe: storage erased. The board restarts as a new board.");
  } else {
    Serial.println("Full wipe: storage erase failed.");
  }
  LedRebootGuard::prepareForSoftwareReset();
  ESP.restart();
}

void FirmwareApp::syncTaskEntry_(void* context) {
  if (!context) {
    vTaskDelete(nullptr);
    return;
  }

  static_cast<FirmwareApp*>(context)->syncTask_();
}

bool FirmwareApp::enqueuePendingAck_(const String& commandId,
                                     CloudClient::CommandAckStatus status,
                                     const String& failureReason) {
  if (queueMutex_ && xSemaphoreTake(queueMutex_, pdMS_TO_TICKS(25)) != pdTRUE) {
    return false;
  }

  const auto releaseMutex = [this]() {
    if (queueMutex_) {
      xSemaphoreGive(queueMutex_);
    }
  };

  for (size_t index = 0; index < pendingCommandAckCount_; ++index) {
    if (pendingCommandAcks_[index].commandId == commandId) {
      pendingCommandAcks_[index].status = status;
      pendingCommandAcks_[index].failureReason = failureReason;
      releaseMutex();
      return true;
    }
  }

  if (pendingCommandAckCount_ >= kPendingCommandAckQueueSize) {
    Serial.println("Pending ack queue full.");
    releaseMutex();
    return false;
  }

  PendingCommandAck& pending = pendingCommandAcks_[pendingCommandAckCount_++];
  pending.commandId = commandId;
  pending.status = status;
  pending.failureReason = failureReason;
  releaseMutex();
  return true;
}

bool FirmwareApp::dequeuePendingAck_(PendingCommandAck& outAck) {
  if (queueMutex_ && xSemaphoreTake(queueMutex_, pdMS_TO_TICKS(25)) != pdTRUE) {
    return false;
  }

  if (pendingCommandAckCount_ == 0) {
    if (queueMutex_) {
      xSemaphoreGive(queueMutex_);
    }
    return false;
  }

  outAck = pendingCommandAcks_[0];
  for (size_t index = 1; index < pendingCommandAckCount_; ++index) {
    pendingCommandAcks_[index - 1] = pendingCommandAcks_[index];
  }
  pendingCommandAcks_[pendingCommandAckCount_ - 1] = PendingCommandAck{};
  pendingCommandAckCount_--;
  if (queueMutex_) {
    xSemaphoreGive(queueMutex_);
  }
  return true;
}

bool FirmwareApp::flushPendingCommandAcks_() {
  if (WiFi.status() != WL_CONNECTED || (!realtimeClient_.isConnected() && !commandAck_.due(millis()))) {
    return false;
  }

  PendingCommandAck pending;
  if (!dequeuePendingAck_(pending)) {
    return false;
  }

  bool acked = false;
  if (realtimeClient_.isConnected()) {
    acked = realtimeClient_.publishAck(cloudClient_.deviceAuthToken(), pending.commandId, pending.status, pending.failureReason);
    if (!acked) {
      Serial.printf("Realtime ack publish failed for %s; retrying via RPC.\n", pending.commandId.c_str());
    }
  }

  if (!acked) {
    acked = cloudClient_.ackCommand(pending.commandId, pending.status, pending.failureReason);
  }

  if (!acked) {
    Serial.printf("Failed to ack command %s\n", pending.commandId.c_str());
    commandAck_.failed(millis(), esp_random());
    enqueuePendingAck_(pending.commandId, pending.status, pending.failureReason);
    return false;
  }

  commandAck_.restart();
  Serial.printf("Acked command %s as %s\n",
                pending.commandId.c_str(),
                pending.status == CloudClient::CommandAckStatus::Applied ? "applied" :
                pending.status == CloudClient::CommandAckStatus::Failed ? "failed" : "cancelled");
  return true;
}

bool FirmwareApp::hasPendingAcks_() {
  if (queueMutex_ && xSemaphoreTake(queueMutex_, pdMS_TO_TICKS(25)) != pdTRUE) {
    return true;
  }

  const bool hasPending = pendingCommandAckCount_ > 0;
  if (queueMutex_) {
    xSemaphoreGive(queueMutex_);
  }
  return hasPending;
}

void FirmwareApp::enterWifiRecoveryMode_() {
  Serial.println("Entering Wi-Fi recovery mode.");
  returnToTracking_ = false;
  homeAccess_.unlock();  // someone is at the board
  hotspotSession_.closed();  // a new session; the owner's flag is set when it opens
  apServer_.resetForRecovery();  // a hotspot stopped here ends its pairing (stop listener)
  WiFi.disconnect(false, false);
  delay(50);
  enterState_(FirmwareState::SetupRecovery);  // the grant, if any: takeSetupEntry_()
}

PairingWiring::Entry FirmwareApp::takeSetupEntry_() {
  // Design 3.2: the 5-second hold that enters setup from tracking, or the
  // owner's cloud recovery command. A reconnect escalation, an accepted USB
  // attempt or a reopened hotspot grants nothing.
  const SetupGrant grant = pendingSetupGrant_;
  pendingSetupGrant_ = SetupGrant::None;
  switch (grant) {
    case SetupGrant::Hold:
      return PairingWiring::Entry::HoldFromTracking;
    case SetupGrant::OwnerCommand:
      return PairingWiring::Entry::OwnerCommand;
    case SetupGrant::None:
    default:
      return PairingWiring::Entry::Other;
  }
}

void FirmwareApp::onHotspotStopped_(void* context) {
  // ApServer::stop() (claim joined, bench QA, back to tracking, reset): any
  // pairing ends and the budget is spent. Reopening it never grants.
  static_cast<FirmwareApp*>(context)->pairingWiring_.hotspotStopped();
  static_cast<FirmwareApp*>(context)->localUpdate_.drop();
  static_cast<FirmwareApp*>(context)->leaveSetupAfterAnswer_ = false;
}

void FirmwareApp::renderSetupVisual_(uint8_t brightness, bool recoveryFailureFlashActive) {
  uint8_t digits[PairingCore::kCodeDigits] = {0, 0, 0, 0, 0};
  if (localUpdate_.state() != LocalUpdate::Upload::State::Idle) {
    const bool waiting = localUpdate_.state() == LocalUpdate::Upload::State::Waiting &&
                         PairingHttp::codeDigits(localUpdate_.code(), digits);
    boardRenderer_.renderPairingState(waiting ? PairingCore::Display::Code : PairingCore::Display::Waiting, digits,
                                      brightness, millis());
    return;
  }
  const PairingWiring::Visual visual =
      pairingWiring_.visual(recoveryFailureFlashActive, recoveryVisualStage_ == RecoveryVisualStage::PortalReady,
                            apServer_.isRunning(), digits);
  const bool resting = visual == PairingWiring::Visual::Ready || visual == PairingWiring::Visual::Recovery;
  if (resting && renderStartShow_(brightness)) {
    pairingWiring_.drawn(visual, static_cast<uint32_t>(millis()), digits);
    return;
  }
  switch (visual) {
    case PairingWiring::Visual::Code:
      boardRenderer_.renderPairingState(PairingCore::Display::Code, digits, brightness, millis());
      break;
    case PairingWiring::Visual::Ready:
      boardRenderer_.renderPairingState(PairingCore::Display::Ready, digits, brightness, millis());
      break;
    case PairingWiring::Visual::Waiting:
      boardRenderer_.renderPairingState(PairingCore::Display::Waiting, digits, brightness, millis());
      break;
    case PairingWiring::Visual::Interrupted:
      boardRenderer_.renderPairingState(PairingCore::Display::Interrupted, digits, brightness, millis());
      break;
    case PairingWiring::Visual::Confirmed:
      boardRenderer_.renderPairingState(PairingCore::Display::Confirmed, digits, brightness, millis());
      break;
    case PairingWiring::Visual::Recovery:
    default:
      boardRenderer_.renderRecoveryState(recoveryVisualStage_, brightness);
      break;
  }
  // S2: the press guard counts from the first frame that showed this code.
  // While the board still changes the code can't be read: its two seconds start later.
  pairingWiring_.drawn(boardRenderer_.gliding() ? PairingWiring::Visual::Waiting : visual, static_cast<uint32_t>(millis()), digits);
  PairingCore::wipe(digits, sizeof(digits));
}

namespace {
class BoardSelfTestProbe : public PairingSelfTest::Probe {
public:
  uint32_t micros() override { return static_cast<uint32_t>(::micros()); }
  uint32_t stackFreeMinBytes() override {
    // ESP-IDF counts FreeRTOS stacks in bytes.
    return static_cast<uint32_t>(uxTaskGetStackHighWaterMark(nullptr));
  }
};
} // namespace

void FirmwareApp::runPairingSelfTest_(JsonObject result) {
  BoardSelfTestProbe probe;
  const uint32_t stackFreeBefore = probe.stackFreeMinBytes();
  // Its own crypto object, so the live core's group is untouched.
  PairingMbedtls::Crypto crypto;
  const PairingSelfTest::Result test = PairingSelfTest::run(crypto, probe);
  result["passed"] = test.allPassed();
  result["commitment"] = test.commitment;
  result["keygen"] = test.keygen;
  result["ecdh"] = test.ecdh;
  result["session_key"] = test.sessionKey;
  result["status_key"] = test.statusKey;
  result["code"] = test.code;
  result["status_macs"] = test.statusMacs;
  result["gcm_open"] = test.gcmOpen;
  result["gcm_tamper_refused"] = test.gcmTamperRefused;
  result["invalid_points_refused"] = test.invalidPointsRefused;
  result["invalid_points_total"] = test.invalidPointsTotal;
  result["core_run"] = test.coreRun;
  result["keygen_us"] = test.keygenUs;
  result["ecdh_us"] = test.ecdhUs;
  result["gcm_open_us"] = test.gcmOpenUs;
  result["loop_stack_bytes"] = static_cast<uint32_t>(getArduinoLoopTaskStackSize());
  result["stack_free_min_before_bytes"] = stackFreeBefore;
  result["stack_free_min_after_bytes"] = test.stackFreeMinBytes;
  result["free_heap_bytes"] = static_cast<uint32_t>(ESP.getFreeHeap());
  result["radio_on"] = WiFi.getMode() != WIFI_MODE_NULL;
}

bool FirmwareApp::copyRuntimeSnapshotPayload_(String& boardDaysJson,
                                              String& weekTargetsJson,
                                              String& settingsJson,
                                              String& dayLogJson,
                                              HabitTracker::WeekDate& currentWeekStart,
                                              uint8_t& todayRow,
                                              uint32_t& revision,
                                              String& generatedAt) {
  if (!hasAuthoritativeTime_()) {
    return false;
  }

  tm logicalNow{};
  if (!timeService_.nowLogical(logicalNow)) {
    return false;
  }

  HabitTracker::WeeklyGrid board{};
  DeviceSettingsState settings{};
  uint8_t weekTargets[Config::kWeeks]{};
  bool haveWeekStart = false;
  BoardRecipe::Id recipe = BoardRecipe::Id::Simple;
  int32_t anchor = DayLog::kNoDate;
  bool recipeFallback = false;

  if (stateMutex_ && xSemaphoreTake(stateMutex_, pdMS_TO_TICKS(25)) != pdTRUE) {
    return false;
  }

  board = habitTracker_.grid();
  settings = deviceSettings_.current();
  revision = habitTracker_.runtimeRevision();
  todayRow = habitTracker_.todayRow(logicalNow);
  haveWeekStart = habitTracker_.currentWeekStart(currentWeekStart);
  for (uint8_t week = 0; week < Config::kWeeks; ++week) {
    weekTargets[week] = habitTracker_.weekTarget(week);
  }
  recipe = habitTracker_.core().recipe;
  anchor = habitTracker_.core().anchor;
  recipeFallback = habitTracker_.recipeFallback();
  dayLogJson = habitTracker_.buildDayLogJson();
  const bool daysNotStored = habitTracker_.notStored();
  const ArtReport art = artReport_();

  if (stateMutex_) {
    xSemaphoreGive(stateMutex_);
  }

  // An unconfirmed clock jump, or a failed write: send nothing until it is
  // confirmed or put right, or stored (the snapshot stays dirty).
  if (!haveWeekStart || daysNotStored) {
    return false;
  }

  boardDaysJson = buildBoardDaysJson(board);
  weekTargetsJson = buildWeekTargetsJson(weekTargets);
  settingsJson = buildSettingsJson(settings, recipe, anchor, recipeFallback, localStartDay_,
                                   [&art](JsonObject settings) { describeArt_(art, settings); });
  generatedAt = timeService_.currentUtcIsoTimestamp();
  return true;
}

bool FirmwareApp::applyCloudCommand_(const CloudClient::DeviceCommand& command, String& failureReason) {
  if (command.kind == "set_day_state") {
    if (!hasAuthoritativeTime_()) {
      failureReason = "Authoritative time is unavailable.";
      return false;
    }

    tm nowLogical{};
    if (!timeService_.nowLogical(nowLogical)) {
      failureReason = "Logical time is unavailable.";
      return false;
    }

    if (!command.hasSetDayStatePayload || command.localDate.isEmpty() || !command.hasBaseRevision) {
      failureReason = "set_day_state payload missing local_date, is_done, or base_revision.";
      return false;
    }

    const String currentLogicalDate = timeService_.currentLogicalDate();
    if (currentLogicalDate.isEmpty()) {
      failureReason = "Logical time is unavailable.";
      return false;
    }

    if (command.localDate != currentLogicalDate) {
      failureReason = "set_day_state only supports the current logical day.";
      return false;
    }

    if (stateMutex_ && xSemaphoreTake(stateMutex_, pdMS_TO_TICKS(25)) != pdTRUE) {
      failureReason = "Device state busy.";
      return false;
    }

    const bool wasDone = habitTracker_.isDoneOn(nowLogical);
    const int8_t weekSuccessBefore = habitTracker_.currentWeekSuccess();
    const bool applied =
        habitTracker_.applyCloudState(command.localDate, command.isDone, nowLogical, command.baseRevision, failureReason);
    // A check-in in the app plays on the board like a press.
    const bool plays = applied && command.isDone && !wasDone && state_ == FirmwareState::Tracking &&
                       !recoveryVisualActive_ && !onboardingVisualActive_ && startAfterCheckin_(weekSuccessBefore);
    if (applied && command.isDone != wasDone && !plays) {
      // As after a press: today's light shows at once, or the owner's next press would undo what they can't see.
      boardRenderer_.hurry();
      shownRevision_ = habitTracker_.runtimeRevision();
    }
    if (stateMutex_) {
      xSemaphoreGive(stateMutex_);
    }

    if (!applied) {
      return false;
    }

    markRuntimeSnapshotDirty_();
    Serial.printf("Applied cloud day state %s -> %s\n",
                  command.localDate.c_str(),
                  command.isDone ? "done" : "not_done");
    if (plays) {
      enterState_(FirmwareState::Reward);
    }
    return true;
  }

  if (command.kind == "apply_history_draft") {
    if (!hasAuthoritativeTime_()) {
      failureReason = "Authoritative time is unavailable.";
      return false;
    }

    if (!command.hasHistoryDraftPayload || command.payloadJson.isEmpty() || !command.hasBaseRevision) {
      failureReason = "History draft payload missing updates or base_revision.";
      return false;
    }

    tm nowLogical{};
    if (!timeService_.nowLogical(nowLogical)) {
      failureReason = "Logical time is unavailable.";
      return false;
    }

    const size_t payloadCapacity = command.payloadJson.length() * 2U + 2048U;
    DynamicJsonDocument doc(payloadCapacity > 4096U ? payloadCapacity : 4096U);
    DeserializationError error = deserializeJson(doc, command.payloadJson);
    if (error) {
      failureReason = "Failed to parse history draft payload.";
      return false;
    }

    JsonArrayConst updatesJson = doc["updates"].as<JsonArrayConst>();
    const bool hasWeekTargets = doc["week_targets"].is<JsonArrayConst>();
    const bool hasUpdates = !updatesJson.isNull() && updatesJson.size() > 0;
    if (!hasUpdates && !hasWeekTargets) {
      failureReason = "History draft payload missing updates or week_targets.";
      return false;
    }

    HabitTracker::HistoryDraftUpdate* updates =
        hasUpdates ? new HabitTracker::HistoryDraftUpdate[updatesJson.size()] : nullptr;
    for (size_t index = 0; index < updatesJson.size(); ++index) {
      JsonObjectConst update = updatesJson[index];
      updates[index].localDate = update["local_date"] | "";
      updates[index].isDone = update["is_done"].as<bool>();
    }

    String weekTargetsJson;
    HabitTracker::WeekDate payloadWeekStart{};
    HabitTracker::WeekDate* payloadWeekStartPtr = nullptr;
    if (hasWeekTargets) {
      const String payloadCurrentWeekStart = doc["current_week_start"] | "";
      if (!parseWeekDateString(payloadCurrentWeekStart, payloadWeekStart)) {
        delete[] updates;
        failureReason = "History draft payload is missing a valid current_week_start.";
        return false;
      }

      serializeJson(doc["week_targets"], weekTargetsJson);
      payloadWeekStartPtr = &payloadWeekStart;
    }

    if (stateMutex_ && xSemaphoreTake(stateMutex_, pdMS_TO_TICKS(25)) != pdTRUE) {
      delete[] updates;
      failureReason = "Device state busy.";
      return false;
    }

    const bool applied = habitTracker_.applyHistoryDraft(
        updates, updatesJson.size(), weekTargetsJson, payloadWeekStartPtr, nowLogical, command.baseRevision, failureReason);
    if (stateMutex_) {
      xSemaphoreGive(stateMutex_);
    }
    delete[] updates;
    if (!applied) {
      return false;
    }

    markRuntimeSnapshotDirty_();
    Serial.println("Applied cloud history draft.");
    return true;
  }

  if (command.kind == "apply_device_settings") {
    if (!command.hasSyncSettingsPayload) {
      failureReason = "apply_device_settings payload is empty.";
      return false;
    }

    if (stateMutex_ && xSemaphoreTake(stateMutex_, pdMS_TO_TICKS(25)) != pdTRUE) {
      failureReason = "Device state busy.";
      return false;
    }

    const bool settingsApplied = deviceSettings_.applySync(command.settingsSync, failureReason);
    if (!settingsApplied) {
      if (stateMutex_) {
        xSemaphoreGive(stateMutex_);
      }
      if (failureReason.isEmpty()) {
        failureReason = "Failed to persist device settings.";
      }
      return false;
    }

    if (command.settingsSync.hasWeeklyTarget) {
      HabitTracker::WeekDate effectiveWeekStart{};
      if (command.settingsSync.hasWeeklyTargetEffectiveWeekStart &&
          parseWeekDateString(command.settingsSync.weeklyTargetEffectiveWeekStart, effectiveWeekStart)) {
        // Use the explicit effective week supplied by the app/backend.
      } else if (!habitTracker_.currentWeekStart(effectiveWeekStart)) {
        if (stateMutex_) {
          xSemaphoreGive(stateMutex_);
        }
        failureReason = "Current week is unavailable.";
        return false;
      }

      tm nowLogical{};
      if (!timeService_.nowLogical(nowLogical)) {
        if (stateMutex_) {
          xSemaphoreGive(stateMutex_);
        }
        failureReason = "Logical time is unavailable.";
        return false;
      }

      if (!habitTracker_.applyWeeklyTargetChange(deviceSettings_.current().weeklyTarget, effectiveWeekStart, nowLogical, failureReason)) {
        if (stateMutex_) {
          xSemaphoreGive(stateMutex_);
        }
        if (failureReason.isEmpty()) {
          failureReason = "Failed to apply the updated weekly target.";
        }
        return false;
      }
    }

    habitTracker_.bumpRevisionForSettings();
    timeService_.applySettings(deviceSettings_.current());
    if (stateMutex_) {
      xSemaphoreGive(stateMutex_);
    }
    markRuntimeSnapshotDirty_();
    Serial.println("Applied cloud device settings.");
    return true;
  }

  if (command.kind == "apply_board_recipe") {
    tm nowLogical{};
    if (!hasAuthoritativeTime_() || !timeService_.nowLogical(nowLogical)) {
      failureReason = "Authoritative time is unavailable.";
      return false;
    }

    DynamicJsonDocument doc(1024);
    if (command.payloadJson.isEmpty() || deserializeJson(doc, command.payloadJson)) {
      failureReason = "Failed to parse apply_board_recipe payload.";
      return false;
    }

    String recipeJson;
    if (doc["recipe"].is<JsonObjectConst>()) {
      serializeJson(doc["recipe"], recipeJson);
    }
    const int weeklyTarget = doc["weekly_target"] | 0;

    if (stateMutex_ && xSemaphoreTake(stateMutex_, pdMS_TO_TICKS(25)) != pdTRUE) {
      failureReason = "Device state busy.";
      return false;
    }

    bool applied = habitTracker_.applyBoardRecipe(recipeJson, doc["anchor_date"] | "", weeklyTarget,
                                                  doc["effective_week_start"] | "", nowLogical, failureReason);
    if (applied) {
      markRuntimeSnapshotDirty_();
      // The goal number is remembered in both modes; the next start takes it
      // from the settings.
      DeviceSettingsSyncPayload remembered{};
      remembered.hasWeeklyTarget = true;
      remembered.weeklyTarget = static_cast<uint8_t>(weeklyTarget);
      applied = deviceSettings_.applySync(remembered, failureReason);
    }
    if (stateMutex_) {
      xSemaphoreGive(stateMutex_);
    }
    if (!applied) {
      return false;
    }

    Serial.printf("Applied board recipe %s.\n", BoardRecipe::idName(habitTracker_.core().recipe));
    return true;
  }

  if (command.kind == "apply_board_art") {
    return applyArtCommand_(command.payloadJson, failureReason);
  }

  if (command.kind == "begin_firmware_update") {
    if (state_ == FirmwareState::Reward) {
      enterState_(FirmwareState::Tracking);  // an update does not wait for the art
    }
    if (!otaClient_.handleBeginUpdateCommand(command, failureReason)) {
      return false;
    }

    Serial.println("Firmware OTA update check requested from cloud.");
    return true;
  }

  if (command.kind == "request_runtime_snapshot") {
    if (onboardingVisualActive_) {
      dismissOnboardingVisual_(true);
    }
    if (!hasAuthoritativeTime_()) {
      failureReason = "Authoritative time is unavailable.";
      return false;
    }

    markRuntimeSnapshotDirty_();
    Serial.println("Runtime snapshot requested.");
    return true;
  }

  if (command.kind == "enter_wifi_recovery") {
    if (Uptime::stillWaits(millis(), ignoreRecoveryCommandsUntilMs_, kRecoveryCommandCooldownMs)) {
      Serial.println("Ignoring stale Wi-Fi recovery command during recovery cooldown.");
      return true;
    }
    recoveryRequestedAtRuntime_ = true;
    // The owner's authenticated cloud command (only the owner's account can
    // queue it for this board): grants the pair budget when setup opens.
    pendingSetupGrant_ = SetupGrant::OwnerCommand;
    Serial.println("Wi-Fi recovery requested from app.");
    return true;
  }

  if (command.kind == "factory_reset") {
    if (WiFi.status() == WL_CONNECTED) {
      markRuntimeSnapshotDirty_();
      flushRuntimeSnapshot_();
    }

    pendingFactoryReset_ = true;
    Serial.println("Factory reset requested from app.");
    return true;
  }

  if (command.kind == "reset_history") {
    if (!hasAuthoritativeTime_()) {
      failureReason = "Authoritative time is unavailable.";
      return false;
    }

    if (!command.hasBaseRevision) {
      failureReason = "reset_history payload missing base_revision.";
      return false;
    }

    DynamicJsonDocument doc(1024);
    DeserializationError error = deserializeJson(doc, command.payloadJson);
    if (error) {
      failureReason = "Failed to parse reset history payload.";
      return false;
    }

    DeviceSettingsSyncPayload resetSettings{};
    resetSettings.read(doc.as<JsonObjectConst>());

    tm nowLogical{};
    if (!timeService_.nowLogical(nowLogical)) {
      failureReason = "Logical time is unavailable.";
      return false;
    }

    if (stateMutex_ && xSemaphoreTake(stateMutex_, pdMS_TO_TICKS(25)) != pdTRUE) {
      failureReason = "Device state busy.";
      return false;
    }

    const bool settingsApplied = deviceSettings_.applySync(resetSettings, failureReason);
    if (!settingsApplied) {
      if (stateMutex_) {
        xSemaphoreGive(stateMutex_);
      }
      if (failureReason.isEmpty()) {
        failureReason = "Failed to apply reset history settings.";
      }
      return false;
    }

    timeService_.applySettings(deviceSettings_.current());
    const uint8_t nextMinimum = deviceSettings_.current().weeklyTarget;
    const bool resetApplied = habitTracker_.resetHistory(nowLogical, nextMinimum, command.baseRevision, failureReason);
    if (resetApplied) forgetOlderDays_();
    if (resetApplied && nudge_.phase != Nudge::Off) setNudge_(Nudge::State{}, false);  // it was for the old habit
    if (stateMutex_) {
      xSemaphoreGive(stateMutex_);
    }

    if (!resetApplied) {
      return false;
    }

    markRuntimeSnapshotDirty_();
    Serial.println("Reset board history from cloud.");
    return true;
  }

  if (command.kind == "restore_board_backup") {
    if (command.payloadJson.isEmpty()) {
      failureReason = "Restore payload is empty.";
      return false;
    }

    DynamicJsonDocument doc(12288);
    DeserializationError error = deserializeJson(doc, command.payloadJson);
    if (error) {
      failureReason = "Failed to parse restore payload.";
      return false;
    }

    const String currentWeekStartValue = doc["current_week_start"] | "";
    HabitTracker::WeekDate restoredWeekStart{};
    if (!parseWeekDateString(currentWeekStartValue, restoredWeekStart)) {
      failureReason = "Restore payload is missing a valid current_week_start.";
      return false;
    }

    JsonVariantConst boardDaysJsonVariant = doc["board_days"];
    JsonObjectConst settingsObject = doc["settings"].as<JsonObjectConst>();
    if (!boardDaysJsonVariant.is<JsonArrayConst>() || settingsObject.isNull()) {
      failureReason = "Restore payload is missing board_days or settings.";
      return false;
    }

    String restoredBoardDaysJson;
    serializeJson(boardDaysJsonVariant, restoredBoardDaysJson);
    if (!doc["week_targets"].is<JsonArrayConst>()) {
      failureReason = "Restore payload is missing week_targets.";
      return false;
    }
    String restoredWeekTargetsJson;
    serializeJson(doc["week_targets"], restoredWeekTargetsJson);
    const String restoredHabitStartedOnLocal = doc["habit_started_on_local"] | "";
    // Optional (board recipes): the dated days, which reach further back
    // than board_days. An unreadable day_log is refused.
    DayLog::Log restoredDayLog{};
    const bool hasRestoredDayLog = !doc["day_log"].isNull();
    if (hasRestoredDayLog && !parseDayLogObject(doc["day_log"], restoredDayLog)) {
      failureReason = "Restore payload has an invalid day_log.";
      return false;
    }

    DeviceSettingsSyncPayload restoreSettings{};
    restoreSettings.read(settingsObject);
    const uint32_t nextRevision = static_cast<uint32_t>((doc["source_snapshot_revision"] | 0) + 1);

    if (stateMutex_ && xSemaphoreTake(stateMutex_, pdMS_TO_TICKS(25)) != pdTRUE) {
      failureReason = "Device state busy.";
      return false;
    }

    const uint32_t currentRevision = habitTracker_.runtimeRevision();
    if (currentRevision == nextRevision) {
      if (stateMutex_) {
        xSemaphoreGive(stateMutex_);
      }
      dismissOnboardingVisual_(false);
      clearRecoveryVisual_();
      markRuntimeSnapshotDirty_();
      Serial.println("Restore payload already applied.");
      return true;
    }

    if (currentRevision > nextRevision) {
      if (stateMutex_) {
        xSemaphoreGive(stateMutex_);
      }
      failureReason = "Restore payload is older than the current board state.";
      return false;
    }

    const bool settingsApplied = deviceSettings_.applySync(restoreSettings, failureReason);
    if (!settingsApplied) {
      if (stateMutex_) {
        xSemaphoreGive(stateMutex_);
      }
      if (failureReason.isEmpty()) {
        failureReason = "Failed to apply restored device settings.";
      }
      return false;
    }

    timeService_.applySettings(deviceSettings_.current());
    const bool restored = habitTracker_.restoreFromSnapshot(
        restoredBoardDaysJson,
        restoredWeekTargetsJson,
        restoredHabitStartedOnLocal,
        restoredWeekStart,
        deviceSettings_.current().weeklyTarget,
        nextRevision,
        hasRestoredDayLog ? &restoredDayLog : nullptr,
        failureReason);
    if (restored) forgetOlderDays_();
    if (restored && nudge_.phase != Nudge::Off) setNudge_(Nudge::State{}, false);
    if (stateMutex_) {
      xSemaphoreGive(stateMutex_);
    }
    if (!restored) {
      return false;
    }

    dismissOnboardingVisual_(false);
    clearRecoveryVisual_();
    markRuntimeSnapshotDirty_();
    Serial.println("Restored board backup from cloud.");
    return true;
  }

  if (command.kind == "play_friend_celebration") {
    if (otaClient_.isPendingBootVerification()) {
      Serial.println("Ignoring friend celebration during pending OTA boot verification.");
      failureReason = "Friend celebration unavailable during pending OTA boot verification.";
      return false;
    }

    uint32_t artSince = 0;
    const bool overArt = state_ == FirmwareState::Reward && !artPlayer_.trial() &&
                         artPlayer_.phase(millis(), artSince) == AfterCheckin::Phase::Art;
    if ((state_ != FirmwareState::Tracking && !overArt) || recoveryVisualActive_ || pendingFactoryReset_ || recoveryRequestedAtRuntime_ ||
        friendCelebrationPlayback_.active) {
      Serial.println("Ignoring friend celebration while tracking is unavailable.");
      failureReason = "Friend celebration unavailable while tracking is unavailable.";
      return false;
    }

    if (!hasAuthoritativeTime_()) {
      Serial.println("Ignoring friend celebration because time is unavailable.");
      failureReason = "Friend celebration unavailable because device time is unavailable.";
      return false;
    }

    if (command.payloadJson.isEmpty()) {
      failureReason = "Friend celebration payload is empty.";
      return false;
    }

    DynamicJsonDocument doc(12288);
    DeserializationError error = deserializeJson(doc, command.payloadJson);
    if (error) {
      failureReason = "Failed to parse friend celebration payload.";
      return false;
    }

    const String expiresAt = doc["expires_at"] | "";
    if (expiresAt.isEmpty()) {
      failureReason = "Friend celebration payload is missing expires_at.";
      return false;
    }

    const String currentUtc = timeService_.currentUtcIsoTimestamp();
    if (!currentUtc.isEmpty() && currentUtc >= expiresAt) {
      Serial.println("Ignoring expired friend celebration.");
      failureReason = "Friend celebration expired before playback.";
      return false;
    }

    const int weeklyTarget = doc["weekly_target"] | 0;
    const String currentWeekStart = doc["current_week_start"] | "";
    const String habitStartedOnLocal = doc["habit_started_on_local"] | "";
    String weekTargetsJson;
    const char* palettePreset = doc["palette_preset"] | "classic";
    const FriendCelebrationSpeed transitionSpeed =
        parseFriendCelebrationSpeed(doc["transition_speed"] | "balanced");
    const BoardTransitionStyle transitionStyle =
        parseFriendCelebrationTransitionStyle(doc["transition_style"] | "column_wipe");
    const unsigned long dwellDurationMs = parseFriendCelebrationDwellMs(doc);
    if (doc["week_targets"].is<JsonArrayConst>()) {
      serializeJson(doc["week_targets"], weekTargetsJson);
    }

    // Board recipes: a payload with recipe and day_log is drawn with the
    // layout that recipe names; anything else takes the weekly-grid path.
    BoardRecipe::Recipe friendRecipe = BoardRecipe::kWeeklyGoal;
    DayLog::Log friendLog{};
    bool useLayout = false;
    if (doc["recipe"].is<JsonObjectConst>() && !doc["day_log"].isNull()) {
      String friendRecipeJson;
      serializeJson(doc["recipe"], friendRecipeJson);
      useLayout = BoardRecipe::parse(friendRecipeJson.c_str(), friendRecipeJson.length(), friendRecipe) &&
                  parseDayLogObject(doc["day_log"], friendLog);
    }
    int32_t friendAnchor = DayLog::kNoDate;
    uint8_t friendTargets[Config::kWeeks]{};
    if (useLayout) {
      if (!DayLog::parseDate(doc["anchor_date"] | "", friendAnchor) &&
          !DayLog::parseDate(habitStartedOnLocal.c_str(), friendAnchor) &&
          friendRecipe.id == BoardRecipe::Id::Simple) {
        // No era start: show the friend's last 168 days.
        friendAnchor = friendLog.end - (DayLog::kWindowDays - 1);
      }
      if (weekTargetsJson.isEmpty() || !HabitTracker::parseWeekTargetsJson(weekTargetsJson, friendTargets)) {
        memset(friendTargets, weeklyTarget >= 1 && weeklyTarget <= Config::kDaysPerWeek ? weeklyTarget : 0, sizeof(friendTargets));
      }
    }

    JsonVariantConst boardDaysVariant = doc["board_days"];
    if (!useLayout &&
        (!boardDaysVariant.is<JsonArrayConst>() || weeklyTarget < 1 || weeklyTarget > Config::kDaysPerWeek)) {
      failureReason = "Friend celebration payload is missing board_days or weekly_target.";
      return false;
    }

    String boardDaysJson;
    if (!useLayout) {
      serializeJson(boardDaysVariant, boardDaysJson);
    }

    String paletteCustomJson;
    if (doc["palette_custom"].is<JsonObjectConst>()) {
      serializeJson(doc["palette_custom"], paletteCustomJson);
    } else {
      paletteCustomJson = "{}";
    }

    if (stateMutex_ && xSemaphoreTake(stateMutex_, pdMS_TO_TICKS(25)) != pdTRUE) {
      failureReason = "Device state busy.";
      return false;
    }

    if (overArt) {
      drawArt_(artSince, friendCelebrationPlayback_.ownerFrame);
    } else {
      boardRenderer_.buildTrackingFrame(habitTracker_, deviceSettings_.current(), friendCelebrationPlayback_.ownerFrame);
    }
    if (stateMutex_) {
      xSemaphoreGive(stateMutex_);
    }

    if (useLayout) {
      boardRenderer_.buildLayoutFrame(friendRecipe.id,
                                      friendLog,
                                      friendAnchor,
                                      friendTargets,
                                      palettePreset,
                                      paletteCustomJson,
                                      friendCelebrationPlayback_.friendFrame);
    } else if (!boardRenderer_.buildSnapshotFrame(
            boardDaysJson,
            static_cast<uint8_t>(weeklyTarget),
            weekTargetsJson,
            currentWeekStart,
            habitStartedOnLocal,
            palettePreset,
            paletteCustomJson,
            friendCelebrationPlayback_.friendFrame)) {
      failureReason = "Friend celebration snapshot is invalid.";
      return false;
    }

    friendCelebrationPlayback_.transitionStyle = transitionStyle;
    BoardTransition::prepare(
        friendCelebrationPlayback_.transitionStyle,
        friendCelebrationPlayback_.ownerFrame,
        friendCelebrationPlayback_.friendFrame,
        friendCelebrationPlayback_.transitionPlan);
    friendCelebrationPlayback_.dwellDurationMs = dwellDurationMs;
    friendCelebrationPlayback_.dissolveDurationMs =
        friendCelebrationTransitionDuration(transitionSpeed, friendCelebrationPlayback_.transitionPlan);
    friendCelebrationPlayback_.startedAtMs = millis();
    enterState_(FirmwareState::FriendCelebration);
    Serial.printf(
        "Playing friend celebration from %s with %s (%s, %u changed pixels, %lu ms transition, %lu ms dwell)\n",
        (doc["source_device_id"] | "friend"),
        BoardTransition::label(friendCelebrationPlayback_.transitionStyle),
        friendCelebrationSpeedLabel(transitionSpeed),
        friendCelebrationPlayback_.transitionPlan.changedPixelCount,
        friendCelebrationPlayback_.dissolveDurationMs,
        friendCelebrationPlayback_.dwellDurationMs);
    return true;
  }

  failureReason = "Unsupported command kind.";
  return false;
}

bool FirmwareApp::flushRuntimeSnapshot_() {
  if (!runtimeSnapshotDirty_ || WiFi.status() != WL_CONNECTED || !cloudClient_.isConfigured()) {
    return false;
  }

  HabitTracker::WeekDate weekStart{};
  uint8_t todayRow = 0;
  uint32_t revision = 0;
  String boardDaysJson;
  String weekTargetsJson;
  String settingsJson;
  String dayLogJson;
  String generatedAt;
  if (!copyRuntimeSnapshotPayload_(
          boardDaysJson, weekTargetsJson, settingsJson, dayLogJson, weekStart, todayRow, revision, generatedAt)) {
    snapshotUpload_.waitFor(millis(), CloudTiming::kRuntimeSnapshotRetryMs, 0, 0);  // nothing was sent
    return false;
  }

  // The day the board began without an account must arrive with the first
  // snapshot the server accepts, and only HTTPS says that it did.
  const bool sendsLocalStart = localStartDay_ != DayLog::kNoDate;
  const bool uploaded =
      (!sendsLocalStart && realtimeClient_.isConnected() &&
       realtimeClient_.publishRuntimeSnapshot(
           cloudClient_.deviceAuthToken(),
           revision,
           weekStart,
           todayRow,
           boardDaysJson,
           weekTargetsJson,
           settingsJson,
           generatedAt,
           String(",\"day_log\":") + dayLogJson)) ||
      cloudClient_.uploadRuntimeSnapshot(
          revision, weekStart, todayRow, boardDaysJson, weekTargetsJson, settingsJson, dayLogJson, generatedAt);
  if (uploaded) {
    snapshotUpload_.waitFor(millis(), CloudTiming::kRuntimeSnapshotRetryMs, 0, 0);
    if (sendsLocalStart) {
      provisioningStore_.forgetLocalStartDay();
      localStartDay_ = DayLog::kNoDate;
    }
    // Without a look at the board's state it counts as newer: sent once more, never forgotten.
    uint32_t currentRevision = revision + 1;
    if (stateMutex_ && xSemaphoreTake(stateMutex_, pdMS_TO_TICKS(25)) == pdTRUE) {
      currentRevision = habitTracker_.runtimeRevision();
      xSemaphoreGive(stateMutex_);
    }

    if (currentRevision == revision) {
      runtimeSnapshotDirty_ = false;
      Serial.printf("Uploaded runtime snapshot revision %lu\n", static_cast<unsigned long>(revision));
    } else {
      runtimeSnapshotDirty_ = true;
      Serial.printf("Uploaded stale runtime snapshot revision %lu; latest revision is %lu, keeping snapshot dirty.\n",
                    static_cast<unsigned long>(revision),
                    static_cast<unsigned long>(currentRevision));
    }
  } else {
    snapshotUpload_.failed(millis(), esp_random());
    Serial.println("Runtime snapshot upload failed.");
  }

  return uploaded;
}

void FirmwareApp::sendDueSnapshot_() {
  if (snapshotUploadNow_) {
    // A press or another change: earlier failures do not hold it back.
    snapshotUploadNow_ = false;
    snapshotUpload_.restart();
  }
  if (runtimeSnapshotDirty_ && snapshotUpload_.due(millis())) {
    flushRuntimeSnapshot_();
  }
}

bool FirmwareApp::pollCommands_() {
  CloudClient::DeviceCommand commands[4];
  size_t commandCount = 0;
  if (!cloudClient_.pullCommands(commands, 4, commandCount)) {
    return false;
  }

  for (size_t index = 0; index < commandCount; ++index) {
    if (!enqueueIncomingCommand_(commands[index])) {
      Serial.println("Incoming command queue full; stopping HTTP command fetch processing.");
      break;
    }
  }
  return true;
}

void FirmwareApp::processRealtimeCommands_() {
  CloudClient::DeviceCommand command;
  while (realtimeClient_.popCommand(command)) {
    if (!enqueueIncomingCommand_(command)) {
      Serial.println("Incoming command queue full; dropping realtime command.");
    }
  }
}

bool FirmwareApp::enqueueIncomingCommand_(const CloudClient::DeviceCommand& command) {
  if (queueMutex_ && xSemaphoreTake(queueMutex_, pdMS_TO_TICKS(25)) != pdTRUE) {
    return false;
  }

  // A command that waits for the time comes again with every poll.
  for (size_t index = 0; index < incomingCommandCount_; ++index) {
    if (!command.id.isEmpty() && incomingCommands_[index].command.id == command.id) {
      if (queueMutex_) {
        xSemaphoreGive(queueMutex_);
      }
      return true;
    }
  }

  if (incomingCommandCount_ >= kIncomingCommandQueueSize) {
    if (queueMutex_) {
      xSemaphoreGive(queueMutex_);
    }
    return false;
  }

  IncomingCommand& slot = incomingCommands_[incomingCommandCount_++];
  slot.command = command;
  slot.queuedAtMs = millis();
  cloudActivityAtMs_ = millis();
  slot.occupied = true;

  if (queueMutex_) {
    xSemaphoreGive(queueMutex_);
  }
  return true;
}

bool FirmwareApp::lookupHandledCommand_(const String& commandId, CloudClient::CommandAckStatus& outStatus) const {
  if (commandId.isEmpty()) {
    return false;
  }

  for (size_t index = 0; index < kRecentlyHandledCommandCapacity; ++index) {
    const RecentlyHandledCommand& entry = recentlyHandledCommands_[index];
    if (entry.commandId == commandId) {
      outStatus = entry.status;
      return true;
    }
  }

  return false;
}

void FirmwareApp::rememberHandledCommand_(const String& commandId, CloudClient::CommandAckStatus status) {
  if (commandId.isEmpty()) {
    return;
  }

  for (size_t index = kRecentlyHandledCommandCapacity - 1; index > 0; --index) {
    recentlyHandledCommands_[index] = recentlyHandledCommands_[index - 1];
  }

  recentlyHandledCommands_[0].commandId = commandId;
  recentlyHandledCommands_[0].status = status;
}

bool FirmwareApp::dequeueIncomingCommand_(CloudClient::DeviceCommand& outCommand) {
  if (queueMutex_ && xSemaphoreTake(queueMutex_, pdMS_TO_TICKS(25)) != pdTRUE) {
    return false;
  }

  if (incomingCommandCount_ == 0) {
    if (queueMutex_) {
      xSemaphoreGive(queueMutex_);
    }
    return false;
  }

  // Right after a start the server's changes can be here before the time is.
  // The first one waits then, and those behind it, so their order stays.
  if (CloudPoll::waitsForTime(incomingCommands_[0].command.kind.c_str(), hasAuthoritativeTime_(),
                              millis() - incomingCommands_[0].queuedAtMs)) {
    if (queueMutex_) {
      xSemaphoreGive(queueMutex_);
    }
    return false;
  }

  // One friend's flash can wait and lets the commands behind it pass. Any further one is taken, and
  // refused, at once: waiting ones would fill the queue and hold up the owner's own commands.
  size_t next = 0;
  if (incomingCommands_[0].command.kind == "play_friend_celebration" && flashMustWait_()) {
    next = 1;
  }
  if (next == incomingCommandCount_) {
    if (queueMutex_) {
      xSemaphoreGive(queueMutex_);
    }
    return false;
  }

  outCommand = incomingCommands_[next].command;
  for (size_t index = next + 1; index < incomingCommandCount_; ++index) {
    incomingCommands_[index - 1] = incomingCommands_[index];
  }
  incomingCommands_[incomingCommandCount_ - 1] = IncomingCommand{};
  incomingCommandCount_--;

  if (queueMutex_) {
    xSemaphoreGive(queueMutex_);
  }
  return true;
}

void FirmwareApp::drainIncomingCommands_() {
  for (uint8_t processed = 0; processed < 2; ++processed) {
    CloudClient::DeviceCommand command;
    if (!dequeueIncomingCommand_(command)) {
      return;
    }

    CloudClient::CommandAckStatus existingStatus = CloudClient::CommandAckStatus::Applied;
    if (lookupHandledCommand_(command.id, existingStatus)) {
      Serial.printf("Ignoring duplicate command %s (%s)\n", command.id.c_str(), command.kind.c_str());
      enqueuePendingAck_(command.id, existingStatus, "");
      continue;
    }

    String failureReason;
    const bool applied = applyCloudCommand_(command, failureReason);
    const CloudClient::CommandAckStatus ackStatus =
        applied ? CloudClient::CommandAckStatus::Applied : CloudClient::CommandAckStatus::Failed;
    if (!applied) {
      Serial.printf("Command %s (%s) failed: %s\n",
                    command.id.c_str(),
                    command.kind.c_str(),
                    failureReason.c_str());
    } else {
      rememberHandledCommand_(command.id, ackStatus);
    }
    enqueuePendingAck_(command.id, ackStatus, failureReason);
  }
}

void FirmwareApp::restartItself_(const char* why) {
  LedRebootGuard::limitRestart();
  Serial.printf("Restarting: %s.\n", why);
  LedRebootGuard::prepareForSoftwareReset();
  ESP.restart();
}

// Holding the button must open setup also when the internet is gone, so it does
// not wait for answers the server cannot get. A command from the app does: its
// answer needs the Wi-Fi that setup closes.
bool FirmwareApp::wantsWifiRecovery_() {
  return recoveryRequestedAtRuntime_ && (pendingSetupGrant_ == SetupGrant::Hold || !hasPendingAcks_());
}

// Runs on the timer task, so it also sees both of the others stand still, in
// every state. The chip's own watchdog sees only a core that is busy.
void FirmwareApp::watchTasks_(void* context) {
  FirmwareApp& app = *static_cast<FirmwareApp*>(context);
  const uint32_t loopRanAt = app.loopRanAtMs_;  // before millis(): both go on meanwhile
  const uint32_t syncRanAt = app.syncRanAtMs_;
  if (BoardHealth::loopIsStuck(millis(), loopRanAt)) {
    app.restartItself_("the main loop stands still");
  } else if (BoardHealth::networkIsStuck(millis(), syncRanAt, app.otaClient_.isDownloading())) {
    app.restartItself_("the network task stands still");
  }
}

void FirmwareApp::restartForServer_() {
  const uint32_t serverReachedAt = serverReachedAtMs_;  // before millis(): the network task runs on the other core
  tm local{};
  if (timeService_.nowLocal(local) &&
      BoardHealth::restartForServer(millis(), serverReachedAt, !standalone_, timeService_.isRtcPresent(), local.tm_hour,
                                    restartedForServer == kRestartedForServer) &&
      !otaClient_.isPendingBootVerification()) {
    restartedForServer = kRestartedForServer;
    restartItself_("no server for a day");
  }
}

void FirmwareApp::syncTask_() {
  cloudClient_.keepConnectionFor(xTaskGetCurrentTaskHandle());
  bool wasLive = false;
  for (;;) {
    syncRanAtMs_ = millis();
    const uint32_t loopRanAt = loopRanAtMs_;  // before millis(): the loop runs on the other core
    const bool loopRuns = millis() - loopRanAt < kLoopAliveMs;
    if (syncStopRequested_) {
      // Parked at a point where it holds no lock and no storage handle (full
      // wipe). The board restarts from the main task.
      syncStopped_ = true;
      for (;;) {
        vTaskDelay(pdMS_TO_TICKS(1000));
      }
    }

    if (standalone_) {
      // No account: no server call of any kind, update checks included.
      otaClient_.confirmWithoutAccount(state_, loopRuns);
      vTaskDelay(pdMS_TO_TICKS(250));
      continue;
    }

    // Over HTTPS the new state goes out before the answer "applied": the app's
    // next change names the revision it knows, and an old one is refused.
    if (state_ != FirmwareState::SetupRecovery && !realtimeClient_.isConnected() && hasPendingAcks_()) {
      sendDueSnapshot_();
    }

    // Every answer goes out before the next poll: an unanswered command comes
    // back with it, and each call takes a second or more.
    if (flushPendingCommandAcks_() && !realtimeClient_.isConnected() && hasPendingAcks_()) {
      continue;
    }

    otaClient_.service(state_,
                       bootReadyForTracking_(),
                       recoveryRequestedAtRuntime_,
                       pendingFactoryReset_,
                       WiFi.status() == WL_CONNECTED,
                       loopRuns);

    if (state_ == FirmwareState::SetupRecovery || !cloudClient_.isConfigured() || WiFi.status() != WL_CONNECTED) {
      cloudClient_.dropConnection();
      vTaskDelay(pdMS_TO_TICKS(50));
      continue;
    }

    realtimeClient_.loop();
    processRealtimeCommands_();

    const bool realtimeConnected = realtimeClient_.isConnected();
    if (wasLive && !realtimeConnected) {
      // What was sent just before the live connection broke may never have
      // arrived, and nothing says so: send the board's state once more.
      runtimeSnapshotDirty_ = true;
      snapshotUploadNow_ = true;
    }
    wasLive = realtimeConnected;
    tryEmitFriendCelebration_();

    sendDueSnapshot_();

    bool serverReached = false;
    const bool active = millis() - cloudActivityAtMs_ < CloudPoll::kActiveForMs;
    if (realtimeConnected || !active) {
      cloudClient_.dropConnection();
    }
    // An answer made meanwhile goes first, as above, unless answers are failing.
    const bool answerWaits = hasPendingAcks_() && commandAck_.due(millis());
    if (!realtimeConnected && !answerWaits && commandPoll_.due(millis(), active ? CloudPoll::kActivePollMs : UINT32_MAX)) {
      serverReached = pollCommands_();
      if (serverReached) {
        commandPoll_.waitFor(millis(), CloudPoll::idleWaitMs(cloudClient_.retryAfterSeconds()),
                               CloudPoll::kIdleJitterMs, esp_random());
      } else {
        commandPoll_.failed(millis(), esp_random());
      }
    }

    if (httpHeartbeat_.due(millis())) {
      if (cloudClient_.heartbeat()) {
        serverReached = true;
        httpHeartbeat_.waitFor(millis(), kHttpHeartbeatWithStorageIntervalMs, kHttpHeartbeatJitterMs, esp_random());
      } else {
        httpHeartbeat_.failed(millis(), esp_random());
      }
    }

    if (realtimeConnected && millis() - lastHeartbeatAtMs_ >= kHeartbeatIntervalMs) {
      lastHeartbeatAtMs_ = millis();
      serverReached |= realtimeClient_.publishPresence(cloudClient_.deviceAuthToken(),
                                                       String(Config::kFirmwareVersion),
                                                       String(Config::kHardwareProfile),
                                                       timeService_.currentUtcIsoTimestamp());
    }

    // Enrolment (design 3.9): only after the server was reached and never while
    // an update awaits boot confirmation, so a rollback happens before the
    // server holds a key.
    if (serverReached && !otaClient_.isPendingBootVerification()) {
      cloudClient_.enrollIdentityIfDue();
    }
    if (serverReached || realtimeConnected) {
      serverReachedAtMs_ = millis();
      restartedForServer = 0;
    }

    vTaskDelay(pdMS_TO_TICKS(15));
  }
}

void FirmwareApp::beginWifiReconnect_() {
  if (WiFi.status() == WL_CONNECTED) {
    return;
  }

  // Never while a setup attempt is pending: the service owns the radio then.
  if (provisioning_.hasPendingClaim()) {
    return;
  }
  WiFi.mode(WIFI_STA);
  provisioning_.joinSaved();
  Serial.printf("Attempting reconnect with the saved Wi-Fi (try %u).\n", static_cast<unsigned>(reconnectPolicy_.tries()));
}

// While a firmware file waits for its button press, presses belong to it. True
// when the board is about to restart with the new version.
bool FirmwareApp::tickLocalUpdate_() {
  localUpdate_.tick(millis());
  if (localUpdate_.state() != LocalUpdate::Upload::State::Waiting) {
    return false;
  }
  while (buttonInput_.consumeShortPress()) {
  }
  uint32_t downMs = 0;
  uint32_t upMs = 0;
  while (buttonInput_.consumeTimedRelease(downMs, upMs)) {
    if (PairingHttp::classifyRelease(downMs, upMs, Config::kRecoveryHoldMs) == PairingHttp::Release::Short &&
        localUpdate_.press(downMs)) {
      Serial.println("Firmware file: confirmed by the button; restarting.");
      Serial.flush();
      LedRebootGuard::darkenForRestart();
      ESP.restart();
      return true;
    }
  }
  return false;
}

void FirmwareApp::tickSetupRecovery_() {
  buttonInput_.loop();
  ambientLight_.loop();
  timeService_.update(WiFi.status() == WL_CONNECTED);

  if (stateMutex_ && xSemaphoreTake(stateMutex_, pdMS_TO_TICKS(25)) == pdTRUE) {
    clearPendingFriendCelebrationSenderStateLocked_();
    xSemaphoreGive(stateMutex_);
  }

  // A hold with the setup hotspot open grants nothing (design 3.2): it is
  // dropped here and never reaches the pairing core as a grant or a press.
  // On a board without an account it closes the hotspot again.
  bool heldInSetup = false;
  while (buttonInput_.consumeLongHold()) {
    heldInSetup = true;
  }
  if (tickLocalUpdate_()) {
    return;
  }
  const bool freePress = pairingWiring_.setupTick(Config::kRecoveryHoldMs, millis());

  // While an attempt is pending the service joins, retries and claims
  // (tickProvisioning_); the hotspot opens only when no attempt is pending,
  // or when the user asked for it with the button.
  const bool attemptPending = provisioning_.hasPendingClaim();
  const ProvisioningService::TrackingReturn back = ProvisioningService::trackingReturn(
      returnToTracking_, attemptPending, provisioning_.phase(), apServer_.isRunning());
  if (back.enter) {
    // A set-up board back on its saved network after a USB attempt ended.
    if (back.stopHotspot) {
      apServer_.stop();
    }
    returnToTracking_ = false;
    enterState_(hasAuthoritativeTime_() ? FirmwareState::Tracking : FirmwareState::TimeInvalid);
    return;
  }
  // The owner changed their mind: one press closes setup, and the board goes
  // back to its saved Wi-Fi. Not while a phone sends a new Wi-Fi, and never on
  // a board that has nothing to go back to.
  if (freePress && !standalone_ && boardSetUp_() && !attemptPending && apServer_.isRunning() &&
      apServer_.provisioningState() != ProvisioningContract::ProvisioningState::Busy) {
    Serial.println("Setup: cancelled by the button; back to the saved network.");
    leaveSetup_();
    return;
  }
  // A set-up board left with the hotspot: once nobody has used it for a while,
  // back to tracking, whose reconnect policy keeps retrying the saved network
  // (the router may just be off).
  const bool phoneOnHotspot = apServer_.isRunning() && WiFi.softAPgetStationNum() > 0;
  if (standalone_) {
    const bool working = attemptPending || localUpdate_.state() != LocalUpdate::Upload::State::Idle;
    if (working || phoneOnHotspot) {
      standaloneSetupIdleSinceMs_ = millis();
    }
    // A phone that stays joined does not keep the open Wi-Fi on for ever.
    if (!working &&
        (heldInSetup || millis() - standaloneSetupIdleSinceMs_ >= ProvisioningService::kHotspotIdleReturnMs ||
         millis() - enteredStateAtMs_ >= kStandaloneSetupMaxMs)) {
      Serial.println("Setup: closed; back to the habit.");
      leaveSetup_();
      return;
    }
  }
  if (apServer_.isRunning() &&
      hotspotSession_.shouldReturn(boardSetUp_(), attemptPending, phoneOnHotspot, millis())) {
    Serial.println("Setup: hotspot unused; back to the saved network.");
    apServer_.stop();
    returnToTracking_ = false;
    enterState_(hasAuthoritativeTime_() ? FirmwareState::Tracking : FirmwareState::TimeInvalid);
    return;
  }
  const bool userAskedForHotspot = recoveryRequestedAtRuntime_ || recoveryRequestedAtBoot_;
  if (!apServer_.isRunning() && ((!attemptPending && !returnToTracking_) || userAskedForHotspot)) {
    hotspotSession_.opened(userAskedForHotspot, millis());  // the owner's: it waits longer
    apServer_.begin(identity_, pairingHttp_, boardPage_, standalone_ || !cloudClient_.isConfigured());
    recoveryRequestedAtRuntime_ = false;
    pendingSetupGrant_ = SetupGrant::None;  // N2: a request applied here never grants later
    recoveryRequestedAtBoot_ = false;
    returnToTracking_ = false;
  }

  if (apServer_.isRunning()) {
    apServer_.loop();
  }
  if (leaveSetupAfterAnswer_ && !apServer_.hasConnection()) {
    leaveSetup_();
    return;
  }
  pairing_.tick();

  if (apServer_.consumeFailureVisualPending()) {
    setRecoveryVisualStage_(RecoveryVisualStage::Failed);
    recoveryVisualUntilMs_ = millis() + kRecoveryVisualFailureMs;
  }

  // Identity storage fault: the board cannot be set up; flash the failure
  // pattern now and then (the log says a wipe is required).
  if (identity_.isStorageError() && millis() - lastIdentityErrorFlashAtMs_ >= kIdentityErrorFlashIntervalMs) {
    lastIdentityErrorFlashAtMs_ = millis();
    setRecoveryVisualStage_(RecoveryVisualStage::Failed);
    recoveryVisualUntilMs_ = millis() + kRecoveryVisualFailureMs;
  }

  const bool recoveryFailureFlashActive =
      recoveryVisualStage_ == RecoveryVisualStage::Failed &&
      Uptime::stillWaits(millis(), recoveryVisualUntilMs_, kRecoveryVisualFailureMs);

  const uint8_t brightness = deviceSettings_.resolveBrightness(ambientLight_.normalized01());
  if (!recoveryFailureFlashActive) {
    if (apServer_.isRunning()) {
      if (attemptPending || apServer_.provisioningState() == ProvisioningContract::ProvisioningState::Busy) {
        setRecoveryVisualStage_(RecoveryVisualStage::CredentialsReceived);
      } else {
        setRecoveryVisualStage_(RecoveryVisualStage::PortalReady);
      }
    }

    if (!apServer_.isRunning()) {
      if (apServer_.hasCompletedProvisioning() || apServer_.isWifiConnected() || WiFi.status() == WL_CONNECTED) {
        setRecoveryVisualStage_(RecoveryVisualStage::WifiConnected);
      } else if (attemptPending) {
        setRecoveryVisualStage_(RecoveryVisualStage::CredentialsReceived);
      }
    }
  }
  if (freePress || attemptPending || phoneOnHotspot || userAskedForHotspot || recoveryFailureFlashActive) {
    startShow_.stop();
  }
  // Re-rendered on every tick, so a pairing window that runs out shows.
  renderSetupVisual_(brightness, recoveryFailureFlashActive);
}

void FirmwareApp::tickTracking_() {
  buttonInput_.loop();
  ambientLight_.loop();
  timeService_.update(WiFi.status() == WL_CONNECTED);
  const bool pendingOtaBoot = otaClient_.isPendingBootVerification();
  if (!pendingOtaBoot && buttonInput_.consumeLongHold()) {
    recoveryRequestedAtRuntime_ = true;
    pendingSetupGrant_ = SetupGrant::Hold;
  } else if (pendingOtaBoot) {
    while (buttonInput_.consumeLongHold()) {
    }
  }

  tickWifiReconnectPolicy_(false);

  drainIncomingCommands_();
  // The app just marked today done, or a friend's flash began: a press waiting here belongs to that.
  if (state_ != FirmwareState::Tracking) return;

  if (!hasAuthoritativeTime_()) {
    enterState_(FirmwareState::TimeInvalid);
    return;
  }

  tm logicalNow{};
  if (timeService_.nowLogical(logicalNow)) {
    if (stateMutex_ && xSemaphoreTake(stateMutex_, pdMS_TO_TICKS(25)) == pdTRUE) {
      if (habitTracker_.checkWeekBoundary(logicalNow)) {
        shownRevision_ = 0;
        markRuntimeSnapshotDirty_();
      }

      endNudgeWhenOver_(logicalNow);
      const bool shortPress = buttonInput_.consumeShortPress();
      daysComeBack_ = daysComeBack_ && boardRenderer_.gliding();
      const bool artStillShows = daysComeBack_;
      if (shortPress) {
        clearRecoveryVisual_();
        boardRenderer_.hurry();  // today's light shows at once
      }
      if (onboardingVisualActive_) {
        if (shortPress) {
          dismissOnboardingVisual_(false);
        }
        while (buttonInput_.consumeShortPress()) {
        }
      } else if (shortPress && startShow_.pressEnds(habitTracker_.hasDays())) {
        // The press ended the start animation; it marks no day.
      } else if (shortPress && nudge_.phase == Nudge::Blinks && nudgePulse_.seen()) {
        // The press only ends the nudge; the next one records the day.
        Nudge::State stopped = nudge_;
        stopped.phase = Nudge::Stopped;
        setNudge_(stopped);
      } else if (shortPress && nudge_.phase == Nudge::Off && nudgePulse_.justEnded(millis())) {
        // The app or the server ended it in the same moment: the press must not take today back.
      } else if (shortPress && (artStillShows || artPlayer_.cheerJustEnded(millis())) && habitTracker_.isDoneOn(logicalNow)) {
        Serial.println("Press just after a cheer or art: today stays done.");
      } else if (shortPress) {
        bool isDone = false;
        const int8_t weekSuccessBefore = habitTracker_.currentWeekSuccess();
        if (habitTracker_.queueLocalToggleToday(logicalNow, isDone)) {
          lastLocalInteractionAtMs_ = millis();
          markRuntimeSnapshotDirty_();
          Serial.printf("Local toggle for %s -> %s\n",
                        timeService_.currentLogicalDate().c_str(),
                        isDone ? "done" : "not_done");

          if (isDone && startAfterCheckin_(weekSuccessBefore)) {
            updateFriendCelebrationSenderStateLocked_(logicalNow);
            xSemaphoreGive(stateMutex_);
            enterState_(FirmwareState::Reward);
            return;
          }
        }
      }

      updateFriendCelebrationSenderStateLocked_(logicalNow);

      // A new day, or other days, colors or another habit from the app. A press shows at once.
      if (shownRevision_ != habitTracker_.runtimeRevision() && !shortPress) boardRenderer_.glide(AfterCheckin::kGlideMs, true);
      shownRevision_ = habitTracker_.runtimeRevision();

      const uint8_t brightness = deviceSettings_.resolveBrightness(ambientLight_.normalized01());
      if (!renderRecoveryVisualIfActive_(brightness)) {
        if (!renderOnboardingVisualIfActive_(brightness)) {
          if (!renderStartShow_(brightness)) {
            BoardFrame frame{};
            boardRenderer_.buildTrackingFrame(habitTracker_, deviceSettings_.current(), frame);
            uint8_t row = 0;
            uint8_t col = 0;
            const HabitCore& core = habitTracker_.core();
            if (nudge_.phase == Nudge::Blinks &&
                BoardLayout::cellForDay(core.recipe, core.judgingStart(), core.boardToday(), core.boardToday(), row, col)) {
              nudgePulse_.draw(millis(), brightness, frame.pixels[row][col].raw, !boardRenderer_.gliding());
            }
            boardRenderer_.renderFrame(frame, brightness);
          }
        }
      }
      xSemaphoreGive(stateMutex_);
    }
  } else {
    const uint8_t brightness = deviceSettings_.resolveBrightness(ambientLight_.normalized01());
    if (!renderOnboardingVisualIfActive_(brightness) && !renderStartShow_(brightness)) {
      boardRenderer_.renderTimeErrorState(false, WiFi.status() == WL_CONNECTED, brightness);
    }
  }

  if (!pendingOtaBoot && wantsWifiRecovery_()) {
    enterWifiRecoveryMode_();
    return;
  }

  if (!pendingOtaBoot && pendingFactoryReset_ && !hasPendingAcks_()) {
    performFactoryReset_("App-triggered factory reset requested.", false, true);
  }
  restartForServer_();
}

void FirmwareApp::tickFriendCelebration_() {
  buttonInput_.loop();
  ambientLight_.loop();
  timeService_.update(WiFi.status() == WL_CONNECTED);
  tickWifiReconnectPolicy_(false);
  drainIncomingCommands_();

  const bool pendingOtaBoot = otaClient_.isPendingBootVerification();
  while (buttonInput_.consumeLongHold()) {
  }

  if (!hasAuthoritativeTime_()) {
    enterState_(FirmwareState::TimeInvalid);
    return;
  }

  if (!pendingOtaBoot && wantsWifiRecovery_()) {
    enterWifiRecoveryMode_();
    return;
  }

  if (!pendingOtaBoot && pendingFactoryReset_ && !hasPendingAcks_()) {
    performFactoryReset_("App-triggered factory reset requested.", false, true);
    return;
  }

  // The flash may have come in the middle of the owner's art, which then goes on.
  const FirmwareState afterwards = artPlayer_.active() ? FirmwareState::Reward : FirmwareState::Tracking;
  if (!friendCelebrationPlayback_.active) {
    enterState_(afterwards);
    return;
  }

  const uint8_t brightness = deviceSettings_.resolveBrightness(ambientLight_.normalized01());
  if (buttonInput_.hasShortPress()) {
    // A press ends the flash. It stays queued, so Tracking counts it for today; over art it ends
    // both, as it does without a flash, unless today was undone in the app or a new day came meanwhile.
    const bool endsBoth = artPlayer_.active() && isTodayDone_();
    enterState_(FirmwareState::Tracking);
    if (endsBoth) buttonInput_.consumeShortPress();
    return;
  }

  const unsigned long elapsedMs = millis() - friendCelebrationPlayback_.startedAtMs;
  const unsigned long dissolveDurationMs = friendCelebrationPlayback_.dissolveDurationMs;
  const unsigned long dwellDurationMs = friendCelebrationPlayback_.dwellDurationMs;
  const unsigned long totalDurationMs = dissolveDurationMs + dwellDurationMs + dissolveDurationMs;
  if (elapsedMs >= totalDurationMs) {
    boardRenderer_.renderFrame(friendCelebrationPlayback_.ownerFrame, brightness);
    enterState_(afterwards);
    return;
  }

  if (elapsedMs < dissolveDurationMs) {
    BoardFrame transitionFrame{};
    BoardTransition::apply(
        friendCelebrationPlayback_.transitionStyle,
        friendCelebrationPlayback_.ownerFrame,
        friendCelebrationPlayback_.friendFrame,
        friendCelebrationPlayback_.transitionPlan,
        elapsedMs,
        dissolveDurationMs,
        BoardTransitionPhase::Forward,
        transitionFrame);
    boardRenderer_.renderFrame(transitionFrame, brightness);
    return;
  }

  if (elapsedMs < dissolveDurationMs + dwellDurationMs) {
    boardRenderer_.renderFrame(friendCelebrationPlayback_.friendFrame, brightness);
    return;
  }

  BoardFrame transitionFrame{};
  BoardTransition::apply(
      friendCelebrationPlayback_.transitionStyle,
      friendCelebrationPlayback_.friendFrame,
      friendCelebrationPlayback_.ownerFrame,
      friendCelebrationPlayback_.transitionPlan,
      elapsedMs - dissolveDurationMs - dwellDurationMs,
      dissolveDurationMs,
      BoardTransitionPhase::Reverse,
      transitionFrame);
  boardRenderer_.renderFrame(transitionFrame, brightness);
}

void FirmwareApp::tickTimeInvalid_() {
  buttonInput_.loop();
  ambientLight_.loop();
  timeService_.update(WiFi.status() == WL_CONNECTED);
  drainIncomingCommands_();
  const bool pendingOtaBoot = otaClient_.isPendingBootVerification();

  if (stateMutex_ && xSemaphoreTake(stateMutex_, pdMS_TO_TICKS(25)) == pdTRUE) {
    clearPendingFriendCelebrationSenderStateLocked_();
    xSemaphoreGive(stateMutex_);
  }

  if (!pendingOtaBoot && buttonInput_.consumeLongHold()) {
    recoveryRequestedAtRuntime_ = true;
    pendingSetupGrant_ = SetupGrant::Hold;
  } else if (pendingOtaBoot) {
    while (buttonInput_.consumeLongHold()) {
    }
  }

  if (onboardingVisualActive_ && buttonInput_.consumeShortPress()) {
    dismissOnboardingVisual_(false);
  }
  // Without the right day a press means nothing; kept, it would mark a day
  // the moment the time is set.
  while (buttonInput_.consumeShortPress()) {
    startShow_.stop();
  }

  if (tickWifiReconnectPolicy_(false)) {
    recoveryRequestedAtRuntime_ = true;
    pendingSetupGrant_ = SetupGrant::None;  // no physical act: no pair budget
  }

  if (hasAuthoritativeTime_()) {
    bool trackerReady = false;
    if (!stateMutex_) {
      if (prepareTrackerForCurrentTime_()) {
        markRuntimeSnapshotDirty_();
      }
      trackerReady = true;
    } else if (xSemaphoreTake(stateMutex_, pdMS_TO_TICKS(25)) == pdTRUE) {
      if (prepareTrackerForCurrentTime_()) {
        markRuntimeSnapshotDirty_();
      }
      xSemaphoreGive(stateMutex_);
      trackerReady = true;
    }

    if (trackerReady) {
      enterState_(FirmwareState::Tracking);
    }
    return;
  }

  const uint8_t brightness = deviceSettings_.resolveBrightness(ambientLight_.normalized01());
  if (!renderOnboardingVisualIfActive_(brightness) && !renderStartShow_(brightness)) {
    boardRenderer_.renderTimeErrorState(apServer_.isRunning(), WiFi.status() == WL_CONNECTED, brightness);
  }

  if (!pendingOtaBoot && wantsWifiRecovery_()) {
    enterWifiRecoveryMode_();
    return;
  }

  if (!pendingOtaBoot && pendingFactoryReset_ && !hasPendingAcks_()) {
    performFactoryReset_("App-triggered factory reset requested.", false, true);
  }
}
