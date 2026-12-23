#pragma once

#include <stddef.h>
#include <stdint.h>

#include "identity_core.h"

// The decisions the nvs adapter in device_identity.cpp makes, separated from
// nvs so they run on the host. device_identity.cpp only turns esp_err_t into
// NvsResult and calls these.
namespace NvsEvidence {

enum class NvsResult : uint8_t {
  Ok = 0,
  NotFound = 1,       // ESP_ERR_NVS_NOT_FOUND (key or namespace)
  TypeMismatch = 2,   // ESP_ERR_NVS_TYPE_MISMATCH
  InvalidLength = 3,  // ESP_ERR_NVS_INVALID_LENGTH
  OtherError = 4,     // anything else
};

// A read result as the identity store reports it.
IdentityCore::ReadStatus readStatusFor(NvsResult result);

// Opening ao_ident read-only: a namespace that does not exist reads as "not
// found" for every key.
IdentityCore::ReadStatus openStatusFor(NvsResult openResult);

// Whether a key exists in another namespace, whatever its type: the adapter
// tries u8, u32, string and blob reads and passes each result here.
IdentityCore::Evidence presenceFrom(NvsResult openResult, const NvsResult* attempts, size_t attemptCount);

// ao_claim/readyTrack is a Preferences bool (u8): evidence only when true.
IdentityCore::Evidence readyForTrackingFrom(NvsResult openResult, NvsResult readResult, uint8_t value);

} // namespace NvsEvidence
