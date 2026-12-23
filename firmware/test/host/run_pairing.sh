#!/bin/sh
# Builds and runs the hotspot pairing host tests (R5 S7) with the system C++
# compiler and the system's OpenSSL libcrypto (for P-256 and AES-GCM).
# Usage (from anywhere): firmware/test/host/run_pairing.sh
# OpenSSL is looked up in OPENSSL_PREFIX, then `brew --prefix openssl@3`, then
# /usr (Linux: libssl-dev). Nothing is installed by this script.
set -eu

FIRMWARE_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
OUT_DIR="$FIRMWARE_DIR/.pio/host-tests"
CXX="${CXX:-c++}"
mkdir -p "$OUT_DIR"

find_openssl() {
  for prefix in "${OPENSSL_PREFIX:-}" \
    "$(command -v brew >/dev/null 2>&1 && brew --prefix openssl@3 2>/dev/null || true)" \
    /opt/homebrew/opt/openssl@3 /usr/local/opt/openssl@3 /usr; do
    if [ -n "$prefix" ] && [ -f "$prefix/include/openssl/evp.h" ] && [ -f "$prefix/include/openssl/ec.h" ]; then
      echo "$prefix"
      return 0
    fi
  done
  return 1
}

if ! OPENSSL="$(find_openssl)"; then
  echo "run_pairing.sh: OpenSSL headers not found (set OPENSSL_PREFIX)." >&2
  echo "  macOS: Homebrew openssl@3; Debian/Ubuntu: libssl-dev. Not installed automatically." >&2
  exit 2
fi

LIBDIR="$OPENSSL/lib"
[ -d "$LIBDIR" ] || LIBDIR="$OPENSSL/lib64"

# The pure modules must also build as the board builds them (gnu++11).
for source in pairing_core.cpp pairing_http.cpp pairing_selftest.cpp pairing_wiring.cpp board_page.cpp local_update.cpp home_access.cpp home_page.cpp; do
  "$CXX" -std=gnu++11 -Wall -Wextra -Werror -fsyntax-only -I"$FIRMWARE_DIR/src" "$FIRMWARE_DIR/src/$source"
done

"$CXX" -std=c++17 -O1 -g -Wall -Wextra -Werror -DOPENSSL_SUPPRESS_DEPRECATED \
  -I"$FIRMWARE_DIR/src" -I"$FIRMWARE_DIR/test/host" -I"$OPENSSL/include" \
  "$FIRMWARE_DIR/src/pairing_core.cpp" "$FIRMWARE_DIR/test/host/pairing_host_tests.cpp" \
  -L"$LIBDIR" -Wl,-rpath,"$LIBDIR" -lcrypto \
  -o "$OUT_DIR/pairing_host_tests"

# The HTTP glue (pairing_http.*: endpoints, request-head screen, body
# buffer) and the wiring decisions (pairing_wiring.*) with the real core, the
# codec and the OpenSSL port, plus the device self-test (pairing_selftest.*).
"$CXX" -std=c++17 -O1 -g -Wall -Wextra -Werror -DOPENSSL_SUPPRESS_DEPRECATED \
  -I"$FIRMWARE_DIR/src" -I"$FIRMWARE_DIR/test/host" -I"$OPENSSL/include" \
  "$FIRMWARE_DIR/src/pairing_core.cpp" "$FIRMWARE_DIR/src/pairing_http.cpp" "$FIRMWARE_DIR/src/pairing_selftest.cpp" \
  "$FIRMWARE_DIR/src/pairing_wiring.cpp" \
  "$FIRMWARE_DIR/src/provisioning_codec.cpp" "$FIRMWARE_DIR/test/host/pairing_http_host_tests.cpp" \
  -L"$LIBDIR" -Wl,-rpath,"$LIBDIR" -lcrypto \
  -o "$OUT_DIR/pairing_http_host_tests"

# The board's own page: its requests, a firmware file sent to it, and the
# name lookups that open it on a phone.
"$CXX" -std=gnu++11 -Wall -Wextra -Werror -fsyntax-only -include "$FIRMWARE_DIR/src/hotspot_dns.h" -x c++ /dev/null
"$CXX" -std=c++17 -O1 -g -Wall -Wextra -Werror \
  -I"$FIRMWARE_DIR/src" -I"$FIRMWARE_DIR/test/host" \
  "$FIRMWARE_DIR/src/board_page.cpp" "$FIRMWARE_DIR/src/local_update.cpp" "$FIRMWARE_DIR/src/local_setup.cpp" \
  "$FIRMWARE_DIR/src/firmware_version.cpp" "$FIRMWARE_DIR/src/pairing_http.cpp" "$FIRMWARE_DIR/src/pairing_core.cpp" \
  "$FIRMWARE_DIR/src/provisioning_codec.cpp" "$FIRMWARE_DIR/test/host/board_page_host_tests.cpp" \
  -o "$OUT_DIR/board_page_host_tests"

# The web app on the home network: who may use it, and its requests.
"$CXX" -std=c++17 -O1 -g -Wall -Wextra -Werror \
  -I"$FIRMWARE_DIR/src" -I"$FIRMWARE_DIR/test/host" \
  "$FIRMWARE_DIR/src/home_access.cpp" "$FIRMWARE_DIR/src/home_page.cpp" "$FIRMWARE_DIR/src/local_setup.cpp" \
  "$FIRMWARE_DIR/src/day_log.cpp" "$FIRMWARE_DIR/src/pairing_http.cpp" "$FIRMWARE_DIR/src/pairing_core.cpp" \
  "$FIRMWARE_DIR/src/provisioning_codec.cpp" "$FIRMWARE_DIR/test/host/home_page_host_tests.cpp" \
  -o "$OUT_DIR/home_page_host_tests"

echo "OpenSSL: $OPENSSL"
"$OUT_DIR/pairing_host_tests" "$FIRMWARE_DIR/test/vectors/pairing_p256_commit_sas_v1.json"
"$OUT_DIR/pairing_http_host_tests" "$FIRMWARE_DIR/test/vectors/pairing_p256_commit_sas_v1.json"
"$OUT_DIR/board_page_host_tests"
"$OUT_DIR/home_page_host_tests"
