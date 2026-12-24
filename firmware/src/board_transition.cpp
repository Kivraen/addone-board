#include "board_transition.h"

#include <esp_system.h>

#include "board_animation.h"

namespace {
constexpr uint16_t kTotalPixels = Config::kPanelRows * Config::kPanelCols;
constexpr uint16_t kUnchangedPixelRank = 0xFFFF;

struct TransitionPixelEntry {
  uint8_t row = 0;
  uint8_t col = 0;
  uint16_t primaryKey = 0;
  uint16_t secondaryKey = 0;
};

static_assert(sizeof(BoardFrame) == BoardAnimation::kFrameBytes, "a frame is 168 lights of red, green, blue");

bool isAnimation(BoardTransitionStyle style) {
  return style >= BoardTransitionStyle::FirstAnimation;
}

uint8_t animationId(BoardTransitionStyle style) {
  return static_cast<uint8_t>(style) - static_cast<uint8_t>(BoardTransitionStyle::FirstAnimation);
}

bool colorsMatch(const CRGB& left, const CRGB& right) {
  return left.r == right.r && left.g == right.g && left.b == right.b;
}

uint16_t random16() {
  return static_cast<uint16_t>(esp_random() & 0xFFFFU);
}

CRGB boostedScanColor(const CRGB& incoming) {
  if (incoming.r == 0 && incoming.g == 0 && incoming.b == 0) {
    return CRGB(140, 210, 255);
  }

  return CRGB(
      static_cast<uint8_t>(min(255, static_cast<int>(incoming.r) + 96)),
      static_cast<uint8_t>(min(255, static_cast<int>(incoming.g) + 132)),
      static_cast<uint8_t>(min(255, static_cast<int>(incoming.b) + 156)));
}

CRGB shiftedPixelOrBlack(const BoardFrame& frame, uint8_t row, uint8_t col, int8_t shift) {
  const int16_t sourceCol = static_cast<int16_t>(col) + static_cast<int16_t>(shift);
  if (sourceCol < 0 || sourceCol >= Config::kPanelCols) {
    return CRGB::Black;
  }

  return frame.pixels[row][sourceCol];
}

CRGB scaledColor(const CRGB& color, uint8_t scale) {
  CRGB result = color;
  result.nscale8_video(scale);
  return result;
}

bool shouldShiftEntry(const TransitionPixelEntry& current, const TransitionPixelEntry& candidate) {
  if (current.primaryKey != candidate.primaryKey) {
    return current.primaryKey > candidate.primaryKey;
  }

  return current.secondaryKey > candidate.secondaryKey;
}

void sortEntries(TransitionPixelEntry* entries, uint16_t count) {
  for (uint16_t index = 1; index < count; ++index) {
    TransitionPixelEntry candidate = entries[index];
    int16_t scan = static_cast<int16_t>(index) - 1;
    while (scan >= 0 && shouldShiftEntry(entries[scan], candidate)) {
      entries[scan + 1] = entries[scan];
      --scan;
    }
    entries[scan + 1] = candidate;
  }
}

void initializePlan(BoardTransitionPlan& outPlan) {
  outPlan.changedPixelCount = 0;
  for (uint8_t row = 0; row < Config::kPanelRows; ++row) {
    for (uint8_t col = 0; col < Config::kPanelCols; ++col) {
      outPlan.overlapIncomingRanks[row][col] = kUnchangedPixelRank;
      outPlan.overlapOutgoingRanks[row][col] = kUnchangedPixelRank;
    }
  }
}

uint16_t transitionCountForElapsed(unsigned long elapsedMs, unsigned long durationMs, uint16_t totalCount) {
  if (durationMs == 0 || elapsedMs >= durationMs) {
    return totalCount;
  }

  return static_cast<uint16_t>((static_cast<uint64_t>(elapsedMs) * totalCount) / durationMs);
}

uint16_t countChangedPixels(const BoardFrame& fromFrame, const BoardFrame& toFrame) {
  uint16_t changedCount = 0;
  for (uint8_t row = 0; row < Config::kPanelRows; ++row) {
    for (uint8_t col = 0; col < Config::kPanelCols; ++col) {
      if (!colorsMatch(fromFrame.pixels[row][col], toFrame.pixels[row][col])) {
        ++changedCount;
      }
    }
  }

  return changedCount;
}

void prepareSimplePlan(const BoardFrame& fromFrame, const BoardFrame& toFrame, BoardTransitionPlan& outPlan) {
  initializePlan(outPlan);
  outPlan.changedPixelCount = countChangedPixels(fromFrame, toFrame);
}

void assignRandomRanks(const BoardFrame& fromFrame,
                       const BoardFrame& toFrame,
                       uint16_t outRanks[Config::kPanelRows][Config::kPanelCols]) {
  TransitionPixelEntry entries[kTotalPixels]{};
  uint16_t entryCount = 0;
  for (uint8_t row = 0; row < Config::kPanelRows; ++row) {
    for (uint8_t col = 0; col < Config::kPanelCols; ++col) {
      if (colorsMatch(fromFrame.pixels[row][col], toFrame.pixels[row][col])) {
        continue;
      }

      entries[entryCount].row = row;
      entries[entryCount].col = col;
      entries[entryCount].primaryKey = random16();
      entries[entryCount].secondaryKey = random16();
      ++entryCount;
    }
  }

  sortEntries(entries, entryCount);
  for (uint16_t rank = 0; rank < entryCount; ++rank) {
    outRanks[entries[rank].row][entries[rank].col] = rank;
  }
}

void assignSpiralRanks(const BoardFrame& fromFrame, const BoardFrame& toFrame, BoardTransitionPlan& outPlan) {
  initializePlan(outPlan);

  TransitionPixelEntry entries[kTotalPixels]{};
  uint16_t entryCount = 0;
  int16_t top = 0;
  int16_t bottom = Config::kPanelRows - 1;
  int16_t left = 0;
  int16_t right = Config::kPanelCols - 1;

  while (left <= right && top <= bottom) {
    for (int16_t col = left; col <= right; ++col) {
      entries[entryCount].row = static_cast<uint8_t>(top);
      entries[entryCount].col = static_cast<uint8_t>(col);
      ++entryCount;
    }
    ++top;

    for (int16_t row = top; row <= bottom; ++row) {
      entries[entryCount].row = static_cast<uint8_t>(row);
      entries[entryCount].col = static_cast<uint8_t>(right);
      ++entryCount;
    }
    --right;

    if (top <= bottom) {
      for (int16_t col = right; col >= left; --col) {
        entries[entryCount].row = static_cast<uint8_t>(bottom);
        entries[entryCount].col = static_cast<uint8_t>(col);
        ++entryCount;
      }
      --bottom;
    }

    if (left <= right) {
      for (int16_t row = bottom; row >= top; --row) {
        entries[entryCount].row = static_cast<uint8_t>(row);
        entries[entryCount].col = static_cast<uint8_t>(left);
        ++entryCount;
      }
      ++left;
    }
  }

  uint16_t outgoingRank = 0;
  for (uint16_t index = 0; index < entryCount; ++index) {
    const uint8_t row = entries[index].row;
    const uint8_t col = entries[index].col;
    if (colorsMatch(fromFrame.pixels[row][col], toFrame.pixels[row][col])) {
      continue;
    }

    outPlan.overlapOutgoingRanks[row][col] = outgoingRank;
    ++outgoingRank;
  }

  uint16_t incomingRank = 0;
  for (int16_t index = static_cast<int16_t>(entryCount) - 1; index >= 0; --index) {
    const uint8_t row = entries[index].row;
    const uint8_t col = entries[index].col;
    if (colorsMatch(fromFrame.pixels[row][col], toFrame.pixels[row][col])) {
      continue;
    }

    outPlan.overlapIncomingRanks[row][col] = incomingRank;
    ++incomingRank;
  }

  outPlan.changedPixelCount = outgoingRank;
}

int16_t rowEdgeForElapsed(unsigned long elapsedMs, unsigned long durationMs, bool topDown) {
  if (durationMs == 0 || elapsedMs >= durationMs) {
    return topDown ? static_cast<int16_t>(Config::kPanelRows) : static_cast<int16_t>(-1);
  }

  const unsigned long totalSteps = Config::kPanelRows + 1;
  const unsigned long progressedSteps =
      (static_cast<uint64_t>(elapsedMs) * totalSteps) / durationMs;

  if (topDown) {
    return static_cast<int16_t>(progressedSteps);
  }

  return static_cast<int16_t>(Config::kPanelRows - 1) - static_cast<int16_t>(progressedSteps);
}

int distance(int a, int b) {
  return a < b ? b - a : a - b;
}

// Eleven of the flashes are one front that crosses the board and leaves the new picture behind it.
// They differ in the way it takes: how far along it a light is, and where it ends.
int wayTo(BoardTransitionStyle style, int row, int col, int& end) {
  const int lastRow = Config::kPanelRows - 1;
  const int lastCol = Config::kPanelCols - 1;
  switch (style) {
    case BoardTransitionStyle::CenterSplit:
    case BoardTransitionStyle::EdgeClose:
      end = lastCol / 2;
      return distance(col, lastCol / 2);
    case BoardTransitionStyle::TopDrop:
    case BoardTransitionStyle::BottomRise:
      end = lastRow;
      return row;
    case BoardTransitionStyle::DiagonalWave:
      end = lastRow + lastCol;
      return row + col;
    case BoardTransitionStyle::ReverseDiagonal:
      end = lastRow + lastCol;
      return row + lastCol - col;
    case BoardTransitionStyle::Venetian:
      end = lastCol;
      return col / 2 + (col % 2 == 0 ? 0 : (Config::kPanelCols + 1) / 2);
    case BoardTransitionStyle::PulseRing:
      end = (lastRow + lastCol) / 2 + 1;
      return (distance(2 * row, lastRow) + distance(2 * col, lastCol)) / 2;
    default:
      end = lastCol;
      return col;
  }
}

void applyFront(BoardTransitionStyle style,
                const BoardFrame& toFrame,
                unsigned long elapsedMs,
                unsigned long durationMs,
                bool forward,
                BoardFrame& outFrame) {
  for (uint8_t row = 0; row < Config::kPanelRows; ++row) {
    for (uint8_t col = 0; col < Config::kPanelCols; ++col) {
      int end = 0;
      const int way = wayTo(style, row, col, end);
      const int here = forward ? way : end - way;
      const int steps = end + (style == BoardTransitionStyle::Venetian ? 3 : 2);
      const int front = static_cast<int>(static_cast<uint64_t>(elapsedMs) * steps / durationMs);
      if (here < front) {
        outFrame.pixels[row][col] = toFrame.pixels[row][col];
      } else if (here == front) {
        outFrame.pixels[row][col] =
            style == BoardTransitionStyle::LaserScan ? boostedScanColor(toFrame.pixels[row][col]) : CRGB(0, 0, 0);
      }
    }
  }
}

void applyMatrixRain(const BoardFrame& toFrame,
                     unsigned long elapsedMs,
                     unsigned long durationMs,
                     BoardTransitionPhase phase,
                     BoardFrame& outFrame) {
  const unsigned long baseDuration = durationMs / 2;
  const unsigned long staggerSpan = durationMs > baseDuration ? durationMs - baseDuration : durationMs / 3;
  const uint8_t maxStaggerSteps = Config::kPanelCols > 1 ? Config::kPanelCols - 1 : 1;
  for (uint8_t row = 0; row < Config::kPanelRows; ++row) {
    for (uint8_t col = 0; col < Config::kPanelCols; ++col) {
      const uint8_t staggerIndex = phase == BoardTransitionPhase::Forward
          ? static_cast<uint8_t>((col * 3) % Config::kPanelCols)
          : static_cast<uint8_t>((((Config::kPanelCols - 1) - col) * 3) % Config::kPanelCols);
      const unsigned long offset = (static_cast<uint64_t>(staggerSpan) * staggerIndex) / maxStaggerSteps;
      if (elapsedMs <= offset) {
        continue;
      }

      unsigned long localElapsed = elapsedMs - offset;
      if (localElapsed > baseDuration) {
        localElapsed = baseDuration;
      }

      const int16_t edge = rowEdgeForElapsed(localElapsed, baseDuration, phase == BoardTransitionPhase::Forward);
      if (phase == BoardTransitionPhase::Forward) {
        if (static_cast<int16_t>(row) < edge) {
          outFrame.pixels[row][col] = toFrame.pixels[row][col];
        } else if (static_cast<int16_t>(row) == edge) {
          outFrame.pixels[row][col] = CRGB::Black;
        }
      } else {
        if (static_cast<int16_t>(row) > edge) {
          outFrame.pixels[row][col] = toFrame.pixels[row][col];
        } else if (static_cast<int16_t>(row) == edge) {
          outFrame.pixels[row][col] = CRGB::Black;
        }
      }
    }
  }
}

void applyGlitchOverwrite(const BoardFrame& fromFrame,
                          const BoardFrame& toFrame,
                          unsigned long elapsedMs,
                          unsigned long durationMs,
                          BoardTransitionPhase phase,
                          BoardFrame& outFrame) {
  const unsigned long activeDuration = max(1UL, (durationMs * 7UL) / 10UL);
  const unsigned long staggerSpan = durationMs > activeDuration ? durationMs - activeDuration : durationMs / 3UL;
  const uint8_t maxRowStep = Config::kPanelRows > 1 ? Config::kPanelRows - 1 : 1;

  for (uint8_t row = 0; row < Config::kPanelRows; ++row) {
    const uint8_t rowOrder = phase == BoardTransitionPhase::Forward ? row : static_cast<uint8_t>((Config::kPanelRows - 1) - row);
    const unsigned long offset = (static_cast<uint64_t>(staggerSpan) * rowOrder) / maxRowStep;
    if (elapsedMs <= offset) {
      continue;
    }

    unsigned long localElapsed = elapsedMs - offset;
    if (localElapsed > activeDuration) {
      localElapsed = activeDuration;
    }

    const float progress = static_cast<float>(localElapsed) / static_cast<float>(activeDuration);
    const int8_t heavyShift = static_cast<int8_t>((phase == BoardTransitionPhase::Forward ? 1 : -1) * (2 + (row % 3)));
    const int8_t settleShift = static_cast<int8_t>(phase == BoardTransitionPhase::Forward ? -1 : 1);

    if (progress > 0.92f) {
      for (uint8_t col = 0; col < Config::kPanelCols; ++col) {
        outFrame.pixels[row][col] = toFrame.pixels[row][col];
      }
      continue;
    }

    for (uint8_t col = 0; col < Config::kPanelCols; ++col) {
      if (progress < 0.34f) {
        const bool mask = ((col + row + static_cast<uint8_t>(elapsedMs / 70UL)) % 5U) == 0U;
        outFrame.pixels[row][col] = mask ? CRGB::Black : shiftedPixelOrBlack(fromFrame, row, col, heavyShift);
      } else if (progress < 0.68f) {
        const bool flicker = ((col * 3U + row + static_cast<uint8_t>(elapsedMs / 50UL)) % 7U) < 3U;
        outFrame.pixels[row][col] = flicker ? CRGB::Black : shiftedPixelOrBlack(toFrame, row, col, static_cast<int8_t>(heavyShift / 2));
      } else {
        const bool spark = ((col + rowOrder + static_cast<uint8_t>(elapsedMs / 90UL)) % 6U) == 0U;
        const CRGB settled = shiftedPixelOrBlack(toFrame, row, col, settleShift);
        outFrame.pixels[row][col] = spark ? boostedScanColor(settled) : settled;
      }
    }
  }
}

void applyCometOverwrite(const BoardFrame& toFrame,
                         unsigned long elapsedMs,
                         unsigned long durationMs,
                         BoardTransitionPhase phase,
                         BoardFrame& outFrame) {
  constexpr int8_t kTailLength = 3;
  const BoardTransitionDirection direction =
      phase == BoardTransitionPhase::Forward ? BoardTransitionDirection::LeftToRight : BoardTransitionDirection::RightToLeft;
  const unsigned long totalSteps = Config::kPanelCols + kTailLength + 1;
  const int16_t headPosition = static_cast<int16_t>((static_cast<uint64_t>(elapsedMs) * totalSteps) / durationMs) - 1;

  for (uint8_t row = 0; row < Config::kPanelRows; ++row) {
    for (uint8_t col = 0; col < Config::kPanelCols; ++col) {
      const int16_t axis = direction == BoardTransitionDirection::LeftToRight
          ? static_cast<int16_t>(col)
          : static_cast<int16_t>((Config::kPanelCols - 1) - col);

      if (axis < headPosition - kTailLength) {
        outFrame.pixels[row][col] = toFrame.pixels[row][col];
        continue;
      }

      if (axis > headPosition) {
        continue;
      }

      const int16_t distanceToHead = headPosition - axis;
      if (distanceToHead == 0) {
        outFrame.pixels[row][col] = boostedScanColor(toFrame.pixels[row][col]);
      } else if (distanceToHead == 1) {
        outFrame.pixels[row][col] = scaledColor(boostedScanColor(toFrame.pixels[row][col]), 210);
      } else if (distanceToHead == 2) {
        outFrame.pixels[row][col] = scaledColor(toFrame.pixels[row][col], 170);
      } else {
        outFrame.pixels[row][col] = scaledColor(toFrame.pixels[row][col], 120);
      }
    }
  }
}
} // namespace

