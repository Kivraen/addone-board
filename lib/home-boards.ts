// Whether Home has to say that it can't reach AddOne. Pure: tested in tests/home-boards.test.mjs.

interface HomeBoards {
  hasBoard: boolean;
  /** Waited long enough for the first answer. */
  hasGivenUp: boolean;
  hasLoaded: boolean;
  isError: boolean;
}

/**
 * "No boards" is only believed from an answer that is still good. After a failed refresh the
 * empty list may be out of date: a board can have been set up on another device since.
 */
export function cannotReachBoards({ hasBoard, hasGivenUp, hasLoaded, isError }: HomeBoards) {
  return !hasBoard && (isError || (!hasLoaded && hasGivenUp));
}
