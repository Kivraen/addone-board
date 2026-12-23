#pragma once

// Where each day sits on the 8x21 board, for both recipes. The app reads the
// same fixtures (tests/fixtures/board-layout/), so both draw the same
// picture. Pure: no Arduino.
//
// Simple (contract): anchor A, today T, day d, n = d - A >= 0,
// bT = floor((T - A) / 8): column = bT - floor(n / 8), row = n mod 8, drawn
// when 0 <= column <= 20. No status row.
// Weekly goal: column = weeks from the Monday of d to the Monday of T, row =
// weekday (Monday 0), drawn when 0 <= column <= 20, days before the anchor
// included (as older firmware drew them); row 7 is the week status, and only
// the goal judging respects the era. A day after T is only ever set when the
// zone moved back; it is drawn where the formula puts it.
// dayForCell answers only for days up to T (Simple: from A).

#include <stdint.h>

#include "board_recipe.h"
#include "day_log.h"

namespace BoardLayout {

constexpr uint8_t kRows = 8;
constexpr uint8_t kCols = 21;
constexpr uint8_t kStatusRow = 7;

enum Cell : uint8_t {
  Off = 0,
  Day = 1,
  WeekSuccess = 2,
  WeekFail = 3,
};

bool cellForDay(BoardRecipe::Id id, int32_t anchor, int32_t today, int32_t day, uint8_t& row, uint8_t& col);
// The day a cell shows; false for the status row and cells that show no day.
bool dayForCell(BoardRecipe::Id id, int32_t anchor, int32_t today, uint8_t row, uint8_t col, int32_t& day);

// One week's status pixel: 1 success, 0 fail, -1 dark. doneMask and
// inEraMask hold bit r for weekday r; done days outside the era are ignored.
// Target 0 (no goal that week) is dark. The current week shows success or
// dark; a week that starts before the era (the start week) is dark when its
// days from the era start to Sunday are fewer than the target.
int8_t weekStatus(uint8_t doneMask, uint8_t inEraMask, uint8_t target, bool currentWeek);

// Status for the 21 columns from the day log (friend frames). Days before
// eraStart do not count; eraStart may be DayLog::kNoDate (every day counts).
void computeWeekStatus(const DayLog::Log& log, int32_t eraStart, int32_t today, const uint8_t* targets, int8_t* outStatus);

// The whole picture. weekStatus (21 entries, -1/0/1) is used for Weekly goal
// only and may be null there (no status row).
void render(BoardRecipe::Id id,
            const DayLog::Log& log,
            int32_t anchor,
            int32_t today,
            const int8_t* weekStatus,
            uint8_t out[kRows][kCols]);

} // namespace BoardLayout
