#include "local_update.h"

#include <string.h>

#include "firmware_version.h"

namespace LocalUpdate {

void ImageCheck::begin() {
  position_ = 0;
  headerOk_ = true;
  markLength_ = 0;
  profile_[0] = '\0';
  version_[0] = '\0';
}

void ImageCheck::feed(const uint8_t* data, size_t length) {
  for (size_t i = 0; i < length; ++i, ++position_) {
    // esp_image_header_t: the magic byte, and chip_id at 12 (0: ESP32).
    if ((position_ == 0 && data[i] != 0xE9) || ((position_ == 12 || position_ == 13) && data[i] != 0)) {
      headerOk_ = false;
    }
    if (version_[0] == '\0') {
      markByte_(static_cast<char>(data[i]));
    }
  }
}

void ImageCheck::markByte_(char c) {
  const size_t prefixLength = strlen(kMarkPrefix);
  if (markLength_ < prefixLength) {
    // A mismatch restarts with this byte. That is enough: in an image the
    // mark follows other data, never half a mark.
    markLength_ = c == kMarkPrefix[markLength_] ? markLength_ + 1 : (c == kMarkPrefix[0] ? 1 : 0);
    return;
  }
  // The checker's own copy of the prefix ends in a zero byte and is skipped here.
  if (c < 0x21 || c > 0x7E || markLength_ - prefixLength >= sizeof(mark_) - 1) {
    markLength_ = 0;
    return;
  }
  mark_[markLength_++ - prefixLength] = c;
  if (c != '|') return;
  const size_t length = markLength_ - prefixLength;
  const char* bar = static_cast<const char*>(memchr(mark_, '|', length));
  const size_t profileLength = static_cast<size_t>(bar - mark_);
  if (profileLength + 1 == length) return;  // the version is still to come
  const size_t versionLength = length - profileLength - 2;
  memcpy(profile_, mark_, profileLength);
  profile_[profileLength] = '\0';
  memcpy(version_, bar + 1, versionLength);
  version_[versionLength] = '\0';
  markLength_ = 0;
}

const char* ImageCheck::verdict(const char* hardwareProfile, const char* runningVersion) const {
  if (!headerOk_ || position_ < kMinImageBytes || version_[0] == '\0') return "not_firmware";
  if (strcmp(profile_, hardwareProfile) != 0) return "wrong_board";
  int comparison = 0;
  if (!FirmwareVersion::compare(version_, runningVersion, comparison)) return "not_firmware";
  return comparison < 0 ? "older_version" : nullptr;
}

const char* Upload::fail_(const char* error) {
  drop();
  return error;
}

const char* Upload::start(size_t length) {
  if (state_ != State::Idle) return "busy";
  if (length < kMinImageBytes) return "not_firmware";
  if (length > flash_.capacity()) return "too_large";
  image_.begin();
  expected_ = length;
  received_ = 0;
  finished_ = false;
  if (!flash_.begin(length)) return "write_failed";
  state_ = State::Receiving;
  return nullptr;
}

const char* Upload::receive(const uint8_t* data, size_t length) {
  if (state_ != State::Receiving) return "busy";
  if (length > expected_ - received_) return fail_("not_firmware");
  image_.feed(data, length);
  received_ += length;
  if (!image_.headerOk()) return fail_("not_firmware");  // the flash code would call it a failed write
  return flash_.write(data, length) ? nullptr : fail_("write_failed");
}

const char* Upload::finish(uint32_t nowMs) {
  if (state_ != State::Receiving) return "busy";
  if (received_ != expected_) return fail_("incomplete");
  if (const char* error = image_.verdict(hardwareProfile_, runningVersion_)) return fail_(error);
  finished_ = true;
  if (!flash_.finish()) return fail_("damaged");
  code_ = flash_.random() % 100000U;
  shownAtMs_ = nowMs;
  state_ = State::Waiting;
  return nullptr;
}

void Upload::drop() {
  if (state_ == State::Receiving && !finished_) flash_.abort();
  state_ = State::Idle;
  code_ = 0;
}

void Upload::tick(uint32_t nowMs) {
  if (state_ == State::Waiting && nowMs - shownAtMs_ >= kCodeShownForMs) drop();
}

bool Upload::press(uint32_t downMs) {
  if (state_ != State::Waiting) return false;
  const uint32_t shownFor = downMs - shownAtMs_;  // wraps to a huge value for a press before the code
  if (shownFor < kPressGuardMs || shownFor >= kCodeShownForMs) return false;
  const bool activated = flash_.activate();
  drop();
  return activated;
}

const char* errorMessage(const char* error) {
  static const struct {
    const char* error;
    const char* message;
  } kMessages[] = {
      {"busy", "The board already holds a file. Press its button if the code is yours, or wait three minutes."},
      {"not_firmware", "This is not an AddOne firmware file. Choose the file named firmware.bin."},
      {"wrong_board", "This firmware is for another kind of board."},
      {"older_version", "This firmware is older than the one on the board."},
      {"too_large", "This file is too large for the board."},
      {"incomplete", "The file did not arrive whole. Stay near the board and try again."},
      {"damaged", "The file is damaged. Download it again."},
      {"write_failed", "The board could not save the file. Try again."},
  };
  for (const auto& entry : kMessages) {
    if (strcmp(entry.error, error) == 0) return entry.message;
  }
  return "The board did not take the file. Try again.";
}

} // namespace LocalUpdate
