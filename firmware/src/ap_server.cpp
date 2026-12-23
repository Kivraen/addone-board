#include "ap_server.h"

#include <WiFi.h>
#include <errno.h>
#include <new>
#include <lwip/sockets.h>

#if !defined(ADDONE_SMALL_SLOT)
#include "board_page_html.h"
#endif
#include "config.h"
#include "hotspot_dns.h"
#if defined(ADDONE_HOME_NETWORK)
#include "home_page_html.h"
#include "home_wifi_js.h"
#endif

namespace {
// JSON string body for a short text (/info fields): PairingHttp's escaping.
String escapeJson(const String& input) {
  const size_t capacity = input.length() * 6 + 1;
  char* buffer = static_cast<char*>(malloc(capacity));
  if (!buffer) {
    return String();
  }
  size_t at = 0;
  buffer[0] = '\0';
  PairingHttp::appendJsonEscaped(buffer, capacity, at, input.c_str(), input.length());
  String output(buffer);
  free(buffer);
  return output;
}

} // namespace

// --- One connection at a time: bytes in, bytes out (parsing is PairingHttp's) -----

namespace {
constexpr uint32_t kCloseDrainMs = 500;     // after the answer: wait this long for the client's FIN
constexpr size_t kCloseDrainBytes = 4096;   // and read at most this much it still sends
constexpr int kReadsPerPass = 4;
constexpr uint32_t kSpareMs = 300;          // a connection with nothing to say, while another waits
constexpr uint32_t kPageStallMs = 5000;     // the page: no byte taken for this long ends it
constexpr size_t kUpdateChunkBytes = 4096;  // one flash sector
constexpr uint32_t kUpdateStallMs = 10000;  // a firmware file: no byte for this long ends it
constexpr uint32_t kUpdateDrainMs = 20000;  // after a refused file: let the sender finish and read why
}  // namespace

void ApServer::serve_() {
  if (!connectionOpen_) {
    client_ = listener_.available();  // the next one in the backlog, if any
    // The descriptor, not WiFiClient's bool: that calls connected(), which
    // does a zero-byte recv and then reads errno. With the request already
    // waiting the recv returns 0 and errno is whatever the PREVIOUS
    // connection's close left (ENOTCONN / ECONNRESET), so a connection that
    // arrives right behind another was dropped unread and reset (seen on the
    // bench: /pair straight after /info, /pair/reveal straight after /pair).
    if (client_.fd() < 0) {
      return;
    }
    connectionOpen_ = true;
    closing_ = false;
    exchange_.begin(millis(), homeOpen_ ? &homeHosts_ : nullptr);  // the 2 s count from pickup
  }

  if (rest_) {
    sendRest_();
    return;
  }
  if (updateChunk_) {
    readUpdate_();
    return;
  }

  if (closing_) {
    // Our answer is out and our side is shut: read (and drop) what the client
    // still sends until it closes, so closing never resets the connection.
    const int fd = client_.fd();
    uint8_t scratch[128];
    for (int i = 0; i < kReadsPerPass && fd >= 0; ++i) {
      const int got = recv(fd, scratch, sizeof(scratch), MSG_DONTWAIT);
      if (got > 0) {
        drainedBytes_ += static_cast<size_t>(got);
        continue;
      }
      if (got == 0 || (errno != EWOULDBLOCK && errno != EAGAIN)) {
        finishConnection_();  // the client closed (or the socket failed)
        return;
      }
      break;
    }
    if (fd < 0 || millis() - closingSinceMs_ >= drainForMs_ ||
        (drainForMs_ == kCloseDrainMs && drainedBytes_ >= kCloseDrainBytes)) {
      finishConnection_();
    }
    return;
  }

  // Consume what has arrived straight from the socket into the exchange's
  // fixed buffers, never more than it has room for. Not WiFiClient::read():
  // its receive buffer is a heap block freed unwiped (a v1 password would
  // linger there). lwIP's own packet buffers cannot be wiped.
  const int fd = client_.fd();
  if (fd < 0) {
    finishConnection_();
    return;
  }
  for (int i = 0; i < kReadsPerPass; ++i) {
    const size_t room = exchange_.spaceLength();
    if (room == 0) {
      break;
    }
    const int got = recv(fd, exchange_.space(), room, MSG_DONTWAIT);
    if (got > 0) {
      exchange_.received(static_cast<size_t>(got), millis());
      continue;
    }
    if (got == 0 || (errno != EWOULDBLOCK && errno != EAGAIN)) {
      finishConnection_();  // the client closed (or the socket failed) before a whole request
      return;
    }
    break;
  }
  if (exchange_.takeContinue()) {
    send(fd, PairingHttp::kContinueResponse, strlen(PairingHttp::kContinueResponse), MSG_DONTWAIT);
  }
  // Browsers open spare connections and say nothing on them. One at a time, each
  // would hold the next request up for the whole 2 s.
  if (exchange_.silentFor(kSpareMs, millis()) && listener_.hasClient()) {
    finishConnection_();
    return;
  }
  exchange_.tick(millis());

  switch (exchange_.phase()) {
    case PairingHttp::Exchange::Phase::Ready:
      dispatch_();
      if (!rest_) {
        startClosing_();
      }
      return;
    case PairingHttp::Exchange::Phase::Stream:
      startUpdate_();
      return;
    case PairingHttp::Exchange::Phase::Refused:
      exchange_.refusal(response_);
      if (names_ >= 0 && response_.status == 404) {
        sendToPage_();  // what a phone asks for to see whether there is internet
        startClosing_();
        return;
      }
      Serial.printf("AP request refused: %d\n", response_.status);
      sendResponse_();
      startClosing_();
      return;
    case PairingHttp::Exchange::Phase::Head:
    case PairingHttp::Exchange::Phase::Body:
      return;
    case PairingHttp::Exchange::Phase::Idle:
    default:
      finishConnection_();
      return;
  }
}

