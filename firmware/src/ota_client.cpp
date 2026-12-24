#include "ota_client.h"

#include <ArduinoJson.h>
#include <FastLED.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <WiFiClientSecure.h>
#include <esp_err.h>
#include <esp_ota_ops.h>
#include <esp_partition.h>
#include <esp_system.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <mbedtls/ecdsa.h>
#include <mbedtls/sha256.h>

#include "cloud_config.h"
#include "cloud_timing.h"
#include "config.h"
#include "firmware_app.h"
#include "firmware_version.h"
#include "led_reboot_guard.h"
#include "ota_layout.h"
#include "ota_signature.h"
#include "release_keys.h"

namespace {
constexpr const char* kOtaPrefsNamespace = "ao_ota";
constexpr const char* kConfirmedReleaseIdKey = "confirmed";
constexpr const char* kSessionPhaseKey = "phase";
constexpr const char* kSessionTargetReleaseIdKey = "target";

constexpr const char* kPhaseDownloading = "downloading";
constexpr const char* kPhasePendingConfirm = "pending_confirm";
constexpr const char* kPhaseRebooting = "rebooting";
constexpr const char* kPhaseRequested = "requested";
constexpr const char* kPhaseSucceeded = "succeeded";

constexpr unsigned long kReleaseCheckIntervalMs = 3600000UL;
constexpr unsigned long kDownloadIdleTimeoutMs = 45000UL;
constexpr unsigned long kDownloadReadChunkTimeoutMs = 5000UL;
constexpr unsigned long kDownloadRetryDelayMs = 1500UL;
// 16 KiB chunks: ~3x throughput on stable Wi-Fi vs the previous 2 KiB. Reduces
// loop-overhead tax (per-iteration delay/yield + esp_ota_write call cost).
constexpr size_t kDownloadBufferSize = 16384U;
constexpr uint8_t kDownloadAttemptCount = 2;
constexpr uint8_t kProgressReportAttempts = 4;
constexpr unsigned long kProgressReportRetryDelayMs = 1000UL;
uint8_t gOtaDownloadBuffer[kDownloadBufferSize];

bool equalsIgnoreCase(const String& left, const String& right) {
  if (left.length() != right.length()) {
    return false;
  }

  for (size_t index = 0; index < left.length(); ++index) {
    const char a = left[index];
    const char b = right[index];
    const char normalizedA = (a >= 'A' && a <= 'Z') ? static_cast<char>(a + 32) : a;
    const char normalizedB = (b >= 'A' && b <= 'Z') ? static_cast<char>(b + 32) : b;
    if (normalizedA != normalizedB) {
      return false;
    }
  }

  return true;
}

String formatEspError(esp_err_t error) {
  const char* name = esp_err_to_name(error);
  if (name) {
    return String(name);
  }

  char buffer[16];
  snprintf(buffer, sizeof(buffer), "0x%04x", static_cast<unsigned int>(error));
  return String(buffer);
}

constexpr const char* kReleaseKeys[] = {ADDONE_RELEASE_KEY, ADDONE_RELEASE_SPARE_KEY};

bool signatureRequired() {
  return kReleaseKeys[0][0] != '\0' || kReleaseKeys[1][0] != '\0';
}

bool signedWith(const char* keyHex, const uint8_t digest[32], const uint8_t* signature, size_t length) {
  uint8_t point[65];
  if (!OtaSignature::keyFromHex(keyHex, point)) {
    return false;
  }
  mbedtls_ecdsa_context key;
  mbedtls_ecdsa_init(&key);
  const bool valid = mbedtls_ecp_group_load(&key.grp, MBEDTLS_ECP_DP_SECP256R1) == 0 &&
                     mbedtls_ecp_point_read_binary(&key.grp, &key.Q, point, sizeof(point)) == 0 &&
                     mbedtls_ecp_check_pubkey(&key.grp, &key.Q) == 0 &&
                     mbedtls_ecdsa_read_signature(&key, digest, 32, signature, length) == 0;
  mbedtls_ecdsa_free(&key);
  return valid;
}

bool signedByUs(const uint8_t digest[32], const uint8_t trailer[OtaSignature::kTrailerBytes]) {
  const uint8_t* signature = nullptr;
  size_t length = 0;
  if (!OtaSignature::parse(trailer, signature, length)) {
    return false;
  }
  return signedWith(kReleaseKeys[0], digest, signature, length) || signedWith(kReleaseKeys[1], digest, signature, length);
}

// Ends an update that failed after writing began. Aborting only frees the
// handle: a complete file would stay startable in the other slot, for the day
// the bootloader falls back to it. Without its first sector it never starts.
void dropStagedFile(esp_ota_handle_t handle, const esp_partition_t* slot) {
  if (handle != 0) {
    esp_ota_abort(handle);
  }
  if (slot != esp_ota_get_running_partition() && esp_partition_erase_range(slot, 0, 4096) != ESP_OK) {
    Serial.println("OTA: could not clear the refused file.");
  }
}

const char* failureStateForCode(const String& failureCode) {
  if (failureCode == "artifact_too_large" || failureCode.startsWith("download_")) {
    return "failed_download";
  }

  if (failureCode == "sha256_mismatch" ||
      failureCode == "signature_invalid" ||
      failureCode == "image_invalid" ||
      failureCode == "hardware_profile_mismatch" ||
      failureCode == "partition_layout_mismatch" ||
      failureCode == "version_not_allowed") {
    return "failed_verify";
  }

  return "failed_stage";
}

bool isRollbackRecoveryPhase(const String& phase) {
  return phase == kPhaseRebooting || phase == kPhasePendingConfirm;
}

String sha256ToHex(const unsigned char digest[32]) {
  static constexpr char kHex[] = "0123456789abcdef";
  char buffer[65];
  for (size_t index = 0; index < 32; ++index) {
    buffer[index * 2] = kHex[(digest[index] >> 4) & 0x0F];
    buffer[index * 2 + 1] = kHex[digest[index] & 0x0F];
  }
  buffer[64] = '\0';
  return String(buffer);
}

const char* resetReasonToString(esp_reset_reason_t reason) {
  switch (reason) {
    case ESP_RST_UNKNOWN:
      return "ESP_RST_UNKNOWN";
    case ESP_RST_POWERON:
      return "ESP_RST_POWERON";
    case ESP_RST_EXT:
      return "ESP_RST_EXT";
    case ESP_RST_SW:
      return "ESP_RST_SW";
    case ESP_RST_PANIC:
      return "ESP_RST_PANIC";
    case ESP_RST_INT_WDT:
      return "ESP_RST_INT_WDT";
    case ESP_RST_TASK_WDT:
      return "ESP_RST_TASK_WDT";
    case ESP_RST_WDT:
      return "ESP_RST_WDT";
    case ESP_RST_DEEPSLEEP:
      return "ESP_RST_DEEPSLEEP";
    case ESP_RST_BROWNOUT:
      return "ESP_RST_BROWNOUT";
    case ESP_RST_SDIO:
      return "ESP_RST_SDIO";
  }

  return "ESP_RST_UNRECOGNIZED";
}

String interruptedPhaseFailureDetail(const String& phase, esp_reset_reason_t resetReason) {
  return String("Device restarted before OTA phase '") + phase +
         "' could complete (reset_reason=" + resetReasonToString(resetReason) + ").";
}

void interruptedPhaseFailureFor(const String& phase, String& failureState, String& failureCode) {
  if (phase == "verifying") {
    failureState = "failed_verify";
    failureCode = "image_invalid";
    return;
  }

  if (phase == "staged") {
    failureState = "failed_stage";
    failureCode = "slot_write_failed";
    return;
  }

  failureState = "failed_download";
  failureCode = "download_failed";
}

String formatHttpResponseFailure(int responseCode) {
  if (responseCode < 0) {
    const String errorMessage = HTTPClient::errorToString(responseCode);
    if (!errorMessage.isEmpty()) {
      return String("OTA artifact request failed: ") + errorMessage +
             " (HTTPClient " + String(responseCode) + ").";
    }

    return String("OTA artifact request failed with client error ") + String(responseCode) + ".";
  }

  return String("OTA artifact download returned HTTP ") + String(responseCode) + ".";
}

bool isRetryableHttpResponseCode(int responseCode) {
  return responseCode < 0 ||
         responseCode == HTTP_CODE_REQUEST_TIMEOUT ||
         responseCode == HTTP_CODE_TOO_MANY_REQUESTS ||
         responseCode >= 500;
}

bool isRetryableDownloadFailure(const String& failureCode) {
  return failureCode == "download_failed" ||
         failureCode == "download_request_begin_failed" ||
         failureCode == "download_request_retryable" ||
         failureCode == "download_stream_closed" ||
         failureCode == "download_idle_timeout" ||
         failureCode == "download_incomplete";
}

String appendDownloadRetryContext(const String& failureDetail, uint8_t retryCount) {
  if (retryCount == 0) {
    return failureDetail;
  }

  const String retrySummary =
      retryCount == 1 ? "The board retried the download once automatically before giving up."
                      : String("The board retried the download ") + String(retryCount) +
                            " times automatically before giving up.";
  return failureDetail.isEmpty() ? retrySummary : failureDetail + " " + retrySummary;
}

String buildRetryingDownloadDetail(const String& failureCode,
                                   const String& failureDetail,
                                   uint8_t nextAttempt,
                                   uint8_t maxAttempts) {
  String detail = failureDetail;
  if (detail.isEmpty()) {
    detail = failureCode.isEmpty() ? "The previous download attempt was interrupted."
                                   : String("The previous download attempt ended with ") + failureCode + ".";
  }

  detail += " Retrying download automatically (attempt ";
  detail += String(nextAttempt);
  detail += " of ";
  detail += String(maxAttempts);
  detail += ").";
  return detail;
}
} // namespace

