// Only in the small over-the-air build (platformio.ini,
// addone-esp32dev-public-small): what makes the file fit the old update slots.
#ifdef ADDONE_SMALL_SLOT

#include <stdio.h>

// Replaces mbedtls's function through -Wl,--wrap. Its table of error texts takes
// about 15 KB, and the number in a log line says the same.
extern "C" void __wrap_mbedtls_strerror(int error, char* buffer, size_t size) {
  if (size > 0) {
    snprintf(buffer, size, "TLS error -0x%04x", static_cast<unsigned>(error < 0 ? -error : error));
  }
}

#endif