// --- Phones open the page by themselves (hotspot_dns.h) ---------------------------

void ApServer::startNames_() {
  names_ = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
  if (names_ < 0) {
    Serial.println("The page will not open by itself: no socket.");
    return;
  }
  sockaddr_in here = {};
  here.sin_family = AF_INET;
  here.sin_port = htons(HotspotDns::kPort);
  here.sin_addr.s_addr = htonl(INADDR_ANY);
  if (bind(names_, reinterpret_cast<sockaddr*>(&here), sizeof(here)) != 0) {
    Serial.printf("The page will not open by itself: error %d.\n", errno);
    close(names_);
    names_ = -1;
  }
}

void ApServer::answerNames_() {
  static uint8_t query[HotspotDns::kMaxQueryBytes];
  static uint8_t answer[HotspotDns::kMaxAnswerBytes];
  const IPAddress ip = WiFi.softAPIP();
  const uint8_t address[4] = {ip[0], ip[1], ip[2], ip[3]};
  for (int i = 0; i < kReadsPerPass; ++i) {
    sockaddr_in from = {};
    socklen_t fromLength = sizeof(from);
    const int got = recvfrom(names_, query, sizeof(query), MSG_DONTWAIT, reinterpret_cast<sockaddr*>(&from), &fromLength);
    if (got <= 0) {
      return;
    }
    const size_t length = HotspotDns::answer(query, static_cast<size_t>(got), address, answer);
    if (length > 0) {
      sendto(names_, answer, length, MSG_DONTWAIT, reinterpret_cast<sockaddr*>(&from), fromLength);
    }
  }
}

void ApServer::sendToPage_() {
  static const char kAnswer[] =
      "HTTP/1.1 302 Found\r\nLocation: http://192.168.4.1/\r\nCache-Control: no-store\r\n"
      "Content-Length: 0\r\nConnection: close\r\n\r\n";
  if (client_.fd() >= 0) {
    send(client_.fd(), kAnswer, sizeof(kAnswer) - 1, MSG_DONTWAIT);
  }
}

