#pragma once

// Public build config (env addone-esp32dev-public,
// Docs/plans/r5-browser-setup-design.md 4.1). Copy to cloud_config.public.h.
//
// Only values that are already public may go here: the Supabase project URL
// and its anon (public) key, the broker host, and the CA certificates. These
// placeholders are not real values.
//
// MUST stay empty, and CI fails the build otherwise
// (.github/workflows/firmware-public.yml, tools/firmware-release/):
//   - kMqttBrokerUsername / kMqttBrokerPassword: boards fetch their own
//     per-device broker credentials over HTTPS.
//   - kBootstrapWifiSsid / kBootstrapWifiPassword (BS-04): boards get Wi-Fi
//     only from setup.
// Do not define ADDONE_IDENTITY_ENV_LABEL here: the public build uses the prod
// label from cloud_config.h.

// TLS server name: a DNS-SAN on the broker certificate (see
// cloud_config.prod.example.h). Leave empty when kMqttBrokerHost is itself a
// DNS name in the SAN list.
#define ADDONE_MQTT_BROKER_TLS_SERVER_NAME ""

namespace CloudConfig {
constexpr const char* kSupabaseAnonKey = "your-public-supabase-anon-key";
constexpr const char* kSupabaseProjectUrl = "https://your-project-id.supabase.co";
constexpr const char* kSupabaseRootCaPem = ADDONE_TLS_CLOUD_ROOTS_PEM;
constexpr const char* kMqttBrokerHost = "your-broker-hostname";
constexpr uint16_t kMqttBrokerPort = 8883;
constexpr const char* kMqttBrokerUsername = "";
constexpr const char* kMqttBrokerPassword = "";
// The broker's current private root goes first, then the public roots.
constexpr const char* kMqttBrokerCaPem = R"PEM()PEM" ADDONE_TLS_BROKER_NEXT_ROOTS_PEM;
constexpr const char* kMqttTopicPrefix = "addone-prod";
constexpr bool kMqttUseTls = true;
constexpr bool kMqttAllowInsecureTls = false;
constexpr const char* kBootstrapWifiSsid = "";
constexpr const char* kBootstrapWifiPassword = "";
} // namespace CloudConfig
