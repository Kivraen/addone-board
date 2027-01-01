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
constexpr const char* kNudgeKey = "nudge";
constexpr const char* kOlderKey = "older";
constexpr uint8_t kStateVersion = 1;  // of the nudge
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
  AfterCheckin::Older older;
  if (prefs.getBytes(kOlderKey, &older, sizeof(older)) == sizeof(older)) olderDays_ = older;
  prefs.end();
}

void FirmwareApp::forgetArt_() {
  Preferences prefs;
  if (prefs.begin(kNamespace, false)) {
    prefs.clear();
    prefs.end();
  }
  artSettings_ = AfterCheckin::Settings{};
  olderDays_ = AfterCheckin::Older{};
  nudge_ = Nudge::State{};
}

bool FirmwareApp::storeOlderDays_() {
  Preferences prefs;
  if (!roomFor(sizeof(olderDays_)) || !prefs.begin(kNamespace, false)) return false;
  const bool stored = prefs.putBytes(kOlderKey, &olderDays_, sizeof(olderDays_)) == sizeof(olderDays_);
  prefs.end();
  return stored;
}

void FirmwareApp::keepOlderDays_() {
  if (habitTracker_.notStored()) return;
  if (AfterCheckin::keepUp(olderDays_, habitTracker_.core().log) || olderDaysWait_) olderDaysWait_ = !storeOlderDays_();
}

void FirmwareApp::forgetOlderDays_() {
  olderDays_ = AfterCheckin::Older{};
  keepOlderDays_();
}

void FirmwareApp::loadNudge_() {
  Preferences prefs;
  if (!prefs.begin(kNamespace, true)) return;
  uint8_t stored[sizeof(Nudge::State) + 1];
  if (prefs.getBytesLength(kNudgeKey) == sizeof(stored) &&
      prefs.getBytes(kNudgeKey, stored, sizeof(stored)) == sizeof(stored) && stored[0] == kStateVersion) {
    memcpy(&nudge_, stored + 1, sizeof(nudge_));
    nudge_.until[sizeof(nudge_.until) - 1] = '\0';
    nudge_.id[sizeof(nudge_.id) - 1] = '\0';
    if (nudge_.count > Nudge::kMaxColors || nudge_.phase > Nudge::Stopped) nudge_ = Nudge::State{};
    nudgePulse_.set(nudge_, millis());
  }
  prefs.end();
}

// Kept, so that a restart neither ends it nor brings a stopped one back. If the storage refuses it, it
// still blinks, until the next restart.
void FirmwareApp::setNudge_(const Nudge::State& nudge, bool raiseRevision) {
  nudge_ = nudge;
  nudgePulse_.set(nudge_, millis());
  Preferences prefs;
  if (prefs.begin(kNamespace, false)) {
    if (nudge.phase == Nudge::Off) {
      prefs.remove(kNudgeKey);
    } else if (roomFor(sizeof(nudge) + 1)) {
      uint8_t stored[sizeof(nudge) + 1];
      stored[0] = kStateVersion;
      memcpy(stored + 1, &nudge, sizeof(nudge));
      if (prefs.putBytes(kNudgeKey, stored, sizeof(stored)) != sizeof(stored)) prefs.remove(kNudgeKey);
    } else {
      prefs.remove(kNudgeKey);
    }
    prefs.end();
  }
  if (nudge.phase != Nudge::Blinks && state_ == FirmwareState::Tracking) boardRenderer_.glide(AfterCheckin::kPressGlideMs);
  Serial.printf("Nudge: %s\n", nudge.phase == Nudge::Blinks ? "blinks" : nudge.phase == Nudge::Stopped ? "stopped" : "off");
  // A new revision, so that an upload under way doesn't pass for this one.
  if (raiseRevision) habitTracker_.bumpRevisionForSettings();
  markRuntimeSnapshotDirty_();
}

