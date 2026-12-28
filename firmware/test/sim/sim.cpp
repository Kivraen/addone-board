// QEMU's `open_eth` card as two networks: 192.168.4.1 while the hotspot is
// open, 192.168.50.23 while the "home Wi-Fi" is joined. Any network name joins
// except one that starts with "Bad".

#include "sim.h"

#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <esp_netif.h>
#include <lwip/dns.h>
#include <lwip/etharp.h>
#include <lwip/netif.h>
#include <lwip/prot/ethernet.h>
#include <lwip/tcpip.h>

#undef FastLED
SimWiFi simWiFi;
SimLights simLights;
SimMdns simMdns;

namespace {

constexpr uintptr_t kBase = 0x3FF69000;
volatile uint32_t& reg(uint32_t offset) { return *reinterpret_cast<volatile uint32_t*>(kBase + offset); }
struct Descriptor {
  volatile uint32_t flags;  // length << 16 | flags
  volatile uint32_t buffer;
};
Descriptor* const kTx = reinterpret_cast<Descriptor*>(kBase + 0x400);
constexpr int kRxCount = 8;
Descriptor* const kRx = kTx + 1;
constexpr uint32_t kReady = 0x8000, kLast = 0x2000;

uint8_t txBuffer[1536];
uint8_t rxBuffer[kRxCount][1536];
netif hotspotIf, homeIf;
const uint8_t kMac[6] = {0x02, 0, 0, 0xAD, 0xD0, 0x01};

err_t send(netif*, pbuf* packet) {
  while (kTx->flags & kReady) vTaskDelay(1);
  const uint16_t length = pbuf_copy_partial(packet, txBuffer, sizeof(txBuffer), 0);
  kTx->buffer = reinterpret_cast<uint32_t>(txBuffer);
  kTx->flags = (static_cast<uint32_t>(length) << 16) | kReady | kLast | 0x1800;
  return ERR_OK;
}

err_t initNetif(netif* n) {
  n->name[0] = 's';
  n->name[1] = 'm';
  n->output = etharp_output;
  n->linkoutput = send;
  n->mtu = 1500;
  n->hwaddr_len = 6;
  memcpy(n->hwaddr, kMac, 6);
  n->flags = NETIF_FLAG_BROADCAST | NETIF_FLAG_ETHARP | NETIF_FLAG_ETHERNET | NETIF_FLAG_LINK_UP;
  return ERR_OK;
}

void receive(void*) {
  int next = 0;
  for (;;) {
    Descriptor& slot = kRx[next];
    if (slot.flags & kReady) {
      vTaskDelay(1);
      continue;
    }
    const uint16_t length = static_cast<uint16_t>(slot.flags >> 16);
    const uint8_t* frame = rxBuffer[next];
    // The address asked for (ARP) or sent to (IP) picks the network.
    const uint8_t* target = frame[12] == 0x08 && frame[13] == 0x06 ? frame + 38 : frame + 30;
    netif* to = target[2] == 4 ? &hotspotIf : &homeIf;
    if (length > 34 && netif_is_up(to) && !(to == &homeIf && simWiFi.silent_)) {
      if (pbuf* packet = pbuf_alloc(PBUF_RAW, length, PBUF_RAM)) {
        pbuf_take(packet, frame, length);
        if (to->input(packet, to) != ERR_OK) pbuf_free(packet);
      }
    }
    slot.flags = kReady | (next == kRxCount - 1 ? kLast : 0);
    next = (next + 1) % kRxCount;
  }
}

void addNetifs(void*) {
  ip4_addr_t address, mask, gateway;
  IP4_ADDR(&mask, 255, 255, 0, 0);
  IP4_ADDR(&address, 192, 168, 4, 1);
  IP4_ADDR(&gateway, 192, 168, 0, 2);
  netif_add(&hotspotIf, &address, &mask, &gateway, nullptr, initNetif, tcpip_input);
  IP4_ADDR(&address, 192, 168, 50, 23);
  IP4_ADDR(&gateway, 192, 168, 0, 2);
  netif_add(&homeIf, &address, &mask, &gateway, nullptr, initNetif, tcpip_input);
  reg(0x20) = 1;  // one transmit descriptor
  for (int i = 0; i < kRxCount; ++i) {
    kRx[i].buffer = reinterpret_cast<uint32_t>(rxBuffer[i]);
    kRx[i].flags = kReady | (i == kRxCount - 1 ? kLast : 0);
  }
  reg(0x40) = (kMac[2] << 24) | (kMac[3] << 16) | (kMac[4] << 8) | kMac[5];
  reg(0x44) = (kMac[0] << 8) | kMac[1];
  reg(0x00) = 0x1 | 0x2 | 0x20 | 0x2000 | 0x8000;
  xTaskCreate(receive, "sim_eth", 8192, nullptr, 5, nullptr);
}

void setUp(void* n) {
  netif_set_up(static_cast<netif*>(n));
#if defined(ADDONE_SIM_DNS)
  // The computer that runs QEMU answers name lookups (test/sim/faults).
  ip_addr_t computer = IPADDR4_INIT_BYTES(192, 168, 0, 2);
  dns_setserver(0, &computer);
  netif_set_default(&homeIf);
#endif
}
void setDown(void* n) { netif_set_down(static_cast<netif*>(n)); }

struct Lookup {
  const char* name;
  SemaphoreHandle_t done;
  volatile uint32_t address;
};

void found(const char*, const ip_addr_t* address, void* context) {
  Lookup* lookup = static_cast<Lookup*>(context);
  if (address) lookup->address = ip_2_ip4(address)->addr;
  xSemaphoreGive(lookup->done);
}

void lookUp(void* context) {
  ip_addr_t address;
  const err_t result = dns_gethostbyname(static_cast<Lookup*>(context)->name, &address, found, context);
  if (result != ERR_INPROGRESS) found(nullptr, result == ERR_OK ? &address : nullptr, context);
}

} // namespace