void ApServer::dispatch_() {
  switch (exchange_.route()) {
    case PairingHttp::Route::Root:
      handleRoot_();
      return;
    case PairingHttp::Route::Info:
      handleInfo_();
      return;
    case PairingHttp::Route::Networks:
      handleNetworks_();
      return;
    case PairingHttp::Route::Status:
      handleStatusQuery_();
      return;
    case PairingHttp::Route::Pair:
      endpoint_->pair(exchange_.body(), exchange_.bodyLength(), response_);
      break;
    case PairingHttp::Route::Reveal:
      endpoint_->reveal(exchange_.body(), exchange_.bodyLength(), response_);
      break;
    case PairingHttp::Route::Session:
      // Plaintext v1 (only on a set-up board) or encrypted v2. Never logged.
      endpoint_->session(exchange_.body(), exchange_.bodyLength(), response_);
      break;
    case PairingHttp::Route::LocalInfo:
      page_->info(response_);
      break;
    case PairingHttp::Route::LocalSetup:
      page_->setUp(exchange_.body(), exchange_.bodyLength(), response_);
      break;
#if defined(ADDONE_HOME_NETWORK)
    case PairingHttp::Route::LocalScript:
      sendFromFlash_("text/javascript", reinterpret_cast<const char*>(HomePage::kWifiJs), sizeof(HomePage::kWifiJs), true);
      return;
#endif
    case PairingHttp::Route::LocalLeave:
      if (home_) {
        home_->leaveNetwork(response_);
      } else {
        PairingHttp::refuseRequest(PairingHttp::Route::None, 404, "not_found", response_);
      }
      break;
    default:
      if (homeOpen_ && PairingHttp::isHomeRoute(exchange_.route())) {
        home_->handle(exchange_.route(), exchange_.key(), exchange_.keyLength(), exchange_.body(),
                      exchange_.bodyLength(), response_);
      } else {
        PairingHttp::refuseRequest(PairingHttp::Route::None, 404, "not_found", response_);
      }
      break;
  }
  sendResponse_();
}

void ApServer::handleStatusQuery_() {
  const char* pairId = nullptr;
  const char* nonce = nullptr;
  size_t pairIdLength = 0;
  size_t nonceLength = 0;
  if (!PairingHttp::parseStatusQuery(exchange_.query(), exchange_.queryLength(), pairId, pairIdLength, nonce,
                                     nonceLength)) {
    pairId = nullptr;  // answered pair_bad_request below
    nonce = nullptr;
  }
  endpoint_->status(pairId, pairIdLength, nonce, nonceLength, response_);
  sendResponse_();
}

void ApServer::startClosing_() {
  exchange_.end();  // head and body wiped
  const int fd = client_.fd();
  if (fd >= 0) {
    shutdown(fd, SHUT_WR);  // the answer is complete: FIN after it
  }
  closing_ = true;
  closingSinceMs_ = millis();
  drainedBytes_ = 0;
  drainForMs_ = kCloseDrainMs;
}

void ApServer::sendRest_() {
  const int sent = send(client_.fd(), rest_, restLength_, MSG_DONTWAIT);
  if (sent > 0) {
    rest_ += sent;
    restLength_ -= static_cast<size_t>(sent);
    restSentAtMs_ = millis();
  }
  const bool failed = sent < 0 && errno != EWOULDBLOCK && errno != EAGAIN;
  if (restLength_ == 0 || failed || millis() - restSentAtMs_ >= kPageStallMs) {
    rest_ = nullptr;
    startClosing_();
  }
}

// --- A firmware file (LocalUpdate), read straight from the socket into flash ------

void ApServer::startUpdate_() {
  updateLeft_ = exchange_.streamLength() - exchange_.bodyLength();
  updateReadAtMs_ = millis();
  if (page_->updateStart(exchange_.streamLength(), response_)) {
    updateChunk_ = static_cast<uint8_t*>(malloc(kUpdateChunkBytes));
    if (updateChunk_ &&
        (exchange_.bodyLength() == 0 ||
         page_->updateReceive(reinterpret_cast<const uint8_t*>(exchange_.body()), exchange_.bodyLength(), response_))) {
      return;
    }
    if (!updateChunk_) {
      page_->updateDropped();
      PairingHttp::refuseRequest(PairingHttp::Route::LocalUpdate, 503, "not_available", response_);
    }
  }
  endUpdate_();
}

