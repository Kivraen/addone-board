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
// TLS handshake (WiFiClientSecure::setHandshakeTimeout, in seconds). A normal
// handshake on the ESP32 takes 1 to 3 s.
constexpr uint32_t kTlsHandshakeTimeoutS = 10;
// One wait for response bytes (HTTPClient::setTimeout).
constexpr uint32_t kHttpReadTimeoutMs = 8000;
// The framework's DNS wait (WiFiGenericClass::hostByName), not settable.
constexpr uint32_t kDnsWaitMs = 4000;
// A dirty runtime snapshot is tried again this often while it has not landed.
constexpr uint32_t kRuntimeSnapshotRetryMs = 250;

// Longest one failing HTTPS call can block the sync task.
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
