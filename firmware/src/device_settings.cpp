#include "device_settings.h"

#include <ArduinoJson.h>
#include <ctype.h>
#include <Preferences.h>

#include "time_zone.h"

namespace {
bool isSupportedPalette(const char* value) {
  return strcmp(value, "classic") == 0 || strcmp(value, "amber") == 0 || strcmp(value, "ice") == 0 || strcmp(value, "rose") == 0;
}

bool isValidHexColor(const char* value) {
  if (!value || strlen(value) != 7 || value[0] != '#') {
    return false;
  }

  for (size_t index = 1; index < 7; ++index) {
    if (!isxdigit(static_cast<unsigned char>(value[index]))) {
      return false;
    }
  }

  return true;
}

uint8_t lerpBrightness(uint8_t from, uint8_t to, float amount) {
  if (amount < 0.0f) {
    amount = 0.0f;
  } else if (amount > 1.0f) {
    amount = 1.0f;
  }

  return static_cast<uint8_t>(from + ((to - from) * amount) + 0.5f);
}
} // namespace

void DeviceSettingsSyncPayload::read(JsonObjectConst from) {
  hasAmbientAuto = !from["ambient_auto"].isNull();
  hasBrightness = !from["brightness"].isNull();
  hasDayResetTime = !from["day_reset_time"].isNull();
  hasName = !from["name"].isNull();
  hasPaletteCustom = from.containsKey("palette_custom") && from["palette_custom"].is<JsonObjectConst>();
  hasPalettePreset = !from["palette_preset"].isNull();
  hasRewardEnabled = !from["reward_enabled"].isNull();
  hasRewardTrigger = !from["reward_trigger"].isNull();
  hasRewardType = !from["reward_type"].isNull();
  hasTimezone = !from["timezone"].isNull();
  hasWeeklyTarget = !from["weekly_target"].isNull();
  hasWeeklyTargetEffectiveWeekStart = !from["weekly_target_effective_week_start"].isNull();

  ambientAuto = hasAmbientAuto ? from["ambient_auto"].as<bool>() : true;
  rewardEnabled = hasRewardEnabled ? from["reward_enabled"].as<bool>() : false;
  dayResetTime = from["day_reset_time"] | "";
  name = from["name"] | "";
  paletteCustomJson = "";
  if (hasPaletteCustom) serializeJson(from["palette_custom"], paletteCustomJson);
  palettePreset = from["palette_preset"] | "";
  rewardTrigger = from["reward_trigger"] | "";
  rewardType = from["reward_type"] | "";
  timezone = from["timezone"] | "";
  weeklyTargetEffectiveWeekStart = from["weekly_target_effective_week_start"] | "";
  brightness = hasBrightness ? from["brightness"].as<uint8_t>() : 70;
  weeklyTarget = hasWeeklyTarget ? from["weekly_target"].as<uint8_t>() : Config::kDefaultWeeklyMinimum;
}

bool DeviceSettingsSyncPayload::any() const {
  return hasAmbientAuto || hasRewardEnabled || hasDayResetTime || hasName || hasPaletteCustom || hasPalettePreset ||
         hasRewardTrigger || hasRewardType || hasTimezone || hasBrightness || hasWeeklyTarget;
}

void DeviceSettingsStore::begin(bool inUse) {
  saveFirstLook_(inUse);
  load_();
}

// Once, on the first start of this firmware. Saved right away, so a new board
// that joins an account later is not taken for an older one.
void DeviceSettingsStore::saveFirstLook_(bool inUse) {
  Preferences prefs;
  if (!prefs.begin(kNamespace, false)) {
    return;
  }
  if (!prefs.isKey(kAmbientAutoKey)) {
    prefs.putBool(kAmbientAutoKey, inUse);
  }
  if (!prefs.isKey(kBrightnessKey)) {
    prefs.putUChar(kBrightnessKey, inUse ? 70 : Config::kDefaultBrightnessPercent);
  }
  prefs.end();
}

