#pragma once

// TLS server name override. MUST be a hostname that appears as a DNS-SAN in
// the broker cert — ESP32 mbedtls does not match the SNI against IP-SANs or
// CN, only DNS-SANs (CN matching has been deprecated since Baseline
// Requirements 2012). When dialing by IP (kMqttBrokerHost = "<ip>") with a
// cert whose DNS-SAN is "mqtt-beta.addone.studio", set this to
// "mqtt-beta.addone.studio" even though TCP still targets the raw IP.
// Leave empty ONLY when kMqttBrokerHost is itself a DNS name in the SAN list.
#define ADDONE_MQTT_BROKER_TLS_SERVER_NAME "mqtt-beta.addone.studio"

namespace CloudConfig {
constexpr const char* kSupabaseAnonKey = "your-prod-supabase-anon-key";
constexpr const char* kSupabaseProjectUrl = "https://your-prod-project-id.supabase.co";
constexpr const char* kSupabaseRootCaPem = ADDONE_TLS_CLOUD_ROOTS_PEM;
constexpr const char* kMqttBrokerHost = "your-prod-broker-hostname-or-ip";
constexpr uint16_t kMqttBrokerPort = 8883;
constexpr const char* kMqttBrokerUsername = "";
constexpr const char* kMqttBrokerPassword = "";
// The broker's current private root goes first, then the public roots.
constexpr const char* kMqttBrokerCaPem = R"PEM()PEM" ADDONE_TLS_BROKER_NEXT_ROOTS_PEM;
constexpr const char* kMqttTopicPrefix = "addone-prod";
constexpr bool kMqttUseTls = true;
constexpr bool kMqttAllowInsecureTls = false;
// Production builds MUST leave bootstrap creds empty (BS-04). Recovery falls
// back to the AP-provisioned Wi-Fi credentials only.
constexpr const char* kBootstrapWifiSsid = "";
constexpr const char* kBootstrapWifiPassword = "";
} // namespace CloudConfig
