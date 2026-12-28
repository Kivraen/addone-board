#pragma once

// Forced into every src/ file of the simulator build (test/sim/README.md): the
// real firmware on an ESP32 in QEMU, which has no radio and no light output.
// `WiFi` becomes a stand-in whose two networks are both QEMU's Ethernet card,
// and the lights are only kept in memory (Bench reads them).

#ifdef __cplusplus
#include <Arduino.h>
#include <ESPmDNS.h>
#include <FastLED.h>
#include <WiFi.h>
#include <esp_wifi.h>

class SimWiFi {
public:
  wifi_mode_t getMode() const { return mode_; }
  bool mode(wifi_mode_t mode);
  int begin(const char* ssid = nullptr, const char* pass = nullptr);
  bool disconnect(bool wifiOff = false, bool eraseAp = false);
  wl_status_t status() const { return isConnected() ? WL_CONNECTED : WL_DISCONNECTED; }
  bool isConnected() const { return connected_ && millis() - joinedAtMs_ >= 500; }
  bool softAP(const String& ssid, const char* pass, int channel, bool hidden, int clients);
  bool softAPdisconnect(bool wifiOff);
  int softAPgetStationNum() const { return hotspot_ && joined_ ? 1 : 0; }
  IPAddress softAPIP() const { return IPAddress(192, 168, 4, 1); }
  IPAddress localIP() const { return connected_ ? IPAddress(192, 168, 50, 23) : IPAddress(); }
  void persistent(bool) {}
  void setScanMethod(wifi_scan_method_t) {}
  bool enableSTA(bool) { return mode(mode_ == WIFI_MODE_AP || mode_ == WIFI_MODE_APSTA ? WIFI_MODE_APSTA : WIFI_MODE_STA); }
  void setMinSecurity(wifi_auth_mode_t lowest) { lowest_ = lowest; }
  esp_err_t getConfig(wifi_config_t* conf);
  esp_err_t setConfig(const wifi_config_t* conf);
  bool setHostname(const char*) { return true; }
  template <typename... A> wifi_event_id_t onEvent(A&&...) { return 1; }
  template <typename... A> int16_t scanNetworks(A&&...) { return 1; }
  int16_t scanComplete() { return 1; }
  void scanDelete() {}
  String SSID(int = 0) { return "SimHome"; }
  int32_t RSSI(int = 0) { return -40; }
  wifi_auth_mode_t encryptionType(int) { return WIFI_AUTH_WPA2_PSK; }
  int hostByName(const char*, IPAddress&) { return 0; }

  volatile bool joined_ = false;  // `{"bench":"join","ms":1}`: a phone on the hotspot

  // `{"bench":"silent"}`: joined, but nothing passes until the next join.
  volatile bool silent_ = false;

  // How the home network in the air protects itself; the radio's own rule (a
  // network below the config's lowest security is not found) is copied here.
  volatile int airAuth_ = WIFI_AUTH_WPA2_PSK;

private:
  wifi_auth_mode_t lowest_ = WIFI_AUTH_WPA2_PSK;
  wifi_mode_t mode_ = WIFI_MODE_NULL;
  volatile bool connected_ = false;
  uint32_t joinedAtMs_ = 0;  // a join takes a moment, as on the radio
  volatile bool hotspot_ = false;
};
extern SimWiFi simWiFi;
#define WiFi simWiFi

#define esp_wifi_disconnect() (simWiFi.disconnect(), ESP_OK)
#define esp_wifi_get_config(i, c) (simWiFi.getConfig(c))
#define esp_wifi_set_config(i, c) (simWiFi.setConfig(c))
#define esp_wifi_set_storage(s) (ESP_OK)
#define esp_wifi_scan_stop() (ESP_OK)

struct SimMdns {
  bool begin(const String&) { return true; }
  void addService(const char*, const char*, uint16_t) {}
  void end() {}
};
extern SimMdns simMdns;
#define MDNS simMdns

struct SimLights : CFastLED {
  void show() {}
  // The real one shows right away and would start the real light driver.
  void clear(bool = false) { if (size()) clearData(); }
};
extern SimLights simLights;
#define FastLED simLights

// QEMU's light sensor input never finishes a reading.
#define analogRead(pin) 1500
// Its button pin reads as held down; Bench presses the button instead.
#define digitalRead(pin) HIGH
#endif
