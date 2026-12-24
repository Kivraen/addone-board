#pragma once

// The security-critical wiring of hotspot pairing (review 6, S4): which grant
// fires for each entry into setup, that every exit and every hotspot stop
// ends the pairing, which button releases reach the core, and what the LEDs
// show. Pure C++ (host-tested, firmware/test/host/pairing_http_host_tests.cpp,
// against the real PairingCore::Core); FirmwareApp only calls it and
// implements the Port. Every call runs on the Arduino loop task.
//
// Grants (design 3.2, review 6):
//   - boot straight into setup after a power-on or external reset;
//   - boot after a power-on reset with the "owner recovery open" flag set
//     (A): the board goes straight back into setup and grants as above;
//   - the first boot after a factory reset started by the boot hold or the
//     owner's cloud command (B): a one-shot flag, see bootGrant();
//   - the 5 s hold that enters setup from tracking;
//   - the owner's enter_wifi_recovery cloud command.
// Nothing else grants: not a hold in setup, not a reopened hotspot, not a
// reconnect escalation, not an accepted USB attempt, not the setup tick.

#include <stddef.h>
#include <stdint.h>

#include "pairing_core.h"

namespace PairingWiring {

using PairingCore::ResetReason;

// How the board entered setup at runtime (enterState_).
enum class Entry : uint8_t {
  HoldFromTracking = 0,  // the 5 s hold in Tracking, Reward or TimeInvalid
  OwnerCommand,          // the owner's enter_wifi_recovery cloud command
  Other,                 // reconnect escalation, an accepted USB attempt, anything else
};

// The board's side (FirmwareApp).
class Port {
public:
  virtual ~Port() {}
  // ButtonInput::consumeTimedRelease.
  virtual bool takeTimedRelease(uint32_t& downMs, uint32_t& upMs) = 0;
  // Drop every counted short press / every timed release.
  virtual void dropShortPresses() = 0;
  virtual void dropTimedReleases() = 0;
  // A press still held now counts for nothing when it is released (N4).
  virtual void ignoreHeldPress() = 0;
  // The NVS "owner recovery open" byte (A). Written only when it changes.
  virtual void writeOwnerRecovery(bool open) = 0;
  // Static text only.
  virtual void log(const char* text) = 0;
};

// --- Boot ------------------------------------------------------------------------

struct BootFacts {
  ResetReason reason = ResetReason::Unknown;
  bool pendingOtaBoot = false;
  // An attempt (claim) is pending: its candidate join resumes at boot.
  bool pendingClaim = false;
  // (A) the flag as read at boot.
  bool ownerRecoveryOpen = false;
  // (B) the one-shot flag: whether it was there, its value, and whether it
  // was removed and committed before anything else read it.
  bool factoryGrantPresent = false;
  uint32_t factoryGrantEpoch = 0;
  bool factoryGrantDeleted = false;
  uint32_t resetEpoch = 0;  // ProvisioningStore::resetEpoch() after the resumed-erase check
};

// (A) The flag sends this boot straight into setup: a power-on (or external)
// reset, not while an update waits for its boot check, and not while an
// attempt is pending (its resumed candidate join keeps the radio; the
// board is in setup for it anyway, without reopening the hotspot).
bool ownerRecoveryForcesSetup(const BootFacts& facts);

enum class BootGrant : uint8_t { None = 0, PowerOn, AfterFactoryReset };
// Which grant the boot gives. PowerOn: the board boots into setup after a
// power-on or external reset. AfterFactoryReset: the board boots into setup,
// is not set up, the reset reason is a software reset, and the one-shot flag
// was there, was deleted (and committed) first, and holds this reset epoch.
BootGrant bootGrant(const BootFacts& facts, bool bootsIntoSetup, bool boardSetUp);

// --- Button ---------------------------------------------------------------------

// S2: a short release reaches the core only when the code has been DRAWN on
// the LEDs and the button went down at least kPressGuardMs after that.
bool pressMayReachCore(bool codeDrawn, uint32_t codeDrawnAtMs, uint32_t downMs);

// --- LEDs -----------------------------------------------------------------------

enum class Visual : uint8_t { Recovery = 0, Ready, Waiting, Interrupted, Code, Confirmed };
struct VisualFacts {
  PairingCore::Display display = PairingCore::Display::Idle;
  bool codeAvailable = false;  // shownCode() gave a code
  bool failureFlash = false;
  bool portalReady = false;    // the setup visual stage is PortalReady
  bool hotspotRunning = false;
};
// Code only with a code from shownCode() (else Waiting); Waiting, Interrupted
// and Confirmed always; Ready only on the ready hotspot without a failure
// flash; everything else keeps the setup look (Recovery).
Visual chooseVisual(const VisualFacts& facts);

// --- The wiring -----------------------------------------------------------------

class Controller {
public:
  Controller(PairingCore::Core& core, Port& port) : core_(core), port_(port) { forgetDrawn_(); }

  // begin(), after the state decision. Gives the boot's grant, or opens setup
  // without one; nothing when the board does not boot into setup (it leaves
  // setup through leftSetup()).
  BootGrant boot(const BootFacts& facts, bool bootsIntoSetup, bool boardSetUp);
  // Entering SetupRecovery from another state.
  void enteredSetup(Entry entry);
  // Leaving SetupRecovery, on every path (claimed, idle return, a USB attempt
  // back on the saved network, ...): the pairing ends, the budget is spent,
  // presses are dropped, the press still held is ignored, flag (A) cleared.
  void leftSetup();
  // ApServer::stop() (N1): any pairing ends and the budget is spent.
  void hotspotStopped();
  // Any provisioning attempt accepted (USB, plaintext v1, paired) (N10).
  // Also clears flag (A): the owner's recovery has handed over to the attempt.
  void provisioningAccepted();
  // Every setup tick, before the LEDs: drops counted presses; a Short timed
  // release reaches the core only through pressMayReachCore(). Never grants.
  // True for a short press that belongs to no pairing: none is running, and
  // the last one ended at least kPressGuardMs before the button went down, so
  // a press meant for a code that just went away does nothing.
  bool setupTick(uint32_t longHoldMs, uint32_t nowMs);
  // What to draw now; `digits` is filled for Code.
  Visual visual(bool failureFlash, bool portalReady, bool hotspotRunning, uint8_t digits[PairingCore::kCodeDigits]);
  // After the LEDs drew `visual` at `nowMs` (S2: the first draw of a code).
  void drawn(Visual visual, uint32_t nowMs, const uint8_t digits[PairingCore::kCodeDigits]);

  bool codeDrawn() const { return codeDrawn_; }
  uint32_t codeDrawnAtMs() const { return codeDrawnAtMs_; }

private:
  void forgetDrawn_();

  PairingCore::Core& core_;
  Port& port_;
  bool codeDrawn_ = false;
  uint32_t codeDrawnAtMs_ = 0;
  bool pairingSeen_ = false;
  uint32_t pairingSeenAtMs_ = 0;
  uint8_t drawnDigits_[PairingCore::kCodeDigits];
};

}  // namespace PairingWiring