#ifdef CONFIG_APP_ROLLBACK_ENABLE
extern "C" bool verifyRollbackLater() {
  return true;
}
#endif

const char* runningOtaLayout() {
  const esp_partition_t* running = esp_ota_get_running_partition();
  const esp_partition_t* next = esp_ota_get_next_update_partition(nullptr);
  // Both slots must be the size the layout says: no name for anything else.
  return running && next && running->size == next->size ? OtaLayout::nameForSlot(running->size) : "";
}

void OtaClient::begin(const DeviceIdentity& identity, CloudClient& cloudClient) {
  identity_ = &identity;
  cloudClient_ = &cloudClient;
  loadPersistedState_();
  if (!isRunningPendingVerify_() &&
      !sessionPhase_.isEmpty() &&
      sessionPhase_ != kPhaseSucceeded &&
      !isRollbackRecoveryPhase(sessionPhase_)) {
    if (!sessionTargetReleaseId_.isEmpty()) {
      const esp_reset_reason_t resetReason = esp_reset_reason();
      String failureState;
      String failureCode;
      interruptedPhaseFailureFor(sessionPhase_, failureState, failureCode);
      queuePendingProgressReport_(sessionTargetReleaseId_,
                                  failureState,
                                  failureCode,
                                  interruptedPhaseFailureDetail(sessionPhase_, resetReason),
                                  true);
    } else {
      clearSession_();
    }
  }
}

