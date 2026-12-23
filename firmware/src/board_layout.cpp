#include "board_layout.h"

#include <string.h>

namespace BoardLayout {

bool cellForDay(BoardRecipe::Id id, int32_t anchor, int32_t today, int32_t day, uint8_t& row, uint8_t& col) {
  int32_t column = 0;
  int32_t rowValue = 0;
  if (id == BoardRecipe::Id::Simple) {
    if (anchor == DayLog::kNoDate || day < anchor) {
      return false;
    }
    const int32_t n = day - anchor;
    column = DayLog::floorDiv(today - anchor, 8) - DayLog::floorDiv(n, 8);
    rowValue = n % 8;
  } else {
    column = (DayLog::mondayOf(today) - DayLog::mondayOf(day)) / 7;
    rowValue = DayLog::weekdayMonday0(day);
  }
  if (column < 0 || column >= kCols) {
    return false;
  }
  row = static_cast<uint8_t>(rowValue);
  col = static_cast<uint8_t>(column);
  return true;
}

bool dayForCell(BoardRecipe::Id id, int32_t anchor, int32_t today, uint8_t row, uint8_t col, int32_t& day) {
  if (col >= kCols || row >= kRows) {
    return false;
  }
  int32_t value = 0;
  if (id == BoardRecipe::Id::Simple) {
    if (anchor == DayLog::kNoDate) {
      return false;
    }
    value = anchor + 8 * (DayLog::floorDiv(today - anchor, 8) - col) + row;
  } else {
    if (row == kStatusRow) {
      return false;
    }
    value = DayLog::mondayOf(today) - 7 * col + row;
  }
  if (value > today || (id == BoardRecipe::Id::Simple && value < anchor)) {
    return false;
  }
  day = value;
  return true;
}

int8_t weekStatus(uint8_t doneMask, uint8_t inEraMask, uint8_t target, bool currentWeek) {
  inEraMask &= 0x7f;
  doneMask &= inEraMask;
  if (inEraMask == 0 || target == 0) {
    return -1;
  }
  uint8_t count = 0;
  uint8_t eraDays = 0;
  for (uint8_t day = 0; day < 7; ++day) {
    count += (doneMask >> day) & 1U;
    eraDays += (inEraMask >> day) & 1U;
  }
  if (currentWeek) {
    return count >= target ? 1 : -1;
  }
  // The start week: judged only if the goal could be reached from the start.
  if (eraDays < target) {
    return -1;
  }
  return count >= target ? 1 : 0;
}

void computeWeekStatus(const DayLog::Log& log, int32_t eraStart, int32_t today, const uint8_t* targets, int8_t* outStatus) {
  const int32_t currentMonday = DayLog::mondayOf(today);
  for (uint8_t week = 0; week < kCols; ++week) {
    const int32_t monday = currentMonday - 7 * static_cast<int32_t>(week);
    uint8_t done = 0;
    uint8_t inEra = 0;
    for (uint8_t day = 0; day < 7; ++day) {
      const int32_t date = monday + day;
      if (eraStart != DayLog::kNoDate && date < eraStart) {
        continue;
      }
      inEra |= static_cast<uint8_t>(1U << day);
      if (DayLog::get(log, date)) {
        done |= static_cast<uint8_t>(1U << day);
      }
    }
    outStatus[week] = weekStatus(done, inEra, targets[week], week == 0);
  }
}

void render(BoardRecipe::Id id,
            const DayLog::Log& log,
            int32_t anchor,
            int32_t today,
            const int8_t* status,
            uint8_t out[kRows][kCols]) {
  memset(out, 0, kRows * kCols);
  if (log.end != DayLog::kNoDate) {
    for (uint16_t index = 0; index < DayLog::kDays; ++index) {
      const int32_t day = log.end - index;
      uint8_t row = 0;
      uint8_t col = 0;
      if (DayLog::get(log, day) && cellForDay(id, anchor, today, day, row, col)) {
        out[row][col] = Day;
      }
    }
  }
  if (id != BoardRecipe::Id::WeeklyGoal || !status) {
    return;
  }
  for (uint8_t week = 0; week < kCols; ++week) {
    if (status[week] > 0) {
      out[kStatusRow][week] = WeekSuccess;
    } else if (status[week] == 0) {
      out[kStatusRow][week] = WeekFail;
    }
  }
}

} // namespace BoardLayout
