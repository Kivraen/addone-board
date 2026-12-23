// FirmwareApp's side of the web app on the home network (home_page.h).

#include "firmware_app.h"

#include <Preferences.h>
#if defined(ADDONE_HOME_NETWORK)
#include <ESPmDNS.h>
#endif

#include "habit_core.h"

namespace {
constexpr const char* kNamespace = "ao_home";
constexpr const char* kKeysKey = "browsers";  // the keys, 16 bytes each, oldest first
constexpr const char* kBusy = "The board is busy. Try again.";
}  // namespace

#if defined(ADDONE_HOME_NETWORK)

bool FirmwareApp::tickHome_() {
  if (!homeLoaded_) {
    homeLoaded_ = true;
    homePorts_.load(homeAccess_);
    apServer_.setHome(&homePage_);
  }
  const bool wanted = standalone_ && state_ != FirmwareState::SetupRecovery && WiFi.status() == WL_CONNECTED;
  if (wanted && apServer_.homeOpen() && WiFi.localIP() != homeIp_) {
    apServer_.closeHome();  // the router gave another address: open under that one
    MDNS.end();
  }
  if (wanted && !apServer_.homeOpen()) {
    nameHome_();
    if (MDNS.begin(homeName_.substring(0, homeName_.indexOf('.')))) {
      MDNS.addService("http", "tcp", 80);
    } else {
      Serial.println("Home network: no .local name; the address still works.");
    }
    homeIp_ = WiFi.localIP();
    homeAddress_ = homeIp_.toString();
    apServer_.openHome(homeName_.c_str(), homeAddress_.c_str());
  } else if (!wanted && apServer_.homeOpen()) {
    apServer_.closeHome();
    MDNS.end();
  }
  homeAccess_.tick(millis());
  if (!apServer_.homeOpen()) {
    return false;
  }
  apServer_.loop();
  if (!homeAccess_.codeShown()) {
    return false;
  }

  // The code has the lights. A press only puts it away: it never marks a day.
  buttonInput_.loop();
  ambientLight_.loop();
  timeService_.update(true);
  if (buttonInput_.consumeLongHold()) {
    homeAccess_.dismiss(millis());
    recoveryRequestedAtRuntime_ = true;
    pendingSetupGrant_ = SetupGrant::Hold;
  } else if (buttonInput_.consumeShortPress()) {
    homeAccess_.dismiss(millis());
  }
  while (buttonInput_.consumeShortPress()) {
  }
  uint8_t digits[PairingCore::kCodeDigits] = {};
  if (!homeAccess_.codeShown() || !PairingHttp::codeDigits(homeAccess_.code(), digits)) {
    return false;
  }
  boardRenderer_.renderPairingState(PairingCore::Display::Code, digits,
                                    deviceSettings_.resolveBrightness(ambientLight_.normalized01()), millis());
  return true;
}

#else

bool FirmwareApp::tickHome_() { return false; }

#endif

// The hotspot's name; the board gets its ID, and so its final name, after the start.
void FirmwareApp::nameHome_() {
  homeName_ = identity_.apSsid() + ".local";
  homeName_.toLowerCase();
}

void FirmwareApp::HomePorts::load(HomeAccess::Access& access) {
  HomeAccess::Keys keys;
  Preferences prefs;
  if (prefs.begin(kNamespace, true)) {
    const size_t length = prefs.getBytesLength(kKeysKey);
    if (length <= sizeof(keys.key) && length % HomeAccess::kKeyBytes == 0 &&
        prefs.getBytes(kKeysKey, keys.key, length) == length) {
      keys.count = static_cast<uint8_t>(length / HomeAccess::kKeyBytes);
    }
    prefs.end();
  }
  access.load(keys);
}

bool FirmwareApp::HomePorts::save(const HomeAccess::Keys& keys) {
  Preferences prefs;
  if (!prefs.begin(kNamespace, false)) {
    return false;
  }
  const size_t length = keys.count * HomeAccess::kKeyBytes;
  const bool saved = length == 0 ? !prefs.isKey(kKeysKey) || prefs.remove(kKeysKey)
                                 : prefs.putBytes(kKeysKey, keys.key, length) == length;
  prefs.end();
  return saved;
}

