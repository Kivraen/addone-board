#pragma once

#include <stdint.h>
#include <string.h>

// Which flash layout a board has, and which OTA releases it can take. An OTA
// update never changes the layout: boards flashed before 2.0.0 keep the v1
// slots until someone installs over USB, so the running image reads the real
// slot size instead of assuming the one it was built with.
// Pure C++ (host-tested).
namespace OtaLayout {

constexpr const char* kV1 = "addone-dual-ota-v1";
constexpr const char* kV2 = "addone-dual-ota-v2";
constexpr uint32_t kV1SlotBytes = 0x140000;  // partitions/addone_ota.csv
constexpr uint32_t kV2SlotBytes = 0x1F0000;  // partitions/addone_ota_v2.csv

// "" for a slot size that is neither (the server then offers no release).
inline const char* nameForSlot(uint32_t slotBytes) {
  return slotBytes == kV1SlotBytes ? kV1 : slotBytes == kV2SlotBytes ? kV2 : "";
}

// A release made for the small slots runs on both layouts; one made for the
// large slots only on v2.
inline bool accepts(const char* boardLayout, const char* releaseLayout) {
  const bool boardKnown = strcmp(boardLayout, kV1) == 0 || strcmp(boardLayout, kV2) == 0;
  return boardKnown && (strcmp(releaseLayout, kV1) == 0 || strcmp(releaseLayout, boardLayout) == 0);
}

} // namespace OtaLayout