unsigned long BoardTransition::adaptiveDurationMs(const BoardTransitionPlan& plan,
                                                  unsigned long minDurationMs,
                                                  unsigned long maxDurationMs) {
  if (plan.changedPixelCount == 0) {
    return 0;
  }

  if (maxDurationMs <= minDurationMs) {
    return minDurationMs;
  }

  const unsigned long durationRangeMs = maxDurationMs - minDurationMs;
  return minDurationMs +
         static_cast<unsigned long>((static_cast<uint64_t>(durationRangeMs) * plan.changedPixelCount) / kTotalPixels);
}

void BoardTransition::apply(BoardTransitionStyle style,
                            const BoardFrame& fromFrame,
                            const BoardFrame& toFrame,
                            const BoardTransitionPlan& plan,
                            unsigned long elapsedMs,
                            unsigned long durationMs,
                            BoardTransitionPhase phase,
                            BoardFrame& outFrame) {
  if (isAnimation(style)) {
    BoardAnimation::draw(animationId(style), phase == BoardTransitionPhase::Reverse, fromFrame.pixels[0][0].raw,
                         toFrame.pixels[0][0].raw, elapsedMs, durationMs, outFrame.pixels[0][0].raw);
    return;
  }

  if (durationMs == 0 || elapsedMs >= durationMs) {
    outFrame = toFrame;
    return;
  }

  outFrame = fromFrame;
  const bool forward = phase == BoardTransitionPhase::Forward;
  switch (style) {
    case BoardTransitionStyle::ColumnWipe:
    case BoardTransitionStyle::CenterSplit:
    case BoardTransitionStyle::TopDrop:
    case BoardTransitionStyle::DiagonalWave:
    case BoardTransitionStyle::ReverseDiagonal:
    case BoardTransitionStyle::Venetian:
    case BoardTransitionStyle::PulseRing:
    case BoardTransitionStyle::LaserScan:
      applyFront(style, toFrame, elapsedMs, durationMs, forward, outFrame);
      return;
    case BoardTransitionStyle::ReverseWipe:
    case BoardTransitionStyle::BottomRise:
    case BoardTransitionStyle::EdgeClose:
      applyFront(style, toFrame, elapsedMs, durationMs, !forward, outFrame);
      return;
    case BoardTransitionStyle::Constellation:
    case BoardTransitionStyle::SpiralCollapse:
      applyRandomOverlap(fromFrame, toFrame, plan, elapsedMs, durationMs, outFrame);
      return;
    case BoardTransitionStyle::MatrixRain:
      applyMatrixRain(toFrame, elapsedMs, durationMs, phase, outFrame);
      return;
    case BoardTransitionStyle::GlitchOverwrite:
      applyGlitchOverwrite(fromFrame, toFrame, elapsedMs, durationMs, phase, outFrame);
      return;
    case BoardTransitionStyle::CometOverwrite:
      applyCometOverwrite(toFrame, elapsedMs, durationMs, phase, outFrame);
      return;
    default:
      return;
  }
}