const String& OtaClient::confirmedReleaseId() const {
  return confirmedReleaseId_;
}

bool OtaClient::isPendingBootVerification() const {
  return isRunningPendingVerify_();
}

void OtaClient::confirmWithoutAccount(FirmwareState state, bool loopRuns) {
  constexpr unsigned long kHealthyForMs = 30000;
  if (!isRunningPendingVerify_()) {
    return;
  }
  if (state == FirmwareState::SetupRecovery || !loopRuns) {
    pendingConfirmStartedAtMs_ = 0;
  } else if (pendingConfirmStartedAtMs_ == 0) {
    pendingConfirmStartedAtMs_ = millis();
  } else if (millis() - pendingConfirmStartedAtMs_ >= kHealthyForMs) {
    pendingConfirmStartedAtMs_ = 0;
    Serial.printf("New firmware kept: %s\n", formatEspError(esp_ota_mark_app_valid_cancel_rollback()).c_str());
  }
}

bool OtaClient::handleBeginUpdateCommand(const CloudClient::DeviceCommand& command, String& failureReason) {
  if (command.kind != "begin_firmware_update") {
    failureReason = "Unexpected OTA command kind.";
    return false;
  }

  if (FirmwareVersion::isOwnBuild(Config::kFirmwareVersion)) {
    failureReason = "This board runs its owner's own firmware and takes no updates.";
    return false;
  }

  if (command.payloadJson.isEmpty()) {
    failureReason = "Firmware update command payload is empty.";
    return false;
  }

  DynamicJsonDocument doc(512);
  const DeserializationError error = deserializeJson(doc, command.payloadJson);
  if (error) {
    failureReason = "Firmware update command payload could not be parsed.";
    return false;
  }

  const String releaseId = doc["release_id"] | "";
  if (releaseId.isEmpty()) {
    failureReason = "Firmware update command payload is missing release_id.";
    return false;
  }

  releaseCheckRequested_ = true;
  Serial.printf("Queued OTA eligibility re-check for %s\n", releaseId.c_str());
  return true;
}

void OtaClient::service(FirmwareState state,
                        bool bootReadyForTracking,
                        bool recoveryRequested,
                        bool pendingFactoryReset,
                        bool wifiConnected,
                        bool loopRuns) {
  if (!identity_ || !cloudClient_) {
    return;
  }

  const bool hadPendingProgressReport =
      !pendingReportReleaseId_.isEmpty() && !pendingReportState_.isEmpty();
  if (!flushPendingProgressReport_(wifiConnected)) {
    return;
  }

  if (hadPendingProgressReport) {
    return;
  }

  if (handlePendingConfirmation_(state, bootReadyForTracking, recoveryRequested, pendingFactoryReset, wifiConnected,
                                 loopRuns)) {
    return;
  }

  if (handleRollbackRecovery_(wifiConnected)) {
    return;
  }

  if (sessionPhase_ == kPhaseSucceeded && !sessionTargetReleaseId_.isEmpty()) {
    if (wifiConnected && reportWaiting_(sessionTargetReleaseId_, "succeeded")) {
      clearSession_();
    }
    return;
  }

  maybeCheckForRelease_(state, bootReadyForTracking, recoveryRequested, pendingFactoryReset, wifiConnected);
}

bool OtaClient::configureArtifactClient_(WiFiClientSecure& client) const {
  if (strlen(CloudConfig::kSupabaseRootCaPem) == 0) {
    Serial.println("OTA artifact TLS trust missing: set CloudConfig::kSupabaseRootCaPem before field OTA.");
    return false;
  }

  client.setCACert(CloudConfig::kSupabaseRootCaPem);
  client.setHandshakeTimeout(CloudTiming::kTlsHandshakeTimeoutS);
  return true;
}

void OtaClient::clearAnnouncedDecision_() {
  lastAnnouncedDecision_ = "";
  lastAnnouncedReason_ = "";
  lastAnnouncedReleaseId_ = "";
}

void OtaClient::clearSession_() {
  Preferences prefs;
  prefs.begin(kOtaPrefsNamespace, false);
  prefs.remove(kSessionPhaseKey);
  prefs.remove(kSessionTargetReleaseIdKey);
  prefs.end();

  sessionPhase_ = "";
  sessionTargetReleaseId_ = "";
  pendingConfirmStartedAtMs_ = 0;
  pendingConfirmReport_ = BoardHealth::Report::None;
}

