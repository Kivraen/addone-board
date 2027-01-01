#!/bin/sh
# Builds and runs the firmware host tests with the system C++ compiler.
# Usage (from anywhere): firmware/test/host/run.sh
set -eu

FIRMWARE_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
OUT_DIR="$FIRMWARE_DIR/.pio/host-tests"
CXX="${CXX:-c++}"
mkdir -p "$OUT_DIR"

PURE_SOURCES="
  $FIRMWARE_DIR/src/identity_proof.cpp
  $FIRMWARE_DIR/src/identity_core.cpp
  $FIRMWARE_DIR/src/boot_hold.cpp
  $FIRMWARE_DIR/src/firmware_version.cpp
  $FIRMWARE_DIR/src/claim_answer.cpp
  $FIRMWARE_DIR/src/nvs_evidence.cpp
  $FIRMWARE_DIR/src/provisioning_codec.cpp
  $FIRMWARE_DIR/src/provisioning_core.cpp
  $FIRMWARE_DIR/src/provisioning_service.cpp
  $FIRMWARE_DIR/src/local_setup.cpp
  $FIRMWARE_DIR/src/serial_setup.cpp
  $FIRMWARE_DIR/src/board_animation.cpp
  $FIRMWARE_DIR/src/board_draw.cpp
  $FIRMWARE_DIR/src/board_art.cpp
  $FIRMWARE_DIR/src/checkin_animation.cpp
  $FIRMWARE_DIR/src/start_show.cpp
"

RECIPE_SOURCES="
  $FIRMWARE_DIR/src/day_log.cpp
  $FIRMWARE_DIR/src/board_recipe.cpp
  $FIRMWARE_DIR/src/board_layout.cpp
  $FIRMWARE_DIR/src/habit_core.cpp
  $FIRMWARE_DIR/src/habit_store.cpp
"

# The pure modules must also build as the board builds them (gnu++11).
"$CXX" -std=gnu++11 -Wall -Wextra -Werror -fsyntax-only -I"$FIRMWARE_DIR/src" -include cloud_timing.h -include cloud_poll.h -include board_health.h -include clock_keeper.h -include uptime.h -x c++ /dev/null
for source in $PURE_SOURCES $RECIPE_SOURCES "$FIRMWARE_DIR/src/time_zone.cpp"; do
  "$CXX" -std=gnu++11 -Wall -Wextra -Werror -fsyntax-only -I"$FIRMWARE_DIR/src" "$source"
done

# shellcheck disable=SC2086
"$CXX" -std=c++17 -O1 -g -Wall -Wextra -Werror -pthread \
  -I"$FIRMWARE_DIR/src" -I"$FIRMWARE_DIR/test/host" \
  $PURE_SOURCES "$FIRMWARE_DIR/test/host/identity_host_tests.cpp" \
  -o "$OUT_DIR/identity_host_tests"

# shellcheck disable=SC2086
"$CXX" -std=c++17 -O1 -g -Wall -Wextra -Werror \
  -I"$FIRMWARE_DIR/src" -I"$FIRMWARE_DIR/test/host" \
  "$FIRMWARE_DIR/src/provisioning_codec.cpp" "$FIRMWARE_DIR/src/provisioning_core.cpp" \
  "$FIRMWARE_DIR/test/host/provisioning_host_tests.cpp" \
  -o "$OUT_DIR/provisioning_host_tests"

# shellcheck disable=SC2086
"$CXX" -std=c++17 -O1 -g -Wall -Wextra -Werror \
  -I"$FIRMWARE_DIR/src" -I"$FIRMWARE_DIR/test/host" \
  "$FIRMWARE_DIR/src/provisioning_codec.cpp" "$FIRMWARE_DIR/src/local_setup.cpp" "$FIRMWARE_DIR/src/serial_setup.cpp" \
  "$FIRMWARE_DIR/test/host/serial_setup_host_tests.cpp" \
  -o "$OUT_DIR/serial_setup_host_tests"

