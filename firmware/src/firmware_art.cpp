// FirmwareApp's side of what happens after a check-in (after_checkin.h): the owner's choice, the
// piece the board keeps, and showing both.

#include "firmware_app.h"

#include <ArduinoJson.h>
#include <Preferences.h>
#include <nvs.h>

#include "board_art.h"

namespace {
constexpr const char* kNamespace = "ao_art";
constexpr const char* kChoiceKey = "choice";
constexpr const char* kPieceKey = "piece";
constexpr uint8_t kChoiceVersion = 1;
// Storage is counted in entries of 32 bytes. This much stays free for the days and the Wi-Fi.
constexpr size_t kEntriesKeptFree = 126;

const char* const kShowNames[AfterCheckin::kShows] = {"off", "clock", "number", "piece"};
const char* const kLevelNames[3] = {"day", "goal", "extra"};

bool roomFor(size_t bytes) {
  nvs_stats_t stats{};
  return nvs_get_stats(nullptr, &stats) == ESP_OK && stats.free_entries >= bytes / 32 + 4 + kEntriesKeptFree;
}

uint8_t* pixels(BoardFrame& frame) { return frame.pixels[0][0].raw; }

// Takes the fields a command names; the others stay. False when one is not allowed.
bool readChoice(JsonObjectConst payload, AfterCheckin::Settings& settings) {
  if (!payload["show"].isNull()) {
    const char* wanted = payload["show"] | "";
    uint8_t show = 0;
    while (show < AfterCheckin::kShows && strcmp(kShowNames[show], wanted) != 0) ++show;
    if (show == AfterCheckin::kShows) return false;
    settings.show = show;
  }
  if (!payload["minutes"].isNull()) {
    const int minutes = payload["minutes"] | 0;
    if (minutes < 0 || minutes > AfterCheckin::kMaxMinutes) return false;
    settings.minutes = minutes;
  }
  for (uint8_t level = 0; level < 3; ++level) {
    JsonVariantConst value = payload[kLevelNames[level]];
    if (value.isNull()) continue;
    const int press = value | -1;
    if (!AfterCheckin::validPress(press)) return false;
    settings.press[level] = press;
  }
  if (!payload["hour12"].isNull()) settings.hour12 = payload["hour12"].as<bool>();
  return true;
}
}  // namespace

void FirmwareApp::loadArt_() {
  Preferences prefs;
  if (!prefs.begin(kNamespace, true)) return;
  uint8_t stored[sizeof(AfterCheckin::Settings) + 1];
  if (prefs.getBytesLength(kChoiceKey) == sizeof(stored) &&
      prefs.getBytes(kChoiceKey, stored, sizeof(stored)) == sizeof(stored) && stored[0] == kChoiceVersion) {
    memcpy(&artSettings_, stored + 1, sizeof(artSettings_));
    artSettings_.piece[sizeof(artSettings_.piece) - 1] = '\0';
  }
  prefs.end();
}

void FirmwareApp::forgetArt_() {
  Preferences prefs;
  if (prefs.begin(kNamespace, false)) {
    prefs.clear();
    prefs.end();
  }
  artSettings_ = AfterCheckin::Settings{};
}

FirmwareApp::ArtReport FirmwareApp::artReport_() const {
  // Since when it plays lets an app that wakes up later join in, or see that it is over. Art for a
  // while counts from its last start, art until the next day from the first, as a story does.
  const bool plays = artPlayer_.active() && !artPlayer_.trial();
  return {artSettings_, plays ? static_cast<int32_t>((artSettings_.minutes ? artPlayer_.playedMs(millis()) : millis() - artSinceMs_) / 1000) : -1};
}

void FirmwareApp::describeArt_(const ArtReport& art, JsonObject out) {
  out["show"] = kShowNames[art.settings.show < AfterCheckin::kShows ? art.settings.show : 0];
  out["minutes"] = art.settings.minutes;
  for (uint8_t level = 0; level < 3; ++level) out[kLevelNames[level]] = art.settings.press[level];
  out["hour12"] = art.settings.hour12;
  if (art.settings.piece[0]) out["piece"] = art.settings.piece;
  if (art.playingS >= 0) out["playing_s"] = art.playingS;
}