bool OtaClient::downloadAndStageRelease_(const CloudClient::OtaReleaseEnvelope& release,
                                         String& failureCode,
                                         String& failureDetail,
                                         const String& progressFailureCode,
                                         const String& progressFailureDetail) {
  failureCode = "";
  failureDetail = "";

  const esp_partition_t* updatePartition = esp_ota_get_next_update_partition(nullptr);
  if (!updatePartition) {
    failureCode = "slot_write_failed";
    failureDetail = "No inactive OTA partition is available.";
    return false;
  }

  if (release.artifact.sizeBytes == 0 || release.artifact.sizeBytes > updatePartition->size) {
    failureCode = "artifact_too_large";
    failureDetail = "Release artifact does not fit in the inactive OTA slot.";
    return false;
  }

  persistSession_(kPhaseDownloading, release.releaseId);
  reportProgressBestEffort_(release.releaseId, "downloading", progressFailureCode, progressFailureDetail);

  WiFiClientSecure client;
  if (!configureArtifactClient_(client)) {
    failureCode = "download_tls_not_configured";
    failureDetail = "OTA artifact TLS trust is not configured.";
    return false;
  }

  HTTPClient http;
  if (!http.begin(client, release.artifact.url)) {
    failureCode = "download_request_begin_failed";
    failureDetail = "HTTP client could not begin the OTA artifact request.";
    return false;
  }

  http.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
  http.setTimeout(kDownloadReadChunkTimeoutMs);

  const int responseCode = http.GET();
  if (responseCode != HTTP_CODE_OK) {
    failureCode = isRetryableHttpResponseCode(responseCode) ? "download_request_retryable" : "download_http_error";
    failureDetail = formatHttpResponseFailure(responseCode);
    http.end();
    return false;
  }

  const int contentLength = http.getSize();
  if (contentLength > 0 && static_cast<uint32_t>(contentLength) != release.artifact.sizeBytes) {
    failureCode = "download_length_mismatch";
    failureDetail = "OTA artifact content length does not match the release envelope.";
    http.end();
    return false;
  }

  WiFiClient* stream = http.getStreamPtr();
  if (!stream) {
    failureCode = "download_stream_unavailable";
    failureDetail = "OTA artifact response body stream is unavailable.";
    http.end();
    return false;
  }
  stream->setTimeout(kDownloadReadChunkTimeoutMs);

  esp_ota_handle_t otaHandle = 0;
  const esp_err_t beginError = esp_ota_begin(updatePartition, release.artifact.sizeBytes, &otaHandle);
  if (beginError != ESP_OK) {
    failureCode = "slot_write_failed";
    failureDetail = String("esp_ota_begin failed: ") + formatEspError(beginError);
    http.end();
    return false;
  }

  mbedtls_sha256_context shaContext;
  mbedtls_sha256_init(&shaContext);
  mbedtls_sha256_starts_ret(&shaContext, 0);
  // The signed part of the file, without the signature at its end.
  mbedtls_sha256_context signedContext;
  mbedtls_sha256_init(&signedContext);
  mbedtls_sha256_starts_ret(&signedContext, 0);
  uint8_t trailer[OtaSignature::kTrailerBytes] = {};

  size_t totalRead = 0;
  unsigned long lastReadAtMs = millis();
  bool success = true;

  while (totalRead < release.artifact.sizeBytes) {
    const size_t available = stream->available();
    const size_t remaining = release.artifact.sizeBytes - totalRead;
    size_t targetRead = available < kDownloadBufferSize ? available : kDownloadBufferSize;
    if (targetRead > remaining) {
      targetRead = remaining;
    }

    const size_t bytesRead =
        targetRead == 0 ? 0 : stream->readBytes(reinterpret_cast<char*>(gOtaDownloadBuffer), targetRead);
    if (bytesRead == 0) {
      const bool closed = !http.connected();
      if (closed || millis() - lastReadAtMs > kDownloadIdleTimeoutMs) {
        success = false;
        failureCode = closed ? "download_stream_closed" : "download_idle_timeout";
        failureDetail = String(closed ? "OTA artifact stream closed after " : "OTA artifact download stalled after ") +
                        String(totalRead) + "/" + String(release.artifact.sizeBytes) + " bytes.";
        break;
      }

      // A real wait: a yield never lets the idle task run, whose watchdog would
      // restart the board in the middle of a slow download.
      vTaskDelay(1);
      continue;
    }

    lastReadAtMs = millis();
    const size_t signedPart = OtaSignature::signedPart(totalRead, bytesRead, release.artifact.sizeBytes);
    mbedtls_sha256_update_ret(&signedContext, gOtaDownloadBuffer, signedPart);
    if (signedPart < bytesRead && release.artifact.sizeBytes > OtaSignature::kTrailerBytes) {
      memcpy(trailer + (totalRead + signedPart - OtaSignature::signedBytes(release.artifact.sizeBytes)),
             gOtaDownloadBuffer + signedPart, bytesRead - signedPart);
    }
    totalRead += bytesRead;
    mbedtls_sha256_update_ret(&shaContext, gOtaDownloadBuffer, bytesRead);

    const esp_err_t writeError = esp_ota_write(otaHandle, gOtaDownloadBuffer, bytesRead);
    if (writeError != ESP_OK) {
      success = false;
      failureCode = "slot_write_failed";
      failureDetail = String("esp_ota_write failed: ") + formatEspError(writeError);
      break;
    }

    taskYIELD();
  }

  unsigned char digest[32];
  mbedtls_sha256_finish_ret(&shaContext, digest);
  mbedtls_sha256_free(&shaContext);
  unsigned char signedDigest[32];
  mbedtls_sha256_finish_ret(&signedContext, signedDigest);
  mbedtls_sha256_free(&signedContext);
  http.end();
  client.stop();  // its memory is needed for the reports below

  if (!success) {
    dropStagedFile(otaHandle, updatePartition);
    return false;
  }

  if (totalRead != release.artifact.sizeBytes) {
    dropStagedFile(otaHandle, updatePartition);
    failureCode = "download_incomplete";
    failureDetail = "OTA artifact byte count did not match the release envelope.";
    return false;
  }

  persistSession_("downloaded", release.releaseId);
  reportProgressBestEffort_(release.releaseId, "downloaded");

  persistSession_("verifying", release.releaseId);
  reportProgressBestEffort_(release.releaseId, "verifying");

  const String digestHex = sha256ToHex(digest);
  if (!equalsIgnoreCase(digestHex, release.artifact.sha256)) {
    dropStagedFile(otaHandle, updatePartition);
    failureCode = "sha256_mismatch";
    failureDetail = "OTA artifact SHA256 does not match the release envelope.";
    return false;
  }

  // The SHA-256 above comes from the server, like the file. The signature
  // doesn't: its key is never there.
  if (signatureRequired() && !signedByUs(signedDigest, trailer)) {
    dropStagedFile(otaHandle, updatePartition);
    failureCode = "signature_invalid";
    failureDetail = "OTA artifact is not signed with a release key.";
    return false;
  }

  const esp_err_t endError = esp_ota_end(otaHandle);
  if (endError != ESP_OK) {
    dropStagedFile(0, updatePartition);  // the handle is gone already
    failureCode = "image_invalid";
    failureDetail = String("esp_ota_end rejected the staged image: ") + formatEspError(endError);
    return false;
  }

  persistSession_("staged", release.releaseId);
  reportProgressBestEffort_(release.releaseId, "staged");

  const esp_err_t bootPartitionError = esp_ota_set_boot_partition(updatePartition);
  if (bootPartitionError != ESP_OK) {
    dropStagedFile(0, updatePartition);  // the handle is gone already
    failureCode = "slot_write_failed";
    failureDetail = String("esp_ota_set_boot_partition failed: ") + formatEspError(bootPartitionError);
    return false;
  }

  return true;
}