void ApServer::readUpdate_() {
  const int fd = client_.fd();
  for (int i = 0; i < kReadsPerPass && updateLeft_ > 0; ++i) {
    const int got = recv(fd, updateChunk_, updateLeft_ < kUpdateChunkBytes ? updateLeft_ : kUpdateChunkBytes, MSG_DONTWAIT);
    if (got > 0) {
      updateReadAtMs_ = millis();
      updateLeft_ -= static_cast<size_t>(got);
      if (!page_->updateReceive(updateChunk_, static_cast<size_t>(got), response_)) {
        endUpdate_();
        return;
      }
      continue;
    }
    const bool gone = got == 0 || (errno != EWOULDBLOCK && errno != EAGAIN);
    if (gone || millis() - updateReadAtMs_ >= kUpdateStallMs) {
      Serial.println("Firmware file: the sender went away.");
      finishConnection_();  // drops the file
      return;
    }
    return;
  }
  if (updateLeft_ == 0) {
    page_->updateFinish(response_);
    endUpdate_();
  }
}

void ApServer::endUpdate_() {
  Serial.printf("Firmware file: %s\n", response_.status == 200 ? "received, waiting for the button" : response_.body);
  free(updateChunk_);
  updateChunk_ = nullptr;
  sendResponse_();
  startClosing_();
  if (updateLeft_ > 0) {
    drainForMs_ = kUpdateDrainMs;
  }
}

void ApServer::finishConnection_() {
  exchange_.end();
  if (updateChunk_) {
    free(updateChunk_);
    updateChunk_ = nullptr;
    page_->updateDropped();
  }
  rest_ = nullptr;
  client_.stop();
  client_ = WiFiClient();
  connectionOpen_ = false;
  closing_ = false;
}

void ApServer::send_(int status, const char* contentType, const char* body, size_t length) {
  // Head and body in ONE non-blocking send. Every answer is at most
  // kMaxAnswerHeadBytes + kMaxAnswerBodyBytes (3.2 KB), below lwIP's 5,760-byte
  // send buffer on a fresh connection, so it never waits on a slow reader
  // (WiFiClient::write could wait 10 x 1 s).
  if (length > PairingHttp::kMaxAnswerBodyBytes) {
    static const char kTooBig[] = "{\"error\":\"internal\"}";
    status = 500;
    contentType = "application/json";
    body = kTooBig;
    length = sizeof(kTooBig) - 1;
  }
  const size_t headLength = PairingHttp::formatResponseHead(answer_, PairingHttp::kMaxAnswerHeadBytes, status,
                                                            contentType, length);
  const int fd = client_.fd();
  if (headLength == 0 || fd < 0) {
    return;
  }
  if (length > 0) {
    memcpy(answer_ + headLength, body, length);
  }
  const size_t total = headLength + length;
  const int sent = send(fd, answer_, total, MSG_DONTWAIT);
  if (sent < 0 || static_cast<size_t>(sent) != total) {
    Serial.println("AP answer not fully sent.");
  }
  memset(answer_, 0, total);
}

void ApServer::begin(DeviceIdentity& identity, PairingHttp::Endpoint& endpoint, BoardPage::Endpoint& page,
                     bool opensPage) {
  closeHome();
  identity_ = &identity;
  endpoint_ = &endpoint;
  page_ = &page;
  provisioningState_ = ProvisioningContract::ProvisioningState::Ready;
  completedProvisioning_ = false;
  failureVisualPending_ = false;
  lastFailureReason_ = "";

  // No WiFi.persistent(true): the firmware keeps the saved network itself
  // (ao_wifi) and a candidate never reaches the ESP-IDF store (design 2.5).
  WiFi.disconnect(false, false);
  delay(100);
  WiFi.mode(WIFI_AP_STA);
  WiFi.setScanMethod(WIFI_ALL_CHANNEL_SCAN);
  WiFi.setMinSecurity(WIFI_AUTH_OPEN);
  delay(100);
  // The radio is on now: create the identity before the hotspot takes its name
  // from the ID (design 2, "ensure()"). Never changes the Wi-Fi mode.
  if (!identity.ensure() && !identity.isMacMode()) {
    Serial.printf("Board identity not available (%s); setup cannot complete on this boot.\n", identity.stateName());
  }
  if (!wifiEventHandlerId_) {
    wifiEventHandlerId_ = WiFi.onEvent([this](arduino_event_id_t event, arduino_event_info_t info) {
      handleWifiEvent_(event, info);
    });
  }
  WiFi.softAP(identity_->apSsid().c_str(), nullptr, 1, false, 4);

  networksCached_ = false;
  networksJsonLength_ = 0;
  listener_.begin();
  listener_.setNoDelay(true);
  if (opensPage) {
    startNames_();
  }

  running_ = true;
  portalStarted_ = true;

  Serial.printf("AP server started on %s\n", identity_->apSsid().c_str());
  Serial.printf("AP IP: %s\n", WiFi.softAPIP().toString().c_str());
}