// The core's own needs its Wi-Fi started (platformio.ini, --wrap). As long as
// that one waits, 4 s; a late answer still finds its Lookup, which stays.
extern "C" int __wrap__ZN16WiFiGenericClass10hostByNameEPKcR9IPAddress(const char* name, IPAddress& result) {
  if (result.fromString(name)) return 1;
  Lookup* lookup = new Lookup{name, xSemaphoreCreateBinary(), 0};
  tcpip_callback(lookUp, lookup);
  if (xSemaphoreTake(lookup->done, pdMS_TO_TICKS(4000)) != pdTRUE) return 0;
  result = lookup->address;
  vSemaphoreDelete(lookup->done);
  delete lookup;
  return result != IPAddress() ? 1 : 0;
}

bool SimWiFi::mode(wifi_mode_t mode) {
  static bool started = false;
  if (!started) {
    started = true;
    esp_netif_init();
    tcpip_callback(addNetifs, nullptr);
  }
  mode_ = mode;
  return true;
}

// What the radio holds after a start: a network stored by firmware before
// 2.2.1, with a password and no lowest security.
wifi_config_t& simStaConfig() {
  static wifi_config_t conf = {};
  static bool loaded = false;
  if (!loaded) {
    loaded = true;
    strcpy(reinterpret_cast<char*>(conf.sta.ssid), "SimHome");
    strcpy(reinterpret_cast<char*>(conf.sta.password), "simulated");
    conf.sta.threshold.authmode = WIFI_AUTH_OPEN;
  }
  return conf;
}

esp_err_t SimWiFi::getConfig(wifi_config_t* conf) {
  *conf = simStaConfig();
  return ESP_OK;
}

esp_err_t SimWiFi::setConfig(const wifi_config_t* conf) {
  simStaConfig() = *conf;
  return ESP_OK;
}

int SimWiFi::begin(const char* ssid, const char* pass) {
  mode(mode_ == WIFI_MODE_AP || mode_ == WIFI_MODE_APSTA ? WIFI_MODE_APSTA : WIFI_MODE_STA);
  wifi_config_t& conf = simStaConfig();
  if (ssid) {
    memset(&conf, 0, sizeof(conf));
    strncpy(reinterpret_cast<char*>(conf.sta.ssid), ssid, sizeof(conf.sta.ssid));
    if (pass) strncpy(reinterpret_cast<char*>(conf.sta.password), pass, sizeof(conf.sta.password));
    conf.sta.threshold.authmode = pass && pass[0] ? lowest_ : WIFI_AUTH_OPEN;
  }
  const bool secureEnough = airAuth_ >= static_cast<int>(conf.sta.threshold.authmode);
  connected_ = ssid && strncmp(ssid, "Bad", 3) != 0 && secureEnough;
  Serial.printf("SIM join %s: lowest security %d, in the air %d, %s\n", ssid ? "by name" : "stored",
                conf.sta.threshold.authmode, static_cast<int>(airAuth_), connected_ ? "joined" : "not found");
  joinedAtMs_ = millis();
  silent_ = false;
  if (connected_) tcpip_callback(setUp, &homeIf);
  return status();
}

bool SimWiFi::disconnect(bool, bool) {
  if (connected_) tcpip_callback(setDown, &homeIf);
  connected_ = false;
  return true;
}

bool SimWiFi::softAP(const String& ssid, const char*, int, bool, int) {
  hotspot_ = true;
  tcpip_callback(setUp, &hotspotIf);
  Serial.printf("SIM hotspot %s\n", ssid.c_str());
  return true;
}

bool SimWiFi::softAPdisconnect(bool) {
  if (hotspot_) tcpip_callback(setDown, &hotspotIf);
  hotspot_ = false;
  mode_ = WIFI_MODE_STA;
  return true;
}