bool DeviceSettingsStore::applySync(const DeviceSettingsSyncPayload& payload, String& error) {
  TimeZone::Rule zone;
  if (payload.hasTimezone && !payload.timezone.isEmpty() && !TimeZone::find(payload.timezone.c_str(), zone)) {
    error = "Unknown timezone.";
    return false;
  }

  // In use only once stored; one bad value refuses them all.
  DeviceSettingsState next = settings_;
  if (payload.hasAmbientAuto) {
    next.ambientAuto = payload.ambientAuto;
  }
  if (payload.hasRewardEnabled) {
    next.rewardEnabled = payload.rewardEnabled;
  }
  if (payload.hasBrightness) {
    next.brightness = clampBrightness_(payload.brightness);
  }
  if (payload.hasWeeklyTarget) {
    next.weeklyTarget = clampWeeklyTarget_(payload.weeklyTarget);
  }
  if (payload.hasRewardTrigger) {
    next.rewardTrigger = parseRewardTrigger_(payload.rewardTrigger);
  }
  if (payload.hasRewardType) {
    next.rewardType = parseRewardType_(payload.rewardType);
  }

  if (payload.hasDayResetTime &&
      !normalizeResetTime_(payload.dayResetTime, next.dayResetTime, sizeof(next.dayResetTime))) {
    error = "Invalid day reset time.";
    return false;
  }
  if (payload.hasName) {
    const String name = payload.name.isEmpty() ? String("AddOne") : payload.name;
    strncpy(next.name, name.c_str(), sizeof(next.name) - 1);
    next.name[sizeof(next.name) - 1] = '\0';
  }

  if (payload.hasPalettePreset &&
      !normalizePalette_(payload.palettePreset, next.palettePreset, sizeof(next.palettePreset))) {
    error = "Invalid palette preset.";
    return false;
  }
  if (payload.hasPaletteCustom &&
      !normalizePaletteCustomJson_(payload.paletteCustomJson, next.paletteCustomJson, sizeof(next.paletteCustomJson))) {
    error = "Invalid custom palette.";
    return false;
  }

  if (payload.hasTimezone) {
    const String timezone = payload.timezone.isEmpty() ? String(Config::kDefaultTimezoneIana) : payload.timezone;
    strncpy(next.timezone, timezone.c_str(), sizeof(next.timezone) - 1);
    next.timezone[sizeof(next.timezone) - 1] = '\0';
  }

  if (!persist_(next)) {
    persist_(settings_);  // some of them may be stored
    error = "The board could not store the settings.";
    return false;
  }
  settings_ = next;
  return true;
}

bool DeviceSettingsStore::clearToDefaults() {
  settings_ = DeviceSettingsState{};
  return persist_(settings_);
}

uint8_t DeviceSettingsStore::clampBrightness_(uint8_t brightness) {
  return min<uint8_t>(brightness, 100);
}

uint8_t DeviceSettingsStore::clampWeeklyTarget_(uint8_t weeklyTarget) {
  return constrain(weeklyTarget, 1, Config::kDaysPerWeek);
}

uint16_t DeviceSettingsState::dayResetMinutes() const {
  int hours = 0;
  int minutes = 0;
  if (sscanf(dayResetTime, "%d:%d", &hours, &minutes) != 2) {
    return 0;
  }

  return static_cast<uint16_t>(constrain(hours, 0, 23) * 60 + constrain(minutes, 0, 59));
}

uint16_t DeviceSettingsStore::dayResetMinutes() const {
  return settings_.dayResetMinutes();
}

void DeviceSettingsStore::load_() {
  Preferences prefs;
  if (!prefs.begin(kNamespace, true)) {
    return;
  }

  settings_.ambientAuto = prefs.getBool(kAmbientAutoKey, false);
  settings_.rewardEnabled = prefs.getBool(kRewardEnabledKey, false);
  settings_.brightness = clampBrightness_(prefs.getUChar(kBrightnessKey, Config::kDefaultBrightnessPercent));
  settings_.weeklyTarget = clampWeeklyTarget_(prefs.getUChar(kWeeklyTargetKey, Config::kDefaultWeeklyMinimum));

  String storedReset = prefs.getString(kDayResetTimeKey, "00:00:00");
  normalizeResetTime_(storedReset, settings_.dayResetTime, sizeof(settings_.dayResetTime));

  String storedName = prefs.getString(kNameKey, "AddOne");
  strncpy(settings_.name, storedName.c_str(), sizeof(settings_.name) - 1);
  settings_.name[sizeof(settings_.name) - 1] = '\0';

  String storedPalette = prefs.getString(kPalettePresetKey, "classic");
  normalizePalette_(storedPalette, settings_.palettePreset, sizeof(settings_.palettePreset));

  String storedPaletteCustom = prefs.getString(kPaletteCustomKey, "{}");
  normalizePaletteCustomJson_(storedPaletteCustom, settings_.paletteCustomJson, sizeof(settings_.paletteCustomJson));

  String storedTimezone = prefs.getString(kTimezoneKey, Config::kDefaultTimezoneIana);
  strncpy(settings_.timezone, storedTimezone.c_str(), sizeof(settings_.timezone) - 1);
  settings_.timezone[sizeof(settings_.timezone) - 1] = '\0';

  settings_.rewardTrigger = parseRewardTrigger_(prefs.getString(kRewardTriggerKey, "daily"));
  settings_.rewardType = parseRewardType_(prefs.getString(kRewardTypeKey, "paint"));
  prefs.end();
}