// {"show","minutes","day","goal","extra","hour12","piece","data","try","stop",
// "expires_at"}, each one optional. "try" plays it now, for a moment, and keeps nothing. "stop" only
// ends what plays. Neither means anything hours later, so both come with "expires_at".
bool FirmwareApp::applyArtCommand_(const String& payloadJson, String& failureReason) {
  DynamicJsonDocument doc(payloadJson.length() + 1024);
  if (deserializeJson(doc, payloadJson)) {
    failureReason = "Failed to parse board art payload.";
    return false;
  }
  JsonObjectConst payload = doc.as<JsonObjectConst>();
  const String expiresAt = payload["expires_at"] | "";
  const String now = timeService_.currentUtcIsoTimestamp();
  if (!expiresAt.isEmpty() && !now.isEmpty() && now >= expiresAt) {
    failureReason = "Too late to show board art.";
    return false;
  }
  if (payload["stop"] | false) {
    if (state_ == FirmwareState::Reward) enterState_(FirmwareState::Tracking);
    return true;
  }
  AfterCheckin::Settings wanted = artSettings_;
  if (!readChoice(payload, wanted)) {
    failureReason = "Board art payload is invalid.";
    return false;
  }

  std::unique_ptr<uint8_t[]> piece;
  size_t length = 0;
  const char* data = payload["data"] | "";
  if (data[0]) {
    const char* name = payload["piece"] | "";
    piece.reset(new (std::nothrow) uint8_t[BoardArt::kMaxBytes]);
    if (!piece || !AfterCheckin::validPieceName(name) ||
        !PairingCore::base64urlDecode(data, strlen(data), piece.get(), BoardArt::kMaxBytes, length) ||
        !BoardArt::valid(piece.get(), length)) {
      failureReason = "Board art piece is invalid.";
      return false;
    }
    strlcpy(wanted.piece, name, sizeof(wanted.piece));
  }

  if (payload["try"] | false) {
    if ((state_ != FirmwareState::Tracking && state_ != FirmwareState::Reward) || recoveryVisualActive_ ||
        onboardingVisualActive_ || pendingFactoryReset_ || recoveryRequestedAtRuntime_) {
      failureReason = "The board can't show art right now.";
      return false;
    }
    if (state_ == FirmwareState::Reward && !artPlayer_.trial()) artResumes_ = true;
    if (piece) {
      // The stored one can already be tomorrow's: today's waits here.
      if (artResumes_ && !artKept_) artKept_ = std::move(artPiece_);
      artPiece_ = std::move(piece);
    } else if (state_ != FirmwareState::Reward) {
      artPiece_.reset();
    }
    const uint8_t animation = wanted.press[0] > 0 && wanted.press[0] != AfterCheckin::kNoAnimation && !payload["day"].isNull()
                                  ? wanted.press[0] - 1
                                  : AfterCheckin::kNoAnimation;
    return playArt_(wanted, animation, AfterCheckin::kTryMs, true, false) || (failureReason = "There is nothing to show.", false);
  }

  if (wanted.show == AfterCheckin::Piece && !wanted.piece[0]) {
    failureReason = "Board art piece is missing.";
    return false;
  }
  if (stateMutex_ && xSemaphoreTake(stateMutex_, pdMS_TO_TICKS(25)) != pdTRUE) {
    failureReason = "Device state busy.";
    return false;
  }
  Preferences prefs;
  bool saved = roomFor(length + sizeof(wanted)) && prefs.begin(kNamespace, false);
  if (saved) {
    if (length) saved = prefs.putBytes(kPieceKey, piece.get(), length) == length;
    uint8_t stored[sizeof(wanted) + 1];
    stored[0] = kChoiceVersion;
    memcpy(stored + 1, &wanted, sizeof(wanted));
    saved = saved && prefs.putBytes(kChoiceKey, stored, sizeof(stored)) == sizeof(stored);
    prefs.end();
  }
  if (saved) {
    artSettings_ = wanted;
    saved = habitTracker_.bumpRevisionForSettings();
  }
  if (stateMutex_) xSemaphoreGive(stateMutex_);
  if (!saved) {
    failureReason = "Failed to store board art.";
    return false;
  }
  markRuntimeSnapshotDirty_();
  // Today is done already, or its art plays: the new choice shows at once. A new piece alone is the
  // next one of "another one every day" and waits.
  const bool playing = state_ == FirmwareState::Reward && (!artPlayer_.trial() || artResumes_);
  if (payload["show"].isNull() ? playing && !payload["minutes"].isNull()
                               : playing || ((state_ == FirmwareState::Reward || state_ == FirmwareState::Tracking) &&
                                             !recoveryVisualActive_ && !onboardingVisualActive_ && isTodayDone_())) {
    artResumes_ = payload["show"].isNull();  // another length only: a story goes on
    showArtNow_();
  }
  return true;
}

bool FirmwareApp::isTodayDone_() const {
  tm now{};
  return hasAuthoritativeTime_() && timeService_.nowLogical(now) && habitTracker_.isDoneOn(now);
}

