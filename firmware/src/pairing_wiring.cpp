#include "pairing_wiring.h"

#include <string.h>

#include "pairing_http.h"

namespace PairingWiring {

using PairingCore::Display;

bool ownerRecoveryForcesSetup(const BootFacts& facts) {
  return facts.ownerRecoveryOpen && !facts.pendingOtaBoot && !facts.pendingClaim &&
         PairingCore::bootMayGrant(facts.reason);
}

BootGrant bootGrant(const BootFacts& facts, bool bootsIntoSetup, bool boardSetUp) {
  if (!bootsIntoSetup) return BootGrant::None;
  if (PairingCore::bootMayGrant(facts.reason)) return BootGrant::PowerOn;
  if (facts.reason == ResetReason::Software && facts.factoryGrantPresent && facts.factoryGrantDeleted &&
      facts.factoryGrantEpoch == facts.resetEpoch && !boardSetUp) {
    return BootGrant::AfterFactoryReset;
  }
  return BootGrant::None;
}

bool pressMayReachCore(bool codeDrawn, uint32_t codeDrawnAtMs, uint32_t downMs) {
  return codeDrawn && static_cast<int32_t>(downMs - codeDrawnAtMs) >= static_cast<int32_t>(PairingCore::kPressGuardMs);
}

Visual chooseVisual(const VisualFacts& facts) {
  switch (facts.display) {
    case Display::Code:
      return facts.codeAvailable ? Visual::Code : Visual::Waiting;
    case Display::Waiting:
      return Visual::Waiting;
    case Display::Interrupted:
      return Visual::Interrupted;
    case Display::Confirmed:
      return Visual::Confirmed;
    case Display::Ready:
      return (!facts.failureFlash && facts.portalReady && facts.hotspotRunning) ? Visual::Ready : Visual::Recovery;
    case Display::Idle:
    default:
      return Visual::Recovery;
  }
}

void Controller::forgetDrawn_() {
  codeDrawn_ = false;
  codeDrawnAtMs_ = 0;
  PairingCore::wipe(drawnDigits_, sizeof(drawnDigits_));
}

BootGrant Controller::boot(const BootFacts& facts, bool bootsIntoSetup, bool boardSetUp) {
  if (!bootsIntoSetup) return BootGrant::None;
  forgetDrawn_();
  port_.dropTimedReleases();
  const BootGrant decision = bootGrant(facts, bootsIntoSetup, boardSetUp);
  bool granted = false;
  if (decision == BootGrant::AfterFactoryReset) {
    granted = core_.grantAfterFactoryReset();
  } else {
    // Also for None: the core's one boot decision is taken (and refused).
    granted = core_.grantFromBoot(facts.reason) && decision == BootGrant::PowerOn;
  }
  if (!granted) {
    core_.enterSetupWithoutGrant();
    port_.log("Pairing: boot into setup: no grant");
    return BootGrant::None;
  }
  port_.log(decision == BootGrant::AfterFactoryReset ? "Pairing: boot after a factory reset: pair budget granted"
                                                     : "Pairing: boot into setup: pair budget granted");
  return decision;
}

void Controller::enteredSetup(Entry entry) {
  forgetDrawn_();
  pairingSeen_ = false;  // one from weeks ago must not swallow the press that cancels
  port_.dropTimedReleases();  // a release from before setup never reaches the core
  switch (entry) {
    case Entry::HoldFromTracking:
      port_.log(core_.grantOnEnteringSetup() ? "Pairing: setup entered by the 5 s hold: pair budget granted"
                                             : "Pairing: setup entered by the 5 s hold: no grant (setup already open)");
      port_.writeOwnerRecovery(true);
      return;
    case Entry::OwnerCommand:
      core_.grantFromOwnerCommand();
      port_.log("Pairing: setup entered by the owner's command: pair budget granted");
      port_.writeOwnerRecovery(true);
      return;
    case Entry::Other:
    default:
      core_.enterSetupWithoutGrant();
      port_.log("Pairing: setup entered without a grant");
      return;
  }
}

void Controller::leftSetup() {
  core_.leaveSetup();
  forgetDrawn_();
  port_.dropShortPresses();
  port_.dropTimedReleases();
  port_.ignoreHeldPress();
  port_.writeOwnerRecovery(false);
}

void Controller::hotspotStopped() {
  core_.cancel();
  forgetDrawn_();
}

void Controller::provisioningAccepted() {
  core_.cancel();
  forgetDrawn_();
  port_.writeOwnerRecovery(false);
  port_.log("Pairing: a setup attempt was accepted: pair budget spent");
}

bool Controller::setupTick(uint32_t longHoldMs, uint32_t nowMs) {
  // In setup a short press confirms the code on the LEDs; without a pairing it
  // is reported to the caller. Counted presses are dropped so none reaches
  // another state later.
  if (core_.hasActivePairing()) {
    pairingSeen_ = true;
    pairingSeenAtMs_ = nowMs;
  }
  bool freePress = false;
  port_.dropShortPresses();
  uint32_t downMs = 0;
  uint32_t upMs = 0;
  while (port_.takeTimedRelease(downMs, upMs)) {
    if (PairingHttp::classifyRelease(downMs, upMs, longHoldMs) != PairingHttp::Release::Short) {
      continue;  // 1.5 s to the hold: no press; a hold never reaches the core
    }
    if (!core_.hasActivePairing() &&
        (!pairingSeen_ ||
         static_cast<int32_t>(downMs - pairingSeenAtMs_) >= static_cast<int32_t>(PairingCore::kPressGuardMs))) {
      freePress = true;
      continue;
    }
    if (!pressMayReachCore(codeDrawn_, codeDrawnAtMs_, downMs)) {
      port_.log("Pairing: press ignored (the code was not on the LEDs for 2 s)");
      continue;
    }
    if (core_.press(downMs, upMs) == PairingCore::PressResult::Confirmed) {
      port_.log("Pairing: confirmed by the button.");
    }
  }
  return freePress;
}

Visual Controller::visual(bool failureFlash,
                          bool portalReady,
                          bool hotspotRunning,
                          uint8_t digits[PairingCore::kCodeDigits]) {
  PairingCore::wipe(digits, PairingCore::kCodeDigits);
  VisualFacts facts;
  facts.display = core_.display();
  facts.failureFlash = failureFlash;
  facts.portalReady = portalReady;
  facts.hotspotRunning = hotspotRunning;
  if (facts.display == Display::Code) {
    uint32_t code = 0;
    facts.codeAvailable = core_.shownCode(code) && PairingHttp::codeDigits(code, digits);
    code = 0;
    if (!facts.codeAvailable) PairingCore::wipe(digits, PairingCore::kCodeDigits);
  }
  return chooseVisual(facts);
}

void Controller::drawn(Visual visual, uint32_t nowMs, const uint8_t digits[PairingCore::kCodeDigits]) {
  if (visual != Visual::Code) {
    forgetDrawn_();
    return;
  }
  // A different code (a stalled loop that never drew the "interrupted"
  // pattern in between) starts its own guard.
  if (!codeDrawn_ || memcmp(drawnDigits_, digits, sizeof(drawnDigits_)) != 0) {
    codeDrawn_ = true;
    codeDrawnAtMs_ = nowMs;
    memcpy(drawnDigits_, digits, sizeof(drawnDigits_));
  }
}

}  // namespace PairingWiring