void BoardTransition::applyRandomOverlap(const BoardFrame& fromFrame,
                                         const BoardFrame& toFrame,
                                         const BoardTransitionPlan& plan,
                                         unsigned long elapsedMs,
                                         unsigned long durationMs,
                                         BoardFrame& outFrame) {
  if (plan.changedPixelCount == 0 || durationMs == 0 || elapsedMs >= durationMs) {
    outFrame = toFrame;
    return;
  }

  outFrame = fromFrame;
  const uint16_t outgoingCount = transitionCountForElapsed(elapsedMs, durationMs, plan.changedPixelCount);
  const uint16_t incomingCount = transitionCountForElapsed(elapsedMs, durationMs, plan.changedPixelCount);
  for (uint8_t row = 0; row < Config::kPanelRows; ++row) {
    for (uint8_t col = 0; col < Config::kPanelCols; ++col) {
      const bool shouldShowIncoming = plan.overlapIncomingRanks[row][col] < incomingCount;
      const bool shouldClearOutgoing = plan.overlapOutgoingRanks[row][col] < outgoingCount;
      if (shouldShowIncoming) {
        outFrame.pixels[row][col] = toFrame.pixels[row][col];
      } else if (shouldClearOutgoing) {
        outFrame.pixels[row][col] = CRGB::Black;
      }
    }
  }
}

