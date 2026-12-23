#pragma once

#include <Arduino.h>

// Two small NVS flags for hotspot pairing grants (review 6), in their own
// namespace "ao_pair", which a factory reset does not erase (it removes named
// keys in ao_claim and ao_wifi; a full wipe erases everything, flags too).
//
//   owner_rec (u8)  (A) "owner recovery open": set when setup is entered by
//                   the 5 s hold or the owner's command, cleared when the
//                   board leaves setup. A power-on boot with it set goes
//                   straight back into setup with the power-on grant.
//   fr_grant (u32)  (B) one-shot "grant at the next boot": the reset epoch,
//                   written only by performFactoryReset_ for the boot hold and
//                   the owner's cloud command, just before ESP.restart(). The
//                   next boot deletes it (and commits) before anything else.
// The decisions are PairingWiring's; this class only reads and writes.
class PairingBootFlags {
public:
  // Reads owner_rec. Once, early in begin().
  void load();
  bool ownerRecoveryOpen() const { return ownerRecoveryOpen_; }
  // Writes only on a change. False when the write failed.
  bool writeOwnerRecovery(bool open);

  // (B) At boot: whether the key was there, its value, and whether the delete
  // was committed. Call once, before the hotspot can open.
  void takeFactoryGrant(bool& present, uint32_t& value, bool& deleted);
  // (B) From performFactoryReset_ only. False when the write failed.
  bool writeFactoryGrant(uint32_t resetEpoch);

private:
  bool ownerRecoveryOpen_ = false;
  bool loaded_ = false;
};
