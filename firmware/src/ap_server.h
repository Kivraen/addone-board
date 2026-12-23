#pragma once

#include <Arduino.h>
#include <WiFi.h>

#include "board_page.h"
#include "home_page.h"
#include "device_identity.h"
#include "pairing_http.h"
#include "provisioning_contract.h"

// The setup hotspot's HTTP server (AP contract). Not Arduino's WebServer
// (review 7): one connection at a time on a WiFiServer; each loop pass reads
// what has arrived into a PairingHttp::Exchange (pure: head and body into
// fixed buffers, the screen, deadlines from pickup), answers with
// Content-Length and Connection: close, then shuts down its sending side and
// drains (bounded) before closing, so the client gets the answer, never a
// reset. Further connections wait in the listen backlog (4) and their own
// 2 s start when they are picked up. This file only moves bytes and keeps
// time; it routes, scans and builds /info; the pairing endpoints and POST /session (plaintext v1 and
// encrypted v2) are handled by the pure PairingHttp::Endpoint, which feeds
// the one provisioning path (ProvisioningService, via PairingHttp::Board).
// Requests are served from loop() on the Arduino loop task, the one task
// that calls the pairing core. Never logs request bodies.
class ApServer {
public:
  // `opensPage`: phones that join open the board's page by themselves (every
  // name leads to the board). Only for a build without a server: the phone app
  // joins this Wi-Fi itself, and a page popping up would be in its way.
  void begin(DeviceIdentity& identity, PairingHttp::Endpoint& endpoint, BoardPage::Endpoint& page, bool opensPage);
  // The board's web app (home_page.h), served instead of the hotspot while the
  // board is on the home network. Never both: begin() ends it.
  void setHome(HomePage::Endpoint* home) { home_ = home; }
  void openHome(const char* name, const char* address);
  void closeHome();
  bool homeOpen() const { return homeOpen_; }
  // /info's provisioning_state, as the shipped app reads it:
  void noteAttemptAccepted();                   // busy
  void noteJoinFailed(const char* reasonText);  // ready + last_failure_reason, failure flash
  void noteCandidateConnected();                // provisioned; the hotspot stops
  bool consumeFailureVisualPending();
  bool hasCompletedProvisioning() const { return completedProvisioning_; }
  bool isWifiConnected() const;
  bool isRunning() const { return running_; }
  // A request is being read or its answer is still on the way.
  bool hasConnection() const { return connectionOpen_; }
  // The last Wi-Fi join failure, as GET /info reports it ("" when none).
  const char* lastFailureReason() const { return lastFailureReason_; }
  ProvisioningContract::ProvisioningState provisioningState() const { return provisioningState_; }
  void loop();
  void resetForRecovery();
  // Stops the hotspot. The stop listener runs on every stop (review 6, N1:
  // the pairing ends with the hotspot, not one loop later).
  void stop();
  typedef void (*StopListener)(void* context);
  void setStopListener(StopListener listener, void* context) {
    stopListener_ = listener;
    stopContext_ = context;
  }

private:
  void serve_();
  void startNames_();
  void answerNames_();
  void sendToPage_();
  void dispatch_();
  void startClosing_();
  void finishConnection_();
  void send_(int status, const char* contentType, const char* body, size_t length);
  void handleStatusQuery_();
  void buildNetworksJson_(int* visibleNetworkCount = nullptr);  // into networksJson_
  void handleInfo_();
  void handleNetworks_();
  void handleRoot_();
  void sendFromFlash_(const char* contentType, const char* data, size_t length, bool gzip);
  void sendRest_();
  void startUpdate_();
  void readUpdate_();
  void endUpdate_();
  void sendResponse_();
  void handleWifiEvent_(arduino_event_id_t event, arduino_event_info_t info);
  void sendJson_(int statusCode, const String& body);
  String buildInfoJson_();
  const char* describeAuthMode_(wifi_auth_mode_t authMode) const;
  String currentProvisioningStateName_() const;
  const char* describeDisconnectReason_(uint8_t reason) const;

  const DeviceIdentity* identity_ = nullptr;
  PairingHttp::Endpoint* endpoint_ = nullptr;
  BoardPage::Endpoint* page_ = nullptr;
  HomePage::Endpoint* home_ = nullptr;
  bool homeOpen_ = false;
  char homeName_[32] = {};
  char homeAddress_[16] = {};
  PairingHttp::HomeHosts homeHosts_{};
  PairingHttp::Response response_{};
  PairingHttp::Exchange exchange_{};
  WiFiServer listener_{80, 4};
  WiFiClient client_{};
  bool connectionOpen_ = false;
  bool closing_ = false;
  uint32_t closingSinceMs_ = 0;
  size_t drainedBytes_ = 0;
  uint32_t drainForMs_ = 0;
  // The name lookups (HotspotDns); -1: not answered.
  int names_ = -1;
  // The page, sent from flash as the socket takes it (null: nothing left).
  const char* rest_ = nullptr;
  size_t restLength_ = 0;
  uint32_t restSentAtMs_ = 0;
  // A firmware file on its way in.
  uint8_t* updateChunk_ = nullptr;
  size_t updateLeft_ = 0;
  uint32_t updateReadAtMs_ = 0;
  // GET /networks cache (PairingHttp::networksAnswer).
  char networksJson_[PairingHttp::kMaxNetworksJsonBytes + 1] = {};
  size_t networksJsonLength_ = 0;
  // One answer, head and body, sent in one write; wiped after.
  char answer_[PairingHttp::kMaxAnswerHeadBytes + PairingHttp::kMaxAnswerBodyBytes] = {};
  bool networksCached_ = false;
  uint32_t networksCachedAtMs_ = 0;
  StopListener stopListener_ = nullptr;
  void* stopContext_ = nullptr;
  ProvisioningContract::ProvisioningState provisioningState_ = ProvisioningContract::ProvisioningState::Ready;
  bool completedProvisioning_ = false;
  bool failureVisualPending_ = false;
  bool portalStarted_ = false;
  bool running_ = false;
  // Always static text: written from the Wi-Fi event task and read from the
  // loop, so a reader can never see freed memory. "" when none.
  const char* lastFailureReason_ = "";
  wifi_event_id_t wifiEventHandlerId_ = 0;
};
