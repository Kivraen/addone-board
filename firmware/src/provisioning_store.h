#pragma once

#include <Preferences.h>

#include "provisioning_contract.h"

class ProvisioningStore {
public:
  void begin();
  // The claim keys and readyTrack. The candidate, its minute counter and
  // ao_wifi belong to ProvisioningService::eraseAll().
  void clearAllUserState();
  uint32_t incrementResetEpoch();
  uint32_t resetEpoch() const;
  bool hasPendingClaim() const;
  bool isReadyForTracking() const;
  void markReadyForTracking();

  // A board set up over USB with no account and no server (setup_local). Its
  // own flag, never readyTrack: that one says an account owns the board, and
  // it decides which identity the board uses (IdentityCore).
  bool isStandalone() const;
  bool markStandalone(int32_t startDay);
  // An account took the board over. The start day stays until the server has
  // it: the days before the account count from it.
  void endStandalone();
  int32_t localStartDay() const;  // DayLog::kNoDate: none
  void forgetLocalStartDay();

private:
  static constexpr const char* kNamespace = "ao_claim";
  static constexpr const char* kClaimTokenKey = "claimToken";
  static constexpr const char* kHardwareProfileHintKey = "hwProfile";
  static constexpr const char* kOnboardingSessionIdKey = "sessionId";
  static constexpr const char* kReadyForTrackingKey = "readyTrack";
  static constexpr const char* kResetEpochKey = "resetEpoch";

  static constexpr const char* kLocalNamespace = "ao_local";
  static constexpr const char* kStandaloneKey = "on";
  static constexpr const char* kStartDayKey = "start";
};