bool FirmwareApp::HomePorts::readHome(SerialSetup::HomeInfo& out) {
  static_assert(sizeof(out.key) == HomeAccess::kKeyChars + 1, "one key");
  if (!Config::kHomeNetwork || !app_.standalone_) {
    return false;
  }
  app_.nameHome_();
  out.network = app_.provisioning_.savedSsid();
  out.name = app_.homeName_.c_str();
  if (app_.apServer_.homeOpen() && app_.homeAccess_.addBrowser(out.key) == HomeAccess::Result::Ok) {
    out.address = app_.homeAddress_.c_str();
  }
  return true;
}

bool FirmwareApp::HomePorts::readState(HomePage::State& out) {
  const DeviceSettingsState& settings = app_.deviceSettings_.current();
  out.firmwareVersion = Config::kFirmwareVersion;
  out.name = app_.homeName_.c_str();
  out.address = app_.homeAddress_.c_str();
  app_.serialSetupPorts_.readLocal(out.local);
  out.palette = settings.palettePreset;
  out.brightness = settings.brightness;
  out.ambientAuto = settings.ambientAuto;
  out.clockFromNetwork = app_.timeService_.fromServer();
  tm now{};
  if (!app_.hasAuthoritativeTime_() || !app_.timeService_.nowLogical(now)) {
    return true;
  }
  if (xSemaphoreTake(app_.stateMutex_, pdMS_TO_TICKS(100)) != pdTRUE) {
    return false;
  }
  app_.habitTracker_.checkWeekBoundary(now);
  const HabitCore& core = app_.habitTracker_.core();
  out.today = HabitTracker::dayNumber(now);
  out.start = core.anchor;
  out.hasToday = DayLog::encodeWindow(core.log, out.today, DayLog::kWindowDays, out.days, sizeof(out.days));
  core.render(out.lights);
  xSemaphoreGive(app_.stateMutex_);
  return true;
}

const char* FirmwareApp::HomePorts::setDay(int32_t day, bool done) {
  tm now{};
  if (!app_.hasAuthoritativeTime_() || !app_.timeService_.nowLogical(now)) {
    return "The board does not know the time yet.";
  }
  if (xSemaphoreTake(app_.stateMutex_, pdMS_TO_TICKS(100)) != pdTRUE) {
    return kBusy;
  }
  char date[11];
  DayLog::formatDate(day, date);
  HabitTracker::HistoryDraftUpdate update;
  update.localDate = date;
  update.isDone = done;
  String failure;
  const bool saved = app_.habitTracker_.applyHistoryDraft(&update, 1, String(), nullptr, now,
                                                          app_.habitTracker_.runtimeRevision(), failure);
  xSemaphoreGive(app_.stateMutex_);
  if (!saved) {
    Serial.println(failure);
    return "The board cannot change that day.";
  }
  return nullptr;
}

const char* FirmwareApp::HomePorts::setLook(const HomePage::Look& look) {
  DeviceSettingsSyncPayload settings;
  settings.hasBrightness = settings.hasAmbientAuto = settings.hasPalettePreset = true;
  settings.brightness = look.brightness;
  settings.ambientAuto = look.ambientAuto;
  settings.palettePreset = look.palette;
  if (xSemaphoreTake(app_.stateMutex_, pdMS_TO_TICKS(100)) != pdTRUE) {
    return kBusy;
  }
  String failure;
  const bool saved = app_.deviceSettings_.applySync(settings, failure);
  xSemaphoreGive(app_.stateMutex_);
  return saved ? nullptr : "The board could not save this. Try again.";
}

void FirmwareApp::HomePorts::setUpLocally(const LocalSetup::Request& request, LocalSetup::Reply& reply) {
  app_.serialSetupPorts_.setUpLocally(request, reply);
}

bool FirmwareApp::HomePorts::forgetNetwork() {
  if (!app_.provisioningAvailable_() || !app_.provisioning_.forgetSaved()) {
    return false;
  }
  app_.homeAddress_ = String();
  return true;
}