void OtaClient::failPendingBoot_(const String& failureCode, const String& failureDetail, bool wifiConnected) {
  if (!sessionTargetReleaseId_.isEmpty() && wifiConnected) {
    reportProgressBestEffort_(sessionTargetReleaseId_, "failed_boot", failureCode, failureDetail);
  }

  const esp_err_t rollbackError = esp_ota_mark_app_invalid_rollback_and_reboot();
  Serial.printf("Pending OTA boot failed (%s): %s\n", failureCode.c_str(), failureDetail.c_str());
  if (rollbackError != ESP_OK) {
    Serial.printf("Rollback API failed: %s. Restarting unconfirmed image.\n", formatEspError(rollbackError).c_str());
    LedRebootGuard::prepareForSoftwareReset();
    ESP.restart();
  }
}

bool OtaClient::handlePendingConfirmation_(FirmwareState state,
                                           bool bootReadyForTracking,
                                           bool recoveryRequested,
                                           bool pendingFactoryReset,
                                           bool wifiConnected,
                                           bool loopRuns) {
  if (!isRunningPendingVerify_()) {
    pendingConfirmStartedAtMs_ = 0;
    pendingConfirmReport_ = BoardHealth::Report::None;
    return false;
  }

  if (pendingConfirmStartedAtMs_ == 0) {
    pendingConfirmStartedAtMs_ = millis();
  }

  if (sessionPhase_ != kPhasePendingConfirm) {
    persistSession_(kPhasePendingConfirm, sessionTargetReleaseId_);
  }

  if (wifiConnected && pendingConfirmReport_ != BoardHealth::Report::Accepted && !sessionTargetReleaseId_.isEmpty() &&
      reportRetry_.due(millis())) {
    pendingConfirmReport_ = judgeReport_(reportWaiting_(sessionTargetReleaseId_, "pending_confirm"));
  }

  // A reward or a friend's flash only starts from Tracking: a press right after
  // an update must not send the board back to the old version.
  const bool playing = state == FirmwareState::Reward || state == FirmwareState::FriendCelebration;
  if (!isHealthyRuntimeState_(playing ? FirmwareState::Tracking : state, bootReadyForTracking, recoveryRequested,
                              pendingFactoryReset)) {
    failPendingBoot_("health_gate_failed", "Pending OTA image did not reach Tracking or TimeInvalid safely.", wifiConnected);
    return true;
  }

  if (sessionTargetReleaseId_.isEmpty()) {
    if (millis() - pendingConfirmStartedAtMs_ >= Config::kOtaConfirmWindowMs) {
      failPendingBoot_("boot_not_confirmed", "Pending OTA image is missing persisted release metadata.", wifiConnected);
    }
    return true;
  }

  switch (BoardHealth::trial(millis() - pendingConfirmStartedAtMs_, Config::kOtaConfirmWindowMs, loopRuns, wifiConnected,
                             pendingConfirmReport_)) {
    case BoardHealth::Trial::Wait:
      return true;
    case BoardHealth::Trial::GoBack:
      // The last answer can be minutes old: ask once more.
      if (judgeReport_(reportProgressBestEffort_(sessionTargetReleaseId_, "pending_confirm")) ==
          BoardHealth::Report::OurFault) {
        failPendingBoot_("server_refused", "", false);
        return true;
      }
      break;
    case BoardHealth::Trial::Keep:
      break;
  }

  const esp_err_t confirmError = esp_ota_mark_app_valid_cancel_rollback();
  if (confirmError != ESP_OK && confirmError != ESP_ERR_NOT_FOUND) {
    failPendingBoot_("boot_not_confirmed",
                     String("esp_ota_mark_app_valid_cancel_rollback failed: ") + formatEspError(confirmError),
                     wifiConnected);
    return true;
  }

  persistConfirmedReleaseId_(sessionTargetReleaseId_);
  persistSession_(kPhaseSucceeded, sessionTargetReleaseId_);
  if (wifiConnected && reportWaiting_(sessionTargetReleaseId_, "succeeded")) {
    clearSession_();
  }
  return true;
}

