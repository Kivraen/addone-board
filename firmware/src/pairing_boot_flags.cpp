#include "pairing_boot_flags.h"

#include <Preferences.h>

namespace {
constexpr const char* kNamespace = "ao_pair";
constexpr const char* kOwnerRecoveryKey = "owner_rec";
constexpr const char* kFactoryGrantKey = "fr_grant";
}  // namespace

void PairingBootFlags::load() {
  Preferences prefs;
  // Read-write so the namespace exists; a read-only begin fails until it does.
  if (prefs.begin(kNamespace, false)) {
    ownerRecoveryOpen_ = prefs.getUChar(kOwnerRecoveryKey, 0) == 1;
    prefs.end();
  } else {
    ownerRecoveryOpen_ = false;
  }
  loaded_ = true;
}

bool PairingBootFlags::writeOwnerRecovery(bool open) {
  if (loaded_ && open == ownerRecoveryOpen_) {
    return true;
  }
  Preferences prefs;
  if (!prefs.begin(kNamespace, false)) {
    return false;
  }
  bool ok = false;
  if (open) {
    ok = prefs.putUChar(kOwnerRecoveryKey, 1) == 1;  // putUChar commits
  } else {
    ok = !prefs.isKey(kOwnerRecoveryKey) || prefs.remove(kOwnerRecoveryKey);  // remove commits
  }
  prefs.end();
  if (ok) {
    ownerRecoveryOpen_ = open;
    loaded_ = true;
  }
  return ok;
}

void PairingBootFlags::takeFactoryGrant(bool& present, uint32_t& value, bool& deleted) {
  present = false;
  value = 0;
  deleted = false;
  Preferences prefs;
  if (!prefs.begin(kNamespace, false)) {
    return;
  }
  present = prefs.isKey(kFactoryGrantKey);
  if (present) {
    value = prefs.getULong(kFactoryGrantKey, 0);
    // Delete and commit FIRST: a grant is only ever given for a deletion that
    // reached flash, so one written value gives at most one grant.
    deleted = prefs.remove(kFactoryGrantKey);
  }
  prefs.end();
}

bool PairingBootFlags::writeFactoryGrant(uint32_t resetEpoch) {
  Preferences prefs;
  if (!prefs.begin(kNamespace, false)) {
    return false;
  }
  const bool ok = prefs.putULong(kFactoryGrantKey, resetEpoch) == 4;  // putULong commits
  prefs.end();
  return ok;
}
