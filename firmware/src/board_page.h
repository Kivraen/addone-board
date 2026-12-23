#pragma once

// The page a board serves on its own hotspot: change the habit, the day start
// and the clock, or send it a firmware file, without opening the case. Only
// while the hotspot is open: on a new board, or after the 5 s button hold.
// (Docs/AddOne_Device_AP_Provisioning_Contract.md, "The board's own page".)
// It carries no Wi-Fi password and no key, so it needs no pairing. Pure C++
// (host-tested); ApServer moves the bytes. The page itself: board_page_html.h.
//
//   GET  /                     the page
//   GET  /api/v1/local/info    writeInfo()
//   POST /api/v1/local/setup   the `setup_local` body; {keeps_time, today}
//   POST /api/v1/local/update  the firmware file itself; {code, version}
//   Errors: {error, message}
//
// PairingHttp::screenRequestHead lets the /local routes through only with the
// board's address as Host and, for POST, a content type that a page from
// another site cannot send without asking first (the board never agrees).

#include <stddef.h>
#include <stdint.h>

#include "local_setup.h"
#include "local_update.h"
#include "pairing_http.h"

namespace BoardPage {

struct Info {
  const char* firmwareVersion = "";
  bool hasAccount = false;
  bool standalone = false;
  LocalSetup::Current local;
  // The home network (home_page.h): null without that part, or for a board
  // that is not set up yet. `homeNetwork` is "" when none is saved.
  const char* homeName = nullptr;
  const char* homeNetwork = "";
  const char* homeAddress = "";  // the last one, "" when not joined since the start
};

class Board : public LocalSetup::Port {
public:
  virtual void readPageInfo(Info& out) = 0;
  // nullptr, or why no update may start now: "has_account", "not_set_up", "busy".
  virtual const char* updateRefusal() = 0;
  virtual uint32_t pageNowMs() = 0;
};

class Endpoint {
public:
  Endpoint(Board& board, LocalUpdate::Upload& upload) : board_(board), upload_(upload) {}

  void info(PairingHttp::Response& out);
  void setUp(const char* body, size_t length, PairingHttp::Response& out);

  // One file: start, receive as it arrives, finish. False: `out` holds the
  // answer and the rest of the file is not wanted.
  bool updateStart(size_t length, PairingHttp::Response& out);
  bool updateReceive(const uint8_t* data, size_t length, PairingHttp::Response& out);
  void updateFinish(PairingHttp::Response& out);
  void updateDropped() { upload_.drop(); }  // the sender went away

private:
  Board& board_;
  LocalUpdate::Upload& upload_;
};

} // namespace BoardPage
