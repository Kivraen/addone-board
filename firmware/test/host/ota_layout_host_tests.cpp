// Host tests for ota_layout.h, against the partition tables the builds use.

#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <map>
#include <sstream>
#include <string>

#include "ota_layout.h"

namespace {
int checks = 0;
int failures = 0;
void check(bool ok, const char* what) {
  ++checks;
  if (!ok) {
    ++failures;
    std::printf("FAIL %s\n", what);
  }
}

struct Entry {
  uint32_t offset = 0;
  uint32_t size = 0;
};

std::map<std::string, Entry> readTable(const std::string& path) {
  std::ifstream file(path);
  check(file.good(), path.c_str());
  std::map<std::string, Entry> table;
  std::string line;
  while (std::getline(file, line)) {
    if (line.empty() || line[0] == '#') continue;
    std::stringstream cells(line);
    std::string name, type, subtype, offset, size;
    std::getline(cells, name, ',');
    std::getline(cells, type, ',');
    std::getline(cells, subtype, ',');
    std::getline(cells, offset, ',');
    std::getline(cells, size, ',');
    table[name] = Entry{static_cast<uint32_t>(std::stoul(offset, nullptr, 0)), static_cast<uint32_t>(std::stoul(size, nullptr, 0))};
  }
  return table;
}
} // namespace

int main(int argc, char** argv) {
  if (argc != 2) return 2;
  const std::string firmware = argv[1];
  auto v1 = readTable(firmware + "/partitions/addone_ota.csv");
  auto v2 = readTable(firmware + "/partitions/addone_ota_v2.csv");

  check(v1["app0"].size == OtaLayout::kV1SlotBytes && v1["app1"].size == OtaLayout::kV1SlotBytes, "v1 slots");
  check(v2["app0"].size == OtaLayout::kV2SlotBytes && v2["app1"].size == OtaLayout::kV2SlotBytes, "v2 slots");

  // What a USB update over a v1 board relies on.
  for (const char* name : {"nvs", "otadata"}) {
    check(v1[name].offset == v2[name].offset && v1[name].size == v2[name].size, name);
  }
  check(v1["app0"].offset == v2["app0"].offset, "app0 starts at the same place");

  // Slots are 64 KB aligned, in order, and end inside the 4 MB chip.
  check(v2["app0"].offset % 0x10000 == 0 && v2["app1"].offset % 0x10000 == 0, "v2 slot alignment");
  check(v2["app0"].offset + v2["app0"].size <= v2["app1"].offset, "v2 app0 ends before app1");
  check(v2["app1"].offset + v2["app1"].size <= v2["coredump"].offset, "v2 app1 ends before coredump");
  check(v2["coredump"].offset + v2["coredump"].size == 0x400000, "v2 fills 4 MB");

  check(std::string(OtaLayout::nameForSlot(0x140000)) == "addone-dual-ota-v1", "small slot is v1");
  check(std::string(OtaLayout::nameForSlot(0x1F0000)) == "addone-dual-ota-v2", "large slot is v2");
  check(std::string(OtaLayout::nameForSlot(0x300000)).empty(), "another layout has no name");

  check(OtaLayout::accepts("addone-dual-ota-v1", "addone-dual-ota-v1"), "v1 board takes a v1 release");
  check(OtaLayout::accepts("addone-dual-ota-v2", "addone-dual-ota-v1"), "v2 board takes a v1 release");
  check(OtaLayout::accepts("addone-dual-ota-v2", "addone-dual-ota-v2"), "v2 board takes a v2 release");
  check(!OtaLayout::accepts("addone-dual-ota-v1", "addone-dual-ota-v2"), "v1 board refuses a v2 release");
  check(!OtaLayout::accepts("", "addone-dual-ota-v1"), "an unknown board layout takes nothing");
  check(!OtaLayout::accepts("addone-dual-ota-v2", ""), "a release without a layout is refused");

  std::printf("ota layout host tests: %d checks, %d failures\n", checks, failures);
  return failures == 0 ? 0 : 1;
}