// The server's plain http door sends everyone to https at the same name. The
// login page of a guest network sends them to itself, and without internet
// nothing answers. Our key is not sent.
bool OtaClient::serverIsThere_() const {
  const String url = CloudConfig::kSupabaseProjectUrl;
  const String host = url.substring(8);
  WiFiClient door;
  door.setTimeout(CloudTiming::kTcpConnectTimeoutMs / 1000UL);  // seconds
  if (!door.connect(host.c_str(), 80)) {
    return false;
  }
  door.print(String("GET / HTTP/1.0\r\nHost: ") + host + "\r\n\r\n");
  return door.find(("Location: " + url).c_str());
}

BoardHealth::Report OtaClient::judgeReport_(bool accepted) const {
  return BoardHealth::judge(accepted, cloudClient_->lastHttpCode() == HTTPC_ERROR_CONNECTION_REFUSED,
                            cloudClient_->keyRefused(), [this] { return serverIsThere_(); });
}

bool OtaClient::handleRollbackRecovery_(bool wifiConnected) {
  if (isRunningPendingVerify_() || sessionTargetReleaseId_.isEmpty() || !isRollbackRecoveryPhase(sessionPhase_)) {
    return false;
  }

  if (!wifiConnected) {
    return true;
  }

  if (reportWaiting_(sessionTargetReleaseId_, "rolled_back", "boot_not_confirmed",
                     "Device returned to the last confirmed slot before OTA boot confirmation completed.")) {
    clearSession_();
  }
  return true;
}

bool OtaClient::isHealthyRuntimeState_(FirmwareState state,
                                       bool bootReadyForTracking,
                                       bool recoveryRequested,
                                       bool pendingFactoryReset) const {
  if (!bootReadyForTracking || recoveryRequested || pendingFactoryReset) {
    return false;
  }

  return state == FirmwareState::Tracking || state == FirmwareState::TimeInvalid;
}

bool OtaClient::isSupportedBootConfirmation_(const CloudClient::OtaReleaseBootConfirmation& bootConfirmation) const {
  const uint32_t minSeconds = Config::kOtaMinSupportedConfirmWindowMs / 1000UL;
  const uint32_t maxSeconds = Config::kOtaMaxSupportedConfirmWindowMs / 1000UL;
  return bootConfirmation.requireNormalRuntimeState &&
         !bootConfirmation.requireCloudCheckIn &&
         bootConfirmation.confirmWindowSeconds >= minSeconds &&
         bootConfirmation.confirmWindowSeconds <= maxSeconds;
}

bool OtaClient::isRunningPendingVerify_() const {
  const esp_partition_t* runningPartition = esp_ota_get_running_partition();
  if (!runningPartition) {
    return false;
  }

  esp_ota_img_states_t otaState = ESP_OTA_IMG_UNDEFINED;
  return esp_ota_get_state_partition(runningPartition, &otaState) == ESP_OK &&
         otaState == ESP_OTA_IMG_PENDING_VERIFY;
}

void OtaClient::loadPersistedState_() {
  Preferences prefs;
  prefs.begin(kOtaPrefsNamespace, true);
  confirmedReleaseId_ = prefs.getString(kConfirmedReleaseIdKey, "");
  sessionPhase_ = prefs.getString(kSessionPhaseKey, "");
  sessionTargetReleaseId_ = prefs.getString(kSessionTargetReleaseIdKey, "");
  prefs.end();
}

bool OtaClient::maybeCheckForRelease_(FirmwareState state,
                                      bool bootReadyForTracking,
                                      bool recoveryRequested,
                                      bool pendingFactoryReset,
                                      bool wifiConnected) {
  if (!cloudClient_ || !cloudClient_->isConfigured() || !wifiConnected ||
      FirmwareVersion::isOwnBuild(Config::kFirmwareVersion)) {
    return false;
  }

  const bool healthyRuntime = isHealthyRuntimeState_(state, bootReadyForTracking, recoveryRequested, pendingFactoryReset);
  const unsigned long now = millis();
  const bool commandTriggeredCheckPending = releaseCheckRequested_ || !releaseCheckPrimed_;
  const bool shouldCheck =
      (commandTriggeredCheckPending && releaseCheckRetry_.due(now)) ||
      (healthyRuntime && now - lastReleaseCheckAtMs_ >= kReleaseCheckIntervalMs);
  if (!shouldCheck) {
    return false;
  }

  CloudClient::OtaReleaseCheckResult result;
  if (!cloudClient_->checkFirmwareRelease(result, confirmedReleaseId_)) {
    if (commandTriggeredCheckPending) {
      releaseCheckRetry_.failed(now, esp_random());
      Serial.println("OTA release check failed; keeping request pending and retrying later.");
    } else {
      lastReleaseCheckAtMs_ = now;
    }
    return false;
  }

  releaseCheckPrimed_ = true;
  releaseCheckRequested_ = false;
  releaseCheckRetry_.restart();
  Serial.printf("OTA release check: %s (%s)\n", result.decision.c_str(), result.reason.c_str());
  lastReleaseCheckAtMs_ = now;

  if (result.decision == "install_ready" && result.installAuthorized && result.hasRelease) {
    clearAnnouncedDecision_();
    return startAuthorizedInstall_(result, state, bootReadyForTracking, recoveryRequested, pendingFactoryReset);
  }

  if (result.decision == "available" || result.decision == "blocked") {
    reportDecisionState_(result);
    if (result.decision == "blocked" && !sessionTargetReleaseId_.isEmpty()) {
      clearSession_();
    }
    return true;
  }

  if (result.decision == "none") {
    clearAnnouncedDecision_();
  }

  return true;
}