void FirmwareApp::endNudgeWhenOver_(const tm& logicalNow) {
  if (nudge_.phase != Nudge::Off && Nudge::isOver(nudge_, HabitTracker::dayNumber(logicalNow),
                                                  habitTracker_.isDoneOn(logicalNow), timeService_.currentUtc())) {
    setNudge_(Nudge::State{});
  }
}

// {"until","colors","beat_ms","id"}, or false to end it.
bool FirmwareApp::applyNudge_(JsonVariantConst wanted, String& failureReason) {
  Nudge::State nudge{};
  tm logicalNow{};
  if (!wanted.is<JsonObjectConst>()) {
    if (!wanted.is<bool>() || wanted.as<bool>()) {
      failureReason = "Nudge payload is invalid.";
      return false;
    }
  } else {
    const char* until = wanted["until"] | "";
    const char* id = wanted["id"] | "";
    const int64_t end = Nudge::parseUtc(until);
    const int beatMs = wanted["beat_ms"] | 0;
    JsonArrayConst colors = wanted["colors"];
    bool valid = end >= 0 && beatMs > 0 && (!id[0] || Nudge::validId(id)) && colors.size() >= 1 && colors.size() <= Nudge::kMaxColors;
    for (JsonVariantConst color : colors) {
      if (valid) valid = Nudge::parseColor(color | "", nudge.colors[nudge.count++]);
    }
    if (!valid) {
      failureReason = "Nudge payload is invalid.";
      return false;
    }
    if (!hasAuthoritativeTime_() || !timeService_.nowLogical(logicalNow)) {
      failureReason = "Nudge unavailable because device time is unavailable.";
      return false;
    }
    if (end - timeService_.currentUtc() <= Nudge::kReserveS) {
      failureReason = "Too late for this nudge.";
      return false;
    }
    nudge.phase = Nudge::Blinks;
    nudge.beatMs = constrain(beatMs, Nudge::kMinBeatMs, Nudge::kMaxBeatMs);
    nudge.day = HabitTracker::dayNumber(logicalNow);
    strlcpy(nudge.until, until, sizeof(nudge.until));
    strlcpy(nudge.id, id, sizeof(nudge.id));
  }
  if (stateMutex_ && xSemaphoreTake(stateMutex_, pdMS_TO_TICKS(25)) != pdTRUE) {
    failureReason = "Device state busy.";
    return false;
  }
  bool done = false;
  if (nudge.phase == Nudge::Blinks) {
    endNudgeWhenOver_(logicalNow);
    done = habitTracker_.isDoneOn(logicalNow);
  }
  if (!done && Nudge::changes(nudge_, nudge)) setNudge_(nudge);
  if (stateMutex_) xSemaphoreGive(stateMutex_);
  if (done) failureReason = "Today is already done.";
  return !done;
}

// A friend's flash that comes while another one, a celebration or a try-out plays has its turn after it.
bool FirmwareApp::flashMustWait_() const {
  uint32_t since = 0;
  return state_ == FirmwareState::FriendCelebration ||
         (state_ == FirmwareState::Reward &&
          (artPlayer_.trial() || artPlayer_.phase(millis(), since) != AfterCheckin::Phase::Art));
}

FirmwareApp::ArtReport FirmwareApp::artReport_() {
  keepOlderDays_();
  // Since when it plays lets an app that wakes up later join in, or see that it is over. Art for a
  // while counts from its last start, art until the next day from the first, as a story does.
  const bool plays = artPlayer_.active() && !artPlayer_.trial();
  return {artSettings_, plays ? static_cast<int32_t>((artSettings_.minutes ? artPlayer_.playedMs(millis()) : millis() - artSinceMs_) / 1000) : -1, nudge_, olderDays_};
}