const char* BoardTransition::label(BoardTransitionStyle style) {
  if (isAnimation(style)) {
    return BoardAnimation::name(animationId(style));
  }

  switch (style) {
    case BoardTransitionStyle::ColumnWipe:
      return "blade-sweep";
    case BoardTransitionStyle::ReverseWipe:
      return "counter-sweep";
    case BoardTransitionStyle::CenterSplit:
      return "center-bloom";
    case BoardTransitionStyle::TopDrop:
      return "skyfall";
    case BoardTransitionStyle::DiagonalWave:
      return "diagonal-rush";
    case BoardTransitionStyle::Constellation:
      return "constellation";
    case BoardTransitionStyle::BottomRise:
      return "ground-rise";
    case BoardTransitionStyle::EdgeClose:
      return "curtain-close";
    case BoardTransitionStyle::ReverseDiagonal:
      return "backslash";
    case BoardTransitionStyle::MatrixRain:
      return "matrix-rain";
    case BoardTransitionStyle::Venetian:
      return "venetian";
    case BoardTransitionStyle::PulseRing:
      return "pulse-ring";
    case BoardTransitionStyle::LaserScan:
      return "laser-scan";
    case BoardTransitionStyle::SpiralCollapse:
      return "spiral-collapse";
    case BoardTransitionStyle::GlitchOverwrite:
      return "glitch-overwrite";
    case BoardTransitionStyle::CometOverwrite:
      return "comet-overwrite";
    default:
      break;
  }

  return "blade-sweep";
}

