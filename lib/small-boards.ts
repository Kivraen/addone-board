// The row of small boards under the large one: how wide each is, and where the row stands.

/** From one small board to the next. */
const STEP = 77;
/** Of the last one in view, when there are more. */
const PART = 0.55;

/**
 * All of them side by side in the middle, or, when they don't fit, from the
 * left with the last one in view cut off, so that it's clear there are more.
 */
export function smallBoardStep({ count, start, width }: { count: number; /** Free at each side of the row. */ start: number; width: number }): { isWhole: boolean; step: number } {
  if (width <= 0 || count * STEP <= width - 2 * start) return { isWhole: true, step: STEP };
  const room = width - start;
  const whole = Math.max(1, Math.min(count - 1, Math.round(room / STEP - PART)));
  return { isWhole: false, step: Math.floor(room / (whole + PART)) };
}

/** The row moves only as far as it must to show the board in front, with a part of the one beside it. */
export function smallBoardsOffset({ at, count, end, index, room, step }: { /** Where the row stands. */ at: number; count: number; /** Free after the last one. */ end: number; index: number; room: number; step: number }) {
  const most = Math.max(0, count * step + end - room);
  const beside = step * (1 - PART);
  const left = index * step - (index > 0 ? beside : 0);
  const right = (index + 1) * step + (index < count - 1 ? beside : end) - room;
  return Math.max(0, Math.min(most, Math.min(left, Math.max(right, at))));
}
