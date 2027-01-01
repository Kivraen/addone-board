#pragma once

#include <Arduino.h>
#include <FastLED.h>

#include "board_layout.h"
#include "board_transition.h"
#include "device_settings.h"
#include "habit_tracker.h"
#include "pairing_core.h"

enum class RecoveryVisualStage : uint8_t {
  PortalReady = 0,
  CredentialsReceived = 1,
  WifiConnected = 2,
  CloudConnected = 3,
  RestoreApplied = 4,
  Failed = 5,
};

enum class ResetHoldVisualStage : uint8_t {
  Holding = 0,
  RecoveryReady = 1,
  FactoryResetReady = 2,
  // Full wipe (design 3.12): held past 15 s.
  WipeReady = 3,
  // Released in the wipe stage: press and hold 3 s to confirm.
  WipeConfirmPrompt = 4,
  // Confirm hold in progress; progress255 fills the board.
  WipeConfirmHolding = 5,
};

enum class QaLedPattern : uint8_t {
  Off = 0,
  White = 1,
  Red = 2,
  Green = 3,
  Blue = 4,
  Mapping = 5,
};

class BoardRenderer {
public:
  struct Palette {
    CRGB dayOn;
    CRGB weekFail;
    CRGB weekSuccess;
  };

  // The colors of this board.
  static Palette colors(const DeviceSettingsState& settings);

  void begin();
  bool buildSnapshotFrame(const String& boardDaysJson,
                          uint8_t weeklyTarget,
                          const String& weekTargetsJson,
                          const String& currentWeekStart,
                          const String& habitStartedOnLocal,
                          const char* palettePreset,
                          const String& paletteCustomJson,
                          BoardFrame& outFrame) const;
  // A friend's board drawn from its recipe and day log (the log's end is
  // the friend's today). weekTargets: 21 entries, Weekly goal only.
  void buildLayoutFrame(BoardRecipe::Id recipe,
                        const DayLog::Log& dayLog,
                        int32_t anchor,
                        const uint8_t* weekTargets,
                        const char* palettePreset,
                        const String& paletteCustomJson,
                        BoardFrame& outFrame) const;
  void buildTrackingFrame(const HabitTracker& tracker, const DeviceSettingsState& settings, BoardFrame& outFrame) const;
  void playStartupAnimation(uint8_t brightness);
  void renderQaPattern(QaLedPattern pattern, uint8_t brightness, unsigned long elapsedMs);
  void renderFrame(const BoardFrame& frame, uint8_t brightness);
  // From what the lights show now to whatever is rendered next, light by light, in this time. What comes can
  // already move. Again on the way, it goes on from there. Where nothing changes nothing is seen.
  // goOn: one more change on the way takes only the time that was left, so that a row of them can't hold back
  // the lights that turn late.
  void glide(uint32_t ms, bool goOn = false);
  // The lights still change: not all of them show yet what is rendered.
  bool gliding() const { return glideMs_ && millis() - glideStartedAtMs_ < glideMs_; }
  // Today was just marked: a change under way ends quickly, so that the board answers.
  void hurry() { if (glideMs_) glide(150); }
  void renderOnboardingHoldState(bool wifiConnected, uint8_t brightness);
  void renderResetHoldState(ResetHoldVisualStage stage, uint8_t brightness, uint8_t progress255 = 0);
  void render(const HabitTracker& tracker, const DeviceSettingsState& settings, const tm* localNow, uint8_t brightness);
  void renderRecoveryState(RecoveryVisualStage stage, uint8_t brightness);
  // Hotspot pairing (design 3.2): what PairingCore::display() says. Idle is
  // not drawn here (the caller keeps the setup look). Code draws `digits`
  // (5, from shownCode(), zero-padded) in the 3x5 font over columns 1-19 and
  // rows 1-5, counting from 0 (grid columns 0-20, rows 0-7; AP contract).
  // Ready, Waiting, Interrupted and Confirmed each have their own pattern.
  void renderPairingState(PairingCore::Display display,
                          const uint8_t digits[PairingCore::kCodeDigits],
                          uint8_t brightness,
                          unsigned long nowMs);
  void renderTimeErrorState(bool apRunning, bool wifiConnected, uint8_t brightness);

private:
  static void applyCustomPaletteJson_(Palette& palette, const String& paletteCustomJson);
  static void clearFrame_(BoardFrame& frame);
  static void paintLayout_(const uint8_t cells[BoardLayout::kRows][BoardLayout::kCols],
                           const Palette& palette,
                           BoardFrame& outFrame);
  static CRGB colorFromHex_(const char* hex, const CRGB& fallback);
  static Palette paletteForPreset_(const char* presetId);
  static void setFramePixel_(BoardFrame& frame, uint8_t row, uint8_t col, const CRGB& color);
  static bool digitPixel_(uint8_t digit, uint8_t row, uint8_t col);
  static constexpr uint16_t kTotalLeds = Config::kPanelRows * Config::kPanelCols;

  void drawExclamationGlyph_(const CRGB& color);
  void drawWifiGlyph_(const CRGB& color);
  uint16_t logicalToIndex_(uint8_t row, uint8_t col) const;
  void clear_();
  void show_(uint8_t brightness);
  void setPixel_(uint8_t row, uint8_t col, const CRGB& color);

  // Black from the start: the one renderer is a global.
  CRGB leds_[kTotalLeds];   // the picture, in full colors
  CRGB shown_[kTotalLeds];  // what the lights get, brightness included
  void turnLights_(CRGB* out, int brightness);
  CRGB from_[kTotalLeds];   // the picture the lights come from
  uint32_t glideStartedAtMs_ = 0;
  uint32_t glideMs_ = 0;  // 0: none
};
