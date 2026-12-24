// What Home says when it can't reach AddOne. Pure: tested in tests/home-boards.test.mjs.

interface HomeBoards {
  hasBoard: boolean;
  /** Waited long enough for an answer. */
  hasGivenUp: boolean;
  /** The list came from an answer, and no newer one is awaited. */
  isAnswered: boolean;
  isError: boolean;
}

/**
 * "No boards" is only believed from an answer that is still good. After a failed refresh, or
 * while one gets no answer, the empty list may be out of date: a board can have been set up on another device since.
 */
export function cannotReachBoards({ hasBoard, hasGivenUp, isAnswered, isError }: HomeBoards) {
  return !hasBoard && (isError || (!isAnswered && hasGivenUp));
}

/**
 * Known boards, but no answer about now: the phone has no internet, or the server doesn't answer.
 * Nothing is wrong with the board then, so Home must not send anyone to reconnect it.
 */
export function hasNoConnection({ hasGivenUp, hasLoaded, isCutOff, isError }: { hasGivenUp: boolean; hasLoaded: boolean; isCutOff: boolean; isError: boolean }) {
  return isCutOff || isError || (hasGivenUp && !hasLoaded);
}