void FirmwareApp::describeArt_(const ArtReport& art, JsonObject settings) {
  if (art.nudge.phase == Nudge::Blinks) {
    JsonObject nudge = settings.createNestedObject("nudge");
    nudge["until"] = art.nudge.until;
    if (art.nudge.id[0]) nudge["id"] = art.nudge.id;
  } else if (art.nudge.phase == Nudge::Stopped) {
    settings["nudge_stopped"] = true;
    if (art.nudge.id[0]) settings["nudge_id"] = art.nudge.id;
  }
  JsonObject out = settings.createNestedObject("art");
  out["show"] = kShowNames[art.settings.show < AfterCheckin::kShows ? art.settings.show : 0];
  out["minutes"] = art.settings.minutes;
  for (uint8_t level = 0; level < 3; ++level) out[kLevelNames[level]] = art.settings.press[level];
  out["hour12"] = art.settings.hour12;
  if (art.settings.piece[0]) out["piece"] = art.settings.piece;
  if (art.playingS >= 0) out["playing_s"] = art.playingS;
  if (art.older.before != DayLog::kNoDate) {
    char before[11];
    DayLog::formatDate(art.older.before, before);
    JsonObject older = out.createNestedObject("older");
    older["before"] = before;
    older["days"] = art.older.days;
  }
}

// {"show","minutes","day","goal","extra","hour12","piece","data","try","stop",
// "expires_at"}, each one optional, or {"nudge"} or {"older"} alone. "try" plays it now, for a moment, and keeps nothing. "stop" only
// ends what plays. Neither means anything hours later, so both come with "expires_at".
bool FirmwareApp::applyArtCommand_(const String& payloadJson, String& failureReason) {
  DynamicJsonDocument doc(payloadJson.length() + 1024);
  if (deserializeJson(doc, payloadJson)) {
    failureReason = "Failed to parse board art payload.";
    return false;
  }
  JsonObjectConst payload = doc.as<JsonObjectConst>();
  if (!payload["nudge"].isNull()) return applyNudge_(payload["nudge"], failureReason);
  if (!payload["older"].isNull()) {
    // How many days were done before a date: the board can't know that of days before its log.
    AfterCheckin::Older older;
    older.days = payload["older"]["days"] | 0U;
    if (stateMutex_ && xSemaphoreTake(stateMutex_, pdMS_TO_TICKS(25)) != pdTRUE) {
      failureReason = "Device state busy.";
      return false;
    }
    const bool fits = DayLog::parseDate(payload["older"]["before"] | "", older.before) &&
                      DayLog::contains(habitTracker_.core().log, older.before);
    if (fits) olderDays_ = older;
    const bool stored = fits && storeOlderDays_();
    if (fits) olderDaysWait_ = !stored;
    if (stored) habitTracker_.bumpRevisionForSettings();
    if (stateMutex_) xSemaphoreGive(stateMutex_);
    if (stored) markRuntimeSnapshotDirty_();
    else failureReason = "Failed to store older days.";
    return stored;
  }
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
    const uint8_t animation = wanted.press[0] != AfterCheckin::kSurprise && !payload["day"].isNull()
                                  ? AfterCheckin::animationFor(wanted, CheckinAnimation::AnyDay, 0, 0)
                                  : AfterCheckin::kNoAnimation;
    // A cheer plays through once and is over, so that the next one can follow.
    const uint32_t runMs = (payload["once"] | false) && length ? BoardArt::movingMs(artPiece_.get()) : 0;
    const bool once = runMs > 0 && wanted.show == AfterCheckin::Piece;
    return playArt_(wanted, animation, once ? std::min(runMs, AfterCheckin::kTryMs) : AfterCheckin::kTryMs, true, false, once) || (failureReason = "There is nothing to show.", false);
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
    habitTracker_.bumpRevisionForSettings();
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
  keepOlderDays_();
  const uint8_t animation = AfterCheckin::animationFor(artSettings_, level, today, allDays_());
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
                           bool checkIn, bool once) {
  // Without its piece the board has nothing to draw: the animation alone.
  const uint8_t show = settings.show == AfterCheckin::Piece && !artPiece_ ? static_cast<uint8_t>(AfterCheckin::Nothing)
                                                                          : settings.show;
  artHour12_ = settings.hour12;
  if (!artPlayer_.start(animation, show, artMs, habitTracker_.core().boardToday(), trial, checkIn, millis(), once)) {
    return false;
  }
  if (checkIn) boardRenderer_.hurry();
  else boardRenderer_.glide(AfterCheckin::kGlideMs);
  Serial.printf("Art: animation %u, show %u, try %d, free %u, block %u\n", animation, show, trial, ESP.getFreeHeap(),
                ESP.getMaxAllocHeap());
  if (trial) enterState_(FirmwareState::Reward);
  return true;
}

