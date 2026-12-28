#pragma once

#include <stdint.h>

// How long one network call may block the sync task (firmware_app.cpp
// syncTask_). Every cloud call (command poll, ack, heartbeat, runtime snapshot
// upload, MQTT connect) runs one after another on that task, so a call that
// hangs holds back the snapshot of a button press behind it.
//
// Boards without a broker login (self-built AK_ boards, by design R2) talk to
// the cloud only over HTTPS. The sync task keeps that connection while the board
// is in use (cloud_client.cpp); other calls open a new one. The
// Arduino WiFiClientSecure default handshake timeout is 120 s: one stalled
// handshake held a press's snapshot for about two minutes on the bench
// (2.0.0-beta.25: generated_at minutes after the press, last_seen_at gap 127 s).
// The timeouts below are set explicitly on every TLS client instead.
// Pure values (no Arduino), pinned by test/host/cloud_timing_host_tests.cpp.
namespace CloudTiming {

// TCP connect (HTTPClient::setConnectTimeout, WiFiClientSecure::setTimeout).
constexpr uint32_t kTcpConnectTimeoutMs = 5000;
// TLS handshake (WiFiClientSecure::setHandshakeTimeout, in seconds). A
// handshake with the live server takes 4 to more than 5 s, nearly all of it
// spent computing without a pause; how long depends on the server's certificates.
constexpr uint32_t kTlsHandshakeTimeoutS = 10;
// A core that stays busy this long restarts the board. The framework's 5 s cut
// off that handshake at every start (2.1.2, 2026-12-23), so the board never
// reached the server and could not fetch an update either.
constexpr uint32_t kTaskWatchdogS = 30;
// One wait for response bytes (HTTPClient::setTimeout).
constexpr uint32_t kHttpReadTimeoutMs = 8000;
// A whole call, from the name to the last byte. The framework waits for the
// rest of an answer as long as the connection stands, which can be hours.
constexpr uint32_t kHttpsCallLimitMs = 45000;
// The framework's DNS wait (WiFiGenericClass::hostByName), not settable.
constexpr uint32_t kDnsWaitMs = 4000;
// A dirty runtime snapshot is tried again this often while it has not landed.
constexpr uint32_t kRuntimeSnapshotRetryMs = 250;

// Memory a TLS connection needs while it opens: two buffers of 16 KB and a bit,
// each in one piece, and about 16 KB for the certificates and the handshake.
constexpr uint32_t kTlsBufferBytes = 16384 + 400;
constexpr uint32_t kTlsOpenBytes = 2 * kTlsBufferBytes + 16384;

constexpr bool roomForTls(uint32_t freeBytes, uint32_t largestBlock) {
  return freeBytes >= kTlsOpenBytes && largestBlock >= kTlsBufferBytes;
}

// Longest one HTTPS call without an answer can block the sync task. An answer
// that begins and then stops ends at kHttpsCallLimitMs.
constexpr uint32_t worstCaseHttpsCallMs() {
  return kDnsWaitMs + kTcpConnectTimeoutMs + kTlsHandshakeTimeoutS * 1000UL + kHttpReadTimeoutMs;
}

// Longest a press waits for its snapshot upload to start when the network
// fails once: the call already running on the sync task fails, then the
// snapshot is the next thing tried.
constexpr uint32_t worstCasePressToUploadStartMs() {
  return worstCaseHttpsCallMs() + kRuntimeSnapshotRetryMs;
}

}  // namespace CloudTiming
