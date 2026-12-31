#!/bin/bash
# Builds a simulator image that knows only the test server, with short waits:
#   build.sh DIR FIRMWARE
# DIR gets the keys, a copy of the FIRMWARE folder and sim.bin. PIO is the
# PlatformIO command, ESPTOOL esptool.py and BOOT_APP0 the core's file.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$1"; DIR=$(cd "$1" && pwd)
[ -e "$DIR/cloud_config.public.h" ] || python3 "$HERE/run.py" prepare "$DIR"
mkdir -p "$DIR/firmware"
cp -r "$2"/{src,include,partitions,test,platformio.ini} "$DIR/firmware/"
cp "$DIR/cloud_config.public.h" "$DIR/firmware/include/"
cd "$DIR/firmware"
# Hours become minutes. The real values are checked by board_health_host_tests.
sed -i -E 's/^(constexpr uint32_t kSilentMs =).*/\1 90000;/; s/^(constexpr uint32_t kFailingMs =).*/\1 60000;/; s/^(constexpr uint32_t kSilentAgainMs =).*/\1 120000;/
  s/^(constexpr uint32_t kLoopStuckMs =).*/\1 120000;/; s/^(constexpr uint32_t kNetworkStuckMs =).*/\1 180000;/' src/board_health.h
sed -i 's/^\(build_src_flags = -include test\/sim\/sim.h\).*/\1 -D ADDONE_SIM_DNS=1/' platformio.ini
${PIO:-pio} run -e addone-esp32dev-sim
B=.pio/build/addone-esp32dev-sim
${ESPTOOL:-esptool.py} --chip esp32 merge_bin --fill-flash-size 4MB -o "$DIR/sim.bin" 0x1000 $B/bootloader.bin \
  0x8000 $B/partitions.bin 0xe000 "$BOOT_APP0" 0x10000 $B/firmware.bin