void OtaClient::clearPendingProgressReport_() {
  pendingReportReleaseId_ = "";
  pendingReportState_ = "";
  pendingReportFailureCode_ = "";
  pendingReportFailureDetail_ = "";
  pendingReportClearSession_ = false;
}

bool OtaClient::flushPendingProgressReport_(bool wifiConnected) {
  if (pendingReportReleaseId_.isEmpty() || pendingReportState_.isEmpty()) {
    return true;
  }

  if (!wifiConnected) {
    return false;
  }

  if (!reportWaiting_(pendingReportReleaseId_, pendingReportState_, pendingReportFailureCode_,
                      pendingReportFailureDetail_)) {
    return false;
  }

  const bool clearSessionOnSuccess = pendingReportClearSession_;
  clearPendingProgressReport_();
  if (clearSessionOnSuccess) {
    clearSession_();
  }
  return true;
}

void OtaClient::persistConfirmedReleaseId_(const String& releaseId) {
  Preferences prefs;
  prefs.begin(kOtaPrefsNamespace, false);
  if (releaseId.isEmpty()) {
    prefs.remove(kConfirmedReleaseIdKey);
  } else {
    prefs.putString(kConfirmedReleaseIdKey, releaseId);
  }
  prefs.end();

  confirmedReleaseId_ = releaseId;
}

void OtaClient::persistSession_(const String& phase, const String& targetReleaseId) {
  Preferences prefs;
  prefs.begin(kOtaPrefsNamespace, false);
  if (phase.isEmpty()) {
    prefs.remove(kSessionPhaseKey);
  } else {
    prefs.putString(kSessionPhaseKey, phase);
  }

  if (targetReleaseId.isEmpty()) {
    prefs.remove(kSessionTargetReleaseIdKey);
  } else {
    prefs.putString(kSessionTargetReleaseIdKey, targetReleaseId);
  }
  prefs.end();

  sessionPhase_ = phase;
  sessionTargetReleaseId_ = targetReleaseId;
}

void OtaClient::queuePendingProgressReport_(const String& releaseId,
                                            const String& state,
                                            const String& failureCode,
                                            const String& failureDetail,
                                            bool clearSessionOnSuccess) {
  pendingReportReleaseId_ = releaseId;
  pendingReportState_ = state;
  pendingReportFailureCode_ = failureCode;
  pendingReportFailureDetail_ = failureDetail;
  pendingReportClearSession_ = clearSessionOnSuccess;
}

bool OtaClient::reportDecisionState_(const CloudClient::OtaReleaseCheckResult& result) {
  const String releaseId = !result.targetReleaseId.isEmpty()
                               ? result.targetReleaseId
                               : result.hasRelease ? result.release.releaseId : String("");
  if (releaseId.isEmpty()) {
    return false;
  }

  if (!shouldAnnounceDecision_(result.decision, releaseId, result.reason)) {
    return true;
  }

  const bool reported =
      reportProgressBestEffort_(releaseId,
                                result.decision,
                                result.decision == "blocked" ? result.reason : "",
                                result.reason);
  if (reported) {
    lastAnnouncedDecision_ = result.decision;
    lastAnnouncedReleaseId_ = releaseId;
    lastAnnouncedReason_ = result.reason;
  }
  return reported;
}

// A report that waits for the server. Each try may close the live connection
// (CloudClient::makeRoom), so a server that keeps refusing is asked less and less.
bool OtaClient::reportWaiting_(const String& releaseId,
                               const String& state,
                               const String& failureCode,
                               const String& failureDetail) {
  if (!reportRetry_.due(millis())) {
    return false;
  }
  if (!reportProgressBestEffort_(releaseId, state, failureCode, failureDetail)) {
    reportRetry_.failed(millis(), esp_random());
    return false;
  }
  reportRetry_.restart();
  return true;
}

bool OtaClient::reportProgressBestEffort_(const String& releaseId,
                                          const String& state,
                                          const String& failureCode,
                                          const String& failureDetail) {
  if (!cloudClient_ || releaseId.isEmpty() || state.isEmpty()) {
    return false;
  }

  for (uint8_t attempt = 1; attempt <= kProgressReportAttempts; ++attempt) {
    if (cloudClient_->reportOtaProgress(releaseId, state, failureCode, failureDetail)) {
      return true;
    }

    if (attempt < kProgressReportAttempts) {
      Serial.printf("OTA progress report retry %u/%u scheduled for %s -> %s\n",
                    static_cast<unsigned int>(attempt + 1),
                    static_cast<unsigned int>(kProgressReportAttempts),
                    releaseId.c_str(),
                    state.c_str());
      delay(kProgressReportRetryDelayMs);
      continue;
    }
  }

  Serial.printf("OTA progress report failed: %s -> %s\n", releaseId.c_str(), state.c_str());
  return false;
}