bool DeviceSettingsStore::normalizeResetTime_(const String& input, char* outValue, size_t outValueSize) {
  int hours = 0;
  int minutes = 0;
  int seconds = 0;

  if (sscanf(input.c_str(), "%d:%d:%d", &hours, &minutes, &seconds) < 2) {
    snprintf(outValue, outValueSize, "%s", "00:00:00");
    return input.isEmpty();
  }

  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59 || seconds < 0 || seconds > 59) {
    return false;
  }

  snprintf(outValue, outValueSize, "%02d:%02d:%02d", hours, minutes, seconds);
  return true;
}

bool DeviceSettingsStore::normalizePalette_(const String& input, char* outValue, size_t outValueSize) {
  const String normalized = input.isEmpty() ? String("classic") : input;
  if (!isSupportedPalette(normalized.c_str())) {
    return false;
  }

  strncpy(outValue, normalized.c_str(), outValueSize - 1);
  outValue[outValueSize - 1] = '\0';
  return true;
}

bool DeviceSettingsStore::normalizePaletteCustomJson_(const String& input, char* outValue, size_t outValueSize) {
  const String normalized = input.isEmpty() ? String("{}") : input;
  DynamicJsonDocument doc(384);
  DeserializationError error = deserializeJson(doc, normalized);
  if (error || !doc.is<JsonObject>()) {
    return false;
  }

  JsonObject object = doc.as<JsonObject>();
  DynamicJsonDocument sanitizedDoc(384);
  JsonObject sanitized = sanitizedDoc.to<JsonObject>();

  const char* keys[] = {"dayOn", "socket", "socketEdge", "weekFail", "weekSuccess"};
  for (const char* key : keys) {
    JsonVariant value = object[key];
    if (value.isNull()) {
      continue;
    }

    const char* color = value.as<const char*>();
    if (!isValidHexColor(color)) {
      return false;
    }

    sanitized[key] = color;
  }

  String output;
  serializeJson(sanitized, output);
  if (output.length() + 1 > outValueSize) {
    return false;
  }

  strncpy(outValue, output.c_str(), outValueSize - 1);
  outValue[outValueSize - 1] = '\0';
  return true;
}

bool DeviceSettingsStore::persist_(const DeviceSettingsState& settings) {
  Preferences prefs;
  if (!prefs.begin(kNamespace, false)) {
    return false;
  }

  // Each answers with the length written: 0 is a failure, or an empty text
  // (older firmware's name or time zone could be one).
  const bool stored = prefs.putBool(kAmbientAutoKey, settings.ambientAuto) &&
                      prefs.putBool(kRewardEnabledKey, settings.rewardEnabled) &&
                      prefs.putUChar(kBrightnessKey, settings.brightness) &&
                      prefs.putUChar(kWeeklyTargetKey, settings.weeklyTarget) &&
                      prefs.putString(kDayResetTimeKey, settings.dayResetTime) &&
                      (prefs.putString(kNameKey, settings.name) || !settings.name[0]) &&
                      prefs.putString(kPaletteCustomKey, settings.paletteCustomJson) &&
                      prefs.putString(kPalettePresetKey, settings.palettePreset) &&
                      (prefs.putString(kTimezoneKey, settings.timezone) || !settings.timezone[0]) &&
                      prefs.putString(kRewardTriggerKey, rewardTriggerName_(settings.rewardTrigger)) &&
                      prefs.putString(kRewardTypeKey, rewardTypeName_(settings.rewardType));
  prefs.end();
  return stored;
}

RewardTrigger DeviceSettingsStore::parseRewardTrigger_(const String& input) {
  return input == "weekly" ? RewardTrigger::Weekly : RewardTrigger::Daily;
}

RewardType DeviceSettingsStore::parseRewardType_(const String& input) {
  return input == "clock" ? RewardType::Clock : RewardType::Paint;
}

const char* DeviceSettingsStore::rewardTriggerName_(RewardTrigger trigger) {
  return trigger == RewardTrigger::Weekly ? "weekly" : "daily";
}

const char* DeviceSettingsStore::rewardTypeName_(RewardType type) {
  return type == RewardType::Clock ? "clock" : "paint";
}

uint8_t DeviceSettingsStore::resolveBrightness(float ambientNormalized01) const {
  const uint8_t manualTarget = map(settings_.brightness, 0, 100, Config::kMinVisibleBrightness, Config::kSafeMaxBrightness);
  if (!settings_.ambientAuto) {
    return manualTarget;
  }

  const uint8_t nightTarget = max<uint8_t>(Config::kMinVisibleBrightness, manualTarget / 4);
  return lerpBrightness(nightTarget, manualTarget, ambientNormalized01);
}