void ApServer::openHome(const char* name, const char* address) {
  if (running_ || homeOpen_ || !home_) {
    return;
  }
  snprintf(homeName_, sizeof(homeName_), "%s", name);
  snprintf(homeAddress_, sizeof(homeAddress_), "%s", address);
  homeHosts_.name = homeName_;
  homeHosts_.address = homeAddress_;
  listener_.begin();
  listener_.setNoDelay(true);
  homeOpen_ = true;
  Serial.printf("Home network: http://%s or http://%s\n", homeName_, homeAddress_);
}

void ApServer::closeHome() {
  if (!homeOpen_) {
    return;
  }
  if (connectionOpen_) {
    finishConnection_();
  }
  exchange_.end();
  listener_.end();
  homeOpen_ = false;
}

bool ApServer::consumeFailureVisualPending() {
  const bool pending = failureVisualPending_;
  failureVisualPending_ = false;
  return pending;
}

bool ApServer::isWifiConnected() const {
  return WiFi.status() == WL_CONNECTED;
}

void ApServer::loop() {
  if (!running_ && !homeOpen_) {
    return;
  }

  if (names_ >= 0) {
    answerNames_();
  }
  serve_();
}

void ApServer::noteAttemptAccepted() {
  provisioningState_ = ProvisioningContract::ProvisioningState::Busy;
  completedProvisioning_ = false;
  lastFailureReason_ = "";
}

void ApServer::noteJoinFailed(const char* reasonText) {
  if (provisioningState_ != ProvisioningContract::ProvisioningState::Busy) {
    return;
  }
  if (reasonText && reasonText[0] != '\0') {
    lastFailureReason_ = reasonText;
  } else if (lastFailureReason_[0] == '\0') {
    lastFailureReason_ = "The device could not join that Wi‑Fi in time. Check the password and try again.";
  }
  Serial.println("AP provisioning: Wi-Fi join failed.");
  failureVisualPending_ = true;
  provisioningState_ = ProvisioningContract::ProvisioningState::Ready;
}

void ApServer::noteCandidateConnected() {
  if (provisioningState_ != ProvisioningContract::ProvisioningState::Busy) {
    return;
  }
  provisioningState_ = ProvisioningContract::ProvisioningState::Provisioned;
  completedProvisioning_ = true;
  Serial.printf("AP provisioning Wi-Fi connected; STA IP: %s\n", WiFi.localIP().toString().c_str());
  stop();
}

void ApServer::stop() {
  if (!running_) {
    return;
  }

  if (connectionOpen_) {
    finishConnection_();
  }
  exchange_.end();
  listener_.end();
  if (names_ >= 0) {
    close(names_);
    names_ = -1;
  }
  networksCached_ = false;
  networksJsonLength_ = 0;
  if (portalStarted_) {
    WiFi.softAPdisconnect(true);
    portalStarted_ = false;
  }
  running_ = false;

  Serial.println("AP server stopped");
  if (stopListener_) {
    stopListener_(stopContext_);  // the pairing ends with the hotspot
  }
}

void ApServer::resetForRecovery() {
  if (running_) {
    stop();
  }

  provisioningState_ = ProvisioningContract::ProvisioningState::Ready;
  completedProvisioning_ = false;
  failureVisualPending_ = false;
  lastFailureReason_ = "";
}

void ApServer::handleRoot_() {
#if defined(ADDONE_HOME_NETWORK)
  if (homeOpen_) {
    sendFromFlash_("text/html; charset=utf-8", HomePage::kHtml, sizeof(HomePage::kHtml) - 1, false);
    return;
  }
#endif
#if defined(ADDONE_SMALL_SLOT)
  static constexpr char kUseTheApp[] =
      "<!doctype html><meta name=viewport content=\"width=device-width\"><title>AddOne</title>"
      "<p>This is your AddOne board. To change its Wi-Fi, open the AddOne app and keep your phone on this Wi-Fi.";
  sendFromFlash_("text/html; charset=utf-8", kUseTheApp, sizeof(kUseTheApp) - 1, false);
#else
  sendFromFlash_("text/html; charset=utf-8", BoardPage::kHtml, sizeof(BoardPage::kHtml) - 1, false);
#endif
}