# shellcheck disable=SC2086
"$CXX" -std=c++17 -O1 -g -Wall -Wextra -Werror \
  -I"$FIRMWARE_DIR/src" -I"$FIRMWARE_DIR/test/host" \
  "$FIRMWARE_DIR/src/provisioning_codec.cpp" "$FIRMWARE_DIR/src/provisioning_core.cpp" \
  "$FIRMWARE_DIR/src/provisioning_service.cpp" "$FIRMWARE_DIR/src/local_setup.cpp" "$FIRMWARE_DIR/src/serial_setup.cpp" \
  "$FIRMWARE_DIR/test/host/provisioning_service_host_tests.cpp" \
  -o "$OUT_DIR/provisioning_service_host_tests"

# shellcheck disable=SC2086
"$CXX" -std=c++17 -O1 -g -Wall -Wextra -Werror \
  -I"$FIRMWARE_DIR/src" -I"$FIRMWARE_DIR/test/host" \
  $RECIPE_SOURCES "$FIRMWARE_DIR/test/host/board_recipe_host_tests.cpp" \
  -o "$OUT_DIR/board_recipe_host_tests"

"$CXX" -std=c++17 -O1 -g -Wall -Wextra -Werror \
  -I"$FIRMWARE_DIR/src" -I"$FIRMWARE_DIR/test/host" \
  "$FIRMWARE_DIR/test/host/cloud_timing_host_tests.cpp" \
  -o "$OUT_DIR/cloud_timing_host_tests"

"$CXX" -std=c++17 -O1 -g -Wall -Wextra -Werror \
  -I"$FIRMWARE_DIR/src" -I"$FIRMWARE_DIR/test/host" \
  "$FIRMWARE_DIR/test/host/board_health_host_tests.cpp" \
  -o "$OUT_DIR/board_health_host_tests"

"$CXX" -std=c++17 -O1 -g -Wall -Wextra -Werror \
  -I"$FIRMWARE_DIR/src" \
  "$FIRMWARE_DIR/test/host/ota_layout_host_tests.cpp" \
  -o "$OUT_DIR/ota_layout_host_tests"

"$CXX" -std=c++17 -O1 -g -Wall -Wextra -Werror \
  -I"$FIRMWARE_DIR/src" -I"$FIRMWARE_DIR/test/host" \
  "$FIRMWARE_DIR/src/time_zone.cpp" "$FIRMWARE_DIR/src/day_log.cpp" \
  "$FIRMWARE_DIR/test/host/time_zone_host_tests.cpp" \
  -o "$OUT_DIR/time_zone_host_tests"

# The board's own clock and day code on a fake clock chip and time server.
for name in clock_faults_host_tests days_driver; do
  # shellcheck disable=SC2086
  "$CXX" -std=c++17 -O1 -g -Wall -Wextra -Werror -DADDONE_CONFIG_PROFILE_PROD=1 -DADDONE_CONFIG_PROFILE_PUBLIC=1 \
    -I"$FIRMWARE_DIR/test/host/fake_board" -I"$FIRMWARE_DIR/src" -I"$FIRMWARE_DIR/include" -I"$FIRMWARE_DIR/test/host" \
    $RECIPE_SOURCES "$FIRMWARE_DIR/src/time_zone.cpp" "$FIRMWARE_DIR/src/time_service.cpp" "$FIRMWARE_DIR/src/rtc_clock.cpp" \
    "$FIRMWARE_DIR/test/host/$name.cpp" -o "$OUT_DIR/$name"
done

"$CXX" -std=c++17 -O1 -g -Wall -Wextra -Werror -fsanitize=address,undefined \
  -I"$FIRMWARE_DIR/src" \
  "$FIRMWARE_DIR/src/board_animation.cpp" "$FIRMWARE_DIR/src/board_draw.cpp" "$FIRMWARE_DIR/test/host/board_animation_host_tests.cpp" \
  -o "$OUT_DIR/board_animation_host_tests"