void FirmwareApp::showArtNow_() {
  // After a try-out a story goes on where it was.
  const bool plays = startArt_(AfterCheckin::kNoAnimation, false);
  artResumes_ = false;
  enterState_(plays ? FirmwareState::Reward : FirmwareState::Tracking);
}

// The day was just marked done, at the board or in the app. The caller holds stateMutex_ and enters
// Reward when this says so.
bool FirmwareApp::startAfterCheckin_(int8_t successBefore) {
  const HabitCore& core = habitTracker_.core();
  const int32_t today = core.boardToday();
  const CheckinAnimation::Level level =
      AfterCheckin::levelFor(habitTracker_.isSimple(), successBefore, core.grid.success[0]);
  const uint8_t animation = AfterCheckin::animationFor(artSettings_, level, today);
  return startArt_(animation, true);
}

// The owner's art, from now on.
bool FirmwareApp::startArt_(uint8_t animation, bool checkIn) {
  if (artKept_) artPiece_ = std::move(artKept_);
  if (!artResumes_) artSinceMs_ = millis();
  if (!artResumes_ || artSettings_.show != AfterCheckin::Piece) artPiece_.reset();
  Preferences prefs;
  if (!artPiece_ && artSettings_.show == AfterCheckin::Piece && prefs.begin(kNamespace, true)) {
    const size_t length = prefs.getBytesLength(kPieceKey);
    artPiece_.reset(length > 0 && length <= BoardArt::kMaxBytes ? new (std::nothrow) uint8_t[length] : nullptr);
    if (artPiece_ &&
        (prefs.getBytes(kPieceKey, artPiece_.get(), length) != length || !BoardArt::valid(artPiece_.get(), length))) {
      artPiece_.reset();
    }
    prefs.end();
  }
  return playArt_(artSettings_, animation, AfterCheckin::artMs(artSettings_), false, checkIn);
}

bool FirmwareApp::playArt_(const AfterCheckin::Settings& settings, uint8_t animation, uint32_t artMs, bool trial,
                           bool checkIn) {
  // Without its piece the board has nothing to draw: the animation alone.
  const uint8_t show = settings.show == AfterCheckin::Piece && !artPiece_ ? static_cast<uint8_t>(AfterCheckin::Nothing)
                                                                          : settings.show;
  artHour12_ = settings.hour12;
  if (!artPlayer_.start(animation, show, artMs, habitTracker_.core().boardToday(), trial, checkIn, millis())) return false;
  Serial.printf("Art: animation %u, show %u, try %d, free %u, block %u\n", animation, show, trial, ESP.getFreeHeap(),
                ESP.getMaxAllocHeap());
  if (trial) enterState_(FirmwareState::Reward);
  return true;
}

void FirmwareApp::endArt_() {
  artPlayer_.clear();
  artResumes_ = false;
  artPiece_.reset();
  artKept_.reset();
}

void FirmwareApp::drawArt_(uint32_t ms, BoardFrame& out) {
  tm now{};
  if (artPlayer_.show() == AfterCheckin::Piece && artPiece_) {
    int32_t share = static_cast<int32_t>(ms) * 2;  // BoardArt::kWhole in kTryStoryMs, about
    tm day{};
    if (!artPlayer_.trial() && timeService_.nowLocal(now) && timeService_.nowLogical(day)) {
      share = BoardArt::storyShare(artPiece_.get(), millis() - artSinceMs_, now.tm_hour * 60 + now.tm_min,
                                   1440 - day.tm_hour * 60 - day.tm_min);
    }
    BoardArt::draw(artPiece_.get(), ms, share < BoardArt::kWhole ? share : BoardArt::kWhole, pixels(out));
  } else if (artPlayer_.show() == AfterCheckin::Clock && timeService_.nowLocal(now)) {
    const int hour = artHour12_ ? (now.tm_hour + 11) % 12 + 1 : now.tm_hour;
    BoardArt::drawClock(hour, now.tm_min, boardRenderer_.colors(deviceSettings_.current()).dayOn.raw, pixels(out));
  } else {
    const HabitCore& core = habitTracker_.core();
    int days = 0;
    for (int32_t day = 0; day < DayLog::kDays; ++day) days += DayLog::get(core.log, core.log.end - day);
    BoardArt::drawNumber(days, ms, boardRenderer_.colors(deviceSettings_.current()).dayOn.raw, pixels(out));
  }
}

