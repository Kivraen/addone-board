#pragma once

// The public build talks to the AddOne server, so a board set up in the browser
// can join an account and work with the app. A board set up without an account
// never calls it. Everything here is public: the server's address, its public
// (anon) key, and certificates. Your own server: put its values here (shape and
// rules: cloud_config.public.example.h).

// A name on the broker's certificate; the board dials the address below.
#define ADDONE_MQTT_BROKER_TLS_SERVER_NAME "mqtt-beta.addone.studio"

namespace CloudConfig {
constexpr const char* kSupabaseAnonKey = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5kYXh0b2ppZnhudmlnZWxhcG9uIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzY1ODE2MTgsImV4cCI6MjA5MjE1NzYxOH0.H6vi26m66Z-7f3OA6XQaVN0mh0XEqL0hTBFSEi3WhIQ";
constexpr const char* kSupabaseProjectUrl = "https://ndaxtojifxnvigelapon.supabase.co";
constexpr const char* kSupabaseRootCaPem = ADDONE_TLS_CLOUD_ROOTS_PEM;
constexpr const char* kMqttBrokerHost = "72.62.200.12";
constexpr uint16_t kMqttBrokerPort = 8883;
// Each board gets its own login over HTTPS, once the server gives them out.
// Until then it asks for changes over HTTPS.
constexpr const char* kMqttBrokerUsername = "";
constexpr const char* kMqttBrokerPassword = "";
// The broker's current private root (to 2027-03-27) first, then the public roots.
constexpr const char* kMqttBrokerCaPem = R"PEM(
-----BEGIN CERTIFICATE-----
MIIDNDCCAhygAwIBAgIUYSjQ3P75b6WN1QUKqxtwI4Izc2MwDQYJKoZIhvcNAQEL
BQAwIDEeMBwGA1UEAwwVQWRkT25lIEJldGEgTVFUVCBSb290MB4XDTI2MDMyNzA0
MjE1M1oXDTI3MDMyNzA0MjE1M1owIDEeMBwGA1UEAwwVQWRkT25lIEJldGEgTVFU
VCBSb290MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA0liqi5ueSNN7
aWzMtVGd2SK+XTz+jfBff9RIhUyIafQU1nH/RxAZwkpPDtmreLtO98gZeiOlGIrj
SIZEtDEnzOvnhw2pZEQ6OsnB2x0G1YoiIF/drBXgFC/StujffCqDV3nDoI8BGZr6
Kd2a+D0P4G9pYavSkbvQqI+EG1T/pb2YfAUU4zU8wTBROfYXl56PjHMl8tj1g1WJ
nrZTsj8PDWQJWnxkCqKBb42eLnzBnbXj41koiXDHiuUfGRwAhQTG4ug+3d/hL85e
sbQjs7TGeu27IaSqmurRcKDe6VIO/kI2Sx6myNfT1IgNnV2plrzYDnF5XH3Um58r
T1CI7g8UqQIDAQABo2YwZDASBgNVHRMBAf8ECDAGAQH/AgEAMA4GA1UdDwEB/wQE
AwIBhjAdBgNVHQ4EFgQUJLw9EFP4l+6IpNGY/dYiuch5rpkwHwYDVR0jBBgwFoAU
JLw9EFP4l+6IpNGY/dYiuch5rpkwDQYJKoZIhvcNAQELBQADggEBAEKnJZ6m175h
A429Mwc460pfJZh5njN85ap+EVdGRB942BibA39X34nBrQ8PxunaXbrLL3rp5reO
CbMjp0+NPCuHbUXGmTBqX8TXq23OccXFc7MF2CWFYkHmfFtdJ8oZu//6Tx4pHP9i
NwPzPUHFR4wo68wwEAPARBjCrE4wL1RjnsQ5DDt5JLlzKLZ3wLMY5Kbj8yQ69DyK
1i3FX3aIvO7baHEiMvV5cAbOfAOaIg0aEuFmu140bIWX2E19rsHrQeAWktL6K/kB
h3xzpPy0mU4m401I8QFbsjH+oNppcS2sb4e3w+LRzSVry84oCjwdpq/28wSg5SsE
ewl8P8vBxuA=
-----END CERTIFICATE-----
)PEM" ADDONE_TLS_BROKER_NEXT_ROOTS_PEM;
constexpr const char* kMqttTopicPrefix = "addone-prod";
constexpr bool kMqttUseTls = true;
constexpr bool kMqttAllowInsecureTls = false;
constexpr const char* kBootstrapWifiSsid = "";
constexpr const char* kBootstrapWifiPassword = "";
} // namespace CloudConfig
