#pragma once

// The board's web app on the home network (Docs/
// AddOne_Device_AP_Provisioning_Contract.md, "On the home network"): its
// requests, for boards without an account. The page is home_page_html.h.
// Pure C++ (host-tested); FirmwareApp fills in the ports, ApServer moves the
// bytes. Every request but `info`, `connect` and `code` needs a browser's key.

#include <stddef.h>
#include <stdint.h>

#include "board_layout.h"
#include "day_log.h"
#include "home_access.h"
#include "local_setup.h"
#include "pairing_http.h"

namespace HomePage {

// Joining the home network goes through the one provisioning path, whose
// commit rule keeps the old network until the new one works. A request with
// this claim token has nothing to claim: being on the network is enough. Only
// a board without an account takes it.
constexpr const char* kHomeClaimToken = "addone-home-network";
bool isHomeRequest(const ProvisioningCodec::ProvisionRequest& request);

struct State {
  const char* firmwareVersion = "";
  const char* name = "";     // "addone-xxxx.local"
  const char* address = "";  // its number on this network
  LocalSetup::Current local;
  const char* palette = "classic";
  uint8_t brightness = 0;  // 0..100
  bool ambientAuto = false;
  bool clockFromNetwork = false;  // a time server has answered since the start
  // Without the time there is no today, and no days are sent.
  bool hasToday = false;
  int32_t today = DayLog::kNoDate;
  int32_t start = DayLog::kNoDate;
  char days[2 * (DayLog::kWindowDays / 8) + 1] = "";  // DayLog::encodeWindow ending today
  uint8_t lights[BoardLayout::kRows][BoardLayout::kCols] = {};
};

struct Look {
  uint8_t brightness = 0;
  bool ambientAuto = false;
  char palette[16] = "";
};

class Board {
public:
  virtual ~Board() {}
  // False while the board is busy (its state is locked).
  virtual bool readState(State& out) = 0;
  // Null, or the text to show.
  virtual const char* setDay(int32_t day, bool done) = 0;
  virtual const char* setLook(const Look& look) = 0;
  virtual void setUpLocally(const LocalSetup::Request& request, LocalSetup::Reply& reply) = 0;
  virtual bool forgetNetwork() = 0;
  virtual uint32_t homeNowMs() = 0;
};

class Endpoint {
public:
  Endpoint(Board& board, HomeAccess::Access& access) : board_(board), access_(access) {}
  // Any Home route. `key`: the X-AddOne-Key header, null when absent.
  void handle(PairingHttp::Route route, const char* key, size_t keyLength, const char* body, size_t length,
              PairingHttp::Response& out);
  // From the hotspot page: forget the home Wi-Fi, and every browser with it.
  void leaveNetwork(PairingHttp::Response& out);

private:
  void showCode_(PairingHttp::Response& out);
  void enterCode_(const char* body, size_t length, PairingHttp::Response& out);
  void readBoard_(PairingHttp::Response& out);
  void setDay_(const char* body, size_t length, PairingHttp::Response& out);
  void setLook_(const char* body, size_t length, PairingHttp::Response& out);
  void setUp_(const char* body, size_t length, PairingHttp::Response& out);

  Board& board_;
  HomeAccess::Access& access_;
};

} // namespace HomePage