void FirmwareApp::tickReward_() {
  buttonInput_.loop();
  ambientLight_.loop();
  timeService_.update(WiFi.status() == WL_CONNECTED);
  tickWifiReconnectPolicy_(false);
  drainIncomingCommands_();
  if (state_ != FirmwareState::Reward) return;  // a friend's flash took over

  const bool pendingOtaBoot = otaClient_.isPendingBootVerification();
  if (!pendingOtaBoot && buttonInput_.consumeLongHold()) {
    recoveryRequestedAtRuntime_ = true;
    pendingSetupGrant_ = SetupGrant::Hold;
    enterState_(FirmwareState::Tracking);
    return;
  } else if (pendingOtaBoot) {
    while (buttonInput_.consumeLongHold()) {
    }
  }

  if (!pendingOtaBoot && recoveryRequestedAtRuntime_ && !hasPendingAcks_()) {
    enterWifiRecoveryMode_();
    return;
  }
  if (!pendingOtaBoot && pendingFactoryReset_ && !hasPendingAcks_()) {
    performFactoryReset_("App-triggered factory reset requested.", false, true);
    return;
  }

  uint32_t since = 0;
  const AfterCheckin::Phase phase = artPlayer_.phase(millis(), since);
  if (buttonInput_.hasShortPress() && artPlayer_.trial() && !(artResumes_ && isTodayDone_())) {
    // The press is today's check-in and stays queued for Tracking. With today done it only ends the
    // try-out, and enterState_ drops it.
    enterState_(FirmwareState::Tracking);
    return;
  }
  if (phase == AfterCheckin::Phase::Over && artResumes_ && isTodayDone_()) {
    showArtNow_();
    return;
  }
  if (phase == AfterCheckin::Phase::Over || !hasAuthoritativeTime_() || buttonInput_.consumeShortPress()) {
    enterState_(FirmwareState::Tracking);
    return;
  }

  tm logicalNow{};
  const bool haveNow = timeService_.nowLogical(logicalNow);
  if (stateMutex_ && xSemaphoreTake(stateMutex_, pdMS_TO_TICKS(25)) != pdTRUE) return;
  if (haveNow) {
    // As in tickTracking_: a check-in after a long break is stored once the clock is confirmed.
    if (habitTracker_.checkWeekBoundary(logicalNow)) markRuntimeSnapshotDirty_();
    updateFriendCelebrationSenderStateLocked_(logicalNow);
  } else {
    clearPendingFriendCelebrationSenderStateLocked_();
  }
  // A new day, or today taken back in the app: the habit shows again.
  const bool ended = !artPlayer_.trial() && haveNow &&
                     (HabitTracker::dayNumber(logicalNow) != artPlayer_.day() || !habitTracker_.isDoneOn(logicalNow));
  BoardFrame out{};
  if (!ended) {
    BoardFrame habit{};
    BoardFrame art{};
    if (phase != AfterCheckin::Phase::Art) boardRenderer_.buildTrackingFrame(habitTracker_, deviceSettings_.current(), habit);
    if (phase >= AfterCheckin::Phase::Turn) drawArt_(phase == AfterCheckin::Phase::Turn ? 0 : since, art);
    if (phase == AfterCheckin::Phase::Art) {
      out = art;
    } else if (phase == AfterCheckin::Phase::Look) {
      out = habit;
    } else if (phase == AfterCheckin::Phase::Turn) {
      BoardArt::dissolve(pixels(habit), pixels(art), static_cast<int>(since * 1024 / AfterCheckin::kTurnMs), pixels(out));
    } else if (phase == AfterCheckin::Phase::Back) {
      const uint32_t artMs = artPlayer_.artMs();
      BoardArt::dissolve(pixels(art), pixels(habit), static_cast<int>((since - artMs) * 1024 / AfterCheckin::kBackMs),
                         pixels(out));
    } else {
      const HabitCore& core = habitTracker_.core();
      uint8_t row = 0;
      uint8_t col = 0;
      BoardLayout::cellForDay(core.recipe, core.judgingStart(), core.boardToday(), core.boardToday(), row, col);
      const BoardRenderer::Palette colors = boardRenderer_.colors(deviceSettings_.current());
      CheckinAnimation::draw(artPlayer_.animation(), colors.dayOn.raw,
                             habitTracker_.isSimple() ? colors.dayOn.raw : colors.weekSuccess.raw, row, col,
                             pixels(habit), pixels(habit), since, pixels(out));
    }
  }
  const uint8_t brightness = deviceSettings_.resolveBrightness(ambientLight_.normalized01());
  if (stateMutex_) xSemaphoreGive(stateMutex_);
  if (ended) {
    enterState_(FirmwareState::Tracking);
    return;
  }
  boardRenderer_.renderFrame(out, brightness);
}
