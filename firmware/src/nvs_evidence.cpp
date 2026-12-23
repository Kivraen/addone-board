#include "nvs_evidence.h"

namespace NvsEvidence {

using IdentityCore::Evidence;
using IdentityCore::ReadStatus;

ReadStatus readStatusFor(NvsResult result) {
  switch (result) {
    case NvsResult::Ok:
      return ReadStatus::Ok;
    case NvsResult::NotFound:
      return ReadStatus::NotFound;
    case NvsResult::TypeMismatch:
    case NvsResult::InvalidLength:
      return ReadStatus::WrongSize;
    case NvsResult::OtherError:
    default:
      return ReadStatus::Error;
  }
}

ReadStatus openStatusFor(NvsResult openResult) {
  if (openResult == NvsResult::Ok) {
    return ReadStatus::Ok;
  }
  return openResult == NvsResult::NotFound ? ReadStatus::NotFound : ReadStatus::Error;
}

Evidence presenceFrom(NvsResult openResult, const NvsResult* attempts, size_t attemptCount) {
  if (openResult == NvsResult::NotFound) {
    return Evidence::Absent;
  }
  if (openResult != NvsResult::Ok || !attempts) {
    return Evidence::Error;
  }
  Evidence result = Evidence::Absent;
  for (size_t index = 0; index < attemptCount; ++index) {
    const NvsResult attempt = attempts[index];
    // "Type mismatch" or "invalid length" means the key exists with another
    // type or size: it exists. (Counting it present is the safer reading: it
    // can only move a board away from a new AK_ ID.)
    if (attempt == NvsResult::Ok || attempt == NvsResult::TypeMismatch || attempt == NvsResult::InvalidLength) {
      return Evidence::Present;
    }
    if (attempt == NvsResult::OtherError) {
      result = Evidence::Error;
    }
  }
  return result;
}

Evidence readyForTrackingFrom(NvsResult openResult, NvsResult readResult, uint8_t value) {
  if (openResult == NvsResult::NotFound) {
    return Evidence::Absent;
  }
  if (openResult != NvsResult::Ok) {
    return Evidence::Error;
  }
  if (readResult == NvsResult::Ok) {
    return value != 0 ? Evidence::Present : Evidence::Absent;
  }
  if (readResult == NvsResult::NotFound) {
    return Evidence::Absent;
  }
  return Evidence::Error;
}

} // namespace NvsEvidence