# The board's own storage code, with small stand-ins for Arduino in arduino/.
# shellcheck disable=SC2086
"$CXX" -std=c++17 -O1 -g -Wall -Wextra -Werror \
  -I"$FIRMWARE_DIR/test/host/arduino" -I"$FIRMWARE_DIR/src" -I"$FIRMWARE_DIR/include" -I"$FIRMWARE_DIR/test/host" \
  $RECIPE_SOURCES "$FIRMWARE_DIR/src/habit_tracker.cpp" "$FIRMWARE_DIR/src/device_settings.cpp" \
  "$FIRMWARE_DIR/src/time_zone.cpp" "$FIRMWARE_DIR/test/host/storage_host_tests.cpp" \
  -o "$OUT_DIR/storage_host_tests"

for name in after_checkin_host_tests board_art_vectors; do
  "$CXX" -std=c++17 -O1 -g -Wall -Wextra -Werror -fsanitize=address,undefined \
    -I"$FIRMWARE_DIR/src" \
    "$FIRMWARE_DIR/src/board_draw.cpp" "$FIRMWARE_DIR/src/board_art.cpp" "$FIRMWARE_DIR/src/checkin_animation.cpp" "$FIRMWARE_DIR/src/nudge.cpp" "$FIRMWARE_DIR/src/day_log.cpp" \
    "$FIRMWARE_DIR/test/host/$name.cpp" -o "$OUT_DIR/$name"
done

"$CXX" -std=c++17 -O1 -g -Wall -Wextra -Werror -fsanitize=address,undefined -I"$FIRMWARE_DIR/src" \
  "$FIRMWARE_DIR/src/board_draw.cpp" "$FIRMWARE_DIR/src/start_show.cpp" \
  "$FIRMWARE_DIR/test/host/start_show_host_tests.cpp" -o "$OUT_DIR/start_show_host_tests"

"$OUT_DIR/identity_host_tests" \
  "$FIRMWARE_DIR/test/vectors/identity_proof_v1.json" \
  "$FIRMWARE_DIR/platformio.ini" \
  "$FIRMWARE_DIR/include/config.h"

"$OUT_DIR/provisioning_host_tests" "$FIRMWARE_DIR/test/vectors/setup_serial_v1.json"

"$OUT_DIR/serial_setup_host_tests" "$FIRMWARE_DIR/test/vectors/setup_serial_v1.json"

"$OUT_DIR/provisioning_service_host_tests"

"$OUT_DIR/board_recipe_host_tests" "$FIRMWARE_DIR/../tests/fixtures"

# With "long" as the last argument it plays through more years (20 seconds).
"$OUT_DIR/storage_host_tests" "$FIRMWARE_DIR"

"$OUT_DIR/cloud_timing_host_tests" "$FIRMWARE_DIR"

"$OUT_DIR/board_health_host_tests" "$FIRMWARE_DIR"

"$OUT_DIR/ota_layout_host_tests" "$FIRMWARE_DIR"

"$OUT_DIR/time_zone_host_tests" "$FIRMWARE_DIR/../tests/fixtures"

"$OUT_DIR/clock_faults_host_tests" "$FIRMWARE_DIR"

# Two years with a dozen boards. More, and every zone: ADDONE_DAYS="8 100 1" (years, boards, seed).
# shellcheck disable=SC2086
python3 "$FIRMWARE_DIR/test/host/days_life.py" "$OUT_DIR/days_driver" ${ADDONE_DAYS:-}

"$OUT_DIR/board_animation_host_tests"

"$OUT_DIR/after_checkin_host_tests" "$FIRMWARE_DIR"

"$OUT_DIR/start_show_host_tests"

"$OUT_DIR/board_art_vectors" | cmp - "$FIRMWARE_DIR/../tests/fixtures/board-art.txt"
