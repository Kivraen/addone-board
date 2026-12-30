#pragma once

#include <Arduino.h>

namespace Config {

// Shipped prod boards run 1.0.x. The first prod release with board identity
// and hotspot pairing is "2.0.0" (owner decision, 2026-12-13): it ranks above
// every 1.x release and every 2.0.0-beta.N. Every other profile builds
// "2.0.0-beta.25", the first beta label that answers hotspot pairing (the
// app's FIRST_PAIRING_FIRMWARE_VERSION in lib/setup/hotspot-pairing.ts).
#ifndef ADDONE_FIRMWARE_VERSION
#if defined(ADDONE_CONFIG_PROFILE_PROD)
#define ADDONE_FIRMWARE_VERSION "2.0.0"
#else
#define ADDONE_FIRMWARE_VERSION "2.0.0-beta.25"
#endif
#endif

// Board identity firmware floor (design 3.9). Once the server holds this
// board's key, the board refuses to install an image below this version (an
// unreadable version counts as lower). Fixed per profile at the first
// firmware with an identity, so later releases can still roll back to each
// other. Prod: "2.0.0". Every other profile: "2.0.0-beta.24", the first beta
// label with an identity.
// An env pinned to an older version label (OTA test rigs) overrides this in
// platformio.ini; the host tests (test/host/run.sh) check version >= floor
// for every env.
#ifndef ADDONE_IDENTITY_MIN_FIRMWARE_VERSION
#if defined(ADDONE_CONFIG_PROFILE_PROD)
#define ADDONE_IDENTITY_MIN_FIRMWARE_VERSION "2.0.0"
#else
#define ADDONE_IDENTITY_MIN_FIRMWARE_VERSION "2.0.0-beta.24"
#endif
#endif

// The board's web app on the home network (src/home_page.h): for boards
// without a server. ADDONE_SMALL_SLOT leaves it out, and most of the page on
// the setup hotspot: an update over the air for boards in an account that still
// have the old, smaller update slots (partitions/addone_ota.csv).
#if defined(ADDONE_CONFIG_PROFILE_PUBLIC) && !defined(ADDONE_SMALL_SLOT)
#define ADDONE_HOME_NETWORK 1
#endif
#if defined(ADDONE_HOME_NETWORK)
constexpr bool kHomeNetwork = true;
#else
constexpr bool kHomeNetwork = false;
#endif

constexpr const char* kFirmwareVersion = ADDONE_FIRMWARE_VERSION;
constexpr const char* kIdentityMinFirmwareVersion = ADDONE_IDENTITY_MIN_FIRMWARE_VERSION;
constexpr const char* kHardwareProfile = "addone-v1";
// How a board recognises a firmware file (src/local_update.h): kHardwareProfile
// and the version. Logged at boot, which also keeps it in the image.
constexpr const char* kFirmwareMark = "ADDONE-FIRMWARE|" "addone-v1" "|" ADDONE_FIRMWARE_VERSION "|";
constexpr const char* kNtpServer = "pool.ntp.org";
constexpr const char* kNtpServer2 = "time.nist.gov";
constexpr const char* kNtpServer3 = "time.google.com";
constexpr const char* kDefaultTimezoneIana = "America/Los_Angeles";

constexpr uint8_t kButtonPin = 33;
constexpr unsigned long kButtonDebounceMs = 25;
constexpr unsigned long kFactoryQaArmHoldMs = 3000;
constexpr unsigned long kRecoveryHoldMs = 5000;
constexpr unsigned long kFactoryResetHoldMs = 10000;
// Boot hold, full wipe (design 3.12).
constexpr unsigned long kWipeHoldMs = 15000;
constexpr unsigned long kStuckButtonHoldMs = 45000;
constexpr unsigned long kWipeConfirmIgnoreMs = 500;
constexpr unsigned long kWipeConfirmWindowMs = 10000;
constexpr unsigned long kWipeConfirmHoldMs = 3000;
constexpr unsigned long kBootHoldReleaseDebounceMs = 30;
constexpr uint8_t kLedPin = 5;
constexpr uint8_t kAmbientLightPin = 34;

constexpr uint8_t kPanelRows = 8;
constexpr uint8_t kPanelCols = 21;
constexpr uint8_t kDaysPerWeek = 7;
constexpr uint8_t kWeeks = 21;
constexpr uint8_t kDefaultWeeklyMinimum = 3;

constexpr uint8_t kDefaultBrightness = 30;
constexpr uint8_t kSafeMaxBrightness = 40;
constexpr uint16_t kLedVoltageMv = 5000;
constexpr uint16_t kLedCurrentLimitMa = 1800;
constexpr uint8_t kMinVisibleBrightness = 2;
// A new board's brightness, 0 to 100 between the two limits above: LED level 11
// of 255. Lower, the colours run out of steps: at 20 the orange of a missed
// week turns red.
constexpr uint8_t kDefaultBrightnessPercent = 25;
constexpr uint16_t kAmbientAdcDark = 150;
constexpr uint16_t kAmbientAdcBright = 3500;
constexpr unsigned long kAmbientSampleMs = 250;
constexpr float kAmbientEmaAlpha = 0.08f;

constexpr uint8_t kI2cSdaPin = 21;
constexpr uint8_t kI2cSclPin = 22;
constexpr uint32_t kI2cClockHz = 100000;

constexpr bool kFriendCelebrationDailyDedupeEnabled = false;
// So long a press can be taken back before friends see it.
constexpr unsigned long kFriendCelebrationStableMs = 2000;
constexpr unsigned long kFriendCelebrationEmitWindowMs = 60000;
constexpr unsigned long kFriendCelebrationMinDissolveMs = 1800;
constexpr unsigned long kFriendCelebrationMaxDissolveMs = 16800;
constexpr unsigned long kFriendCelebrationDwellMs = 15000;
constexpr uint16_t kMainLoopDelayMs = 10;
constexpr unsigned long kWifiReconnectTimeoutMs = 15000;
constexpr unsigned long kNtpResyncMs = 3600000;

// Keep enough soak time to catch immediate post-boot instability without
// making healthy boards appear stuck for multiple minutes.
constexpr unsigned long kOtaMinSupportedConfirmWindowMs = 30000;
constexpr unsigned long kOtaMaxSupportedConfirmWindowMs = 120000;
constexpr unsigned long kOtaConfirmWindowMs = 45000;

} // namespace Config