void FirmwareApp::endArt_() {
  artPlayer_.clear(millis());
  artResumes_ = false;
  artPiece_.reset();
  artKept_.reset();
}

void FirmwareApp::drawArt_(uint32_t ms, BoardFrame& out) {
  tm now{};
  if (artPlayer_.show() == AfterCheckin::Piece && artPiece_) {
    if (artPlayer_.once()) ms += BoardArt::movesFromMs(artPiece_.get());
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
    BoardArt::drawNumber(allDays_(), ms, boardRenderer_.colors(deviceSettings_.current()).dayOn.raw, pixels(out));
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
  // An update that was asked for waits for a celebration or a try-out, not for the art of the day.
  const bool update = otaClient_.updateRequested() && WiFi.status() == WL_CONNECTED;
  const bool over = phase == AfterCheckin::Phase::Over || phase == AfterCheckin::Phase::Back;
  if (over && artResumes_ && !update && isTodayDone_()) {
    showArtNow_();
    return;
  }
  // The press stays queued: with today open (also on a new day) it is the check-in, with today done
  // it only ends what plays, and enterState_ drops it.
  if (phase == AfterCheckin::Phase::Over || !hasAuthoritativeTime_() || buttonInput_.hasShortPress() ||
      (update && phase == AfterCheckin::Phase::Art && !artPlayer_.trial())) {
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
    endNudgeWhenOver_(logicalNow);
  } else {
    clearPendingFriendCelebrationSenderStateLocked_();
  }
  // A new day, or today taken back in the app: the habit shows again.
  const bool ended = !artPlayer_.trial() && haveNow &&
                     (HabitTracker::dayNumber(logicalNow) != artPlayer_.day() || !habitTracker_.isDoneOn(logicalNow));
  BoardFrame out{};
  if (!ended) {
    if (phase != artPhase_ && phase == AfterCheckin::Phase::Turn) boardRenderer_.glide(AfterCheckin::kTurnMs);
    if (phase != artPhase_ && phase == AfterCheckin::Phase::Back) boardRenderer_.glide(AfterCheckin::kBackMs);
    artPhase_ = phase;
    BoardFrame habit{};
    if (phase == AfterCheckin::Phase::Turn || phase == AfterCheckin::Phase::Art) {
      drawArt_(phase == AfterCheckin::Phase::Turn ? 0 : since, out);
    } else {
      boardRenderer_.buildTrackingFrame(habitTracker_, deviceSettings_.current(), habit);
      out = habit;
    }
    if (phase == AfterCheckin::Phase::Animation) {
      const HabitCore& core = habitTracker_.core();
      uint8_t row = 0;
      uint8_t col = 0;
      BoardLayout::cellForDay(core.recipe, core.judgingStart(), core.boardToday(), core.boardToday(), row, col);
      const BoardRenderer::Palette colors = boardRenderer_.colors(deviceSettings_.current());
      CheckinAnimation::draw(artPlayer_.animation(), colors.dayOn.raw,
                             habitTracker_.isSimple() ? colors.dayOn.raw : colors.weekSuccess.raw, row, col,
                             pixels(habit), pixels(habit), since, allDays_(), pixels(out));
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