bool OtaClient::shouldAnnounceDecision_(const String& decision,
                                        const String& releaseId,
                                        const String& reason) const {
  return decision != lastAnnouncedDecision_ ||
         releaseId != lastAnnouncedReleaseId_ ||
         reason != lastAnnouncedReason_;
}

bool OtaClient::startAuthorizedInstall_(const CloudClient::OtaReleaseCheckResult& result,
                                        FirmwareState state,
                                        bool bootReadyForTracking,
                                        bool recoveryRequested,
                                        bool pendingFactoryReset) {
  if (!result.hasRelease || !result.release.valid) {
    return false;
  }

  if (!isHealthyRuntimeState_(state, bootReadyForTracking, recoveryRequested, pendingFactoryReset)) {
    reportProgressBestEffort_(result.release.releaseId,
                              "recovery_needed",
                              "health_gate_failed",
                              "Device must be in Tracking or TimeInvalid before OTA staging can begin.");
    clearSession_();
    return false;
  }

  const CloudClient::OtaReleaseEnvelope& release = result.release;
  const char* boardLayout = runningOtaLayout();
  const bool layoutFits = OtaLayout::accepts(boardLayout, release.partitionLayout.c_str()) &&
                          OtaLayout::accepts(boardLayout, release.compatibility.minimumPartitionLayout.c_str());
  if (release.schemaVersion != 1 ||
      release.hardwareProfile != Config::kHardwareProfile ||
      !layoutFits ||
      release.artifact.kind != "esp32-application-bin" ||
      !isSupportedBootConfirmation_(release.bootConfirmation)) {
    const String failureCode =
        release.hardwareProfile != Config::kHardwareProfile ? "hardware_profile_mismatch" :
        !layoutFits
            ? "partition_layout_mismatch"
            : release.artifact.kind != "esp32-application-bin"
                  ? "image_invalid"
                  : "boot_confirmation_unsupported";
    reportProgressBestEffort_(release.releaseId, "blocked", failureCode, "Release envelope failed the local OTA safety checks.");
    clearSession_();
    return false;
  }

  // Identity firmware floor (design 3.9): once the server holds this board's
  // key, never install an image older than the first identity firmware. A
  // version that cannot be read counts as older.
  if ((identity_->isRegisteredWithServer() || identity_->hasConflict()) &&
      FirmwareVersion::isBelowFloor(release.firmwareVersion.c_str(), Config::kIdentityMinFirmwareVersion)) {
    Serial.printf("OTA release %s (%s) is below the identity firmware floor %s; refusing.\n",
                  release.releaseId.c_str(),
                  release.firmwareVersion.c_str(),
                  Config::kIdentityMinFirmwareVersion);
    reportProgressBestEffort_(release.releaseId,
                              "blocked",
                              "version_not_allowed",
                              "Release is below the board identity firmware floor.");
    clearSession_();
    return false;
  }

  // The download holds its connection while it reports its progress over another.
  cloudClient_->makeRoom();

  clearAnnouncedDecision_();
  persistSession_(kPhaseRequested, release.releaseId);
  reportProgressBestEffort_(release.releaseId, "requested");

  String failureCode;
  String failureDetail;
  String progressFailureCode;
  String progressFailureDetail;
  bool stagedRelease = false;
  uint8_t attemptsUsed = 0;
  for (uint8_t attempt = 1; attempt <= kDownloadAttemptCount; ++attempt) {
    attemptsUsed = attempt;
    if (downloadAndStageRelease_(release,
                                 failureCode,
                                 failureDetail,
                                 progressFailureCode,
                                 progressFailureDetail)) {
      stagedRelease = true;
      break;
    }

    if (attempt < kDownloadAttemptCount && isRetryableDownloadFailure(failureCode)) {
      progressFailureCode = failureCode;
      progressFailureDetail = buildRetryingDownloadDetail(
          failureCode,
          failureDetail,
          static_cast<uint8_t>(attempt + 1),
          kDownloadAttemptCount);
      Serial.printf("OTA staging attempt %u/%u for %s failed (%s): %s Retrying.\n",
                    static_cast<unsigned int>(attempt),
                    static_cast<unsigned int>(kDownloadAttemptCount),
                    release.releaseId.c_str(),
                    failureCode.c_str(),
                    failureDetail.c_str());
      delay(kDownloadRetryDelayMs);
      continue;
    }

    break;
  }

  if (!stagedRelease) {
    const String failureState = failureStateForCode(failureCode);
    failureDetail = appendDownloadRetryContext(failureDetail, attemptsUsed > 0 ? attemptsUsed - 1 : 0);
    persistSession_(failureState, release.releaseId);
    if (reportProgressBestEffort_(release.releaseId, failureState, failureCode, failureDetail)) {
      clearSession_();
    } else {
      queuePendingProgressReport_(release.releaseId, failureState, failureCode, failureDetail, true);
    }
    return false;
  }

  persistSession_(kPhaseRebooting, release.releaseId);
  reportProgressBestEffort_(release.releaseId, "rebooting");
  Serial.printf("Rebooting into staged OTA release %s\n", release.releaseId.c_str());
  // Latch a blank frame and hold the data line low so the restart window does
  // not briefly flash the last buffered board state. GPIO5 is also a strapping
  // pin on ESP32, so keep it held low across the software reset itself.
  FastLED.clear(true);
  LedRebootGuard::prepareForSoftwareReset();
  delay(150);
  ESP.restart();
  return true;
}
