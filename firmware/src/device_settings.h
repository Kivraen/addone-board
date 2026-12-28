#pragma once

#include <Arduino.h>
#include <ArduinoJson.h>

#include "config.h"

enum class RewardType : uint8_t {
  Paint = 0,
  Clock = 1,
};

enum class RewardTrigger : uint8_t {
  Daily = 0,
  Weekly = 1,
};

struct DeviceSettingsSyncPayload {
  bool hasAmbientAuto = false;
  bool hasBrightness = false;
  bool hasDayResetTime = false;
  bool hasName = false;
  bool hasPaletteCustom = false;
  bool hasPalettePreset = false;
  bool hasRewardEnabled = false;
  bool hasRewardTrigger = false;
  bool hasRewardType = false;
  bool hasTimezone = false;
  bool hasWeeklyTarget = false;
  bool hasWeeklyTargetEffectiveWeekStart = false;
  bool ambientAuto = true;
  bool rewardEnabled = false;
  String dayResetTime{};
  String name{};
  String paletteCustomJson{};
  String palettePreset{};
  String rewardTrigger{};
  String rewardType{};
  String timezone{};
  String weeklyTargetEffectiveWeekStart{};
  uint8_t brightness = 70;
  uint8_t weeklyTarget = Config::kDefaultWeeklyMinimum;

  // The one reading of a settings payload, whichever way it came.
  void read(JsonObjectConst from);
  bool any() const;
};

struct DeviceSettingsState {
  // Needs the light sensor, which a self-built board may not have: without one
  // its pin floats and the brightness would wander.
  bool ambientAuto = false;
  bool rewardEnabled = false;
  char dayResetTime[9] = "00:00:00";
  char name[64] = "AddOne";
  char paletteCustomJson[256] = "{}";
  char palettePreset[16] = "classic";
  char timezone[64] = "America/Los_Angeles";
  uint8_t brightness = Config::kDefaultBrightnessPercent;
  uint8_t weeklyTarget = Config::kDefaultWeeklyMinimum;
  RewardTrigger rewardTrigger = RewardTrigger::Daily;
  RewardType rewardType = RewardType::Paint;

  uint16_t dayResetMinutes() const;
};

class DeviceSettingsStore {
public:
  // inUse: the board already belongs to an account. Older
  // firmware ran those on the light sensor, up to 70%, without saving that;
  // it stays so for them.
  void begin(bool inUse);
  bool applySync(const DeviceSettingsSyncPayload& payload, String& error);
  bool clearToDefaults();
  const DeviceSettingsState& current() const { return settings_; }
  uint16_t dayResetMinutes() const;
  uint8_t resolveBrightness(float ambientNormalized01) const;

private:
  static constexpr const char* kNamespace = "ao_settings";
  static constexpr const char* kAmbientAutoKey = "ambAuto";
  static constexpr const char* kBrightnessKey = "bright";
  static constexpr const char* kDayResetTimeKey = "resetAt";
  static constexpr const char* kNameKey = "name";
  static constexpr const char* kPaletteCustomKey = "palCustom";
  static constexpr const char* kPalettePresetKey = "palette";
  static constexpr const char* kRewardEnabledKey = "rewardOn";
  static constexpr const char* kRewardTriggerKey = "rewardTrg";
  static constexpr const char* kRewardTypeKey = "rewardTyp";
  static constexpr const char* kTimezoneKey = "tz";
  static constexpr const char* kWeeklyTargetKey = "weekly";

  static void saveFirstLook_(bool inUse);
  static uint8_t clampBrightness_(uint8_t brightness);
  static uint8_t clampWeeklyTarget_(uint8_t weeklyTarget);
  static bool normalizePaletteCustomJson_(const String& input, char* outValue, size_t outValueSize);
  static const char* rewardTriggerName_(RewardTrigger trigger);
  static const char* rewardTypeName_(RewardType type);
  static bool normalizeResetTime_(const String& input, char* outValue, size_t outValueSize);
  static bool normalizePalette_(const String& input, char* outValue, size_t outValueSize);
  static RewardTrigger parseRewardTrigger_(const String& input);
  static RewardType parseRewardType_(const String& input);

  static bool persist_(const DeviceSettingsState& settings);
  void load_();

  DeviceSettingsState settings_{};
};