void ApServer::sendFromFlash_(const char* contentType, const char* data, size_t length, bool gzip) {
  const size_t headLength =
      PairingHttp::formatResponseHead(answer_, PairingHttp::kMaxAnswerHeadBytes, 200, contentType, length, gzip);
  // The head fits a fresh connection's send buffer; the rest follows as it drains.
  if (headLength == 0 || send(client_.fd(), answer_, headLength, MSG_DONTWAIT) != static_cast<int>(headLength)) {
    return;
  }
  rest_ = data;
  restLength_ = length;
  restSentAtMs_ = millis();
}

void ApServer::handleInfo_() {
  sendJson_(200, buildInfoJson_());
}

void ApServer::handleNetworks_() {
  const uint32_t now = millis();
  // No scan of our own while the radio scans already (a USB setup_scan):
  // scanNetworks() would return at once and scanDelete() could free results
  // under the running scan. Answered like a pairing: the cache, or 503.
  const bool radioScanning = (WiFiGenericClass::getStatusBits() & WIFI_SCANNING_BIT) != 0;
  switch (PairingHttp::networksAnswer(networksCached_, now - networksCachedAtMs_,
                                      endpoint_->pairingBusy() || radioScanning)) {
    case PairingHttp::NetworksAnswer::Cache:
      send_(200, "application/json", networksJson_, networksJsonLength_);
      return;
    case PairingHttp::NetworksAnswer::Unavailable:
      // No scan (seconds of a frozen loop) while a pairing is under way.
      PairingHttp::refuseRequest(PairingHttp::Route::Networks, 503, "not_available", response_);
      sendResponse_();
      return;
    case PairingHttp::NetworksAnswer::Scan:
    default:
      break;
  }
  int networkCount = 0;
  buildNetworksJson_(&networkCount);
  networksCached_ = true;
  networksCachedAtMs_ = millis();
  Serial.printf("AP Wi-Fi scan request returning %d networks.\n", networkCount);
  send_(200, "application/json", networksJson_, networksJsonLength_);
}

void ApServer::sendResponse_() {
  send_(response_.status, "application/json", response_.body, response_.length);
}

void ApServer::buildNetworksJson_(int* visibleNetworkCount) {
  int networkCount = 0;
  for (int attempt = 1; attempt <= 3; attempt += 1) {
    networkCount = WiFi.scanNetworks(false, false);
    if (networkCount > 0) {
      if (attempt > 1) {
        Serial.printf("AP Wi-Fi scan succeeded on retry %d with %d networks.\n", attempt, networkCount);
      }
      break;
    }

    if (attempt < 3) {
      Serial.printf("AP Wi-Fi scan returned %d networks on attempt %d. Retrying.\n", networkCount, attempt);
      WiFi.scanDelete();
      delay(1200);
    }
  }

  // At most kMaxScanned results are considered (heap, public data); the pure
  // writer keeps the strongest 20 distinct names within 3 KB.
  constexpr int kMaxScanned = 64;
  const int considered = networkCount > kMaxScanned ? kMaxScanned : (networkCount > 0 ? networkCount : 0);
  PairingHttp::ScannedNetwork* scanned =
      considered > 0 ? new (std::nothrow) PairingHttp::ScannedNetwork[considered] : nullptr;
  size_t filled = 0;
  for (int index = 0; scanned && index < considered; index += 1) {
    PairingHttp::ScannedNetwork& net = scanned[filled];
    const String ssid = WiFi.SSID(index);
    net.ssidLength = ssid.length() < PairingHttp::kMaxSsidBytes ? ssid.length() : PairingHttp::kMaxSsidBytes;
    memcpy(net.ssid, ssid.c_str(), net.ssidLength);
    net.ssid[net.ssidLength] = '\0';
    net.rssi = WiFi.RSSI(index);
    const wifi_auth_mode_t mode = WiFi.encryptionType(index);
    net.secure = mode != WIFI_AUTH_OPEN;
    net.authMode = describeAuthMode_(mode);
    filled += 1;
  }
  size_t listed = 0;
  networksJsonLength_ =
      PairingHttp::writeNetworksJson(scanned, filled, networksJson_, sizeof(networksJson_), &listed);
  delete[] scanned;
  WiFi.scanDelete();
  if (visibleNetworkCount) {
    *visibleNetworkCount = static_cast<int>(listed);
  }
}

