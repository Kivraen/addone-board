#pragma once

// The name lookups of a phone on the board's own Wi-Fi: every name is the
// board. A phone that joins a network first asks for a page it knows; when the
// board answers that instead, the phone opens the board's page by itself
// (iPhone) or offers to (Android, "Sign in to network"). ApServer moves the
// bytes. Pure C++ (host-tested).

#include <stddef.h>
#include <stdint.h>
#include <string.h>

namespace HotspotDns {

constexpr uint16_t kPort = 53;
constexpr size_t kMaxQueryBytes = 512;                    // a DNS message over UDP
constexpr size_t kMaxAnswerBytes = 12 + 255 + 4 + 16;     // head, name, type and class, one address
constexpr uint32_t kSecondsKept = 5;                      // the phone goes back to its own network soon

// Writes the answer to one query into `out` (kMaxAnswerBytes) and returns its
// length, or 0 for anything that is not one plain question (no answer then).
// IPv4 questions get `address`; any other type gets "no such record", so the
// phone does not wait for it.
inline size_t answer(const uint8_t* query, size_t length, const uint8_t address[4], uint8_t* out) {
  constexpr size_t kHead = 12;
  if (length < kHead + 5 || length > kMaxQueryBytes) return 0;
  if ((query[2] & 0xF8) != 0) return 0;            // an answer, or not a standard query
  if (query[4] != 0 || query[5] != 1) return 0;    // exactly one question
  size_t at = kHead;
  while (query[at] != 0) {
    if (query[at] > 63) return 0;                  // a question's name is never compressed
    at += 1 + static_cast<size_t>(query[at]);
    if (at - kHead > 254 || at + 5 > length) return 0;
  }
  const size_t end = at + 5;                       // the closing 0, type, class
  const bool internet = query[at + 3] == 0 && query[at + 4] == 1;
  const bool ipv4 = internet && query[at + 1] == 0 && (query[at + 2] == 1 || query[at + 2] == 255);

  memcpy(out, query, end);
  out[2] = static_cast<uint8_t>(0x84 | (query[2] & 0x01));  // answer, from the source; recursion as asked
  out[3] = 0x80;                                            // recursion available, no error
  memset(out + 6, 0, 6);
  if (!ipv4) return end;
  out[7] = 1;
  const uint8_t record[12] = {0xC0, kHead, 0, 1, 0, 1, 0, 0, 0, static_cast<uint8_t>(kSecondsKept), 0, 4};
  memcpy(out + end, record, sizeof(record));
  memcpy(out + end + sizeof(record), address, 4);
  return end + sizeof(record) + 4;
}

} // namespace HotspotDns