void BoardTransition::prepare(BoardTransitionStyle style,
                              const BoardFrame& fromFrame,
                              const BoardFrame& toFrame,
                              BoardTransitionPlan& outPlan) {
  switch (style) {
    case BoardTransitionStyle::Constellation:
      prepareRandomOverlap(fromFrame, toFrame, outPlan);
      return;
    case BoardTransitionStyle::SpiralCollapse:
      prepareSpiralOverlap(fromFrame, toFrame, outPlan);
      return;
    case BoardTransitionStyle::ColumnWipe:
    case BoardTransitionStyle::ReverseWipe:
    case BoardTransitionStyle::CenterSplit:
    case BoardTransitionStyle::TopDrop:
    case BoardTransitionStyle::DiagonalWave:
    case BoardTransitionStyle::BottomRise:
    case BoardTransitionStyle::EdgeClose:
    case BoardTransitionStyle::ReverseDiagonal:
    case BoardTransitionStyle::MatrixRain:
    case BoardTransitionStyle::Venetian:
    case BoardTransitionStyle::PulseRing:
    case BoardTransitionStyle::LaserScan:
    case BoardTransitionStyle::GlitchOverwrite:
    case BoardTransitionStyle::CometOverwrite:
    default:
      prepareColumnWipe(fromFrame, toFrame, outPlan);
      return;
  }
}

void BoardTransition::prepareColumnWipe(const BoardFrame& fromFrame, const BoardFrame& toFrame, BoardTransitionPlan& outPlan) {
  prepareSimplePlan(fromFrame, toFrame, outPlan);
}

void BoardTransition::prepareSpiralOverlap(const BoardFrame& fromFrame, const BoardFrame& toFrame, BoardTransitionPlan& outPlan) {
  assignSpiralRanks(fromFrame, toFrame, outPlan);
}

void BoardTransition::prepareRandomOverlap(const BoardFrame& fromFrame, const BoardFrame& toFrame, BoardTransitionPlan& outPlan) {
  initializePlan(outPlan);
  outPlan.changedPixelCount = countChangedPixels(fromFrame, toFrame);
  assignRandomRanks(fromFrame, toFrame, outPlan.overlapOutgoingRanks);
  assignRandomRanks(fromFrame, toFrame, outPlan.overlapIncomingRanks);
}
