#include "provisioning_store.h"

#include "day_log.h"

#include <Arduino.h>

void ProvisioningStore::begin() {}

void ProvisioningStore::clearAllUserState() {
  Preferences prefs;
  prefs.begin(kNamespace, false);
  prefs.remove(kClaimTokenKey);
  prefs.remove(kHardwareProfileHintKey);
  prefs.remove(kOnboardingSessionIdKey);
  prefs.remove(kReadyForTrackingKey);
  prefs.end();
  prefs.begin(kLocalNamespace, false);
  prefs.clear();
  prefs.end();
}

uint32_t ProvisioningStore::incrementResetEpoch() {
  Preferences prefs;
  prefs.begin(kNamespace, false);
  const uint32_t nextEpoch = prefs.getULong(kResetEpochKey, 0) + 1;
  prefs.putULong(kResetEpochKey, nextEpoch);
  prefs.end();
  return nextEpoch;
}

uint32_t ProvisioningStore::resetEpoch() const {
  Preferences prefs;
  prefs.begin(kNamespace, true);
  const uint32_t epoch = prefs.getULong(kResetEpochKey, 0);
  prefs.end();
  return epoch;
}

bool ProvisioningStore::hasPendingClaim() const {
  Preferences prefs;
  prefs.begin(kNamespace, true);
  const bool hasClaim = prefs.isKey(kClaimTokenKey) && prefs.isKey(kOnboardingSessionIdKey);
  prefs.end();
  return hasClaim;
}

bool ProvisioningStore::isReadyForTracking() const {
  Preferences prefs;
  prefs.begin(kNamespace, true);
  const bool ready = prefs.getBool(kReadyForTrackingKey, false);
  prefs.end();
  return ready;
}

void ProvisioningStore::markReadyForTracking() {
  Preferences prefs;
  prefs.begin(kNamespace, false);
  prefs.putBool(kReadyForTrackingKey, true);
  prefs.end();
}

bool ProvisioningStore::isStandalone() const {
  Preferences prefs;
  prefs.begin(kLocalNamespace, true);
  const bool standalone = prefs.getBool(kStandaloneKey, false);
  prefs.end();
  return standalone;
}

bool ProvisioningStore::markStandalone(int32_t startDay) {
  Preferences prefs;
  if (!prefs.begin(kLocalNamespace, false)) return false;
  // The flag last: a board is never standalone without its start day.
  const bool saved = prefs.putInt(kStartDayKey, startDay) > 0 && prefs.putBool(kStandaloneKey, true) > 0;
  prefs.end();
  return saved;
}

void ProvisioningStore::endStandalone() {
  Preferences prefs;
  prefs.begin(kLocalNamespace, false);
  prefs.remove(kStandaloneKey);
  prefs.end();
}

int32_t ProvisioningStore::localStartDay() const {
  Preferences prefs;
  prefs.begin(kLocalNamespace, true);
  const int32_t day = prefs.getInt(kStartDayKey, DayLog::kNoDate);
  prefs.end();
  return day;
}

void ProvisioningStore::forgetLocalStartDay() {
  Preferences prefs;
  prefs.begin(kLocalNamespace, false);
  prefs.remove(kStartDayKey);
  prefs.end();
}
