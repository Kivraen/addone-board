#pragma once

// A firmware file sent to the board from its own page (board_page.h), for a
// board without an account. The hotspot has no password and the files are not
// signed, so nothing is installed from the network alone: the board checks
// that the file is an AddOne build for this hardware, shows a code that the
// sender's page shows too, and installs only after a press of the button.
// A new version that does not run is undone by the bootloader (OtaClient::
// confirmWithoutAccount). Pure C++ (host-tested), one task, no heap.

#include <stddef.h>
#include <stdint.h>

namespace LocalUpdate {

// Every build carries "ADDONE-FIRMWARE|<hardware profile>|<version>|" once.
constexpr const char* kMarkPrefix = "ADDONE-FIRMWARE|";
constexpr size_t kMarkMaxBytes = 96;
constexpr size_t kMinImageBytes = 64 * 1024;
constexpr uint32_t kCodeShownForMs = 180000;  // then the file is dropped
constexpr uint32_t kPressGuardMs = 1000;      // the code is on the lights at least this long before a press counts

// Reads an image as it arrives: its header and its mark.
class ImageCheck {
public:
  void begin();
  void feed(const uint8_t* data, size_t length);
  // nullptr when the image may run here, else an error code: "not_firmware",
  // "wrong_board" or "older_version".
  const char* verdict(const char* hardwareProfile, const char* runningVersion) const;
  const char* version() const { return version_; }
  bool headerOk() const { return headerOk_; }  // of the bytes so far

private:
  void markByte_(char c);

  size_t position_ = 0;
  bool headerOk_ = false;
  char mark_[kMarkMaxBytes];
  size_t markLength_ = 0;
  char profile_[kMarkMaxBytes];
  char version_[kMarkMaxBytes];
};

class Flash {
public:
  virtual ~Flash() {}
  virtual size_t capacity() = 0;  // the update slot's size
  virtual bool begin(size_t length) = 0;
  virtual bool write(const uint8_t* data, size_t length) = 0;
  virtual bool finish() = 0;      // the whole image is there and its own checksum is right
  virtual void abort() = 0;
  virtual bool activate() = 0;    // the next start runs it
  virtual uint32_t random() = 0;
};

class Upload {
public:
  enum class State : uint8_t { Idle = 0, Receiving, Waiting };
  Upload(Flash& flash, const char* hardwareProfile, const char* runningVersion)
      : flash_(flash), hardwareProfile_(hardwareProfile), runningVersion_(runningVersion) {}

  // Each returns nullptr or an error code. After an error the file is dropped,
  // except "busy": then another file is there and stays.
  const char* start(size_t length);
  const char* receive(const uint8_t* data, size_t length);
  const char* finish(uint32_t nowMs);
  void drop();
  void tick(uint32_t nowMs);
  // A short press that began at `downMs`. True: the new version is set to run;
  // restart the board.
  bool press(uint32_t downMs);

  State state() const { return state_; }
  uint32_t code() const { return code_; }  // five digits, while Waiting
  const char* version() const { return image_.version(); }

private:
  const char* fail_(const char* error);

  Flash& flash_;
  const char* hardwareProfile_;
  const char* runningVersion_;
  ImageCheck image_;
  State state_ = State::Idle;
  bool finished_ = false;  // flash_.finish() was called: nothing left to abort
  size_t expected_ = 0;
  size_t received_ = 0;
  uint32_t code_ = 0;
  uint32_t shownAtMs_ = 0;
};

// The sentence for an error code, for the page.
const char* errorMessage(const char* error);

} // namespace LocalUpdate
