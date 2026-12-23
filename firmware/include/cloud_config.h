#pragma once

#include "tls_roots.h"

// The public build (env addone-esp32dev-public) also defines
// ADDONE_CONFIG_PROFILE_PROD for the prod identity label and floor, so this
// branch must come first: it must never read cloud_config.prod.h.
#if defined(ADDONE_CONFIG_PROFILE_PUBLIC)
#if __has_include("cloud_config.public.h")
#include "cloud_config.public.h"
#else
#error "ADDONE_CONFIG_PROFILE_PUBLIC requires firmware/include/cloud_config.public.h (copy cloud_config.public.example.h)"
#endif
#elif defined(ADDONE_CONFIG_PROFILE_PROD)
#if __has_include("cloud_config.prod.h")
#include "cloud_config.prod.h"
#else
#error "ADDONE_CONFIG_PROFILE_PROD requires firmware/include/cloud_config.prod.h"
#endif
#elif defined(ADDONE_CONFIG_PROFILE_BETA)
#if __has_include("cloud_config.beta.h")
#include "cloud_config.beta.h"
#else
#error "ADDONE_CONFIG_PROFILE_BETA requires firmware/include/cloud_config.beta.h"
#endif
#elif __has_include("cloud_config.local.h")
#include "cloud_config.local.h"
#else
namespace CloudConfig {

// Development and beta values should be provided through ignored local headers before flashing real hardware.
// The firmware still compiles with these placeholders, but cloud RPC calls will be no-ops.
constexpr const char* kSupabaseAnonKey = "";
constexpr const char* kSupabaseProjectUrl = "";
constexpr const char* kSupabaseRootCaPem = "";
constexpr const char* kMqttBrokerHost = "";
constexpr uint16_t kMqttBrokerPort = 8883;
constexpr const char* kMqttBrokerUsername = "";
constexpr const char* kMqttBrokerPassword = "";
constexpr const char* kMqttBrokerCaPem = "";
constexpr const char* kMqttTopicPrefix = "addone";
constexpr bool kMqttUseTls = true;
constexpr bool kMqttAllowInsecureTls = false;
constexpr const char* kBootstrapWifiSsid = "";
constexpr const char* kBootstrapWifiPassword = "";

} // namespace CloudConfig
#endif

#if defined(ADDONE_CONFIG_PROFILE_PUBLIC)
// The compiler's check, whatever the header's text looks like. Boards fetch
// their own broker credentials and get Wi-Fi only from setup (BS-04).
static_assert(CloudConfig::kMqttBrokerUsername[0] == '\0', "public build: kMqttBrokerUsername must be empty");
static_assert(CloudConfig::kMqttBrokerPassword[0] == '\0', "public build: kMqttBrokerPassword must be empty");
static_assert(CloudConfig::kBootstrapWifiSsid[0] == '\0', "public build: kBootstrapWifiSsid must be empty");
static_assert(CloudConfig::kBootstrapWifiPassword[0] == '\0', "public build: kBootstrapWifiPassword must be empty");
static_assert(!CloudConfig::kMqttAllowInsecureTls, "public build: kMqttAllowInsecureTls must be false");
#endif

// Every build that connects over TLS also trusts the public roots, so the
// broker certificate can change before the private root expires on 2027-03-27.
static_assert(TlsRoots::endsWithRoots(CloudConfig::kMqttBrokerCaPem, ADDONE_TLS_BROKER_NEXT_ROOTS_PEM),
              "kMqttBrokerCaPem must end with ADDONE_TLS_BROKER_NEXT_ROOTS_PEM (see tls_roots.h)");
static_assert(TlsRoots::endsWithRoots(CloudConfig::kSupabaseRootCaPem, ADDONE_TLS_CLOUD_ROOTS_PEM),
              "kSupabaseRootCaPem must end with ADDONE_TLS_CLOUD_ROOTS_PEM (see tls_roots.h)");

#ifndef ADDONE_MQTT_BROKER_TLS_SERVER_NAME
#define ADDONE_MQTT_BROKER_TLS_SERVER_NAME ""
#endif

// Gate UART logs that print Supabase RPC bodies (issue_device_mqtt_credentials
// returns the per-device MQTT password — leaks via UART on USB access).
// Default: OFF in any shipped build. Local dev profile may set =1 via build flag.
#ifndef ADDONE_DEBUG_LOG_RPC_BODIES
#define ADDONE_DEBUG_LOG_RPC_BODIES 0
#endif

// Board identity environment label (Docs/plans/r2-board-identity-design.md,
// section 2: K = HMAC(root, "addone/cloud-proof/v1/" + env)). One label per
// backend project: the prod profile talks to the prod project, every other
// profile (local, beta/test) to the dev project. A profile header may define
// ADDONE_IDENTITY_ENV_LABEL itself to override this.
#ifndef ADDONE_IDENTITY_ENV_LABEL
#if defined(ADDONE_CONFIG_PROFILE_PROD)
#define ADDONE_IDENTITY_ENV_LABEL "prod"
#else
#define ADDONE_IDENTITY_ENV_LABEL "dev"
#endif
#endif

namespace CloudConfig {
// Optional TLS verification name for bootstrap deployments that still dial a raw IP.
constexpr const char* kMqttBrokerTlsServerName = ADDONE_MQTT_BROKER_TLS_SERVER_NAME;
constexpr const char* kIdentityEnvLabel = ADDONE_IDENTITY_ENV_LABEL;
} // namespace CloudConfig

#undef ADDONE_MQTT_BROKER_TLS_SERVER_NAME
#undef ADDONE_IDENTITY_ENV_LABEL