void ApServer::handleWifiEvent_(arduino_event_id_t event, arduino_event_info_t info) {
  if (event != ARDUINO_EVENT_WIFI_STA_DISCONNECTED) {
    return;
  }

  if (provisioningState_ != ProvisioningContract::ProvisioningState::Busy) {
    return;
  }

  lastFailureReason_ = describeDisconnectReason_(info.wifi_sta_disconnected.reason);
  Serial.printf("AP provisioning disconnect reason %u: %s\n",
                info.wifi_sta_disconnected.reason,
                lastFailureReason_);
}

void ApServer::sendJson_(int statusCode, const String& body) {
  send_(statusCode, "application/json", body.c_str(), body.length());
}

String ApServer::buildInfoJson_() {
  String json = "{";
  json += "\"schema_version\":";
  json += String(ProvisioningContract::kSchemaVersion);
  json += ",\"device_ap_ssid\":\"";
  json += escapeJson(identity_ ? identity_->apSsid() : String("AddOne"));
  // R2: the ID the setup client binds its session to, and the proof scheme.
  // Empty / "none" while the board has no identity.
  json += "\",\"hardware_uid\":\"";
  json += escapeJson(identity_ ? identity_->hardwareUid() : String(""));
  json += "\",\"identity_scheme\":\"";
  json += escapeJson(identity_ ? String(identity_->identityScheme()) : String("none"));
  json += "\",\"hardware_profile\":\"";
  json += escapeJson(Config::kHardwareProfile);
  json += "\",\"firmware_version\":\"";
  json += escapeJson(Config::kFirmwareVersion);
  json += "\",\"provisioning_state\":\"";
  json += currentProvisioningStateName_();
  json += "\"";
  if (lastFailureReason_[0] != '\0') {
    json += ",\"last_failure_reason\":\"";
    json += escapeJson(String(lastFailureReason_));
    json += "\"";
  }
  // Pairing: the exact scheme string and pair_ready (design 3.2, 3.4).
  char pairing[80];
  if (endpoint_ && endpoint_->writeInfoFields(pairing, sizeof(pairing)) > 0) {
    json += pairing;
  }
  json += "}";
  return json;
}

const char* ApServer::describeAuthMode_(wifi_auth_mode_t authMode) const {
  switch (authMode) {
    case WIFI_AUTH_OPEN:
      return "open";
    case WIFI_AUTH_WEP:
      return "wep";
    case WIFI_AUTH_WPA_PSK:
      return "wpa";
    case WIFI_AUTH_WPA2_PSK:
      return "wpa2";
    case WIFI_AUTH_WPA_WPA2_PSK:
      return "wpa_wpa2";
    case WIFI_AUTH_WPA2_ENTERPRISE:
      return "enterprise";
    case WIFI_AUTH_WPA3_PSK:
      return "wpa3";
    case WIFI_AUTH_WPA2_WPA3_PSK:
      return "wpa2_wpa3";
    case WIFI_AUTH_WAPI_PSK:
      return "wapi";
    default:
      return "unknown";
  }
}

String ApServer::currentProvisioningStateName_() const {
  switch (provisioningState_) {
    case ProvisioningContract::ProvisioningState::Busy:
      return "busy";
    case ProvisioningContract::ProvisioningState::Provisioned:
      return "provisioned";
    case ProvisioningContract::ProvisioningState::Ready:
    default:
      return "ready";
  }
}

const char* ApServer::describeDisconnectReason_(uint8_t reason) const {
  switch (reason) {
    case WIFI_REASON_AUTH_FAIL:
      return "The password was rejected by that Wi‑Fi network.";
    case WIFI_REASON_NO_AP_FOUND:
      return "The device could not find that Wi‑Fi network.";
    default:
      return "The device could not join that Wi‑Fi network.";
  }
}
